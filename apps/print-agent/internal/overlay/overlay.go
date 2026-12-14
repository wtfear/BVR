// Package overlay decides what the Counter PC's always-on-top pill shows and which sound plays (C2:L667, C2:L488,
// E22b, OPS:L187). It is pure logic; internal/win32 draws the pill and plays the sound on Windows.
package overlay

import (
	"encoding/binary"
	"fmt"
	"math"
	"strings"
	"sync"
	"time"

	"github.com/wtfear/BVR/apps/print-agent/internal/wss"
)

// Kind is the pill state.
type Kind int

const (
	Hidden  Kind = iota // nothing to show
	Info                // NORMAL with open work
	Amber               // AMBER
	Red                 // RED (KOT print alert or emergency)
	Offline             // no hub link for OfflineAfter
)

// Sound to play now.
type Sound int

const (
	None  Sound = iota
	Chime       // soft, once
	Alarm       // loud; repeats every AlarmEvery while a KOT is unprinted
)

// View is what the pill shows.
type View struct {
	Kind Kind
	Text string
}

const (
	AlarmEvery   = 20 * time.Second
	OfflineAfter = 30 * time.Second
	MinVolume    = 70 // OPS:L187
)

// Machine holds the latest OVERLAY_SYNC, link and audio state. Safe for concurrent use.
type Machine struct {
	mu        sync.Mutex
	last      wss.Overlay
	linkUp    bool
	downSince time.Time // zero while up
	lastAlarm time.Time
	muted     bool
	volume    int
}

// New starts disconnected at start, as at boot: the offline clock runs from there.
func New(start time.Time) *Machine { return &Machine{volume: 100, downSince: start} }

// OnSync applies an OVERLAY_SYNC frame and returns the view and the sound to play now.
func (m *Machine) OnSync(o wss.Overlay, now time.Time) (View, Sound) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.last = o
	s := None
	if o.Chime {
		switch kindOf(o) {
		case Red:
			s = Alarm
			m.lastAlarm = now
		case Amber, Info:
			s = Chime
		}
	}
	return m.view(now), s
}

// OnLink records the hub link going up or down.
func (m *Machine) OnLink(up bool, now time.Time) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if up == m.linkUp {
		return
	}
	m.linkUp = up
	if up {
		m.downSince = time.Time{}
	} else {
		m.downSince = now
	}
}

// OnAudio records the speaker state (polled every 15 s).
func (m *Machine) OnAudio(muted bool, volumePct int) {
	m.mu.Lock()
	m.muted, m.volume = muted, volumePct
	m.mu.Unlock()
}

// Tick returns Alarm when the repeat is due (E22b: a KOT still unprinted).
func (m *Machine) Tick(now time.Time) Sound {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.last.KotPrintAlertCount > 0 && kindOf(m.last) == Red && now.Sub(m.lastAlarm) >= AlarmEvery {
		m.lastAlarm = now
		return Alarm
	}
	return None
}

// View is the pill now.
func (m *Machine) View(now time.Time) View {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.view(now)
}

func (m *Machine) view(now time.Time) View {
	if !m.linkUp && now.Sub(m.downSince) >= OfflineAfter {
		return View{Kind: Offline, Text: "Print agent cannot reach the server"}
	}
	k := kindOf(m.last)
	if k == Hidden {
		return View{Kind: Hidden}
	}
	parts := counts(m.last)
	switch {
	case m.muted:
		parts = append(parts, "SOUND MUTED")
	case m.volume < MinVolume:
		parts = append(parts, fmt.Sprintf("VOLUME %d%%", m.volume))
	}
	return View{Kind: k, Text: strings.Join(parts, " · ")}
}

func kindOf(o wss.Overlay) Kind {
	switch {
	case o.Severity == "RED":
		return Red
	case o.Severity == "AMBER":
		return Amber
	case o.PendingCounterCount+o.ExceptionReviewCount+o.KotEmergencyCount+o.KotPrintAlertCount > 0:
		return Info
	}
	return Hidden
}

func counts(o wss.Overlay) []string {
	var p []string
	add := func(n int64, one, many string) {
		switch {
		case n == 1:
			p = append(p, "1 "+one)
		case n > 1:
			p = append(p, fmt.Sprintf("%d %s", n, many))
		}
	}
	add(o.PendingCounterCount, "new order", "new orders")
	add(o.ExceptionReviewCount, "exception", "exceptions")
	add(o.KotEmergencyCount, "KOT emergency", "KOT emergencies")
	add(o.KotPrintAlertCount, "KOT not printed", "KOTs not printed")
	return p
}

// Tone is one segment of a sound; Hz 0 is silence.
type Tone struct{ Hz, Ms int }

// Tones builds a mono 16-bit PCM WAV, so no audio files ship in the repo.
func Tones(rate int, tones []Tone) []byte {
	var pcm []byte
	for _, t := range tones {
		n := rate * t.Ms / 1000
		for i := 0; i < n; i++ {
			var v int16
			if t.Hz > 0 {
				env := math.Min(1, math.Min(float64(i), float64(n-i))/float64(rate/200+1)) // 5 ms fade: no clicks
				v = int16(0.6 * 32767 * env * math.Sin(2*math.Pi*float64(t.Hz)*float64(i)/float64(rate)))
			}
			pcm = binary.LittleEndian.AppendUint16(pcm, uint16(v))
		}
	}
	h := make([]byte, 0, 44+len(pcm))
	h = append(h, "RIFF"...)
	h = binary.LittleEndian.AppendUint32(h, uint32(36+len(pcm)))
	h = append(h, "WAVEfmt "...)
	h = binary.LittleEndian.AppendUint32(h, 16)
	h = binary.LittleEndian.AppendUint16(h, 1) // PCM
	h = binary.LittleEndian.AppendUint16(h, 1) // mono
	h = binary.LittleEndian.AppendUint32(h, uint32(rate))
	h = binary.LittleEndian.AppendUint32(h, uint32(rate*2))
	h = binary.LittleEndian.AppendUint16(h, 2)
	h = binary.LittleEndian.AppendUint16(h, 16)
	h = append(h, "data"...)
	h = binary.LittleEndian.AppendUint32(h, uint32(len(pcm)))
	return append(h, pcm...)
}

// ChimeWAV is the soft two-note chime for new work.
func ChimeWAV() []byte { return Tones(16000, []Tone{{880, 180}, {0, 60}, {1320, 260}}) }

// AlarmWAV is the loud repeating alarm for an unprinted KOT.
func AlarmWAV() []byte {
	var t []Tone
	for i := 0; i < 4; i++ {
		t = append(t, Tone{1760, 180}, Tone{0, 70}, Tone{1175, 180}, Tone{0, 70})
	}
	return Tones(16000, t)
}
