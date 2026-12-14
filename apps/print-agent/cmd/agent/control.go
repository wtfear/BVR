package main

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/netip"
	"strconv"
	"sync/atomic"
	"time"

	"github.com/wtfear/BVR/apps/print-agent/internal/config"
	"github.com/wtfear/BVR/apps/print-agent/internal/loopback"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer/scan"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer/tcp9100"
	"github.com/wtfear/BVR/apps/print-agent/internal/secure"
	"github.com/wtfear/BVR/apps/print-agent/internal/wss"
)

// ist is India Standard Time: UTC+5:30 with no DST, so a fixed zone needs no tzdata on the Counter PC.
var ist = time.FixedZone("IST", 5*3600+30*60)

// control is what the loopback page drives.
type control struct {
	cfgPath  string
	pipes    map[string]*printer.Pipeline
	client   *wss.Client
	blob     *atomic.Pointer[[]byte] // nil with the dev token
	log      *slog.Logger
	scanning atomic.Bool
	now      func() time.Time
}

func (c *control) Status() loopback.StatusView {
	v := loopback.StatusView{Version: Version, Connected: c.client.Connected(), DevToken: c.blob == nil}
	for _, role := range []string{"COUNTER_BILL", "KITCHEN_KOT"} {
		p := c.pipes[role]
		v.Printers = append(v.Printers, loopback.PrinterView{Role: role, Addr: p.Addr(), Status: string(p.Status())})
	}
	return v
}

// testSlip is a local test slip: 48 columns, IST time, the KOT buzzer for the kitchen (C2:L661), partial cut.
func testSlip(role string, at time.Time) []byte {
	name := "COUNTER BILL"
	if role == "KITCHEN_KOT" {
		name = "KITCHEN KOT"
	}
	b := []byte("\x1b@\x1b!\x30TEST PRINT\x1b!\x00\n" + name + " printer\nNagaraju Print Agent " + Version + "\n" +
		at.In(ist).Format("02-01-2006 15:04:05") + " IST\n\n\n\n")
	if role == "KITCHEN_KOT" {
		b = append(b, 0x1b, 0x42, 0x03, 0x02) // ESC B: 3 beeps x 200 ms
	}
	return append(b, 0x1d, 0x56, 0x42, 0x00) // GS V 66 0
}

func (c *control) TestPrint(ctx context.Context, role string) (bool, string) {
	now := time.Now
	if c.now != nil {
		now = c.now
	}
	var id [8]byte
	rand.Read(id[:])
	done := make(chan printer.Outcome, 1)
	c.pipes[role].Submit(printer.Job{ID: "test-" + hex.EncodeToString(id[:]), Role: role, Type: "TEST",
		Payload: testSlip(role, now()), Done: func(o printer.Outcome) { done <- o }})
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	select {
	case o := <-done:
		return o.Printed, string(o.Code)
	case <-ctx.Done():
		return false, string(tcp9100.Timeout)
	}
}

func (c *control) SetPrinter(role string, ip netip.Addr, port int) error {
	if _, err := config.Update(c.cfgPath, func(f *config.File) {
		if role == "COUNTER_BILL" {
			f.CounterBillIP, f.CounterBillPort = ip.String(), port
		} else {
			f.KitchenKotIP, f.KitchenKotPort = ip.String(), port
		}
	}); err != nil {
		return err
	}
	c.pipes[role].SetAddr(net.JoinHostPort(ip.String(), strconv.Itoa(port)))
	c.checkACL()
	c.log.Info("printer address changed", "printer_role", role)
	return nil
}

func (c *control) RotateToken(ctx context.Context, token string) error {
	if c.blob == nil {
		return loopback.ErrDevToken
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	err := c.client.Rotate(ctx, token, func() error {
		b, err := secure.Protect([]byte(token))
		if err != nil {
			return err
		}
		if _, err := config.Update(c.cfgPath, func(f *config.File) { f.DeviceAPITokenDPAPIB64 = base64.StdEncoding.EncodeToString(b) }); err != nil {
			return fmt.Errorf("token works but could not be saved: %w", err)
		}
		c.blob.Store(&b)
		c.checkACL()
		return nil
	})
	switch {
	case errors.Is(err, wss.ErrTokenRejected):
		return loopback.ErrRejected
	case errors.Is(err, wss.ErrRotationBusy):
		return loopback.ErrBusy
	case err == nil:
		c.log.Info("device token rotated")
	}
	return err
}

func (c *control) Scan(ctx context.Context) ([]loopback.Found, error) {
	if !c.scanning.CompareAndSwap(false, true) {
		return nil, loopback.ErrBusy
	}
	defer c.scanning.Store(false)
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	subnets := scan.Subnets(c.pipes["COUNTER_BILL"].Addr(), c.pipes["KITCHEN_KOT"].Addr())
	found, err := scan.Scan(ctx, subnets, 9100, tcp9100.Timings{PreCheck: 500 * time.Millisecond, Write: time.Second, PostCheck: 200 * time.Millisecond})
	if err != nil && !errors.Is(err, context.DeadlineExceeded) {
		return nil, err
	}
	out := make([]loopback.Found, 0, len(found))
	for _, f := range found {
		out = append(out, loopback.Found{IP: f.IP.String(), Status: string(f.Status)})
	}
	return out, nil
}

// checkACL warns if a rewrite of config.json lost the commissioning ACL (RT-10).
func (c *control) checkACL() {
	if err := secure.CheckNotWorldReadable(c.cfgPath); err != nil && c.blob != nil {
		c.log.Warn("config.json is readable by other users after the change; rerun the commissioning icacls step", "error", err.Error())
	}
}

// startUI serves the loopback page on 127.0.0.1:port until ctx ends. A port that is taken costs the page, never
// the printing. The returned channel closes when the page has stopped.
func startUI(ctx context.Context, c *control, port int, log *slog.Logger) <-chan struct{} {
	done := make(chan struct{})
	if port < 0 {
		close(done)
		return done
	}
	ln, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	if err != nil {
		log.Error("loopback page not started", "error", err.Error())
		close(done)
		return done
	}
	srv, err := loopback.New(c, ln.Addr().(*net.TCPAddr).Port, log)
	if err != nil {
		ln.Close()
		log.Error("loopback page not started", "error", err.Error())
		close(done)
		return done
	}
	go func() {
		defer close(done)
		if err := srv.Serve(ctx, ln); err != nil {
			log.Error("loopback page stopped", "error", err.Error())
		}
	}()
	log.Info("loopback page", "url", "http://"+ln.Addr().String())
	return done
}
