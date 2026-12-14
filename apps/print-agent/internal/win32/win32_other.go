//go:build !windows

// Package win32: the pill, sounds and Core Audio exist only on Windows; elsewhere they are inert.
package win32

import (
	"errors"

	"github.com/wtfear/BVR/apps/print-agent/internal/overlay"
)

var errNotWindows = errors.New("win32: Windows only")

type Pill struct{}

func NewPill() (*Pill, error)       { return nil, errNotWindows }
func (p *Pill) Show(overlay.View)   {}
func (p *Pill) Close()              {}
func (p *Pill) Visible() bool       { return false }
func Play(overlay.Sound) error      { return errNotWindows }
func ReadAudio() (bool, int, error) { return false, 0, errNotWindows }
