package main

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/netip"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/wtfear/BVR/apps/print-agent/internal/config"
	"github.com/wtfear/BVR/apps/print-agent/internal/loopback"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer/dedup"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer/printertest"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer/tcp9100"
	"github.com/wtfear/BVR/apps/print-agent/internal/wss"
)

var quiet = slog.New(slog.NewTextHandler(io.Discard, nil))

func TestTestSlips(t *testing.T) {
	at := time.Date(2026, 12, 14, 9, 0, 5, 0, time.UTC)
	k := testSlip("KITCHEN_KOT", at)
	c := testSlip("COUNTER_BILL", at)
	if !bytes.Contains(k, []byte{0x1b, 0x42, 0x03, 0x02}) || bytes.Contains(c, []byte{0x1b, 0x42}) {
		t.Fatal("only the kitchen test slip sounds the buzzer (C2:L661)")
	}
	for _, s := range [][]byte{k, c} {
		if !bytes.HasSuffix(s, []byte{0x1d, 0x56, 0x42, 0x00}) || !bytes.Contains(s, []byte("14-12-2026 14:30:05 IST")) {
			t.Fatalf("slip %q", s)
		}
	}
}

func newControl(t *testing.T, kitchenFault printertest.Fault) (*control, map[string]*printertest.Printer, string) {
	printers := map[string]*printertest.Printer{"COUNTER_BILL": printertest.Start(t, printertest.Online), "KITCHEN_KOT": printertest.Start(t, kitchenFault)}
	cfgPath := writeConfig(t, "ws://127.0.0.1:3000/api/wss/print-agent", "dev_token_value_here_32_chars_min", "")
	ring, err := dedup.Open(filepath.Join(t.TempDir(), "ring.json"), dedup.Capacity)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	pt := tcp9100.Timings{PreCheck: time.Second, Write: time.Second, PostCheck: 200 * time.Millisecond}
	pipes := map[string]*printer.Pipeline{}
	for role, p := range printers {
		pipes[role] = printer.New(role, p.Addr(), ring, func(printer.Outcome) { t.Error("a test print must not reach the hub") },
			printer.WithTimings(pt), printer.WithPollEvery(time.Hour), printer.WithLogger(quiet))
		go pipes[role].Run(ctx)
	}
	return &control{cfgPath: cfgPath, pipes: pipes, client: wss.New(wss.Options{Log: quiet}), log: quiet}, printers, cfgPath
}

func TestControlTestPrint(t *testing.T) {
	c, printers, _ := newControl(t, printertest.CoverOpen)
	if ok, code := c.TestPrint(context.Background(), "COUNTER_BILL"); !ok || code != "" {
		t.Fatalf("counter: %v %s", ok, code)
	}
	if got := printers["COUNTER_BILL"].Payloads(); len(got) != 1 || !bytes.Contains(got[0], []byte("TEST PRINT")) {
		t.Fatalf("counter got %q", got)
	}
	if ok, code := c.TestPrint(context.Background(), "KITCHEN_KOT"); ok || code != "COVER_OPEN" {
		t.Fatalf("kitchen with an open cover: %v %s", ok, code)
	}
}

func TestControlSetPrinterPersistsAndMoves(t *testing.T) {
	c, _, cfgPath := newControl(t, printertest.Online)
	moved := printertest.Start(t, printertest.Online)
	_, port, _ := strings.Cut(moved.Addr(), ":")
	n := 0
	for _, ch := range port {
		n = n*10 + int(ch-'0')
	}
	if err := c.SetPrinter("KITCHEN_KOT", netip.MustParseAddr("127.0.0.1"), n); err != nil {
		t.Fatal(err)
	}
	cfg, err := config.Load(cfgPath)
	if err != nil || cfg.KitchenKot.Addr() != moved.Addr() || c.pipes["KITCHEN_KOT"].Addr() != moved.Addr() {
		t.Fatalf("saved %v, pipeline %s", err, c.pipes["KITCHEN_KOT"].Addr())
	}
	if ok, _ := c.TestPrint(context.Background(), "KITCHEN_KOT"); !ok || len(moved.Payloads()) != 1 {
		t.Fatal("the next print goes to the new address")
	}
	if err := c.SetPrinter("KITCHEN_KOT", netip.MustParseAddr("8.8.8.8"), 9100); err == nil {
		t.Fatal("config.Update must refuse a public IP even if the page check were bypassed")
	}
}

func TestControlRotateWithDevTokenAndScanBusy(t *testing.T) {
	c, _, _ := newControl(t, printertest.Online)
	if err := c.RotateToken(context.Background(), strings.Repeat("a", 40)); !errors.Is(err, loopback.ErrDevToken) {
		t.Fatalf("dev token: %v", err)
	}
	c.scanning.Store(true)
	if _, err := c.Scan(context.Background()); !errors.Is(err, loopback.ErrBusy) {
		t.Fatalf("one scan at a time: %v", err)
	}
	c.scanning.Store(false)
	if st := c.Status(); !st.DevToken || len(st.Printers) != 2 || st.Printers[0].Role != "COUNTER_BILL" {
		t.Fatalf("status %+v", st)
	}
}
