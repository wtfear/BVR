package main

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestVersionAndCheckConfig(t *testing.T) {
	var out, errOut bytes.Buffer
	if code := run([]string{"--version"}, &out, &errOut); code != 0 || strings.TrimSpace(out.String()) != Version {
		t.Fatalf("--version: code %d, out %q", code, out.String())
	}

	good := filepath.Join(t.TempDir(), "config.json")
	body := `{"wss_url":"ws://127.0.0.1:3000/api/wss/print-agent","counter_bill_ip":"127.0.0.1","counter_bill_port":9100,` +
		`"kitchen_kot_ip":"127.0.0.1","kitchen_kot_port":9101,"device_api_token_dpapi_b64":"","dev_plaintext_token":"dev_token_value_here",` +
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
	cfg := writeConfig(t, "ws"+strings.TrimPrefix(srv.URL, "http")+"/api/wss/print-agent", "dev_token_value_here", "")
	var out, errOut bytes.Buffer
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if code := runCtx(ctx, []string{"--config", cfg}, &out, &errOut); code != 3 {
		t.Fatalf("exit %d, log %s", code, errOut.String())
	}
	if auth != "Bearer dev_token_value_here" {
		t.Fatalf("authorization %q", auth)
	}
	if strings.Contains(errOut.String(), "dev_token_value_here") {
		t.Fatal("the token must never be logged")
	}
}

func TestRunStopsCleanlyOnCancel(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusServiceUnavailable) }))
	defer srv.Close()
	cfg := writeConfig(t, "ws"+strings.TrimPrefix(srv.URL, "http")+"/api/wss/print-agent", "dev_token_value_here", "")
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(300*time.Millisecond, cancel)
	var out, errOut bytes.Buffer
	if code := runCtx(ctx, []string{"--config", cfg}, &out, &errOut); code != 0 {
		t.Fatalf("exit %d", code)
	}
}

func TestDPAPIOnlyConfigRefusesToStartUntil37d(t *testing.T) {
	cfg := writeConfig(t, "wss://bvr.example.test/api/wss/print-agent", "", "ZHBhcGkgYmxvYg==")
	var out, errOut bytes.Buffer
	if code := run([]string{"--config", cfg}, &out, &errOut); code != 1 || !strings.Contains(errOut.String(), "DPAPI") {
		t.Fatalf("exit %d, err %q", code, errOut.String())
	}
}
