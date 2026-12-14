// Package printer runs one isolated pipeline per printer role (C2:L658): COUNTER_BILL and KITCHEN_KOT each own a
// goroutine, a bounded job channel and a 10 s DLE EOT health poll, so a jammed printer never blocks the other.
// Both share the printed-job ring.
package printer

import (
	"context"
	"errors"
	"log/slog"
	"sync/atomic"
	"time"

	"github.com/wtfear/BVR/apps/print-agent/internal/printer/dedup"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer/tcp9100"
)

// DefaultPollEvery is the health poll interval (C2:L658).
const DefaultPollEvery = 10 * time.Second

// DefaultQueue bounds the jobs waiting for one printer. A full queue fails the job at once rather than block
// the WSS reader; the server's 90 s KOT alert and the Counter fallback (E26) take over.
const DefaultQueue = 64

// Job is a PRINT_JOB frame after decoding.
type Job struct {
	ID          string
	OrderID     string
	DisplayCode string
	Role        string // COUNTER_BILL | KITCHEN_KOT
	Type        string // ORDER_BILL | REPRINT | KOT_SLIP | KOT_REPRINT | KOT_CANCEL_SLIP
	Payload     []byte
}

// Outcome becomes PRINT_ACK (Printed) or PRINT_FAIL.
type Outcome struct {
	JobID     string
	Role      string
	Printed   bool
	Duplicate bool // already in the ring: acknowledged again, not printed again
	PrintedAt time.Time
	Code      tcp9100.ErrorCode
	Detail    string
}

// Pipeline is one printer role.
type Pipeline struct {
	role    string
	addr    string
	ring    *dedup.Ring
	report  func(Outcome)
	jobs    chan Job
	timings tcp9100.Timings
	poll    time.Duration
	now     func() time.Time
	log     *slog.Logger
	status  atomic.Value // tcp9100.Status
}

// Option tunes a pipeline (tests use short timings).
type Option func(*Pipeline)

func WithTimings(t tcp9100.Timings) Option  { return func(p *Pipeline) { p.timings = t } }
func WithPollEvery(d time.Duration) Option  { return func(p *Pipeline) { p.poll = d } }
func WithQueue(n int) Option                { return func(p *Pipeline) { p.jobs = make(chan Job, n) } }
func WithLogger(l *slog.Logger) Option      { return func(p *Pipeline) { p.log = l } }
func WithClock(now func() time.Time) Option { return func(p *Pipeline) { p.now = now } }

// New makes a pipeline for role printing to addr. report is called from the pipeline goroutine (or from Submit
// when the queue is full) and must not block for long.
func New(role, addr string, ring *dedup.Ring, report func(Outcome), opts ...Option) *Pipeline {
	p := &Pipeline{
		role: role, addr: addr, ring: ring, report: report,
		jobs: make(chan Job, DefaultQueue), timings: tcp9100.DefaultTimings, poll: DefaultPollEvery,
		now: time.Now, log: slog.Default(),
	}
	for _, o := range opts {
		o(p)
	}
	p.status.Store(tcp9100.Offline) // unknown until the first poll or print
	return p
}

// Role is COUNTER_BILL or KITCHEN_KOT.
func (p *Pipeline) Role() string { return p.role }

// Status is the latest known printer state, for HEARTBEAT.
func (p *Pipeline) Status() tcp9100.Status { return p.status.Load().(tcp9100.Status) }

// Submit queues a job without blocking.
func (p *Pipeline) Submit(j Job) {
	if j.Role != p.role {
		p.report(Outcome{JobID: j.ID, Role: p.role, Code: tcp9100.Timeout, Detail: "job for " + j.Role + " sent to the " + p.role + " pipeline"})
		return
	}
	select {
	case p.jobs <- j:
	default:
		p.report(Outcome{JobID: j.ID, Role: p.role, Code: tcp9100.Timeout, Detail: "printer queue full"})
	}
}

// Run owns the printer until ctx ends: jobs and the health poll take turns, so they never race for the socket.
func (p *Pipeline) Run(ctx context.Context) {
	p.probe(ctx)
	tick := time.NewTicker(p.poll)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case j := <-p.jobs:
			p.handle(ctx, j)
		case <-tick.C:
			p.probe(ctx)
		}
	}
}

func (p *Pipeline) probe(ctx context.Context) {
	p.status.Store(tcp9100.Probe(ctx, p.addr, p.timings))
}

func (p *Pipeline) handle(ctx context.Context, j Job) {
	if p.ring.Seen(j.ID) {
		p.report(Outcome{JobID: j.ID, Role: p.role, Printed: true, Duplicate: true, PrintedAt: p.now()})
		return
	}
	err := tcp9100.Print(ctx, p.addr, j.Payload, p.timings)
	if err != nil {
		var pe *tcp9100.PrintError
		if !errors.As(err, &pe) {
			pe = &tcp9100.PrintError{Code: tcp9100.Timeout, Detail: "print failed"}
		}
		p.status.Store(statusFor(pe.Code))
		p.log.Warn("print failed", "job_id", j.ID, "printer_role", p.role, "job_type", j.Type, "error_code", string(pe.Code))
		p.report(Outcome{JobID: j.ID, Role: p.role, Code: pe.Code, Detail: pe.Detail})
		return
	}
	p.status.Store(tcp9100.Online)
	// Durable before the ACK (C2:L658). If the disk write fails the slip is still printed: acknowledge it, and a
	// resend may print once more, which is visible and harmless.
	if err := p.ring.Remember(j.ID); err != nil {
		p.log.Error("printed-job ring not saved", "job_id", j.ID, "error", err.Error())
	}
	p.report(Outcome{JobID: j.ID, Role: p.role, Printed: true, PrintedAt: p.now()})
}

func statusFor(c tcp9100.ErrorCode) tcp9100.Status {
	switch c {
	case tcp9100.PaperOut:
		return tcp9100.StatusPaperOut
	case tcp9100.CoverOpen:
		return tcp9100.StatusCoverOpen
	}
	return tcp9100.Offline
}
