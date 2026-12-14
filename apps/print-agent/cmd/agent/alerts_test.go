package main

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/wtfear/BVR/apps/print-agent/internal/overlay"
	"github.com/wtfear/BVR/apps/print-agent/internal/wss"
)

type fakeUI struct {
	mu     sync.Mutex
	views  []overlay.View
	sounds []overlay.Sound
	muted  bool
	vol    int
	audErr error
}

func (f *fakeUI) Show(v overlay.View) { f.mu.Lock(); f.views = append(f.views, v); f.mu.Unlock() }
func (f *fakeUI) Play(s overlay.Sound) error {
	f.mu.Lock()
	f.sounds = append(f.sounds, s)
	f.mu.Unlock()
	return nil
}
func (f *fakeUI) ReadAudio() (bool, int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.muted, f.vol, f.audErr
}
func (f *fakeUI) last() (overlay.View, []overlay.Sound) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var v overlay.View
	if len(f.views) > 0 {
		v = f.views[len(f.views)-1]
	}
	return v, append([]overlay.Sound(nil), f.sounds...)
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	for end := time.Now().Add(3 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		if cond() {
			return
		}
	}
	t.Fatal("timed out waiting for " + what)
}

// C2:L667 + C2:L488: OVERLAY_SYNC shows the pill and plays the sound; the speaker state reaches HEARTBEAT and the pill.
func TestAlertsLoop(t *testing.T) {
	ui := &fakeUI{muted: true, vol: 90}
	var up atomic.Bool
	up.Store(true)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a := newAlerts(ui, up.Load, quiet)
	a.every, a.audioEvery = 10*time.Millisecond, 10*time.Millisecond
	go a.run(ctx)

	waitFor(t, "audio poll", func() bool { m, v := a.Audio(); return m && v == 90 })
	a.OnOverlay(wss.Overlay{KotPrintAlertCount: 1, Severity: "RED", Chime: true})
	waitFor(t, "red pill", func() bool { v, s := ui.last(); return v.Kind == overlay.Red && len(s) > 0 && s[0] == overlay.Alarm })
	if v, _ := ui.last(); v.Text != "1 KOT not printed · SOUND MUTED" {
		t.Fatalf("%q", v.Text)
	}
	a.OnOverlay(wss.Overlay{})
	waitFor(t, "hidden", func() bool { v, _ := ui.last(); return v.Kind == overlay.Hidden })
}

// A broken audio device must not stop alerts; HEARTBEAT then reports unmuted 100 as the hub's default.
func TestAlertsAudioErrorKeepsDefaults(t *testing.T) {
	ui := &fakeUI{audErr: errors.New("no device")}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a := newAlerts(ui, func() bool { return true }, quiet)
	a.every, a.audioEvery = 10*time.Millisecond, 10*time.Millisecond
	go a.run(ctx)
	time.Sleep(50 * time.Millisecond)
	if m, v := a.Audio(); m || v != 100 {
		t.Fatalf("%v %d", m, v)
	}
	a.OnOverlay(wss.Overlay{PendingCounterCount: 2, Severity: "AMBER", Chime: true})
	waitFor(t, "amber", func() bool { v, s := ui.last(); return v.Kind == overlay.Amber && len(s) == 1 && s[0] == overlay.Chime })
}

// E22b repeat and the offline pill come from the ticker.
func TestAlertsTicker(t *testing.T) {
	ui := &fakeUI{vol: 100}
	var up atomic.Bool
	up.Store(true)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a := newAlerts(ui, up.Load, quiet)
	a.every, a.audioEvery = 10*time.Millisecond, time.Hour
	clock := time.Now()
	var mu sync.Mutex
	a.now = func() time.Time { mu.Lock(); defer mu.Unlock(); return clock }
	advance := func(d time.Duration) { mu.Lock(); clock = clock.Add(d); mu.Unlock() }
	go a.run(ctx)
	a.OnOverlay(wss.Overlay{KotPrintAlertCount: 1, Severity: "RED", Chime: true})
	advance(overlay.AlarmEvery)
	waitFor(t, "repeat alarm", func() bool { _, s := ui.last(); return len(s) == 2 && s[1] == overlay.Alarm })
	advance(2 * overlay.OfflineAfter) // long past boot, link up: still RED, not offline
	time.Sleep(50 * time.Millisecond)
	if v, _ := ui.last(); v.Kind != overlay.Red {
		t.Fatalf("link up must not show offline: %v", v.Kind)
	}
	ui.mu.Lock()
	shows := len(ui.views)
	ui.mu.Unlock()
	if shows > 2 {
		t.Fatalf("the pill is redrawn only on change, got %d shows", shows)
	}
	up.Store(false)
	time.Sleep(30 * time.Millisecond)
	advance(overlay.OfflineAfter)
	waitFor(t, "offline", func() bool { v, _ := ui.last(); return v.Kind == overlay.Offline })
}
