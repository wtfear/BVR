//go:build windows

package main

import (
	"context"
	"encoding/base64"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/wtfear/BVR/apps/print-agent/internal/config"
	"github.com/wtfear/BVR/apps/print-agent/internal/loopback"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer"
	"github.com/wtfear/BVR/apps/print-agent/internal/secure"
	"github.com/wtfear/BVR/apps/print-agent/internal/wss"
)

// OPS:L146: a rotated token is tried live, then DPAPI-encrypted into config.json; a refused one changes nothing.
func TestControlRotateSavesOnlyAnAcceptedToken(t *testing.T) {
	const newTok, badTok = "rotated-token-ffffffffffffffffffffffffffff", "refused-token-gggggggggggggggggggggggggggg"
	var lastAuth atomic.Value
	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		a := r.Header.Get("Authorization")
		lastAuth.Store(a)
		if a == "Bearer "+badTok {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		for {
			if _, _, err := c.Read(context.Background()); err != nil {
				return
			}
		}
	}))
	defer hub.Close()

	cfgPath := writeConfig(t, "ws"+strings.TrimPrefix(hub.URL, "http")+"/api/wss/print-agent", "", protected(t))
	lock(t, cfgPath)
	cfg, err := config.Load(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	token, blob, err := tokenSource(cfg, cfgPath, quiet)
	if err != nil {
		t.Fatal(err)
	}
	client := wss.New(wss.Options{URL: cfg.WSSURL.String(), Token: token, Version: "t", Pipelines: map[string]*printer.Pipeline{},
		Outcomes: make(chan printer.Outcome), Log: quiet})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go client.Run(ctx)
	deadline := time.Now().Add(3 * time.Second)
	for !client.Connected() && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	c := &control{cfgPath: cfgPath, pipes: map[string]*printer.Pipeline{}, client: client, blob: blob, log: quiet}

	before, _ := config.Load(cfgPath)
	if err := c.RotateToken(ctx, badTok); !errors.Is(err, loopback.ErrRejected) {
		t.Fatalf("refused token: %v", err)
	}
	after, _ := config.Load(cfgPath)
	if string(before.TokenDPAPI) != string(after.TokenDPAPI) {
		t.Fatal("a refused token must not be saved")
	}

	if err := c.RotateToken(ctx, newTok); err != nil {
		t.Fatalf("rotate: %v", err)
	}
	if lastAuth.Load() != "Bearer "+newTok {
		t.Fatal("rotation must connect with the new token")
	}
	saved, err := config.Load(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	plain, err := secure.Unprotect(saved.TokenDPAPI)
	if err != nil || string(plain) != newTok {
		t.Fatalf("config.json must hold the new token, DPAPI-encrypted: %v", err)
	}
	if strings.Contains(base64.StdEncoding.EncodeToString(saved.TokenDPAPI), base64.StdEncoding.EncodeToString([]byte(newTok))) {
		t.Fatal("never in clear")
	}
	if got, _ := token(); got != newTok {
		t.Fatal("later dials read the new blob")
	}
}
