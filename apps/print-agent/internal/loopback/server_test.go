package loopback

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"regexp"
	"strings"
	"sync"
	"testing"
)

type fakeAgent struct {
	mu       sync.Mutex
	printers map[string]string
	printed  []string
	rotated  []string
	rotErr   error
}

func (f *fakeAgent) Status() StatusView {
	f.mu.Lock()
	defer f.mu.Unlock()
	return StatusView{Version: "2.1.0", Connected: true, Printers: []PrinterView{
		{Role: "COUNTER_BILL", Addr: f.printers["COUNTER_BILL"], Status: "ONLINE"},
		{Role: "KITCHEN_KOT", Addr: f.printers["KITCHEN_KOT"], Status: "OFFLINE"}}}
}
func (f *fakeAgent) TestPrint(_ context.Context, role string) (bool, string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.printed = append(f.printed, role)
	return true, ""
}
func (f *fakeAgent) SetPrinter(role string, ip netip.Addr, port int) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.printers[role] = netip.AddrPortFrom(ip, uint16(port)).String()
	return nil
}
func (f *fakeAgent) RotateToken(_ context.Context, tok string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.rotErr != nil {
		return f.rotErr
	}
	f.rotated = append(f.rotated, tok)
	return nil
}
func (f *fakeAgent) Scan(context.Context) ([]Found, error) {
	return []Found{{IP: "192.168.1.200", Status: "ONLINE"}}, nil
}

const port = 9191

func newServer(t *testing.T) (*Server, *fakeAgent) {
	a := &fakeAgent{printers: map[string]string{"COUNTER_BILL": "192.168.1.200:9100", "KITCHEN_KOT": "192.168.1.201:9100"}}
	s, err := New(a, port, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	return s, a
}

type req struct {
	method, path, body string
	host, site, origin string
	token              bool
	ctype              string
}

func (s *Server) do(r req) *httptest.ResponseRecorder {
	var body io.Reader
	if r.body != "" {
		body = strings.NewReader(r.body)
	}
	h := httptest.NewRequest(r.method, "http://127.0.0.1:9191"+r.path, body)
	h.Host = r.host
	if h.Host == "" {
		h.Host = "127.0.0.1:9191"
	}
	if r.site != "" {
		h.Header.Set("Sec-Fetch-Site", r.site)
	}
	if r.origin != "" {
		h.Header.Set("Origin", r.origin)
	}
	if r.token {
		h.Header.Set("X-Agent-Local-Token", s.token)
	}
	if r.ctype != "" {
		h.Header.Set("Content-Type", r.ctype)
	} else if r.body != "" {
		h.Header.Set("Content-Type", "application/json")
	}
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, h)
	return w
}

func good(method, path, body string) req {
	return req{method: method, path: path, body: body, site: "same-origin", origin: "http://127.0.0.1:9191", token: true}
}

// AT-05 (C2:L842): evil Host, cross-site, and a public printer IP each get 403.
func TestAT05(t *testing.T) {
	s, a := newServer(t)
	set := `{"role":"COUNTER_BILL","ip":"192.168.1.210","port":9100}`
	evil := good("POST", "/api/printer", set)
	evil.host = "evil.com:9191"
	cross := good("POST", "/api/printer", set)
	cross.site = "cross-site"
	public := good("POST", "/api/printer", `{"role":"COUNTER_BILL","ip":"8.8.8.8","port":9100}`)
	for name, r := range map[string]req{"evil host": evil, "cross-site": cross, "public printer IP": public} {
		if w := s.do(r); w.Code != http.StatusForbidden {
			t.Errorf("%s: %d, want 403", name, w.Code)
		}
	}
	if a.printers["COUNTER_BILL"] != "192.168.1.200:9100" {
		t.Fatal("a refused request must change nothing")
	}
	if w := s.do(good("POST", "/api/printer", set)); w.Code != http.StatusOK || a.printers["COUNTER_BILL"] != "192.168.1.210:9100" {
		t.Fatalf("the good request: %d %s", w.Code, w.Body)
	}
}

// RT-05 in depth: DNS rebinding, same-site sibling ports, foreign Origin, missing or wrong per-boot token.
func TestRequestGate(t *testing.T) {
	s, _ := newServer(t)
	status := good("GET", "/api/status", "")
	cases := map[string]func(r *req){
		"rebinding host":             func(r *req) { r.host = "attacker.example:9191" },
		"loopback IP, wrong port":    func(r *req) { r.host = "127.0.0.1:9192" },
		"no port":                    func(r *req) { r.host = "127.0.0.1" },
		"0.0.0.0":                    func(r *req) { r.host = "0.0.0.0:9191" },
		"IPv6 loopback not listed":   func(r *req) { r.host = "[::1]:9191" },
		"same-site (localhost:3000)": func(r *req) { r.site = "same-site" },
		"cross-site":                 func(r *req) { r.site = "cross-site" },
		"foreign origin":             func(r *req) { r.origin = "http://localhost:3000" },
		"null origin":                func(r *req) { r.origin = "null" },
		"no token":                   func(r *req) { r.token = false },
	}
	for name, mutate := range cases {
		r := status
		mutate(&r)
		if w := s.do(r); w.Code != http.StatusForbidden {
			t.Errorf("%s: %d, want 403", name, w.Code)
		}
	}
	wrong := status
	wrong.token = false
	w := httptest.NewRecorder()
	h := httptest.NewRequest("GET", "http://127.0.0.1:9191/api/status", nil)
	h.Header.Set("X-Agent-Local-Token", strings.Repeat("0", 64))
	s.Handler().ServeHTTP(w, h)
	if w.Code != http.StatusForbidden {
		t.Errorf("wrong token: %d", w.Code)
	}
	for _, ok := range []func(r *req){
		func(r *req) {},
		func(r *req) { r.host = "localhost:9191"; r.origin = "http://localhost:9191" },
		func(r *req) { r.site = "none"; r.origin = "" }, // typed into the address bar
		func(r *req) { r.site = ""; r.origin = "" },     // curl on the Counter PC, with the token
	} {
		r := status
		ok(&r)
		if w := s.do(r); w.Code != http.StatusOK {
			t.Errorf("allowed request got %d (%+v)", w.Code, r)
		}
	}
}

func TestPageCarriesThePerBootTokenAndHardHeaders(t *testing.T) {
	s, _ := newServer(t)
	if !regexp.MustCompile(`^[0-9a-f]{64}$`).MatchString(s.token) {
		t.Fatalf("per-boot token must be 32 random bytes in hex: %q", s.token)
	}
	other, _ := newServer(t)
	if other.token == s.token {
		t.Fatal("each start makes a new token")
	}
	w := s.do(req{method: "GET", path: "/", site: "none"})
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `content="`+s.token+`"`) {
		t.Fatalf("index: %d", w.Code)
	}
	h := w.Header()
	for k, v := range map[string]string{
		"Content-Security-Policy": "default-src 'none'", "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff",
		"Referrer-Policy": "no-referrer", "Cache-Control": "no-store", "Cross-Origin-Resource-Policy": "same-origin",
	} {
		if !strings.Contains(h.Get(k), v) {
			t.Errorf("%s = %q", k, h.Get(k))
		}
	}
	if strings.Contains(h.Get("Content-Security-Policy"), "unsafe-inline") {
		t.Fatal("no inline script or style")
	}
	if strings.Contains(w.Body.String(), "<script>") {
		t.Fatal("the page loads its script from /app.js only")
	}
	for _, p := range []string{"/app.js", "/app.css"} {
		if w := s.do(req{method: "GET", path: p, site: "same-origin"}); w.Code != http.StatusOK || w.Body.Len() == 0 {
			t.Errorf("%s: %d", p, w.Code)
		}
	}
	if w := s.do(req{method: "GET", path: "/", site: "cross-site"}); w.Code != http.StatusForbidden {
		t.Fatal("a cross-site page load must not get the token")
	}
	if w := s.do(req{method: "GET", path: "/nope", site: "none"}); w.Code != http.StatusNotFound {
		t.Fatalf("unknown path: %d", w.Code)
	}
}

func TestActions(t *testing.T) {
	s, a := newServer(t)
	w := s.do(good("GET", "/api/status", ""))
	var st StatusView
	if json.Unmarshal(w.Body.Bytes(), &st); w.Code != 200 || st.Version != "2.1.0" || len(st.Printers) != 2 {
		t.Fatalf("status: %d %s", w.Code, w.Body)
	}
	if w := s.do(good("POST", "/api/test-print", `{"role":"KITCHEN_KOT"}`)); w.Code != 200 || len(a.printed) != 1 || a.printed[0] != "KITCHEN_KOT" {
		t.Fatalf("test print: %d %s", w.Code, w.Body)
	}
	tok := strings.Repeat("Ab1._~-", 6)
	if w := s.do(good("POST", "/api/token", `{"token":"`+tok+`"}`)); w.Code != 200 || len(a.rotated) != 1 {
		t.Fatalf("rotate: %d %s", w.Code, w.Body)
	}
	if strings.Contains(s.do(good("GET", "/api/status", "")).Body.String(), tok) {
		t.Fatal("the device token is never shown back")
	}
	if w := s.do(good("POST", "/api/scan", `{}`)); w.Code != 200 || !strings.Contains(w.Body.String(), "192.168.1.200") {
		t.Fatalf("scan: %d %s", w.Code, w.Body)
	}
	a.rotErr = ErrRejected
	if w := s.do(good("POST", "/api/token", `{"token":"`+tok+`"}`)); w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("a token the server refuses: %d", w.Code)
	}
	a.rotErr = ErrBusy
	if w := s.do(good("POST", "/api/token", `{"token":"`+tok+`"}`)); w.Code != http.StatusConflict {
		t.Fatalf("busy: %d", w.Code)
	}
	a.rotErr = ErrDevToken
	if w := s.do(good("POST", "/api/token", `{"token":"`+tok+`"}`)); w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "DEV_TOKEN") {
		t.Fatalf("dev token: %d %s", w.Code, w.Body)
	}
	a.rotErr = errors.New("disk full")
	if w := s.do(good("POST", "/api/token", `{"token":"`+tok+`"}`)); w.Code != http.StatusInternalServerError || strings.Contains(w.Body.String(), "disk") {
		t.Fatalf("internal errors are not echoed: %d %s", w.Code, w.Body)
	}
}

func TestInputValidation(t *testing.T) {
	s, a := newServer(t)
	bad := map[string]struct {
		r    req
		code int
	}{
		"form post": {func() req {
			r := good("POST", "/api/test-print", `role=KITCHEN_KOT`)
			r.ctype = "application/x-www-form-urlencoded"
			return r
		}(), 415},
		"text/plain": {func() req {
			r := good("POST", "/api/test-print", `{"role":"KITCHEN_KOT"}`)
			r.ctype = "text/plain"
			return r
		}(), 415},
		"unknown role":      {good("POST", "/api/test-print", `{"role":"BAR"}`), 400},
		"extra key":         {good("POST", "/api/test-print", `{"role":"KITCHEN_KOT","x":1}`), 400},
		"two objects":       {good("POST", "/api/test-print", `{"role":"KITCHEN_KOT"}{}`), 400},
		"huge body":         {good("POST", "/api/token", `{"token":"`+strings.Repeat("a", 5000)+`"}`), 400},
		"valid but > 4 KiB": {good("POST", "/api/test-print", `{"role":"KITCHEN_KOT"`+strings.Repeat(" ", 5000)+`}`), 400},
		"bad ip":            {good("POST", "/api/printer", `{"role":"KITCHEN_KOT","ip":"192.168.1","port":9100}`), 400},
		"ipv6 printer":      {good("POST", "/api/printer", `{"role":"KITCHEN_KOT","ip":"fd00::1","port":9100}`), 403},
		"port 0":            {good("POST", "/api/printer", `{"role":"KITCHEN_KOT","ip":"192.168.1.9","port":0}`), 400},
		"port 70000":        {good("POST", "/api/printer", `{"role":"KITCHEN_KOT","ip":"192.168.1.9","port":70000}`), 400},
		"short token":       {good("POST", "/api/token", `{"token":"short"}`), 400},
		"token with CRLF":   {good("POST", "/api/token", `{"token":"`+strings.Repeat("a", 40)+`\r\nX: y"}`), 400},
		"GET an action":     {good("GET", "/api/test-print", ""), 405},
		"POST status":       {good("POST", "/api/status", `{}`), 405},
	}
	for name, c := range bad {
		if w := s.do(c.r); w.Code != c.code {
			t.Errorf("%s: %d, want %d (%s)", name, w.Code, c.code, w.Body)
		}
	}
	if len(a.printed) != 0 || len(a.rotated) != 0 || a.printers["KITCHEN_KOT"] != "192.168.1.201:9100" {
		t.Fatal("refused requests must change nothing")
	}
}
