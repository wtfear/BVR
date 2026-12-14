//go:build windows

package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/wtfear/BVR/apps/print-agent/internal/secure"
)

const prodToken = "bvr_dev_Q2xhdWRlUHJpbnRBZ2VudFRva2VuMDAx"

func lock(t *testing.T, path string, extra ...string) {
	t.Helper()
	args := append([]string{path, "/inheritance:r", "/grant:r", "*S-1-5-18:F", "*S-1-5-32-544:F", os.Getenv("USERNAME") + ":M"}, extra...)
	if out, err := exec.Command("icacls", args...).CombinedOutput(); err != nil {
		t.Fatalf("icacls: %v %s", err, out)
	}
}

func protected(t *testing.T) string {
	b, err := secure.Protect([]byte(prodToken))
	if err != nil {
		t.Fatal(err)
	}
	return base64.StdEncoding.EncodeToString(b)
}

// Commissioning: --protect-token turns the token on stdin into the DPAPI blob for config.json, without echoing it.
func TestProtectToken(t *testing.T) {
	stdin = strings.NewReader(prodToken + "\r\n")
	defer func() { stdin = os.Stdin }()
	var out, errOut bytes.Buffer
	if code := run([]string{"--protect-token"}, &out, &errOut); code != 0 {
		t.Fatalf("exit %d: %s", code, errOut.String())
	}
	if strings.Contains(out.String()+errOut.String(), prodToken) {
		t.Fatal("the token must never be printed")
	}
	blob, err := base64.StdEncoding.DecodeString(strings.TrimSpace(out.String()))
	if err != nil {
		t.Fatal(err)
	}
	if got, err := secure.Unprotect(blob); err != nil || string(got) != prodToken {
		t.Fatalf("blob does not open to the token: %v", err)
	}
	stdin = strings.NewReader("short\n")
	if code := run([]string{"--protect-token"}, &out, &errOut); code != 1 {
		t.Fatal("a token the hub can never accept is refused")
	}
}

// RT-10: the DPAPI token is decrypted for the dial and sent; a locked config.json is required.
func TestDPAPITokenReachesTheHub(t *testing.T) {
	var auth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth = r.Header.Get("Authorization")
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer srv.Close()
	cfg := writeConfig(t, "ws"+strings.TrimPrefix(srv.URL, "http")+"/api/wss/print-agent", "", protected(t))
	lock(t, cfg)
	var out, errOut bytes.Buffer
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if code := runCtx(ctx, []string{"--config", cfg}, &out, &errOut); code != 3 {
		t.Fatalf("exit %d: %s", code, errOut.String())
	}
	if auth != "Bearer "+prodToken {
		t.Fatal("the hub did not receive the decrypted token")
	}
	if strings.Contains(errOut.String(), prodToken) {
		t.Fatal("the token must never be logged")
	}
}

func TestWorldReadableConfigRefusesToStart(t *testing.T) {
	cfg := writeConfig(t, "wss://bvr.example.test/api/wss/print-agent", "", protected(t))
	lock(t, cfg, "*S-1-1-0:R") // Everyone may read
	var out, errOut bytes.Buffer
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second) // a missing check must fail, not hang
	defer cancel()
	if code := runCtx(ctx, []string{"--config", cfg}, &out, &errOut); code != 1 || !strings.Contains(errOut.String(), "RT-10") {
		t.Fatalf("exit %d: %s", code, errOut.String())
	}
}

func TestUndecryptableTokenRefusesToStart(t *testing.T) {
	cfg := writeConfig(t, "wss://bvr.example.test/api/wss/print-agent", "", base64.StdEncoding.EncodeToString([]byte("a blob from another machine")))
	lock(t, cfg)
	var out, errOut bytes.Buffer
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if code := runCtx(ctx, []string{"--config", cfg}, &out, &errOut); code != 1 || !strings.Contains(errOut.String(), "--protect-token") {
		t.Fatalf("exit %d: %s", code, errOut.String())
	}
}

// A blob that opens to something the hub can never accept (or to header-breaking bytes) is refused at start.
func TestMalformedDecryptedTokenRefusesToStart(t *testing.T) {
	b, err := secure.Protect([]byte("short token\r\nX-Evil: 1"))
	if err != nil {
		t.Fatal(err)
	}
	cfg := writeConfig(t, "wss://bvr.example.test/api/wss/print-agent", "", base64.StdEncoding.EncodeToString(b))
	lock(t, cfg)
	var out, errOut bytes.Buffer
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if code := runCtx(ctx, []string{"--config", cfg}, &out, &errOut); code != 1 || !strings.Contains(errOut.String(), "malformed") {
		t.Fatalf("exit %d: %s", code, errOut.String())
	}
}
