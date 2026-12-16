package updater

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

var quiet = slog.New(slog.NewTextHandler(io.Discard, nil))

type release struct {
	srv      *httptest.Server
	manifest atomic.Value // []byte
	binary   atomic.Value // []byte
}

func newRelease(t *testing.T) *release {
	r := &release{}
	r.srv = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		switch req.URL.Path {
		case "/manifest.json":
			w.Write(r.manifest.Load().([]byte))
		case "/agent.exe":
			w.Write(r.binary.Load().([]byte))
		default:
			http.NotFound(w, req)
		}
	}))
	t.Cleanup(r.srv.Close)
	return r
}

// publish signs a manifest for bin with key (C2:L667: Ed25519 signature + SHA-256 + version).
func (r *release) publish(key ed25519.PrivateKey, version string, bin []byte, tamper func(*Manifest)) {
	sum := sha256.Sum256(bin)
	m := Manifest{Version: version, URL: r.srv.URL + "/agent.exe", SHA256: hex.EncodeToString(sum[:])}
	m.Signature = base64.StdEncoding.EncodeToString(ed25519.Sign(key, m.signedBytes()))
	if tamper != nil {
		tamper(&m)
	}
	b, _ := json.Marshal(m)
	r.manifest.Store(b)
	r.binary.Store(bin)
}

type harness struct {
	u        *Updater
	dir      string
	exe      string
	relaunch []string
	checks   int
}

func newHarness(t *testing.T, r *release, pub ed25519.PublicKey, current string) *harness {
	h := &harness{dir: t.TempDir()}
	h.exe = filepath.Join(h.dir, "agent.exe")
	os.WriteFile(h.exe, []byte("OLD BINARY"), 0o755)
	h.u = &Updater{
		ManifestURL: r.srv.URL + "/manifest.json", Key: pub, Current: current, ExePath: h.exe,
		HTTP: r.srv.Client(), Log: quiet,
		SelfCheck: func(_ context.Context, path string) (string, error) {
			h.checks++
			b, err := os.ReadFile(path)
			if err != nil {
				return "", err
			}
			// The fake new binary's content is "BINARY <version>"; a "BROKEN" binary fails its self-check.
			if bytes.HasPrefix(b, []byte("BROKEN")) {
				return "", errors.New("exit status 1")
			}
			return strings.TrimPrefix(string(b), "BINARY "), nil
		},
		Relaunch: func(exe string, args ...string) error { h.relaunch = append([]string{exe}, args...); return nil },
		PID:      4242,
	}
	return h
}

func (h *harness) file(name string) string {
	b, err := os.ReadFile(filepath.Join(h.dir, name))
	if err != nil {
		return ""
	}
	return string(b)
}

func keys(t *testing.T) (ed25519.PublicKey, ed25519.PrivateKey) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return pub, priv
}

// C2:L667: verify, self-check, swap agent.exe -> agent.old.exe and agent.new.exe -> agent.exe, relaunch detached.
func TestSignedNewerReleaseIsInstalled(t *testing.T) {
	pub, priv := keys(t)
	r := newRelease(t)
	r.publish(priv, "2.1.1", []byte("BINARY 2.1.1"), nil)
	h := newHarness(t, r, pub, "2.1.0")
	res, err := h.u.Check(context.Background())
	if err != nil || res != Installed {
		t.Fatalf("%v %v", res, err)
	}
	if h.file("agent.exe") != "BINARY 2.1.1" || h.file("agent.old.exe") != "OLD BINARY" || h.file("agent.new.exe") != "" {
		t.Fatalf("swap: exe=%q old=%q new=%q", h.file("agent.exe"), h.file("agent.old.exe"), h.file("agent.new.exe"))
	}
	if strings.Join(h.relaunch, " ") != h.exe+" --wait-parent-pid 4242" {
		t.Fatalf("relaunch %v", h.relaunch)
	}
}

// AT-05 (C2:L842): a validly signed older version is refused with errDowngradeBlocked; equal is a no-op.
func TestDowngradeAndEqualVersionsAreRefused(t *testing.T) {
	pub, priv := keys(t)
	r := newRelease(t)
	for _, tc := range []struct {
		version string
		want    error
		res     Result
	}{
		{"2.0.9", errDowngradeBlocked, Refused},
		{"1.99.99", errDowngradeBlocked, Refused},
		{"2.1.0", nil, UpToDate},
	} {
		r.publish(priv, tc.version, []byte("BINARY "+tc.version), nil)
		h := newHarness(t, r, pub, "2.1.0")
		res, err := h.u.Check(context.Background())
		if !errors.Is(err, tc.want) || res != tc.res {
			t.Errorf("%s: %v %v", tc.version, res, err)
		}
		if h.file("agent.exe") != "OLD BINARY" || h.checks != 0 || h.relaunch != nil {
			t.Errorf("%s: nothing may be downloaded or swapped", tc.version)
		}
	}
}

func TestTamperedReleasesAreRefused(t *testing.T) {
	pub, priv := keys(t)
	_, otherPriv := keys(t)
	r := newRelease(t)
	cases := map[string]func(){
		"signed by another key": func() { r.publish(otherPriv, "2.1.1", []byte("BINARY 2.1.1"), nil) },
		"version edited after signing": func() {
			r.publish(priv, "2.1.1", []byte("BINARY 2.1.1"), func(m *Manifest) { m.Version = "9.9.9" })
		},
		"url edited after signing": func() {
			r.publish(priv, "2.1.1", []byte("BINARY 2.1.1"), func(m *Manifest) { m.URL += "?x" })
		},
		"binary swapped on the server": func() {
			r.publish(priv, "2.1.1", []byte("BINARY 2.1.1"), nil)
			r.binary.Store([]byte("BINARY 2.1.1\n")) // other bytes that would still pass the self-check
		},
		"garbage signature": func() {
			r.publish(priv, "2.1.1", []byte("BINARY 2.1.1"), func(m *Manifest) { m.Signature = "AAAA" })
		},
		"prerelease version": func() { r.publish(priv, "2.1.1-rc1", []byte("BINARY 2.1.1-rc1"), nil) },
		"v-prefixed version": func() { r.publish(priv, "v2.1.1", []byte("BINARY v2.1.1"), nil) },
		"download url with credentials": func() {
			r.publish(priv, "2.1.1", []byte("BINARY 2.1.1"), func(m *Manifest) {
				m.URL = strings.Replace(m.URL, "https://", "https://user:pw@", 1)
				m.Signature = base64.StdEncoding.EncodeToString(ed25519.Sign(priv, m.signedBytes()))
			})
		},
		"http download url": func() {
			r.publish(priv, "2.1.1", []byte("BINARY 2.1.1"), func(m *Manifest) {
				m.URL = strings.Replace(m.URL, "https://", "http://", 1)
				m.Signature = base64.StdEncoding.EncodeToString(ed25519.Sign(priv, m.signedBytes()))
			})
		},
		"self-check fails": func() { r.publish(priv, "2.1.1", []byte("BROKEN"), nil) },
		"self-check reports another version": func() {
			r.publish(priv, "2.1.1", []byte("BINARY 2.1.0"), nil)
		},
	}
	for name, setup := range cases {
		setup()
		h := newHarness(t, r, pub, "2.1.0")
		if res, err := h.u.Check(context.Background()); err == nil || res != Refused {
			t.Errorf("%s: %v %v", name, res, err)
		}
		if h.file("agent.exe") != "OLD BINARY" || h.file("agent.new.exe") != "" || h.relaunch != nil {
			t.Errorf("%s: the old binary must stay and no new file may remain", name)
		}
	}
}

func TestManifestShapeAndLimits(t *testing.T) {
	pub, priv := keys(t)
	r := newRelease(t)
	r.publish(priv, "2.1.1", []byte("BINARY 2.1.1"), nil)
	good := r.manifest.Load().([]byte)
	for name, body := range map[string][]byte{
		"extra key":   bytes.Replace(good, []byte(`{`), []byte(`{"x":1,`), 1),
		"not json":    []byte("<html>"),
		"huge":        append(bytes.Repeat([]byte(" "), 70<<10), good...),
		"two objects": append(append([]byte{}, good...), good...),
	} {
		r.manifest.Store(body)
		h := newHarness(t, r, pub, "2.1.0")
		if _, err := h.u.Check(context.Background()); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
	h := newHarness(t, r, pub, "2.1.0")
	h.u.ManifestURL = strings.Replace(h.u.ManifestURL, "https://", "http://", 1)
	if _, err := h.u.Check(context.Background()); err == nil {
		t.Error("an http manifest URL must be refused")
	}
	r.publish(priv, "2.1.1", append([]byte("BINARY 2.1.1"), bytes.Repeat([]byte(" "), MaxBinary)...), nil) // self-checks fine
	h = newHarness(t, r, pub, "2.1.0")
	if _, err := h.u.Check(context.Background()); err == nil || h.file("agent.new.exe") != "" {
		t.Errorf("a binary over %d bytes must be refused: %v", MaxBinary, err)
	}
}

// The second rename failing must put the old binary back (never an agent without agent.exe).
func TestSwapRollsBack(t *testing.T) {
	pub, priv := keys(t)
	r := newRelease(t)
	r.publish(priv, "2.1.1", []byte("BINARY 2.1.1"), nil)
	h := newHarness(t, r, pub, "2.1.0")
	n := 0
	h.u.rename = func(from, to string) error {
		n++
		if n == 2 {
			return errors.New("sharing violation")
		}
		return os.Rename(from, to)
	}
	if res, err := h.u.Check(context.Background()); err == nil || res != Refused {
		t.Fatalf("%v %v", res, err)
	}
	if h.file("agent.exe") != "OLD BINARY" || h.relaunch != nil {
		t.Fatalf("rollback: exe=%q", h.file("agent.exe"))
	}
}

// A previous agent.old.exe is replaced by the current binary on the next update.
func TestOldBinaryIsReplacedAndCleanedUp(t *testing.T) {
	pub, priv := keys(t)
	r := newRelease(t)
	r.publish(priv, "2.1.1", []byte("BINARY 2.1.1"), nil)
	h := newHarness(t, r, pub, "2.1.0")
	os.WriteFile(filepath.Join(h.dir, "agent.old.exe"), []byte("ANCIENT"), 0o755)
	if _, err := h.u.Check(context.Background()); err != nil {
		t.Fatal(err)
	}
	if h.file("agent.old.exe") != "OLD BINARY" {
		t.Fatalf("old = %q", h.file("agent.old.exe"))
	}
	healthy := make(chan struct{})
	close(healthy)
	CleanupOld(context.Background(), h.exe, healthy, quiet)
	if h.file("agent.old.exe") != "" {
		t.Fatal("agent.old.exe is deleted once the new agent is healthy")
	}
}

func TestNoKeyMeansNoUpdates(t *testing.T) {
	r := newRelease(t)
	_, priv := keys(t)
	r.publish(priv, "2.1.1", []byte("BINARY 2.1.1"), nil)
	h := newHarness(t, r, nil, "2.1.0")
	if res, err := h.u.Check(context.Background()); err == nil || res != Refused {
		t.Fatal("without a public key nothing may be installed")
	}
}

// C2:L667: at startup and 03:30 IST (Asia/Kolkata from embedded tzdata, never the host time zone).
func TestNextRunIs0330IST(t *testing.T) {
	ist := time.FixedZone("x", 5*3600+1800)
	for _, tc := range []struct{ now, want time.Time }{
		{time.Date(2026, 12, 14, 3, 29, 0, 0, ist), time.Date(2026, 12, 14, 3, 30, 0, 0, ist)},
		{time.Date(2026, 12, 14, 3, 30, 0, 0, ist), time.Date(2026, 12, 15, 3, 30, 0, 0, ist)},
		{time.Date(2026, 12, 31, 23, 0, 0, 0, ist), time.Date(2027, 1, 1, 3, 30, 0, 0, ist)},
		{time.Date(2026, 12, 13, 22, 0, 0, 0, time.UTC), time.Date(2026, 12, 15, 3, 30, 0, 0, ist)}, // 03:30 IST on the 14th has passed
	} {
		if got := NextRun(tc.now); !got.Equal(tc.want) {
			t.Errorf("NextRun(%s) = %s, want %s", tc.now, got, tc.want)
		}
	}
}

// BD-118 (Slice 4.8): releases are signed by tools/sign-agent-manifest.mjs (Node), so a manifest it produced must pass
// the agent's own parser and verifier, and any edit to a signed field must not. The fixture is regenerated and
// compared by tools/test/sign-agent-manifest.test.mjs, so the two sides cannot drift apart silently.
func TestNodeSignedManifestFixture(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "node-signed-manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fx struct {
		PublicKey string          `json:"public_key"`
		ExeText   string          `json:"exe_text"`
		Manifest  json.RawMessage `json:"manifest"`
	}
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatal(err)
	}
	key, err := base64.StdEncoding.DecodeString(fx.PublicKey)
	if err != nil || len(key) != ed25519.PublicKeySize {
		t.Fatalf("fixture public key: %v (%d bytes)", err, len(key))
	}
	m, err := parseManifest(fx.Manifest)
	if err != nil {
		t.Fatalf("the agent's strict parser refused the Node manifest: %v", err)
	}
	if err := verifyManifest(key, m); err != nil {
		t.Fatalf("the Node-signed manifest does not verify in Go: %v", err)
	}
	sum := sha256.Sum256([]byte(fx.ExeText))
	if hex.EncodeToString(sum[:]) != m.SHA256 {
		t.Fatal("the signed sha256 is not the fixture binary's")
	}

	for name, edit := range map[string]func(*Manifest){
		"version": func(x *Manifest) { x.Version = "1.2.4" },
		"url":     func(x *Manifest) { x.URL = strings.Replace(x.URL, "agent.exe", "evil.exe", 1) },
		"sha256":  func(x *Manifest) { x.SHA256 = strings.Repeat("0", 64) },
	} {
		bad := m
		edit(&bad)
		if verifyManifest(key, bad) == nil {
			t.Errorf("a manifest with an edited %s still verifies", name)
		}
	}
	other, _, _ := ed25519.GenerateKey(rand.Reader)
	if verifyManifest(other, m) == nil {
		t.Error("the manifest verifies with a different release key")
	}
	withExtra := append(bytes.TrimRight(fx.Manifest, "}\n\r\t "), []byte(`,"extra":1}`)...)
	if _, err := parseManifest(withExtra); err == nil {
		t.Error("an unknown manifest key is accepted")
	}
}
