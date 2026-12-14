package printer

import (
	"bytes"
	"context"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/wtfear/BVR/apps/print-agent/internal/printer/dedup"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer/printertest"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer/tcp9100"
)

var fast = tcp9100.Timings{PreCheck: 2 * time.Second, Write: time.Second, PostCheck: 200 * time.Millisecond}

type collector struct {
	mu  sync.Mutex
	out []Outcome
	ch  chan Outcome
}

func newCollector() *collector { return &collector{ch: make(chan Outcome, 64)} }
func (c *collector) report(o Outcome) {
	c.mu.Lock()
	c.out = append(c.out, o)
	c.mu.Unlock()
	c.ch <- o
}
func (c *collector) next(t *testing.T, within time.Duration) Outcome {
	t.Helper()
	select {
	case o := <-c.ch:
		return o
	case <-time.After(within):
		t.Fatalf("no outcome within %s", within)
		return Outcome{}
	}
}

func ring(t *testing.T) *dedup.Ring {
	r, err := dedup.Open(filepath.Join(t.TempDir(), "printed_job_ids.json"), dedup.Capacity)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func start(t *testing.T, role, addr string, r *dedup.Ring, c *collector, opts ...Option) *Pipeline {
	ctx, cancel := context.WithCancel(context.Background())
	p := New(role, addr, r, c.report, append([]Option{WithTimings(fast), WithPollEvery(time.Hour)}, opts...)...)
	done := make(chan struct{})
	go func() { p.Run(ctx); close(done) }()
	t.Cleanup(func() { cancel(); <-done })
	return p
}

func job(id, role string, payload string) Job {
	return Job{ID: id, Role: role, Type: "KOT_SLIP", Payload: []byte(payload)}
}

// AT-14 (Go), C2:L658: a jammed or powered-off KITCHEN_KOT printer never blocks COUNTER_BILL printing.
func TestHungKitchenNeverDelaysTheBill(t *testing.T) {
	kitchen := printertest.Start(t, printertest.Hung)
	counter := printertest.Start(t, printertest.Online)
	r := ring(t)
	kc, cc := newCollector(), newCollector()
	slow := tcp9100.Timings{PreCheck: 1500 * time.Millisecond, Write: time.Second, PostCheck: 200 * time.Millisecond}
	k := start(t, "KITCHEN_KOT", kitchen.Addr(), r, kc, WithTimings(slow))
	c := start(t, "COUNTER_BILL", counter.Addr(), r, cc)

	// Let the kitchen's start-up probe time out first, so the KOT below is stuck inside a print (not a probe).
	time.Sleep(1700 * time.Millisecond)
	k.Submit(job("kot-1", "KITCHEN_KOT", "KOT\x1bB\x03\x02\x1dVB\x00"))
	time.Sleep(100 * time.Millisecond) // the kitchen pipeline is now blocked on the hung socket
	billStart := time.Now()
	c.Submit(Job{ID: "bill-1", Role: "COUNTER_BILL", Type: "ORDER_BILL", Payload: []byte("BILL\x1dVB\x00")})

	o := cc.next(t, time.Second)
	if !o.Printed || o.JobID != "bill-1" || time.Since(billStart) > 500*time.Millisecond {
		t.Fatalf("the bill must print at once while the kitchen hangs: %+v after %s", o, time.Since(billStart))
	}
	ko := kc.next(t, 4*time.Second)
	if ko.Printed || ko.Code != tcp9100.Timeout || ko.Role != "KITCHEN_KOT" {
		t.Fatalf("the hung kitchen job must fail TIMEOUT on its own printer role: %+v", ko)
	}
}

// AT-14 (Go): the ESC B buzzer bytes the api drew (C2:L661) reach the kitchen printer byte for byte.
func TestBuzzerBytesReachThePrinter(t *testing.T) {
	kitchen := printertest.Start(t, printertest.Online)
	c := newCollector()
	p := start(t, "KITCHEN_KOT", kitchen.Addr(), ring(t), c)
	payload := "\x1b@*** CANCELLED - STOP COOKING ***\n\x1bB\x05\x03\x1dVB\x00"
	p.Submit(job("cancel-1", "KITCHEN_KOT", payload))
	if o := c.next(t, 2*time.Second); !o.Printed {
		t.Fatalf("print failed: %+v", o)
	}
	got := kitchen.Payloads()
	if len(got) != 1 || !bytes.Contains(got[0], []byte{0x1b, 0x42, 0x05, 0x03}) || !bytes.Equal(got[0], []byte(payload)) {
		t.Fatalf("buzzer bytes changed on the way: %q", got)
	}
}

// AT-14 (Go) + BD-74 (g): a job the server resends after a reconnect prints once and is acknowledged again.
func TestResentJobPrintsOnceAndIsAckedAgain(t *testing.T) {
	counter := printertest.Start(t, printertest.Online)
	r := ring(t)
	c := newCollector()
	p := start(t, "COUNTER_BILL", counter.Addr(), r, c)
	p.Submit(job("bill-7", "COUNTER_BILL", "BILL\x1dVB\x00"))
	first := c.next(t, 2*time.Second)
	p.Submit(job("bill-7", "COUNTER_BILL", "BILL\x1dVB\x00"))
	second := c.next(t, 2*time.Second)
	if !first.Printed || !second.Printed || !second.Duplicate {
		t.Fatalf("both answers must be printed, the second a duplicate: %+v / %+v", first, second)
	}
	if n := len(counter.Payloads()); n != 1 {
		t.Fatalf("printed %d times, want 1", n)
	}
	if !r.Seen("bill-7") {
		t.Fatal("the ring must hold the printed job")
	}
}

// The ring is written before the outcome is reported, so an ACK always follows a durable record (C2:L658).
func TestRingWrittenBeforeTheAck(t *testing.T) {
	counter := printertest.Start(t, printertest.Online)
	r := ring(t)
	seenAtAck := make(chan bool, 1)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	p := New("COUNTER_BILL", counter.Addr(), r, func(o Outcome) { seenAtAck <- r.Seen(o.JobID) }, WithTimings(fast), WithPollEvery(time.Hour))
	go p.Run(ctx)
	p.Submit(job("bill-9", "COUNTER_BILL", "BILL\x1dVB\x00"))
	select {
	case seen := <-seenAtAck:
		if !seen {
			t.Fatal("the job was reported printed before the ring held it")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no outcome")
	}
}

func TestFailedPrintIsNotRemembered(t *testing.T) {
	counter := printertest.Start(t, printertest.PaperOut)
	r := ring(t)
	c := newCollector()
	p := start(t, "COUNTER_BILL", counter.Addr(), r, c)
	p.Submit(job("bill-2", "COUNTER_BILL", "BILL"))
	o := c.next(t, 2*time.Second)
	if o.Printed || o.Code != tcp9100.PaperOut || r.Seen("bill-2") {
		t.Fatalf("a paper-out job must fail PAPER_OUT and stay printable later: %+v seen=%v", o, r.Seen("bill-2"))
	}
	if p.Status() != tcp9100.StatusPaperOut {
		t.Fatalf("status after a paper-out failure: %s", p.Status())
	}
}

// A full queue answers at once instead of blocking the WSS reader (the server then raises the KOT alert).
func TestFullQueueFailsImmediately(t *testing.T) {
	kitchen := printertest.Start(t, printertest.Hung)
	c := newCollector()
	slow := tcp9100.Timings{PreCheck: time.Second, Write: time.Second, PostCheck: 200 * time.Millisecond}
	p := start(t, "KITCHEN_KOT", kitchen.Addr(), ring(t), c, WithQueue(1), WithTimings(slow))
	// Run probes the printer once at start and owns the socket meanwhile; on a hung printer that takes PreCheck.
	time.Sleep(1200 * time.Millisecond)
	p.Submit(job("k1", "KITCHEN_KOT", "A")) // taken by the worker, now stuck on the hung printer
	time.Sleep(50 * time.Millisecond)
	p.Submit(job("k2", "KITCHEN_KOT", "B")) // fills the one slot
	begin := time.Now()
	p.Submit(job("k3", "KITCHEN_KOT", "C")) // no room
	o := c.next(t, 200*time.Millisecond)
	if o.JobID != "k3" || o.Printed || o.Code != tcp9100.Timeout || time.Since(begin) > 100*time.Millisecond {
		t.Fatalf("a full queue must fail the job at once: %+v", o)
	}
}

func TestRoleMismatchIsRefused(t *testing.T) {
	counter := printertest.Start(t, printertest.Online)
	c := newCollector()
	p := start(t, "COUNTER_BILL", counter.Addr(), ring(t), c)
	p.Submit(job("kot-x", "KITCHEN_KOT", "KOT"))
	if o := c.next(t, time.Second); o.Printed || len(counter.Payloads()) != 0 {
		t.Fatalf("a kitchen job must never print on the counter pipeline by mistake: %+v", o)
	}
}

// C2:L658: a 10 s DLE EOT health poll per printer feeds HEARTBEAT.
func TestStatusPoll(t *testing.T) {
	kitchen := printertest.Start(t, printertest.Online)
	c := newCollector()
	p := start(t, "KITCHEN_KOT", kitchen.Addr(), ring(t), c, WithPollEvery(30*time.Millisecond))
	deadline := time.Now().Add(2 * time.Second)
	for p.Status() != tcp9100.Online && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	kitchen.SetFault(printertest.CoverOpen)
	for p.Status() != tcp9100.StatusCoverOpen && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if p.Status() != tcp9100.StatusCoverOpen {
		t.Fatalf("poll did not see the open cover: %s", p.Status())
	}
	if DefaultPollEvery != 10*time.Second {
		t.Fatalf("C2:L658 poll interval: %s", DefaultPollEvery)
	}
}

// 3.7d2: a loopback Test Print is local: its outcome goes to Done, never to the hub, and never enters the ring.
func TestLocalJobReportsToDoneOnly(t *testing.T) {
	counter := printertest.Start(t, printertest.Online)
	r := ring(t)
	c := newCollector()
	p := start(t, "COUNTER_BILL", counter.Addr(), r, c)
	done := make(chan Outcome, 2)
	if err := r.Remember("test-print"); err != nil { // even an id the ring holds prints again
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		p.Submit(Job{ID: "test-print", Role: "COUNTER_BILL", Type: "TEST", Payload: []byte("TEST\x1dVB\x00"), Done: func(o Outcome) { done <- o }})
		select {
		case o := <-done:
			if !o.Printed || o.Duplicate {
				t.Fatalf("test print: %+v", o)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("Done was not called")
		}
	}
	if len(counter.Payloads()) != 2 {
		t.Fatal("test prints always print")
	}
	select {
	case o := <-c.ch:
		t.Fatalf("a local job must not reach the hub: %+v", o)
	case <-time.After(100 * time.Millisecond):
	}
}

// 3.7d2: a printer IP changed in the loopback UI applies to the next job without a restart.
func TestSetAddrMovesThePipeline(t *testing.T) {
	oldP := printertest.Start(t, printertest.Online)
	newP := printertest.Start(t, printertest.Online)
	c := newCollector()
	p := start(t, "COUNTER_BILL", oldP.Addr(), ring(t), c)
	p.SetAddr(newP.Addr())
	if p.Addr() != newP.Addr() {
		t.Fatal("Addr")
	}
	p.Submit(job("bill-3", "COUNTER_BILL", "BILL"))
	if o := c.next(t, 2*time.Second); !o.Printed {
		t.Fatalf("%+v", o)
	}
	if len(newP.Payloads()) != 1 || len(oldP.Payloads()) != 0 {
		t.Fatal("the job must go to the new address")
	}
}
