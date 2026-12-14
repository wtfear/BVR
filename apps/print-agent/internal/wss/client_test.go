package wss

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/wtfear/BVR/apps/print-agent/internal/printer"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer/dedup"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer/printertest"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer/tcp9100"
)

var quiet = slog.New(slog.NewTextHandler(io.Discard, nil))

var testTimings = Timings{Heartbeat: 150 * time.Millisecond, StaleAfter: 600 * time.Millisecond, MinBackoff: 20 * time.Millisecond,
	MaxBackoff: 80 * time.Millisecond, TryLater: 700 * time.Millisecond, Replaced: 900 * time.Millisecond, Handshake: time.Second}

// fakeHub plays printWssHub.ts: each accepted connection is handed to the test.
type fakeHub struct {
	srv     *httptest.Server
	conns   chan *hubConn
	auths   chan string
	reject  atomic.Int32 // HTTP status to answer instead of upgrading (0 = upgrade)
	retryAt string
	accept  func(auth string) bool // nil = any token
}

type hubConn struct {
	c        *websocket.Conn
	frames   chan map[string]any
	at       time.Time
	stopPing chan struct{}
	pinging  sync.WaitGroup
}

// silence stops the hub's pings, leaving a half-open link.
func (hc *hubConn) silence() { close(hc.stopPing); hc.pinging.Wait() }

func newHub(t *testing.T) *fakeHub {
	h := &fakeHub{conns: make(chan *hubConn, 16), auths: make(chan string, 16)}
	h.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select { // never block the handler: a retry storm must fail the test, not hang it
		case h.auths <- r.Header.Get("Authorization"):
		default:
		}
		if h.accept != nil && !h.accept(r.Header.Get("Authorization")) {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if s := h.reject.Load(); s != 0 {
			if h.retryAt != "" {
				w.Header().Set("Retry-After", h.retryAt)
			}
			w.WriteHeader(int(s))
			return
		}
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		hc := &hubConn{c: c, frames: make(chan map[string]any, 64), at: time.Now(), stopPing: make(chan struct{})}
		done := make(chan struct{})
		hc.pinging.Add(1)
		go func() { // printWssHub pings every 20 s; scaled down here
			defer hc.pinging.Done()
			tk := time.NewTicker(150 * time.Millisecond)
			defer tk.Stop()
			for {
				select {
				case <-hc.stopPing:
					return
				case <-done:
					return
				case <-tk.C:
					ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
					c.Ping(ctx)
					cancel()
				}
			}
		}()
		go func() {
			defer close(done)
			for {
				_, b, err := c.Read(context.Background())
				if err != nil {
					return
				}
				var m map[string]any
				if json.Unmarshal(b, &m) == nil {
					hc.frames <- m
				}
			}
		}()
		h.conns <- hc
		<-done
	}))
	t.Cleanup(h.srv.Close)
	return h
}

func (h *fakeHub) url() string {
	return "ws" + strings.TrimPrefix(h.srv.URL, "http") + "/api/wss/print-agent"
}

func (h *fakeHub) next(t *testing.T, within time.Duration) *hubConn {
	t.Helper()
	select {
	case c := <-h.conns:
		return c
	case <-time.After(within):
		t.Fatalf("the agent did not connect within %s", within)
		return nil
	}
}

func (hc *hubConn) send(t *testing.T, v any) {
	t.Helper()
	b, _ := json.Marshal(v)
	if err := hc.c.Write(context.Background(), websocket.MessageText, b); err != nil {
		t.Fatal(err)
	}
}

// await skips heartbeats until a frame of type typ for jobID arrives.
func (hc *hubConn) await(t *testing.T, typ, jobID string, within time.Duration) map[string]any {
	t.Helper()
	deadline := time.After(within)
	for {
		select {
		case f := <-hc.frames:
			if f["type"] == typ && (jobID == "" || f["jobId"] == jobID) {
				return f
			}
		case <-deadline:
			t.Fatalf("no %s %s within %s", typ, jobID, within)
		}
	}
}

type agent struct {
	client  *Client
	printer map[string]*printertest.Printer
	done    chan error
	cancel  context.CancelFunc
	tokens  atomic.Int32
}

func startAgent(t *testing.T, h *fakeHub, kitchenFault printertest.Fault, tweak ...func(*Options)) *agent {
	a := &agent{printer: map[string]*printertest.Printer{
		"COUNTER_BILL": printertest.Start(t, printertest.Online), "KITCHEN_KOT": printertest.Start(t, kitchenFault)}}
	ring, err := dedup.Open(filepath.Join(t.TempDir(), "ring.json"), dedup.Capacity)
	if err != nil {
		t.Fatal(err)
	}
	out := make(chan printer.Outcome, 64)
	ctx, cancel := context.WithCancel(context.Background())
	pt := tcp9100.Timings{PreCheck: time.Second, Write: time.Second, PostCheck: 200 * time.Millisecond}
	pipes := map[string]*printer.Pipeline{}
	for role, p := range a.printer {
		pp := printer.New(role, p.Addr(), ring, Reporter(out, quiet), printer.WithTimings(pt), printer.WithPollEvery(time.Hour), printer.WithLogger(quiet))
		pipes[role] = pp
		go pp.Run(ctx)
	}
	o := Options{URL: h.url(), Version: "2.1.0", Pipelines: pipes, Outcomes: out, Timings: testTimings, Log: quiet,
		Token: func() (string, error) {
			n := a.tokens.Add(1)
			return "tok-" + strings.Repeat("x", 32) + "-" + string(rune('0'+n)), nil
		}}
	for _, f := range tweak {
		f(&o)
	}
	a.client = New(o)
	a.done = make(chan error, 1)
	a.cancel = cancel
	go func() { a.done <- a.client.Run(ctx) }()
	t.Cleanup(func() {
		cancel()
		select {
		case <-a.done:
		case <-time.After(3 * time.Second):
			t.Error("Run did not stop after cancel")
		}
	})
	return a
}

func jobFrame(id, role, jobType string, payload []byte) map[string]any {
	return map[string]any{"type": "PRINT_JOB", "jobId": id, "orderId": "019b2c4e-7f00-7000-8000-0000000000a1", "displayCode": "NLG-261214-042",
		"printerRole": role, "jobType": jobType, "payloadEscposB64": base64.StdEncoding.EncodeToString(payload)}
}

const (
	job1 = "019b2c4e-7f00-7000-8000-000000000001"
	job2 = "019b2c4e-7f00-7000-8000-000000000002"
)

// C2:L477 bearer auth; C2:L481 heartbeat; C2:L482-483 job routed by printerRole and acknowledged.
func TestPrintsAndAcknowledges(t *testing.T) {
	h := newHub(t)
	a := startAgent(t, h, printertest.Online)
	if auth := <-h.auths; !strings.HasPrefix(auth, "Bearer tok-") {
		t.Fatalf("authorization header %q", auth)
	}
	hc := h.next(t, 2*time.Second)
	hb := hc.await(t, "HEARTBEAT", "", time.Second)
	if hb["agentVersion"] != "2.1.0" || hb["printers"].(map[string]any)["KITCHEN_KOT"] == nil {
		t.Fatalf("heartbeat %v", hb)
	}
	kot := []byte("KOT\x1bB\x03\x02\x1dVB\x00")
	hc.send(t, jobFrame(job1, "KITCHEN_KOT", "KOT_SLIP", kot))
	ack := hc.await(t, "PRINT_ACK", job1, 2*time.Second)
	if ack["printerRole"] != "KITCHEN_KOT" {
		t.Fatalf("ack %v", ack)
	}
	if got := a.printer["KITCHEN_KOT"].Payloads(); len(got) != 1 || string(got[0]) != string(kot) {
		t.Fatalf("kitchen printed %q", got)
	}
	if len(a.printer["COUNTER_BILL"].Payloads()) != 0 {
		t.Fatal("a KOT must never reach the counter printer")
	}
	if !a.client.Connected() {
		t.Fatal("Connected() should be true")
	}
	// Heartbeats keep coming every interval.
	hc.await(t, "HEARTBEAT", "", 500*time.Millisecond)
}

func TestFailureIsReportedWithItsCode(t *testing.T) {
	h := newHub(t)
	startAgent(t, h, printertest.PaperOut)
	hc := h.next(t, 2*time.Second)
	hc.send(t, jobFrame(job1, "KITCHEN_KOT", "KOT_SLIP", []byte("KOT")))
	f := hc.await(t, "PRINT_FAIL", job1, 2*time.Second)
	if f["errorCode"] != "PAPER_OUT" || f["printerRole"] != "KITCHEN_KOT" {
		t.Fatalf("fail %v", f)
	}
}

// BD-74 (g) + AT-14: after a drop the hub resends the job with the same id; it prints once and is acked again.
func TestReconnectResendPrintsOnce(t *testing.T) {
	h := newHub(t)
	a := startAgent(t, h, printertest.Online)
	hc := h.next(t, 2*time.Second)
	hc.send(t, jobFrame(job1, "COUNTER_BILL", "ORDER_BILL", []byte("BILL")))
	hc.await(t, "PRINT_ACK", job1, 2*time.Second)
	hc.c.CloseNow() // the link drops (as if the ACK were lost on the way)
	hc2 := h.next(t, 2*time.Second)
	hc2.send(t, jobFrame(job1, "COUNTER_BILL", "ORDER_BILL", []byte("BILL")))
	hc2.await(t, "PRINT_ACK", job1, 2*time.Second)
	if n := len(a.printer["COUNTER_BILL"].Payloads()); n != 1 {
		t.Fatalf("printed %d times, want 1", n)
	}
	if a.tokens.Load() < 2 {
		t.Fatal("the token is read again at every dial (rotation)")
	}
}

// AT-14 over the wire: a hung kitchen printer never delays the bill.
func TestHungKitchenDoesNotDelayTheBillOverTheWire(t *testing.T) {
	h := newHub(t)
	startAgent(t, h, printertest.Hung)
	hc := h.next(t, 2*time.Second)
	time.Sleep(1100 * time.Millisecond) // the kitchen's start-up probe times out
	hc.send(t, jobFrame(job1, "KITCHEN_KOT", "KOT_SLIP", []byte("KOT")))
	time.Sleep(50 * time.Millisecond)
	start := time.Now()
	hc.send(t, jobFrame(job2, "COUNTER_BILL", "ORDER_BILL", []byte("BILL")))
	hc.await(t, "PRINT_ACK", job2, time.Second)
	if el := time.Since(start); el > 500*time.Millisecond {
		t.Fatalf("bill ack took %s", el)
	}
	if f := hc.await(t, "PRINT_FAIL", job1, 3*time.Second); f["errorCode"] != "TIMEOUT" {
		t.Fatalf("kitchen fail %v", f)
	}
}

func TestBadFramesAreIgnoredAndTheLinkStays(t *testing.T) {
	h := newHub(t)
	a := startAgent(t, h, printertest.Online)
	hc := h.next(t, 2*time.Second)
	bad := jobFrame(job1, "COUNTER_BILL", "ORDER_BILL", []byte("X"))
	bad["customerPhone"] = "+919848012345"
	hc.send(t, bad)
	hc.c.Write(context.Background(), websocket.MessageText, []byte("{not json"))
	hc.c.Write(context.Background(), websocket.MessageBinary, []byte{1, 2, 3})
	hc.send(t, jobFrame(job2, "COUNTER_BILL", "ORDER_BILL", []byte("BILL")))
	hc.await(t, "PRINT_ACK", job2, 2*time.Second)
	if n := len(a.printer["COUNTER_BILL"].Payloads()); n != 1 {
		t.Fatalf("only the valid job prints, got %d", n)
	}
	select {
	case <-h.conns:
		t.Fatal("a bad frame must not cost the connection")
	default:
	}
}

func TestOverlayIsDelivered(t *testing.T) {
	h := newHub(t)
	got := make(chan Overlay, 1)
	startAgent(t, h, printertest.Online, func(o *Options) { o.OnOverlay = func(v Overlay) { got <- v } })
	hc := h.next(t, 2*time.Second)
	hc.send(t, map[string]any{"type": "OVERLAY_SYNC", "pendingCounterCount": 0, "exceptionReviewCount": 0, "kotEmergencyCount": 0,
		"kotPrintAlertCount": 2, "severity": "RED", "chime": true})
	select {
	case o := <-got:
		if o.KotPrintAlertCount != 2 || o.Severity != "RED" || !o.Chime {
			t.Fatalf("overlay %+v", o)
		}
	case <-time.After(time.Second):
		t.Fatal("no overlay")
	}
}

func TestUnauthorizedStopsForGood(t *testing.T) {
	h := newHub(t)
	h.reject.Store(http.StatusUnauthorized)
	a := startAgent(t, h, printertest.Online)
	select {
	case err := <-a.done:
		if !errors.Is(err, ErrTokenRejected) {
			t.Fatalf("Run returned %v", err)
		}
		a.done <- err // for the cleanup
	case <-time.After(2 * time.Second):
		t.Fatal("a rejected token must stop the agent, not hammer the server")
	}
	if n := len(h.auths); n != 1 {
		t.Fatalf("dialled %d times after a 401", n+0)
	}
}

func TestRevokedCloseStopsForGood(t *testing.T) {
	h := newHub(t)
	a := startAgent(t, h, printertest.Online)
	hc := h.next(t, 2*time.Second)
	hc.c.Close(closeRevoked, "")
	select {
	case err := <-a.done:
		if !errors.Is(err, ErrTokenRejected) {
			t.Fatalf("Run returned %v", err)
		}
		a.done <- err
	case <-time.After(2 * time.Second):
		t.Fatal("close 4401 must stop the agent")
	}
}

func TestCloseCodesSetTheRetryDelay(t *testing.T) {
	for _, tc := range []struct {
		code websocket.StatusCode
		min  time.Duration
	}{{closeTryLater, testTimings.TryLater}, {closeReplaced, testTimings.Replaced}, {websocket.StatusInternalError, 0}} {
		h := newHub(t)
		startAgent(t, h, printertest.Online)
		hc := h.next(t, 2*time.Second)
		closed := time.Now()
		hc.c.Close(tc.code, "")
		hc2 := h.next(t, 3*time.Second)
		gap := hc2.at.Sub(closed)
		if gap < tc.min || (tc.min == 0 && gap > 300*time.Millisecond) {
			t.Errorf("close %d: reconnected after %s, want >= %s", tc.code, gap, tc.min)
		}
	}
}

func TestTooManyRequestsHonoursRetryAfter(t *testing.T) {
	h := newHub(t)
	h.reject.Store(http.StatusTooManyRequests)
	h.retryAt = "1"
	startAgent(t, h, printertest.Online)
	<-h.auths
	first := time.Now()
	time.AfterFunc(200*time.Millisecond, func() { h.reject.Store(0) })
	select {
	case <-h.auths:
		if gap := time.Since(first); gap < 900*time.Millisecond {
			t.Fatalf("retried after %s, Retry-After was 1 s", gap)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("no retry")
	}
}

// A half-open link (no pings, no frames) is dropped within StaleAfter; a hub that pings keeps it.
func TestWatchdog(t *testing.T) {
	h := newHub(t)
	startAgent(t, h, printertest.Online)
	hc := h.next(t, 2*time.Second)
	select {
	case <-h.conns:
		t.Fatal("a pinging hub must keep the link")
	case <-time.After(3 * testTimings.StaleAfter):
	}
	hc.silence()
	silent := time.Now()
	h.next(t, 3*testTimings.StaleAfter)
	if gap := time.Since(silent); gap < testTimings.StaleAfter/2 {
		t.Fatalf("reconnected after %s of silence, too early", gap)
	}
}

// The token reaches only the configured hub: a redirect is never followed.
func TestRedirectIsNotFollowed(t *testing.T) {
	var leaked atomic.Bool
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { leaked.Store(true) }))
	defer other.Close()
	redir := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other.URL+"/api/wss/print-agent", http.StatusTemporaryRedirect)
	}))
	defer redir.Close()
	h := &fakeHub{srv: redir}
	startAgent(t, h, printertest.Online)
	time.Sleep(400 * time.Millisecond)
	if leaked.Load() {
		t.Fatal("the agent followed a redirect with its token")
	}
}

func TestFullOutcomeBufferNeverBlocksAPrinter(t *testing.T) {
	out := make(chan printer.Outcome, 1)
	r := Reporter(out, quiet)
	done := make(chan struct{})
	go func() {
		for i := 0; i < 5; i++ {
			r(printer.Outcome{JobID: "j"})
		}
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("Reporter blocked")
	}
}

// OPS:L146 token rotation: the new token is tried live and kept only if the hub accepts it.
func TestRotateKeepsTheNewTokenOnlyWhenTheHubAcceptsIt(t *testing.T) {
	const oldTok, goodTok, badTok = "old-token-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "new-token-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "bad-token-cccccccccccccccccccccccccccccc"
	h := newHub(t)
	h.accept = func(a string) bool { return a != "Bearer "+badTok }
	var current atomic.Value
	current.Store(oldTok)
	a := startAgent(t, h, printertest.Online, func(o *Options) { o.Token = func() (string, error) { return current.Load().(string), nil } })
	h.next(t, 2*time.Second)
	for len(h.auths) > 0 {
		<-h.auths
	}

	// A token the hub refuses: Rotate says so, nothing is saved, the agent goes back to the old token at once.
	commits := 0
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := a.client.Rotate(ctx, badTok, func() error { commits++; return nil }); !errors.Is(err, ErrTokenRejected) {
		t.Fatalf("bad token: %v", err)
	}
	if commits != 0 {
		t.Fatal("a rejected token must never be saved")
	}
	back := h.next(t, 2*time.Second)
	if auth := lastAuth(h); auth != "Bearer "+oldTok {
		t.Fatalf("after a rejected rotation the agent must use the old token, used %q", auth)
	}
	_ = back
	select {
	case err := <-a.done:
		t.Fatalf("a rejected rotation must not stop the agent: %v", err)
	default:
	}

	// A token the hub accepts: connected with it, then saved.
	if err := a.client.Rotate(ctx, goodTok, func() error { commits++; current.Store(goodTok); return nil }); err != nil {
		t.Fatalf("good token: %v", err)
	}
	if commits != 1 {
		t.Fatalf("commits %d", commits)
	}
	hc := h.next(t, 2*time.Second)
	if auth := lastAuth(h); auth != "Bearer "+goodTok {
		t.Fatalf("rotation must reconnect with the new token, used %q", auth)
	}
	hc.c.CloseNow() // later reconnects read the saved token
	h.next(t, 2*time.Second)
	if auth := lastAuth(h); auth != "Bearer "+goodTok {
		t.Fatalf("after a drop the saved token is used, got %q", auth)
	}
}

func TestOnlyOneRotationAtATime(t *testing.T) {
	h := newHub(t)
	gate := make(chan struct{})
	h.accept = func(string) bool { <-gate; return true }
	a := startAgent(t, h, printertest.Online)
	go a.client.Rotate(context.Background(), "first-token-dddddddddddddddddddddddddddd", func() error { return nil })
	time.Sleep(50 * time.Millisecond)
	if err := a.client.Rotate(context.Background(), "second-token-eeeeeeeeeeeeeeeeeeeeeeeeeee", func() error { return nil }); !errors.Is(err, ErrRotationBusy) {
		t.Fatalf("want busy, got %v", err)
	}
	close(gate)
}

func lastAuth(h *fakeHub) string {
	var last string
	for {
		select {
		case a := <-h.auths:
			last = a
		default:
			return last
		}
	}
}
