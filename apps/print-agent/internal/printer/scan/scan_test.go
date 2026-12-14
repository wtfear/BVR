package scan

import (
	"context"
	"net"
	"net/netip"
	"strconv"
	"testing"
	"time"

	"github.com/wtfear/BVR/apps/print-agent/internal/printer/printertest"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer/tcp9100"
)

var fast = tcp9100.Timings{PreCheck: 300 * time.Millisecond, Write: time.Second, PostCheck: 200 * time.Millisecond}

func portOf(t *testing.T, addr string) int {
	_, p, _ := net.SplitHostPort(addr)
	n, err := strconv.Atoi(p)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

// C2:L667: the multi-device :9100 scanner reports only hosts that answer DLE EOT like a printer.
func TestFindsOnlyRealPrinters(t *testing.T) {
	p := printertest.Start(t, printertest.PaperOut)
	port := portOf(t, p.Addr())
	// An open port that is not a printer (it answers garbage) on another loopback address, when Windows allows it.
	if ln, err := net.Listen("tcp", net.JoinHostPort("127.0.0.2", strconv.Itoa(port))); err == nil {
		defer ln.Close()
		go func() {
			for {
				c, err := ln.Accept()
				if err != nil {
					return
				}
				c.Write([]byte("HTTP/1.1 400 Bad Request\r\n\r\n"))
				c.Close()
			}
		}()
	}
	start := time.Now()
	found, err := Scan(context.Background(), []netip.Prefix{netip.MustParsePrefix("127.0.0.0/24")}, port, fast)
	if err != nil {
		t.Fatal(err)
	}
	if len(found) != 1 || found[0].IP != netip.MustParseAddr("127.0.0.1") || found[0].Status != tcp9100.StatusPaperOut {
		t.Fatalf("found %+v", found)
	}
	if el := time.Since(start); el > 10*time.Second {
		t.Fatalf("a /24 scan must run in parallel, took %s", el)
	}
}

// RT-05: the scan never leaves the private LAN and never sweeps more than a /24 per subnet.
func TestScanIsBounded(t *testing.T) {
	for _, bad := range []string{"8.8.8.0/24", "192.168.0.0/16", "10.0.0.0/8", "fd00::/120"} {
		if _, err := Scan(context.Background(), []netip.Prefix{netip.MustParsePrefix(bad)}, 9100, fast); err == nil {
			t.Errorf("%s must be refused", bad)
		}
	}
	if _, err := Scan(context.Background(), []netip.Prefix{
		netip.MustParsePrefix("192.168.1.0/24"), netip.MustParsePrefix("192.168.2.0/24"), netip.MustParsePrefix("192.168.3.0/24"),
	}, 9100, fast); err == nil {
		t.Error("more than 2 subnets must be refused")
	}
	if got := Subnets("192.168.1.200:9100", "192.168.1.201:9100", "10.0.5.7:9100"); len(got) != 2 ||
		got[0] != netip.MustParsePrefix("192.168.1.0/24") || got[1] != netip.MustParsePrefix("10.0.5.0/24") {
		t.Fatalf("subnets %v", got)
	}
}

func TestCancelStopsTheScan(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	start := time.Now()
	Scan(ctx, []netip.Prefix{netip.MustParsePrefix("127.0.0.0/24")}, 1, fast)
	if time.Since(start) > time.Second {
		t.Fatal("a cancelled scan must stop at once")
	}
}
