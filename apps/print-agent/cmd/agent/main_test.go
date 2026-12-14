package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/wtfear/BVR/apps/print-agent/internal/updater"
)

func TestVersionAndCheckConfig(t *testing.T) {
	var out, errOut bytes.Buffer
	if code := run([]string{"--version"}, &out, &errOut); code != 0 || strings.TrimSpace(out.String()) != Version {
		t.Fatalf("--version: code %d, out %q", code, out.String())
	}

	good := filepath.Join(t.TempDir(), "config.json")
	body := `{"wss_url":"ws://127.0.0.1:3000/api/wss/print-agent","counter_bill_ip":"127.0.0.1","counter_bill_port":9100,` +
		`"kitchen_kot_ip":"127.0.0.1","kitchen_kot_port":9101,"device_api_token_dpapi_b64":"","dev_plaintext_token":"dev_token_value_here_32_chars_min",` +
		`"update_manifest_url":"","agent_ed25519_public_key":""}`
	if err := os.WriteFile(good, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	out.Reset()
	if code := run([]string{"--config", good, "--check-config"}, &out, &errOut); code != 0 || !strings.Contains(out.String(), "config OK") {
		t.Fatalf("--check-config on a good file: code %d, err %q", code, errOut.String())
	}

	errOut.Reset()
	bad := filepath.Join(t.TempDir(), "config.json")
	if err := os.WriteFile(bad, []byte(strings.Replace(body, "127.0.0.1\",\"counter_bill_port", "8.8.8.8\",\"counter_bill_port", 1)), 0o600); err != nil {
		t.Fatal(err)
	}
	if code := run([]string{"--config", bad, "--check-config"}, &out, &errOut); code != 1 || !strings.Contains(errOut.String(), "counter_bill_ip") {
		t.Fatalf("--check-config on a public printer IP: code %d, err %q", code, errOut.String())
	}
}

func writeConfig(t *testing.T, wssURL, devToken, dpapi string) string {
	p := filepath.Join(t.TempDir(), "config.json")
	body := `{"wss_url":"` + wssURL + `","counter_bill_ip":"127.0.0.1","counter_bill_port":9100,` +
		`"kitchen_kot_ip":"127.0.0.1","kitchen_kot_port":9101,"device_api_token_dpapi_b64":"` + dpapi + `","dev_plaintext_token":"` + devToken + `",` +
		`"update_manifest_url":"","agent_ed25519_public_key":""}`
	if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

// The run loop connects with the dev token; a rejected token ends the agent with exit 3, not a retry storm.
func TestRunStopsWithExit3WhenTheTokenIsRejected(t *testing.T) {
	var auth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth = r.Header.Get("Authorization")
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer srv.Close()
	cfg := writeConfig(t, "ws"+strings.TrimPrefix(srv.URL, "http")+"/api/wss/print-agent", "dev_token_value_here_32_chars_min", "")
	var out, errOut bytes.Buffer
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if code := runCtx(ctx, []string{"--config", cfg}, &out, &errOut); code != 3 {
		t.Fatalf("exit %d, log %s", code, errOut.String())
	}
	if auth != "Bearer dev_token_value_here_32_chars_min" {
		t.Fatalf("authorization %q", auth)
	}
	if strings.Contains(errOut.String(), "dev_token_value_here_32_chars_min") {
		t.Fatal("the token must never be logged")
	}
}

func TestRunStopsCleanlyOnCancel(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusServiceUnavailable) }))
	defer srv.Close()
	cfg := writeConfig(t, "ws"+strings.TrimPrefix(srv.URL, "http")+"/api/wss/print-agent", "dev_token_value_here_32_chars_min", "")
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(300*time.Millisecond, cancel)
	var out, errOut bytes.Buffer
	if code := runCtx(ctx, []string{"--config", cfg}, &out, &errOut); code != 0 {
		t.Fatalf("exit %d", code)
	}
}

// BD-95: the updater runs "agent.new.exe --self-check" and installs only if it prints the manifest version.
func TestSelfCheckPrintsTheVersion(t *testing.T) {
	var out, errOut bytes.Buffer
	if code := run([]string{"--self-check"}, &out, &errOut); code != 0 || strings.TrimSpace(out.String()) != Version {
		t.Fatalf("exit %d out %q err %q", code, out.String(), errOut.String())
	}
}

// C2:L667: the new binary waits for the old one to exit (it holds :9191) before starting.
func TestWaitParentPID(t *testing.T) {
	child := exec.Command(os.Args[0], "-test.run=^TestHelperSleep$") // this test binary, sleeping about 1 s
	child.Env = append(os.Environ(), "BVR_HELPER_SLEEP=1")
	if err := child.Start(); err != nil {
		t.Fatal(err)
	}
	go child.Wait()
	cfg := writeConfig(t, "ws://127.0.0.1:3000/api/wss/print-agent", "dev_token_value_here_32_chars_min", "")
	start := time.Now()
	var out, errOut bytes.Buffer
	if code := run([]string{"--wait-parent-pid", strconv.Itoa(child.Process.Pid), "--config", cfg, "--check-config"}, &out, &errOut); code != 0 {
		t.Fatalf("exit %d: %s", code, errOut.String())
	}
	if el := time.Since(start); el < 500*time.Millisecond {
		t.Fatalf("did not wait for the parent: %s", el)
	}
	start = time.Now()
	run([]string{"--wait-parent-pid", "999999", "--config", cfg, "--check-config"}, &out, &errOut)
	if time.Since(start) > 2*time.Second {
		t.Fatal("a pid that does not exist must not delay the start")
	}
}

// TestHelperSleep is the parent process TestWaitParentPID waits for.
func TestHelperSleep(t *testing.T) {
	if os.Getenv("BVR_HELPER_SLEEP") == "1" {
		time.Sleep(time.Second)
	}
}

func TestReleaseKey(t *testing.T) {
	a, _, _ := ed25519.GenerateKey(rand.Reader)
	b, _, _ := ed25519.GenerateKey(rand.Reader)
	stamped := base64.StdEncoding.EncodeToString(a)
	if k, err := releaseKey(stamped, nil); err != nil || !bytes.Equal(k, a) {
		t.Fatal("stamped key")
	}
	if k, err := releaseKey("", b); err != nil || !bytes.Equal(k, b) {
		t.Fatal("config key in a dev build")
	}
	if k, err := releaseKey(stamped, a); err != nil || !bytes.Equal(k, a) {
		t.Fatal("same key twice")
	}
	if _, err := releaseKey(stamped, b); err == nil {
		t.Fatal("two different keys must switch updates off")
	}
	if _, err := releaseKey("bm90IGEga2V5", nil); err == nil {
		t.Fatal("malformed stamped key")
	}
	if k, err := releaseKey("", nil); err != nil || k != nil {
		t.Fatal("no key: updates off without an error")
	}
}

// BD-95: the real self-check path: a built binary stamped 2.1.1 reports 2.1.1 to the updater.
func TestBuiltBinarySelfCheck(t *testing.T) {
	if testing.Short() {
		t.Skip("builds the agent")
	}
	exe := filepath.Join(t.TempDir(), "agent.new.exe")
	build := exec.Command("go", "build", "-o", exe, "-ldflags", "-X main.Version=2.1.1", ".")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build: %v %s", err, out)
	}
	got, err := updater.ExecSelfCheck(context.Background(), exe)
	if err != nil || strings.TrimSpace(got) != "2.1.1" {
		t.Fatalf("self-check %q %v", got, err)
	}
}
