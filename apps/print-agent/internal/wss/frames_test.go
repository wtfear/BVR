package wss

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf16"

	"github.com/wtfear/BVR/apps/print-agent/internal/printer"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer/tcp9100"
)

// BD-93: the same fixture is checked by zod (packages/contracts/test/wss-fixture.test.ts), so Go and TS agree on
// every C2 §6.3 frame (C2:L476-489, BD-R18).
type fixture struct {
	ServerToAgent struct {
		Valid   []json.RawMessage `json:"valid"`
		Invalid []struct {
			Why   string          `json:"why"`
			Frame json.RawMessage `json:"frame"`
		} `json:"invalid"`
	} `json:"serverToAgent"`
	AgentToServer []json.RawMessage `json:"agentToServer"`
}

func loadFixture(t *testing.T) fixture {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "packages", "contracts", "test", "fixtures", "wss-frames.json"))
	if err != nil {
		t.Fatal(err)
	}
	var f fixture
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	return f
}

func TestDecodeAcceptsEveryValidFixtureFrame(t *testing.T) {
	f := loadFixture(t)
	if len(f.ServerToAgent.Valid) < 8 {
		t.Fatal("fixture too small")
	}
	for i, raw := range f.ServerToAgent.Valid {
		fr, err := DecodeServerFrame(raw)
		if err != nil {
			t.Fatalf("valid frame %d rejected: %v", i, err)
		}
		// Round trip: what Go decoded re-encodes to the same JSON value.
		var want, got any
		json.Unmarshal(raw, &want)
		out, _ := json.Marshal(fr.wire())
		json.Unmarshal(out, &got)
		if !jsonEqual(want, got) {
			t.Fatalf("frame %d changed on decode:\n want %s\n got  %s", i, raw, out)
		}
	}
}

func TestDecodeRejectsEveryInvalidFixtureFrame(t *testing.T) {
	f := loadFixture(t)
	if len(f.ServerToAgent.Invalid) < 20 {
		t.Fatal("fixture too small")
	}
	for _, c := range f.ServerToAgent.Invalid {
		if _, err := DecodeServerFrame(c.Frame); err == nil {
			t.Errorf("accepted, zod rejects: %s", c.Why)
		}
	}
}

func TestDecodeRejectsNonObjects(t *testing.T) {
	for _, s := range []string{"", "null", "42", `"PRINT_JOB"`, "{", `{"type":"OVERLAY_SYNC"} x`} {
		if _, err := DecodeServerFrame([]byte(s)); err == nil {
			t.Errorf("accepted %q", s)
		}
	}
}

// The agent's own frames match the fixture's agent frames field for field (the TS test validates those with zod).
func TestEncodersMatchTheFixture(t *testing.T) {
	f := loadFixture(t)
	at := time.Date(2026, 12, 14, 9, 0, 0, 0, time.UTC)
	got := [][]byte{
		mustJSON(Heartbeat(time.Unix(1796826100, 0), "2.1.0", map[string]tcp9100.Status{"COUNTER_BILL": tcp9100.Online, "KITCHEN_KOT": tcp9100.StatusPaperOut}, false, 85)),
		mustJSON(Answer(printer.Outcome{JobID: "019b2c4e-7f00-7000-8000-000000000001", Role: "KITCHEN_KOT", Printed: true, PrintedAt: at})),
		mustJSON(Answer(printer.Outcome{JobID: "019b2c4e-7f00-7000-8000-000000000002", Role: "COUNTER_BILL", Code: tcp9100.CoverOpen, Detail: "printer reported COVER_OPEN before the slip"})),
	}
	for i := range got {
		var want, have any
		json.Unmarshal(f.AgentToServer[i], &want)
		json.Unmarshal(got[i], &have)
		if !jsonEqual(want, have) {
			t.Errorf("frame %d:\n want %s\n got  %s", i, f.AgentToServer[i], got[i])
		}
	}
}

func TestPrintedAtIsUTCWithMilliseconds(t *testing.T) {
	ist := time.FixedZone("IST", 5*3600+1800)
	a := Answer(printer.Outcome{JobID: "j", Role: "KITCHEN_KOT", Printed: true, PrintedAt: time.Date(2026, 12, 14, 14, 30, 0, 123456789, ist)})
	if a.(ackFrame).PrintedAt != "2026-12-14T09:00:00.123Z" {
		t.Fatalf("printedAt %q", a.(ackFrame).PrintedAt)
	}
}

// zod's .max(500) counts UTF-16 code units: a long Telugu or emoji detail must be cut to fit, never rejected.
func TestFailDetailFitsZodMax500(t *testing.T) {
	long := strings.Repeat("ప", 400) + strings.Repeat("🖨", 200)
	fr := Answer(printer.Outcome{JobID: "j", Role: "KITCHEN_KOT", Code: tcp9100.Timeout, Detail: long}).(failFrame)
	if n := len(utf16.Encode([]rune(fr.Detail))); n > 500 || n < 499 {
		t.Fatalf("detail is %d UTF-16 units", n)
	}
	if !strings.HasPrefix(long, fr.Detail) {
		t.Fatal("cut must keep whole characters from the start")
	}
}

func TestHeartbeatClampsVolume(t *testing.T) {
	for _, v := range []int{-5, 150} {
		h := Heartbeat(time.Unix(1, 0), "1", map[string]tcp9100.Status{}, true, v).(heartbeatFrame)
		if h.AudioVolumePct < 0 || h.AudioVolumePct > 100 {
			t.Fatalf("volume %d", h.AudioVolumePct)
		}
		if h.Printers.CounterBill != tcp9100.Offline || h.Printers.KitchenKOT != tcp9100.Offline {
			t.Fatal("an unknown printer is reported OFFLINE")
		}
	}
}

func mustJSON(v any) []byte { b, _ := json.Marshal(v); return b }

func jsonEqual(a, b any) bool {
	x, _ := json.Marshal(a)
	y, _ := json.Marshal(b)
	return string(x) == string(y)
}
