package overlay

import (
	"encoding/binary"
	"testing"
	"time"

	"github.com/wtfear/BVR/apps/print-agent/internal/wss"
)

var t0 = time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)

func frame(pending, exceptions, emergency, kotAlert int64, sev string, chime bool) wss.Overlay {
	return wss.Overlay{PendingCounterCount: pending, ExceptionReviewCount: exceptions, KotEmergencyCount: emergency,
		KotPrintAlertCount: kotAlert, Severity: sev, Chime: chime}
}

func connected() *Machine {
	m := New(t0)
	m.OnLink(true, t0)
	m.OnAudio(false, 85)
	return m
}

// C2:L667 + C2:L488: OVERLAY_SYNC drives the pill; any kotPrintAlertCount > 0 is RED with the loud alarm.
func TestSeverityDrivesThePillAndSound(t *testing.T) {
	cases := []struct {
		name  string
		in    wss.Overlay
		kind  Kind
		sound Sound
		text  string
	}{
		{"all clear", frame(0, 0, 0, 0, "NORMAL", false), Hidden, None, ""},
		{"normal with work", frame(1, 0, 0, 0, "NORMAL", false), Info, None, "1 new order"},
		{"amber chime", frame(2, 1, 0, 0, "AMBER", true), Amber, Chime, "2 new orders · 1 exception"},
		{"amber, no chime flag", frame(2, 0, 0, 0, "AMBER", false), Amber, None, "2 new orders"},
		{"KOT not printed", frame(0, 0, 0, 1, "RED", true), Red, Alarm, "1 KOT not printed"},
		{"KOT emergency", frame(0, 0, 2, 0, "RED", true), Red, Alarm, "2 KOT emergencies"},
		{"red without chime flag", frame(0, 0, 0, 3, "RED", false), Red, None, "3 KOTs not printed"},
	}
	for _, c := range cases {
		m := connected()
		v, s := m.OnSync(c.in, t0)
		if v.Kind != c.kind || s != c.sound || v.Text != c.text {
			t.Errorf("%s: got %v %v %q", c.name, v.Kind, s, v.Text)
		}
	}
}

// E22b: while a KOT print alert stands, the alarm repeats every 20 s until the Counter clears it.
func TestAlarmRepeatsWhileAKOTIsUnprinted(t *testing.T) {
	m := connected()
	m.OnSync(frame(0, 0, 0, 1, "RED", true), t0)
	if s := m.Tick(t0.Add(19 * time.Second)); s != None {
		t.Fatal("not before 20 s")
	}
	if s := m.Tick(t0.Add(20 * time.Second)); s != Alarm {
		t.Fatal("repeat at 20 s")
	}
	if s := m.Tick(t0.Add(30 * time.Second)); s != None {
		t.Fatal("20 s from the last alarm")
	}
	m.OnSync(frame(0, 0, 0, 0, "NORMAL", false), t0.Add(35*time.Second))
	if s := m.Tick(t0.Add(60 * time.Second)); s != None {
		t.Fatal("cleared: no more alarms")
	}
	// A KOT emergency without an unprinted KOT alarms once and does not repeat (E22b is about unprinted KOTs).
	m.OnSync(frame(0, 0, 1, 0, "RED", true), t0.Add(60*time.Second))
	if s := m.Tick(t0.Add(100 * time.Second)); s != None {
		t.Fatal("an emergency alone does not repeat")
	}
	// An AMBER state never repeats.
	m.OnSync(frame(3, 0, 0, 0, "AMBER", true), t0.Add(61*time.Second))
	if s := m.Tick(t0.Add(120 * time.Second)); s != None {
		t.Fatal("amber does not repeat")
	}
}

// Without the hub the Counter is blind: after 30 s the pill says so (no flicker on a short reconnect).
func TestOfflinePill(t *testing.T) {
	m := connected()
	m.OnSync(frame(1, 0, 0, 0, "AMBER", false), t0)
	m.OnLink(false, t0)
	if v := m.View(t0.Add(29 * time.Second)); v.Kind != Amber {
		t.Fatalf("not offline before 30 s: %v", v.Kind)
	}
	if v := m.View(t0.Add(30 * time.Second)); v.Kind != Offline || v.Text != "Print agent cannot reach the server" {
		t.Fatalf("offline: %v %q", v.Kind, v.Text)
	}
	m.OnLink(true, t0.Add(40*time.Second))
	if v := m.View(t0.Add(40 * time.Second)); v.Kind != Amber {
		t.Fatal("back online shows the last state")
	}
	// Down, briefly up, down again: the 30 s count restarts from the second drop.
	m.OnLink(false, t0.Add(100*time.Second))
	m.OnLink(true, t0.Add(101*time.Second))
	m.OnLink(false, t0.Add(140*time.Second))
	if v := m.View(t0.Add(150 * time.Second)); v.Kind == Offline {
		t.Fatal("offline clock must restart on each drop")
	}
	fresh := New(t0) // never connected since start
	if v := fresh.View(t0.Add(time.Hour)); v.Kind != Offline {
		t.Fatal("a fresh agent that never connected is offline once 30 s have passed")
	}
}

// OPS:L187: the chime needs the speaker unmuted and volume >= 70 %; say so on the pill.
func TestMutedOrQuietIsShown(t *testing.T) {
	m := connected()
	m.OnSync(frame(1, 0, 0, 0, "AMBER", true), t0)
	m.OnAudio(true, 85)
	if v := m.View(t0); v.Text != "1 new order · SOUND MUTED" {
		t.Fatalf("%q", v.Text)
	}
	m.OnAudio(false, 40)
	if v := m.View(t0); v.Text != "1 new order · VOLUME 40%" {
		t.Fatalf("%q", v.Text)
	}
	m.OnAudio(false, 70)
	if v := m.View(t0); v.Text != "1 new order" {
		t.Fatalf("%q", v.Text)
	}
	m.OnSync(frame(0, 0, 0, 0, "NORMAL", false), t0)
	m.OnAudio(true, 0)
	if v := m.View(t0); v.Kind != Hidden {
		t.Fatal("nothing to show: hidden even when muted")
	}
}

func TestWAV(t *testing.T) {
	w := Tones(16000, []Tone{{Hz: 880, Ms: 150}, {Hz: 0, Ms: 50}, {Hz: 1320, Ms: 150}})
	if string(w[0:4]) != "RIFF" || string(w[8:12]) != "WAVE" || string(w[12:16]) != "fmt " || string(w[36:40]) != "data" {
		t.Fatal("RIFF/WAVE header")
	}
	if binary.LittleEndian.Uint32(w[4:8]) != uint32(len(w)-8) {
		t.Fatal("RIFF size")
	}
	samples := 16000 * 350 / 1000
	if binary.LittleEndian.Uint32(w[40:44]) != uint32(samples*2) || len(w) != 44+samples*2 {
		t.Fatalf("data size %d", binary.LittleEndian.Uint32(w[40:44]))
	}
	if binary.LittleEndian.Uint16(w[22:24]) != 1 || binary.LittleEndian.Uint32(w[24:28]) != 16000 || binary.LittleEndian.Uint16(w[34:36]) != 16 {
		t.Fatal("mono 16 kHz 16-bit")
	}
	silent := w[44+2*16000*150/1000 : 44+2*16000*200/1000]
	for _, b := range silent {
		if b != 0 {
			t.Fatal("a 0 Hz tone is silence")
		}
	}
	first := int16(binary.LittleEndian.Uint16(w[44+2:]))
	peak := int16(binary.LittleEndian.Uint16(w[44+2*(16000/880/4)*10:])) // well inside the first tone
	if first > 2000 || first < -2000 || peak == 0 {
		t.Fatalf("tones fade in (no click): first %d", first)
	}
	if len(ChimeWAV()) == 0 || len(AlarmWAV()) <= len(ChimeWAV()) {
		t.Fatal("the alarm is longer than the chime")
	}
}
