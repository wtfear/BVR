// Command nagaraju-print-agent is the ST-13 Counter PC print agent (C2 §9.2 L636-668, BD-R38, BD-93).
package main

import (
	"flag"
	"fmt"
	"io"
	"os"

	"github.com/wtfear/BVR/apps/print-agent/internal/config"
)

// Version is stamped at release build time: -ldflags "-X main.Version=2.1.0".
var Version = "0.0.0-dev"

func main() { os.Exit(run(os.Args[1:], os.Stdout, os.Stderr)) }

func run(args []string, stdout, stderr io.Writer) int {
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
	if _, err := config.Load(*cfgPath); err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	if *checkConfig {
		fmt.Fprintln(stdout, "config OK")
		return 0
	}
	fmt.Fprintln(stderr, "the agent run loop arrives in Slice 3.7c")
	return 1
}
