package tcp9100

import (
	"bytes"
	"context"
	"errors"
	"net"
	"testing"
	"time"

	"github.com/wtfear/BVR/apps/print-agent/internal/printer/printertest"
)

// RT-13c (C2:L658): DLE EOT check within 4 s before the write and 400 ms after it, per :9100 pipeline.
// Short timings here; the defaults are asserted separately.
var fast = Timings{PreCheck: 300 * time.Millisecond, Write: 300 * time.Millisecond, PostCheck: 150 * time.Millisecond}

func slip() []byte {
	// An api-drawn KOT ends with the buzzer (ESC B 3 2, C2:L661) and a partial cut (GS V 66 0).
	return []byte("\x1b@*** DIRECT DELIVERY KOT ***\nNLG-261214-042\n2 x Chicken Dum Biryani\n\x1bB\x03\x02\x1dVB\x00")
}

func TestDefaultsMatchRT13c(t *testing.T) {
	if DefaultTimings.PreCheck != 4*time.Second || DefaultTimings.PostCheck != 400*time.Millisecond {
		t.Fatalf("RT-13c timings: %+v", DefaultTimings)
	}
}

func TestPrintsBytesUnchanged(t *testing.T) {
	p := printertest.Start(t, printertest.Online)
	if err := Print(context.Background(), p.Addr(), slip(), fast); err != nil {
		t.Fatalf("print: %v", err)
	}
	got := p.Payloads()
	if len(got) != 1 || !bytes.Equal(got[0], slip()) {
		t.Fatalf("the printer must receive the api's bytes exactly (buzzer included); got %q", got)
	}
}

func TestFaults(t *testing.T) {
	cases := []struct {
		name    string
		fault   printertest.Fault
		code    ErrorCode
		written bool
	}{
		{"paper out before", printertest.PaperOut, PaperOut, false},
		{"cover open before", printertest.CoverOpen, CoverOpen, false},
		{"hung printer", printertest.Hung, Timeout, false},
		// Paper ran out during the slip: the kitchen may hold half a slip, so the Counter must reprint (E26).
		{"paper out during the slip", printertest.PaperOutAfterWrite, PaperOut, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p := printertest.Start(t, tc.fault)
			start := time.Now()
			err := Print(context.Background(), p.Addr(), slip(), fast)
			var pe *PrintError
			if !errors.As(err, &pe) || pe.Code != tc.code {
				t.Fatalf("want %s, got %v", tc.code, err)
			}
			if el := time.Since(start); el > 2*time.Second {
				t.Fatalf("a fault must be reported within the timings, took %s", el)
			}
			if wrote := len(p.Payloads()) > 0; wrote != tc.written {
				t.Fatalf("slip written = %v, want %v", wrote, tc.written)
			}
		})
	}
}

func TestRefusedConnection(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	ln.Close() // nothing listens there now
	var pe *PrintError
	if err := Print(context.Background(), addr, slip(), fast); !errors.As(err, &pe) || pe.Code != TCPRefused {
		t.Fatalf("want TCP_REFUSED, got %v", err)
	}
}

func TestProbe(t *testing.T) {
	for _, tc := range []struct {
		fault printertest.Fault
		want  Status
	}{
		{printertest.Online, Online},
		{printertest.PaperOut, StatusPaperOut},
		{printertest.CoverOpen, StatusCoverOpen},
		{printertest.Hung, Offline},
	} {
		p := printertest.Start(t, tc.fault)
		if got := Probe(context.Background(), p.Addr(), fast); got != tc.want {
			t.Errorf("fault %d: probe %s, want %s", tc.fault, got, tc.want)
		}
		if len(p.Payloads()) != 0 {
			t.Error("a probe must never send slip bytes")
		}
	}
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	addr := ln.Addr().String()
	ln.Close()
	if got := Probe(context.Background(), addr, fast); got != Offline {
		t.Fatalf("refused: probe %s, want OFFLINE", got)
	}
}

func TestDecodeRejectsGarbage(t *testing.T) {
	// A real Epson status byte has bits 1 and 4 set and bits 0 and 7 clear; anything else is not a printer.
	if _, err := decode(0xff, 0x12); err == nil {
		t.Fatal("0xff is not a status byte")
	}
	if s, err := decode(0x12, 0x12); err != nil || s != Online {
		t.Fatalf("0x12/0x12 is ONLINE: %v %v", s, err)
	}
	if s, _ := decode(0x12, 0x72); s != StatusPaperOut {
		t.Fatalf("n=4 paper end bits: %v", s)
	}
}

func TestContextCancelStopsAHungPrint(t *testing.T) {
	p := printertest.Start(t, printertest.Hung)
	ctx, cancel := context.WithCancel(context.Background())
	go func() { time.Sleep(50 * time.Millisecond); cancel() }()
	start := time.Now()
	slow := Timings{PreCheck: 5 * time.Second, Write: 5 * time.Second, PostCheck: time.Second}
	if err := Print(ctx, p.Addr(), slip(), slow); err == nil {
		t.Fatal("a cancelled print must fail")
	}
	if el := time.Since(start); el > time.Second {
		t.Fatalf("cancel must stop the print at once, took %s", el)
	}
}
