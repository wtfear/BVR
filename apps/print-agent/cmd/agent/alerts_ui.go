package main

import (
	"github.com/wtfear/BVR/apps/print-agent/internal/overlay"
	"github.com/wtfear/BVR/apps/print-agent/internal/win32"
)

// win32UI is the real pill and speaker. Without a desktop (a service session, CI) the pill is skipped and sounds
// still play.
type win32UI struct{ pill *win32.Pill }

func (w win32UI) Show(v overlay.View) {
	if w.pill != nil {
		w.pill.Show(v)
	}
}
func (win32UI) Play(s overlay.Sound) error    { return win32.Play(s) }
func (win32UI) ReadAudio() (bool, int, error) { return win32.ReadAudio() }
