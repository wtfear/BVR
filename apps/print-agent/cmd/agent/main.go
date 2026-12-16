// Command nagaraju-print-agent is the ST-13 Counter PC print agent (C2 §9.2 L636-668, BD-R38, BD-93).
package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"

	"github.com/wtfear/BVR/apps/print-agent/internal/config"
	"github.com/wtfear/BVR/apps/print-agent/internal/instance"
	"github.com/wtfear/BVR/apps/print-agent/internal/loopback"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer/dedup"
	"github.com/wtfear/BVR/apps/print-agent/internal/secure"
	"github.com/wtfear/BVR/apps/print-agent/internal/updater"
	"github.com/wtfear/BVR/apps/print-agent/internal/win32"
	"github.com/wtfear/BVR/apps/print-agent/internal/wss"
)

// Version is stamped at release build time: -ldflags "-X main.Version=2.1.0".
var Version = "0.0.0-dev"

// UpdateKey is the release Ed25519 public key (base64), stamped at release build time:
// -ldflags "-X main.UpdateKey=...". Empty in dev builds, which then use config agent_ed25519_public_key.
var UpdateKey = ""

// stdin feeds --protect-token (tests replace it).
var stdin io.Reader = os.Stdin

// Exit codes: 0 stopped cleanly or --version/--check-config OK; 1 bad config or start-up failure; 2 bad flags;
// 3 the server rejected the device token (re-pair the agent).
func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	os.Exit(runCtx(ctx, os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, stdout, stderr io.Writer) int {
	return runCtx(context.Background(), args, stdout, stderr)
}

func runCtx(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("nagaraju-print-agent", flag.ContinueOnError)
	fs.SetOutput(stderr)
	cfgPath := fs.String("config", config.DefaultPath(), "path to config.json")
	showVersion := fs.Bool("version", false, "print the version and exit")
	checkConfig := fs.Bool("check-config", false, "validate config.json and exit")
	selfCheck := fs.Bool("self-check", false, "check the binary's embedded assets, print the version and exit (used by the updater)")
	waitPID := fs.Int("wait-parent-pid", 0, "wait for this process (the agent being replaced) to exit before starting")
	uiPort := fs.Int("ui-port", 9191, "loopback admin page port on 127.0.0.1 (0 = any free port, -1 = off)")
	protectToken := fs.Bool("protect-token", false, "read the device token from stdin and print its DPAPI blob for config.json (run as the Counter user)")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *showVersion {
		fmt.Fprintln(stdout, Version)
		return 0
	}
	if *selfCheck {
		if err := loopback.SelfCheck(); err != nil {
			fmt.Fprintln(stderr, err)
			return 1
		}
		fmt.Fprintln(stdout, Version)
		return 0
	}
	if *protectToken {
		return protect(stdout, stderr)
	}
	if *waitPID > 0 {
		waitForExit(*waitPID, 30*time.Second)
	}
	cfg, err := config.Load(*cfgPath)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	if *checkConfig {
		fmt.Fprintln(stdout, "config OK")
		return 0
	}
	log := slog.New(slog.NewTextHandler(stderr, nil))
	// BD-119: one agent per config. Started by an update, wait for the old agent to leave; otherwise a second copy
	// (Task Scheduler's every-minute start) leaves at once with exit 0.
	acquire := instance.Acquire
	if *waitPID > 0 {
		acquire = func(name string) (func(), error) { return instance.AcquireWait(name, 60*time.Second) }
	}
	release, err := acquire(instance.NameFor(*cfgPath))
	if errors.Is(err, instance.ErrAlreadyRunning) {
		log.Info("another print agent is already running for this config; exiting")
		return 0
	}
	if err != nil {
		log.Error("single-instance check failed", "err", err)
		return 1
	}
	defer release()
	token, blob, err := tokenSource(cfg, *cfgPath, log)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	return agent(ctx, cfg, *cfgPath, token, blob, *uiPort, log)
}

// waitForExit returns when process pid has ended, or after limit (the old agent must free :9191 first).
func waitForExit(pid int, limit time.Duration) {
	p, err := os.FindProcess(pid)
	if err != nil {
		return // already gone
	}
	done := make(chan struct{})
	go func() { p.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(limit):
	}
}

// releaseKey picks the update key: the build-stamped key, else the config key. Two different keys switch updates
// off rather than trusting either (BD-95).
func releaseKey(stamped string, fromConfig []byte) (ed25519.PublicKey, error) {
	var k []byte
	if stamped != "" {
		b, err := base64.StdEncoding.DecodeString(stamped)
		if err != nil || len(b) != ed25519.PublicKeySize {
			return nil, errors.New("the build's release key is malformed; updates off")
		}
		k = b
	}
	if fromConfig != nil {
		if k != nil && !bytes.Equal(k, fromConfig) {
			return nil, errors.New("config agent_ed25519_public_key differs from the build's release key; updates off")
		}
		if k == nil {
			k = fromConfig
		}
	}
	return k, nil
}

// tokenSource returns the token reader for every dial. The DPAPI token is decrypted at each dial and never kept;
// with it, config.json must not be readable by other local users (RT-10). The dev token (loopback only) wins.
// The returned holder has the current DPAPI blob (nil with the dev token); a rotation swaps it.
func tokenSource(cfg *config.Config, cfgPath string, log *slog.Logger) (func() (string, error), *atomic.Pointer[[]byte], error) {
	if cfg.DevPlaintextToken != "" {
		if err := secure.CheckNotWorldReadable(cfgPath); err != nil {
			log.Warn("config.json is readable by other users; fine for dev, not for the Counter PC", "error", err.Error())
		}
		dev := cfg.DevPlaintextToken
		return func() (string, error) { return dev, nil }, nil, nil
	}
	if err := secure.CheckNotWorldReadable(cfgPath); err != nil {
		return nil, nil, fmt.Errorf("refusing to start: %w", err)
	}
	holder := &atomic.Pointer[[]byte]{}
	holder.Store(&cfg.TokenDPAPI)
	read := func() (string, error) {
		b, err := secure.Unprotect(*holder.Load())
		if err != nil {
			return "", err
		}
		s := string(b)
		clear(b)
		if !config.ValidToken(s) {
			return "", errors.New("the decrypted device token is malformed")
		}
		return s, nil
	}
	if _, err := read(); err != nil {
		return nil, nil, fmt.Errorf("device token: %w (DPAPI blobs open only for the Windows user who made them: run --protect-token as the Counter user)", err)
	}
	return read, holder, nil
}

// protect reads one token line from stdin and prints the base64 DPAPI blob for device_api_token_dpapi_b64.
func protect(stdout, stderr io.Writer) int {
	line, err := bufio.NewReader(stdin).ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		fmt.Fprintln(stderr, "could not read the token from stdin")
		return 1
	}
	// One leading UTF-8 byte-order mark is dropped: Windows PowerShell adds it when piping to a program on a console
	// whose input encoding is UTF-8 with BOM (BD-119). It is never part of a token.
	tok := strings.TrimRight(strings.TrimPrefix(line, "\xef\xbb\xbf"), "\r\n")
	if !config.ValidToken(tok) {
		fmt.Fprintln(stderr, "the token must be 32-256 characters of A-Z a-z 0-9 . _ ~ -")
		return 1
	}
	blob, err := secure.Protect([]byte(tok))
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	fmt.Fprintln(stdout, base64.StdEncoding.EncodeToString(blob))
	return 0
}

// agent runs the two printer pipelines, the hub connection and the loopback page until ctx ends or the token is
// rejected.
func agent(ctx context.Context, cfg *config.Config, cfgPath string, token func() (string, error), blob *atomic.Pointer[[]byte], uiPort int, log *slog.Logger) int {
	ring, err := dedup.Open(filepath.Join(filepath.Dir(cfgPath), "printed_job_ids.json"), dedup.Capacity)
	if err != nil {
		log.Error("printed-job ring", "error", err.Error())
		return 1
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	out := make(chan printer.Outcome, 256)
	report := wss.Reporter(out, log)
	pipes := map[string]*printer.Pipeline{
		"COUNTER_BILL": printer.New("COUNTER_BILL", cfg.CounterBill.Addr(), ring, report, printer.WithLogger(log)),
		"KITCHEN_KOT":  printer.New("KITCHEN_KOT", cfg.KitchenKot.Addr(), ring, report, printer.WithLogger(log)),
	}
	done := make(chan struct{}, len(pipes))
	for _, p := range pipes {
		go func() { p.Run(ctx); done <- struct{}{} }()
	}
	var connected func() bool
	pill, perr := win32.NewPill()
	if perr != nil {
		log.Warn("alert pill unavailable; sounds only", "error", perr.Error())
	} else {
		defer pill.Close()
	}
	al := newAlerts(win32UI{pill: pill}, func() bool { return connected() }, log)
	client := wss.New(wss.Options{URL: cfg.WSSURL.String(), Token: token, Version: Version,
		Pipelines: pipes, Outcomes: out, Log: log, Audio: al.Audio, OnOverlay: al.OnOverlay})
	connected = client.Connected
	go al.run(ctx)
	ui := startUI(ctx, &control{cfgPath: cfgPath, pipes: pipes, client: client, blob: blob, log: log}, uiPort, log)
	exe, _ := os.Executable()
	go updater.CleanupOld(ctx, exe, healthy(ctx, client, 15*time.Second), log)
	restarting := atomic.Bool{}
	if key, kerr := releaseKey(UpdateKey, cfg.UpdatePublicKey); kerr != nil {
		log.Error("updater", "error", kerr.Error())
	} else if key != nil && cfg.UpdateManifestURL != nil {
		u := &updater.Updater{ManifestURL: cfg.UpdateManifestURL.String(), Key: key, Current: Version, ExePath: exe,
			HTTP: &http.Client{}, Log: log, SelfCheck: updater.ExecSelfCheck, Relaunch: updater.ExecDetached, PID: os.Getpid()}
		go u.Run(ctx, func() { restarting.Store(true); cancel() })
	}
	err = client.Run(ctx)
	cancel()
	<-ui
	for range pipes {
		<-done
	}
	if errors.Is(err, wss.ErrTokenRejected) && !restarting.Load() {
		return 3
	}
	return 0
}

// healthy closes once the hub link has stayed up for d (C2:L667: agent.old.exe goes after a healthy 15 s boot).
func healthy(ctx context.Context, c *wss.Client, d time.Duration) <-chan struct{} {
	ch := make(chan struct{})
	go func() {
		tick := time.NewTicker(time.Second)
		defer tick.Stop()
		var since time.Time
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-tick.C:
				if !c.Connected() {
					since = time.Time{}
					continue
				}
				if since.IsZero() {
					since = now
				}
				if now.Sub(since) >= d {
					close(ch)
					return
				}
			}
		}
	}()
	return ch
}
