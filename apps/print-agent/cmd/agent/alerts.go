package main

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"github.com/wtfear/BVR/apps/print-agent/internal/overlay"
	"github.com/wtfear/BVR/apps/print-agent/internal/wss"
)

// alertUI is the pill, the speaker and the audio endpoint (internal/win32 on Windows).
type alertUI interface {
	Show(overlay.View)
	Play(overlay.Sound) error
	ReadAudio() (muted bool, volumePct int, err error)
}

// alerts runs the Counter alert pill and sounds (C2:L667, C2:L488, E22b) and caches the speaker state for HEARTBEAT.
type alerts struct {
	ui         alertUI
	linkUp     func() bool
	log        *slog.Logger
	m          *overlay.Machine
	every      time.Duration
	audioEvery time.Duration
	now        func() time.Time

	mu    sync.Mutex
	muted bool
	vol   int
	shown overlay.View
}

func newAlerts(ui alertUI, linkUp func() bool, log *slog.Logger) *alerts {
	return &alerts{ui: ui, linkUp: linkUp, log: log, m: overlay.New(time.Now()), every: time.Second,
		audioEvery: 15 * time.Second, now: time.Now, vol: 100}
}

// Audio is wss.Options.Audio: the last speaker reading (unmuted, 100 until one succeeds).
func (a *alerts) Audio() (bool, int) {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.muted, a.vol
}

// OnOverlay is wss.Options.OnOverlay.
func (a *alerts) OnOverlay(o wss.Overlay) {
	v, s := a.m.OnSync(o, a.now())
	a.play(s)
	a.show(v)
}

func (a *alerts) play(s overlay.Sound) {
	if s == overlay.None {
		return
	}
	if err := a.ui.Play(s); err != nil {
		a.log.Warn("alert sound failed", "error", err.Error())
	}
}

func (a *alerts) show(v overlay.View) {
	a.mu.Lock()
	same := v == a.shown
	a.shown = v
	a.mu.Unlock()
	if !same {
		a.ui.Show(v)
	}
}

func (a *alerts) readAudio() {
	muted, vol, err := a.ui.ReadAudio()
	if err != nil {
		a.log.Debug("speaker state unavailable", "error", err.Error())
		return
	}
	a.mu.Lock()
	a.muted, a.vol = muted, vol
	a.mu.Unlock()
	a.m.OnAudio(muted, vol)
}

func (a *alerts) run(ctx context.Context) {
	a.readAudio()
	tick := time.NewTicker(a.every)
	defer tick.Stop()
	audio := time.NewTicker(a.audioEvery)
	defer audio.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-audio.C:
			a.readAudio()
		case <-tick.C:
			now := a.now()
			a.m.OnLink(a.linkUp(), now)
			a.play(a.m.Tick(now))
			a.show(a.m.View(now))
		}
	}
}
