// Package loopback is the Counter PC's local admin page on http://127.0.0.1:9191 (C2:L667, RT-05): printer
// addresses, test prints, token rotation and a LAN printer scan. It is hardened against other web pages the
// Counter browser opens:
//   - DNS rebinding: an exact Host allowlist, 127.0.0.1:9191 or localhost:9191, else 403;
//   - CSRF: Sec-Fetch-Site must be same-origin or none (same-site sibling ports such as localhost:3000 are
//     refused), and Origin, when sent, must be this origin;
//   - a per-boot 32-byte X-Agent-Local-Token on every /api call, embedded only in the same-origin page;
//   - JSON bodies only (415 otherwise), 4 KiB, strict keys;
//   - printer IPs on the private LAN only (a public IP is 403, so the agent can never be used to reach the
//     Internet).
package loopback

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"time"

	"github.com/wtfear/BVR/apps/print-agent/internal/config"
)

// ErrRejected: the hub refused the new token (the old one stays in use). ErrBusy: another rotation or scan runs.
var (
	ErrRejected = errors.New("the server rejected the new token")
	ErrBusy     = errors.New("busy")
	ErrDevToken = errors.New("this agent uses dev_plaintext_token; edit config.json instead")
)

// PrinterView is one printer on the status page.
type PrinterView struct {
	Role   string `json:"role"`
	Addr   string `json:"addr"`
	Status string `json:"status"`
}

// StatusView is GET /api/status. It never carries the device token.
type StatusView struct {
	Version   string        `json:"version"`
	Connected bool          `json:"connected"`
	DevToken  bool          `json:"devToken"`
	Printers  []PrinterView `json:"printers"`
}

// Found is a printer the LAN scan reached.
type Found struct {
	IP     string `json:"ip"`
	Status string `json:"status"`
}

// Agent is what the page controls.
type Agent interface {
	Status() StatusView
	TestPrint(ctx context.Context, role string) (printed bool, errorCode string)
	SetPrinter(role string, ip netip.Addr, port int) error
	RotateToken(ctx context.Context, token string) error // ErrRejected, ErrBusy, or another error
	Scan(ctx context.Context) ([]Found, error)           // ErrBusy when a scan runs
}

// Server serves the page.
type Server struct {
	agent   Agent
	token   string
	hosts   map[string]bool
	origins map[string]bool
	log     *slog.Logger
	page    *template.Template
}

//go:embed static
var static embed.FS

const maxBody = 4 << 10

// SelfCheck proves the embedded page assets are intact (the updater's --self-check, BD-95).
func SelfCheck() error {
	if _, err := template.ParseFS(static, "static/index.html"); err != nil {
		return err
	}
	for _, f := range []string{"static/app.js", "static/app.css"} {
		if b, err := static.ReadFile(f); err != nil || len(b) == 0 {
			return fmt.Errorf("embedded %s missing", f)
		}
	}
	return nil
}

// New makes a server for port with a fresh per-boot token.
func New(agent Agent, port int, log *slog.Logger) (*Server, error) {
	var b [32]byte
	if _, err := rand.Read(b[:]); err != nil {
		return nil, err
	}
	p := strconv.Itoa(port)
	page, err := template.ParseFS(static, "static/index.html")
	if err != nil {
		return nil, err
	}
	return &Server{
		agent: agent, token: hex.EncodeToString(b[:]), log: log, page: page,
		hosts:   map[string]bool{"127.0.0.1:" + p: true, "localhost:" + p: true},
		origins: map[string]bool{"http://127.0.0.1:" + p: true, "http://localhost:" + p: true},
	}, nil
}

// Serve listens on 127.0.0.1 only until ctx ends.
func (s *Server) Serve(ctx context.Context, ln net.Listener) error {
	srv := &http.Server{Handler: s.Handler(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second,
		WriteTimeout: 90 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 << 10}
	go func() {
		<-ctx.Done()
		sctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		srv.Shutdown(sctx)
	}()
	if err := srv.Serve(ln); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

// Handler is the gated mux.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", s.index)
	mux.HandleFunc("GET /app.js", s.file("static/app.js", "text/javascript; charset=utf-8"))
	mux.HandleFunc("GET /app.css", s.file("static/app.css", "text/css; charset=utf-8"))
	mux.HandleFunc("GET /api/status", s.api(s.status))
	mux.HandleFunc("POST /api/test-print", s.api(s.testPrint))
	mux.HandleFunc("POST /api/printer", s.api(s.setPrinter))
	mux.HandleFunc("POST /api/token", s.api(s.rotate))
	mux.HandleFunc("POST /api/scan", s.api(s.scan))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'")
		h.Set("X-Frame-Options", "DENY")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Cache-Control", "no-store")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		h.Set("Cross-Origin-Resource-Policy", "same-origin")
		if !s.hosts[r.Host] {
			s.deny(w, r, "host")
			return
		}
		if site := r.Header.Get("Sec-Fetch-Site"); site != "" && site != "same-origin" && site != "none" {
			s.deny(w, r, "fetch-site")
			return
		}
		if o, ok := r.Header["Origin"]; ok && (len(o) != 1 || !s.origins[o[0]]) {
			s.deny(w, r, "origin")
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func (s *Server) deny(w http.ResponseWriter, r *http.Request, why string) {
	s.log.Warn("loopback request refused", "reason", why, "path", r.URL.Path) // never the Host or token values
	writeJSON(w, http.StatusForbidden, map[string]string{"error": "FORBIDDEN"})
}

func (s *Server) index(w http.ResponseWriter, r *http.Request) {
	var buf bytes.Buffer
	if err := s.page.Execute(&buf, map[string]string{"Token": s.token}); err != nil {
		http.Error(w, "page error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Write(buf.Bytes())
}

func (s *Server) file(name, ctype string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		b, err := static.ReadFile(name)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", ctype)
		w.Write(b)
	}
}

type apiError struct {
	code int
	name string
}

func (e apiError) Error() string { return e.name }

func (s *Server) api(fn func(r *http.Request, body []byte) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		got := r.Header.Get("X-Agent-Local-Token")
		if subtle.ConstantTimeCompare([]byte(got), []byte(s.token)) != 1 {
			s.deny(w, r, "token")
			return
		}
		var body []byte
		if r.Method == http.MethodPost {
			if ct := r.Header.Get("Content-Type"); ct != "application/json" && ct != "application/json; charset=utf-8" {
				writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "UNSUPPORTED_CONTENT_TYPE"})
				return
			}
			b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxBody))
			if err != nil {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "BAD_REQUEST"})
				return
			}
			body = b
		}
		out, err := fn(r, body)
		var ae apiError
		switch {
		case err == nil:
			writeJSON(w, http.StatusOK, out)
		case errors.As(err, &ae):
			writeJSON(w, ae.code, map[string]string{"error": ae.name})
		default:
			s.log.Error("loopback action failed", "path", r.URL.Path, "error", err.Error())
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "INTERNAL_ERROR"})
		}
	}
}

var (
	errBadRequest = apiError{http.StatusBadRequest, "BAD_REQUEST"}
	errForbidden  = apiError{http.StatusForbidden, "FORBIDDEN"}
)

func decodeStrict(body []byte, v any) error {
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return errBadRequest
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return errBadRequest
	}
	return nil
}

func validRole(r string) bool { return r == "COUNTER_BILL" || r == "KITCHEN_KOT" }

func (s *Server) status(*http.Request, []byte) (any, error) { return s.agent.Status(), nil }

func (s *Server) testPrint(r *http.Request, body []byte) (any, error) {
	var in struct {
		Role string `json:"role"`
	}
	if err := decodeStrict(body, &in); err != nil || !validRole(in.Role) {
		return nil, errBadRequest
	}
	ok, code := s.agent.TestPrint(r.Context(), in.Role)
	return map[string]any{"printed": ok, "errorCode": code}, nil
}

func (s *Server) setPrinter(_ *http.Request, body []byte) (any, error) {
	var in struct {
		Role string `json:"role"`
		IP   string `json:"ip"`
		Port int    `json:"port"`
	}
	if err := decodeStrict(body, &in); err != nil || !validRole(in.Role) || in.Port < 1 || in.Port > 65535 {
		return nil, errBadRequest
	}
	if _, err := netip.ParseAddr(in.IP); err != nil {
		return nil, errBadRequest
	}
	ip, ok := config.ValidPrinterIP(in.IP)
	if !ok {
		return nil, errForbidden // AT-05: never a public address
	}
	if err := s.agent.SetPrinter(in.Role, ip, in.Port); err != nil {
		return nil, err
	}
	return map[string]bool{"saved": true}, nil
}

func (s *Server) rotate(r *http.Request, body []byte) (any, error) {
	var in struct {
		Token string `json:"token"`
	}
	if err := decodeStrict(body, &in); err != nil || !config.ValidToken(in.Token) {
		return nil, errBadRequest
	}
	switch err := s.agent.RotateToken(r.Context(), in.Token); {
	case errors.Is(err, ErrRejected):
		return nil, apiError{http.StatusUnprocessableEntity, "TOKEN_REJECTED"}
	case errors.Is(err, ErrBusy):
		return nil, apiError{http.StatusConflict, "BUSY"}
	case errors.Is(err, ErrDevToken):
		return nil, apiError{http.StatusConflict, "DEV_TOKEN"}
	case err != nil:
		return nil, err
	}
	return map[string]bool{"rotated": true}, nil
}

func (s *Server) scan(r *http.Request, body []byte) (any, error) {
	var in struct{}
	if err := decodeStrict(body, &in); err != nil {
		return nil, errBadRequest
	}
	found, err := s.agent.Scan(r.Context())
	if errors.Is(err, ErrBusy) {
		return nil, apiError{http.StatusConflict, "BUSY"}
	}
	if err != nil {
		return nil, err
	}
	return map[string]any{"printers": found}, nil
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}
