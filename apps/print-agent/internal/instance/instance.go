// Package instance keeps one print agent per config file (BD-119, Slice 4.9). Task Scheduler starts the agent at
// logon and again every minute (RT-06), and a self-update starts the new binary outside the task (BD-95 e), so the
// guard is what stops a second copy: two agents with one device token would replace each other on the hub
// (close 4001) every 60 s.
package instance

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"path/filepath"
	"strings"
	"time"
)

// ErrAlreadyRunning: another agent holds the slot for this config.
var ErrAlreadyRunning = errors.New("another print agent is already running for this config")

// NameFor is the slot name for a config path: Global\ so a second Windows session is refused too, and a hash of the
// absolute, lower-cased path (Windows paths ignore case) so tests and a deliberately separate config do not collide.
func NameFor(cfgPath string) string {
	p, err := filepath.Abs(cfgPath)
	if err != nil {
		p = cfgPath
	}
	sum := sha256.Sum256([]byte(strings.ToLower(filepath.Clean(p))))
	return `Global\NagarajuPrintAgent-` + hex.EncodeToString(sum[:8])
}

// AcquireWait retries Acquire until it succeeds or limit passes (the agent being replaced is still exiting).
func AcquireWait(name string, limit time.Duration) (func(), error) {
	deadline := time.Now().Add(limit)
	for {
		release, err := Acquire(name)
		if !errors.Is(err, ErrAlreadyRunning) || !time.Now().Before(deadline) {
			return release, err
		}
		time.Sleep(200 * time.Millisecond)
	}
}
