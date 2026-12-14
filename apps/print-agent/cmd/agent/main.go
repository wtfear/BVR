// Command nagaraju-print-agent is the ST-13 Counter PC print agent (C2 §9.2 L636-668, BD-R38, BD-93).
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"

	"github.com/wtfear/BVR/apps/print-agent/internal/config"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer/dedup"
	"github.com/wtfear/BVR/apps/print-agent/internal/wss"
)

// Version is stamped at release build time: -ldflags "-X main.Version=2.1.0".
var Version = "0.0.0-dev"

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
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *showVersion {
		fmt.Fprintln(stdout, Version)
		return 0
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
	if cfg.DevPlaintextToken == "" {
		// The DPAPI token store is Slice 3.7d; until then only the loopback dev token can connect.
		fmt.Fprintln(stderr, "the DPAPI device token is not supported by this build yet; use dev_plaintext_token with a loopback ws:// wss_url")
		return 1
	}
	log := slog.New(slog.NewTextHandler(stderr, nil))
	return agent(ctx, cfg, filepath.Join(filepath.Dir(*cfgPath), "printed_job_ids.json"), log)
}

// agent runs the two printer pipelines and the hub connection until ctx ends or the token is rejected.
func agent(ctx context.Context, cfg *config.Config, ringPath string, log *slog.Logger) int {
	ring, err := dedup.Open(ringPath, dedup.Capacity)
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
	token := cfg.DevPlaintextToken
	err = wss.New(wss.Options{URL: cfg.WSSURL.String(), Token: func() (string, error) { return token, nil }, Version: Version,
		Pipelines: pipes, Outcomes: out, Log: log}).Run(ctx)
	cancel()
	for range pipes {
		<-done
	}
	if errors.Is(err, wss.ErrTokenRejected) {
		return 3
	}
	return 0
}
