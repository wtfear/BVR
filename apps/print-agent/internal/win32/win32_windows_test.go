//go:build windows

package win32

import (
	"testing"
	"time"

	"github.com/wtfear/BVR/apps/print-agent/internal/overlay"
)

func eventually(t *testing.T, cond func() bool) bool {
	t.Helper()
	for end := time.Now().Add(2 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		if cond() {
			return true
		}
	}
	return false
}

// C2:L667: borderless top-right pill with WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW, hidden until needed.
// The look on the Counter PC is the manual drill (plan D4); this proves the window mechanics.
func TestPillWindow(t *testing.T) {
	p, err := NewPill()
	if err != nil {
		t.Skip("no desktop for a window here:", err)
	}
	defer p.Close()
	if got := p.ExtendedStyle(); got&ExStyle != ExStyle {
		t.Fatalf("extended style %#x lacks %#x", got, ExStyle)
	}
	if p.Visible() {
		t.Fatal("hidden until there is something to show")
	}
	p.Show(overlay.View{Kind: overlay.Red, Text: "1 KOT not printed"})
	if !eventually(t, p.Visible) {
		t.Fatal("a RED view must show the pill")
	}
	p.Show(overlay.View{Kind: overlay.Hidden})
	if !eventually(t, func() bool { return !p.Visible() }) {
		t.Fatal("Hidden must hide it")
	}
	if _, err := NewPill(); err == nil {
		t.Fatal("one pill per process")
	}
}

func TestPlayDoesNotBlock(t *testing.T) {
	start := time.Now()
	err := Play(overlay.Alarm) // ~2 s of sound, asynchronous
	if time.Since(start) > 500*time.Millisecond {
		t.Fatal("Play must return at once")
	}
	if err != nil {
		t.Skip("no sound device here:", err)
	}
	Play(overlay.None)
}

func TestReadAudio(t *testing.T) {
	muted, vol, err := ReadAudio()
	if err != nil {
		t.Skip("no playback device here:", err)
	}
	if vol < 0 || vol > 100 {
		t.Fatalf("volume %d", vol)
	}
	t.Logf("default device: muted=%v volume=%d%%", muted, vol)
}
