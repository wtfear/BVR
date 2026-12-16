package instance

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// BD-119 (Slice 4.9): one agent per config. Task Scheduler starts the agent every minute (RT-06), so a second copy
// must leave at once; two agents with one device token would replace each other on the hub every 60 s.
func TestASecondHolderIsRefusedUntilTheFirstReleases(t *testing.T) {
	name := NameFor(filepath.Join(t.TempDir(), "config.json"))
	release, err := Acquire(name)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Acquire(name); !errors.Is(err, ErrAlreadyRunning) {
		t.Fatalf("second Acquire: %v, want ErrAlreadyRunning", err)
	}
	release()
	again, err := Acquire(name)
	if err != nil {
		t.Fatalf("Acquire after release: %v", err)
	}
	again()
}

// After a self-update the new agent may start before the old one has gone (BD-95 e): it waits for the slot instead
// of leaving, or the PC would end up with no agent at all.
func TestAcquireWaitTakesTheSlotOnceTheOldAgentLeaves(t *testing.T) {
	name := NameFor(filepath.Join(t.TempDir(), "config.json"))
	release, err := Acquire(name)
	if err != nil {
		t.Fatal(err)
	}
	go func() { time.Sleep(300 * time.Millisecond); release() }()
	start := time.Now()
	got, err := AcquireWait(name, 5*time.Second)
	if err != nil {
		t.Fatalf("AcquireWait: %v", err)
	}
	if d := time.Since(start); d < 250*time.Millisecond || d > 4*time.Second {
		t.Fatalf("took the slot after %v", d)
	}
	got()
}

func TestAcquireWaitGivesUpWhenTheSlotStaysTaken(t *testing.T) {
	name := NameFor(filepath.Join(t.TempDir(), "config.json"))
	release, err := Acquire(name)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	if _, err := AcquireWait(name, 600*time.Millisecond); !errors.Is(err, ErrAlreadyRunning) {
		t.Fatalf("AcquireWait on a held slot: %v", err)
	}
}

func TestNameIsPerConfigFileAndIgnoresCase(t *testing.T) {
	a := NameFor(`C:\ProgramData\NagarajuPrintAgent\config.json`)
	if a != NameFor(`c:\programdata\nagarajuprintagent\CONFIG.JSON`) {
		t.Fatal("the same file under another case must map to the same slot (Windows paths ignore case)")
	}
	if a == NameFor(`C:\other\config.json`) {
		t.Fatal("different config files must not share a slot")
	}
	if !strings.HasPrefix(a, `Global\NagarajuPrintAgent-`) || strings.ContainsAny(strings.TrimPrefix(a, `Global\`), `\/:`) {
		t.Fatalf("name %q", a)
	}
}
