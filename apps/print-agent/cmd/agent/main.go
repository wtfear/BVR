// Command nagaraju-print-agent is the ST-13 Counter PC print agent (C2 §9.2 L636-668, BD-R38, BD-93).
package main

import (
	"bufio"
	"context"
	"encoding/base64"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync/atomic"

	"github.com/wtfear/BVR/apps/print-agent/internal/config"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer/dedup"
	"github.com/wtfear/BVR/apps/print-agent/internal/secure"
	"github.com/wtfear/BVR/apps/print-agent/internal/wss"
)

// Version is stamped at release build time: -ldflags "-X main.Version=2.1.0".
var Version = "0.0.0-dev"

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
	uiPort := fs.Int("ui-port", 9191, "loopback admin page port on 127.0.0.1 (0 = any free port, -1 = off)")
	protectToken := fs.Bool("protect-token", false, "read the device token from stdin and print its DPAPI blob for config.json (run as the Counter user)")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *showVersion {
		fmt.Fprintln(stdout, Version)
		return 0
	}
	if *protectToken {
		return protect(stdout, stderr)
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
	token, blob, err := tokenSource(cfg, *cfgPath, log)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	return agent(ctx, cfg, *cfgPath, token, blob, *uiPort, log)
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
	tok := strings.TrimRight(line, "\r\n")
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
	client := wss.New(wss.Options{URL: cfg.WSSURL.String(), Token: token, Version: Version,
		Pipelines: pipes, Outcomes: out, Log: log})
	ui := startUI(ctx, &control{cfgPath: cfgPath, pipes: pipes, client: client, blob: blob, log: log}, uiPort, log)
	err = client.Run(ctx)
	cancel()
	<-ui
	for range pipes {
		<-done
	}
	if errors.Is(err, wss.ErrTokenRejected) {
		return 3
	}
	return 0
}
