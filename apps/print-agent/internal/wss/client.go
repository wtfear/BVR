package wss

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"strconv"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"

	"github.com/wtfear/BVR/apps/print-agent/internal/printer"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer/tcp9100"
)

// Close codes the hub sends (apps/api/src/realtime/printWssHub.ts CLOSE).
const (
	closeTryLater websocket.StatusCode = 1013
	closeReplaced websocket.StatusCode = 4001
	closeRevoked  websocket.StatusCode = 4401
)

// closeCodeWait is how long a failed write waits for the read side to report the hub's close code.
const closeCodeWait = time.Second

// ErrTokenRejected: the hub refused the device token (HTTP 401 or close 4401). Retrying cannot help; the operator
// must pair the agent again (loopback UI, 3.7d).
var ErrTokenRejected = errors.New("the server rejected the device token")

// ErrRotationBusy: a token rotation is already running.
var ErrRotationBusy = errors.New("a token rotation is already in progress")

// errKick ends a session on purpose (rotation): reconnect at once.
var errKick = errors.New("reconnecting with a new token")

// Timings are the connection budgets (C2:L476-489: server pings every 20 s with a 10 s pong timeout; HEARTBEAT 15 s).
type Timings struct {
	Heartbeat  time.Duration // HEARTBEAT interval
	StaleAfter time.Duration // no ping or frame for this long: the link is dead, reconnect
	MinBackoff time.Duration
	MaxBackoff time.Duration
	TryLater   time.Duration // close 1013 or HTTP 429 without Retry-After
	Replaced   time.Duration // close 4001: another agent took this device's slot
	Handshake  time.Duration
}

// DefaultTimings: StaleAfter = ping 20 s + pong 10 s + 15 s margin.
var DefaultTimings = Timings{Heartbeat: 15 * time.Second, StaleAfter: 45 * time.Second, MinBackoff: time.Second,
	MaxBackoff: 30 * time.Second, TryLater: 30 * time.Second, Replaced: 60 * time.Second, Handshake: 15 * time.Second}

// ReadLimit bounds one server frame. Slips are a few kB of base64; 1 MiB leaves room for a logo bitmap.
const ReadLimit = 1 << 20

// Options wire the client to the rest of the agent.
type Options struct {
	URL       string                          // config wss_url (already validated: wss://, or ws:// to loopback)
	Token     func() (string, error)          // read at every dial, so a rotated token is picked up
	Version   string                          // agentVersion
	Pipelines map[string]*printer.Pipeline    // by printer role
	Outcomes  <-chan printer.Outcome          // filled by Reporter
	Audio     func() (muted bool, volume int) // for HEARTBEAT (3.7f); nil = unmuted, 100
	OnOverlay func(Overlay)                   // OVERLAY_SYNC (3.7f); nil = ignored
	Timings   Timings
	Log       *slog.Logger
	TLS       *tls.Config // tests only; nil = system roots, TLS 1.2+
}

// Reporter is the pipelines' report callback: it never blocks a printer. If the buffer is full the outcome is
// dropped; the hub resends the unanswered job on the next connection and the ring re-ACKs it (BD-74 g, BD-94).
func Reporter(out chan<- printer.Outcome, log *slog.Logger) func(printer.Outcome) {
	return func(o printer.Outcome) {
		select {
		case out <- o:
		default:
			log.Warn("print answer dropped, the server will resend the job", "job_id", o.JobID)
		}
	}
}

// Client keeps one connection to the hub.
type Client struct {
	o         Options
	connected atomic.Bool
	kick      chan struct{}            // ends the current session or backoff wait at once
	pending   atomic.Pointer[rotation] // a token being tried
	override  atomic.Pointer[string]   // a tried token in use until it is saved
	rotating  atomic.Bool
	lastSeen  atomic.Int64 // unix nanos of the last ping or frame from the hub
}

func New(o Options) *Client {
	if o.Timings == (Timings{}) {
		o.Timings = DefaultTimings
	}
	if o.Log == nil {
		o.Log = slog.Default()
	}
	return &Client{o: o, kick: make(chan struct{}, 1)}
}

type rotation struct {
	token  string
	result chan error // buffered 1
}

// Rotate switches to a new device token (OPS:L146): it reconnects with it at once and, only if the hub accepts
// it, calls commit (encrypt and save) and keeps it. A rejected token returns ErrTokenRejected; the agent goes back
// to the old token at once and keeps running.
func (c *Client) Rotate(ctx context.Context, token string, commit func() error) error {
	if !c.rotating.CompareAndSwap(false, true) {
		return ErrRotationBusy
	}
	defer c.rotating.Store(false)
	p := &rotation{token: token, result: make(chan error, 1)}
	c.pending.Store(p)
	c.nudge()
	select {
	case err := <-p.result:
		if err != nil {
			return err
		}
	case <-ctx.Done():
		if c.pending.CompareAndSwap(p, nil) {
			return ctx.Err()
		}
		if err := <-p.result; err != nil { // the dial finished meanwhile
			return err
		}
	}
	if err := commit(); err != nil {
		return err // connected with the new token, but not saved: keep using it until restart
	}
	c.override.Store(nil) // the saved token is what Token returns now
	return nil
}

func (c *Client) nudge() {
	select {
	case c.kick <- struct{}{}:
	default:
	}
}

func (c *Client) finish(p *rotation, err error) {
	if p == nil {
		return
	}
	if err == nil {
		c.override.Store(&p.token)
	}
	c.pending.CompareAndSwap(p, nil)
	p.result <- err
}

// Connected is true while a connection is open (loopback status page).
func (c *Client) Connected() bool { return c.connected.Load() }

// Run connects and reconnects until ctx ends (nil) or the token is rejected (ErrTokenRejected).
func (c *Client) Run(ctx context.Context) error {
	backoff := c.o.Timings.MinBackoff
	for {
		wait, err := c.session(ctx, &backoff)
		if errors.Is(err, ErrTokenRejected) {
			c.o.Log.Error("device token rejected; pair the agent again")
			return err
		}
		if ctx.Err() != nil {
			return nil
		}
		if wait > 0 {
			c.o.Log.Info("print hub disconnected", "retry_in", wait.String(), "reason", errText(err))
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(wait):
		case <-c.kick: // a rotation does not wait out a backoff
		}
	}
}

// session runs one connection and returns how long to wait before the next.
func (c *Client) session(ctx context.Context, backoff *time.Duration) (time.Duration, error) {
	t := c.o.Timings
	next := func() time.Duration { // full jitter in [b/2, b], then double up to the cap
		b := *backoff
		*backoff = min(2**backoff, t.MaxBackoff)
		return b/2 + rand.N(b/2+1)
	}
	p := c.pending.Load()
	var token string
	var err error
	switch ov := c.override.Load(); {
	case p != nil:
		token = p.token
	case ov != nil:
		token = *ov
	default:
		if token, err = c.o.Token(); err != nil {
			return next(), err
		}
	}
	hctx, cancel := context.WithTimeout(ctx, t.Handshake)
	conn, resp, err := websocket.Dial(hctx, c.o.URL, &websocket.DialOptions{
		HTTPClient: c.httpClient(),
		HTTPHeader: http.Header{"Authorization": {"Bearer " + token}},
		OnPingReceived: func(context.Context, []byte) bool {
			c.lastSeen.Store(time.Now().UnixNano()) // the hub's 20 s ping proves the link is alive
			return true
		},
	})
	cancel()
	if err != nil {
		if p != nil { // a rotation's token failed: report it and go back to the old token at once
			if resp != nil && resp.StatusCode == http.StatusUnauthorized {
				c.finish(p, ErrTokenRejected)
			} else {
				c.finish(p, err)
			}
			return 0, err
		}
		if resp != nil {
			switch resp.StatusCode {
			case http.StatusUnauthorized:
				return 0, ErrTokenRejected
			case http.StatusTooManyRequests:
				if s, e := strconv.Atoi(resp.Header.Get("Retry-After")); e == nil && s > 0 && s <= 600 {
					return time.Duration(s) * time.Second, err
				}
				return t.TryLater, err
			}
		}
		return next(), err
	}
	c.finish(p, nil)
	conn.SetReadLimit(ReadLimit)
	*backoff = t.MinBackoff // a handshake that worked resets the backoff
	c.connected.Store(true)
	defer c.connected.Store(false)
	c.o.Log.Info("print hub connected")

	err = c.serve(ctx, conn)
	if errors.Is(err, errKick) {
		return 0, err
	}
	switch websocket.CloseStatus(err) {
	case closeRevoked:
		return 0, ErrTokenRejected
	case closeTryLater:
		return t.TryLater, err
	case closeReplaced:
		return t.Replaced, err
	}
	return next(), err
}

func (c *Client) httpClient() *http.Client {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.TLSClientConfig = c.o.TLS
	if tr.TLSClientConfig == nil {
		tr.TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12}
	}
	return &http.Client{Transport: tr,
		// Never follow a redirect: the bearer token must reach only the configured hub.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

// serve reads frames, sends heartbeats and answers, and watches the link until it fails.
func (c *Client) serve(ctx context.Context, conn *websocket.Conn) error {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	defer conn.CloseNow()
	c.lastSeen.Store(time.Now().UnixNano())

	readErr := make(chan error, 1)
	go func() {
		for {
			typ, b, err := conn.Read(ctx)
			if err != nil {
				readErr <- err
				return
			}
			c.lastSeen.Store(time.Now().UnixNano())
			if typ != websocket.MessageText {
				c.o.Log.Warn("binary frame ignored")
				continue
			}
			c.dispatch(b)
		}
	}()

	write := func(v any) error {
		b, _ := json.Marshal(v)
		wctx, done := context.WithTimeout(ctx, 10*time.Second)
		defer done()
		err := conn.Write(wctx, websocket.MessageText, b)
		if err == nil {
			return nil
		}
		// A hub close (1013 try later, 4001 replaced, 4401 revoked) that lands while a frame is being written fails
		// the write with a bare "closed connection" error; the close code arrives on the read side. Prefer it, so
		// the agent keeps the hub's retry delay instead of reconnecting at once (CI 2026-12-20, about 1 run in 30).
		select {
		case r := <-readErr:
			if websocket.CloseStatus(r) != -1 {
				return r
			}
		case <-time.After(closeCodeWait):
		}
		return err
	}
	if err := write(c.heartbeat()); err != nil {
		return err
	}
	hb := time.NewTicker(c.o.Timings.Heartbeat)
	defer hb.Stop()
	watch := time.NewTicker(c.o.Timings.StaleAfter / 3)
	defer watch.Stop()
	for {
		select {
		case <-ctx.Done():
			conn.Close(websocket.StatusGoingAway, "agent stopping")
			return ctx.Err()
		case err := <-readErr:
			return err
		case <-c.kick:
			conn.Close(websocket.StatusNormalClosure, "token rotation")
			return errKick
		case <-hb.C:
			if err := write(c.heartbeat()); err != nil {
				return err
			}
		case o := <-c.o.Outcomes:
			if err := write(Answer(o)); err != nil {
				return err // the job stays unanswered; the hub resends it on the next connection
			}
		case <-watch.C:
			// The hub pings every 20 s (OnPingReceived) and frames arrive in Read. Silence past StaleAfter means a
			// half-open link (Wi-Fi drop, sleeping router): drop it and reconnect.
			if time.Since(time.Unix(0, c.lastSeen.Load())) > c.o.Timings.StaleAfter {
				return errors.New("no ping or frame from the hub in time")
			}
		}
	}
}

func (c *Client) dispatch(b []byte) {
	f, err := DecodeServerFrame(b)
	if err != nil {
		c.o.Log.Warn("bad hub frame ignored", "error", err.Error()) // never the frame itself
		return
	}
	if f.Overlay != nil {
		if c.o.OnOverlay != nil {
			c.o.OnOverlay(*f.Overlay)
		}
		return
	}
	p, ok := c.o.Pipelines[f.Job.Role]
	if !ok {
		c.o.Log.Warn("no printer configured for role", "printer_role", f.Job.Role, "job_id", f.Job.ID)
		return
	}
	p.Submit(*f.Job)
}

func (c *Client) heartbeat() any {
	status := make(map[string]tcp9100.Status, len(c.o.Pipelines))
	for role, p := range c.o.Pipelines {
		status[role] = p.Status()
	}
	muted, vol := false, 100
	if c.o.Audio != nil {
		muted, vol = c.o.Audio()
	}
	return Heartbeat(time.Now(), c.o.Version, status, muted, vol)
}

func errText(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}
