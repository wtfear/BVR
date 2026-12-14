// Package wss is the print agent's side of C2 §6.3 (C2:L476-489): it decodes server frames exactly as strictly as
// the zod schemas in packages/contracts/src/wss.ts, encodes the agent frames, and keeps one connection to the hub.
package wss

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"time"
	"unicode/utf16"

	"github.com/wtfear/BVR/apps/print-agent/internal/printer"
	"github.com/wtfear/BVR/apps/print-agent/internal/printer/tcp9100"
)

// ServerFrame is a decoded PRINT_JOB or OVERLAY_SYNC.
type ServerFrame struct {
	Job     *printer.Job
	Overlay *Overlay
}

// Overlay is OVERLAY_SYNC, for the alert pill and chime (3.7f).
type Overlay struct {
	PendingCounterCount  int64  `json:"pendingCounterCount"`
	ExceptionReviewCount int64  `json:"exceptionReviewCount"`
	KotEmergencyCount    int64  `json:"kotEmergencyCount"`
	KotPrintAlertCount   int64  `json:"kotPrintAlertCount"`
	Severity             string `json:"severity"`
	Chime                bool   `json:"chime"`
}

// zod 4 z.uuid() (regexes.uuid with no version), copied so both sides accept the same ids.
var uuidRe = regexp.MustCompile(`^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$`)

// zod 4 base64Charset + isValidBase64: no whitespace, length a multiple of 4, padding only at the end.
var b64Re = regexp.MustCompile(`^[0-9a-zA-Z+/]*={0,2}$`)

var (
	roles      = set("COUNTER_BILL", "KITCHEN_KOT")
	jobTypes   = set("ORDER_BILL", "REPRINT", "KOT_SLIP", "KOT_REPRINT", "KOT_CANCEL_SLIP")
	severities = set("NORMAL", "AMBER", "RED")
	jobKeys    = set("type", "jobId", "orderId", "displayCode", "printerRole", "jobType", "payloadEscposB64")
	overKeys   = set("type", "pendingCounterCount", "exceptionReviewCount", "kotEmergencyCount", "kotPrintAlertCount", "severity", "chime")
)

const maxSafeInteger = 1<<53 - 1

// DecodeServerFrame accepts exactly what ServerToAgentFrameSchema accepts. The error never quotes the frame.
func DecodeServerFrame(b []byte) (ServerFrame, error) {
	var m map[string]json.RawMessage
	if err := json.Unmarshal(b, &m); err != nil || m == nil {
		return ServerFrame{}, errors.New("frame is not a JSON object")
	}
	typ, err := str(m["type"])
	if err != nil {
		return ServerFrame{}, errors.New("frame has no type")
	}
	switch typ {
	case "PRINT_JOB":
		if err := keys(m, jobKeys); err != nil {
			return ServerFrame{}, err
		}
		j := printer.Job{}
		if j.ID, err = uuidField(m, "jobId"); err != nil {
			return ServerFrame{}, err
		}
		if j.OrderID, err = uuidField(m, "orderId"); err != nil {
			return ServerFrame{}, err
		}
		if j.DisplayCode, err = str(m["displayCode"]); err != nil {
			return ServerFrame{}, fmt.Errorf("displayCode: %w", err)
		}
		if j.Role, err = enumField(m, "printerRole", roles); err != nil {
			return ServerFrame{}, err
		}
		if j.Type, err = enumField(m, "jobType", jobTypes); err != nil {
			return ServerFrame{}, err
		}
		p, err := str(m["payloadEscposB64"])
		if err != nil || len(p)%4 != 0 || !b64Re.MatchString(p) {
			return ServerFrame{}, errors.New("payloadEscposB64 is not base64")
		}
		if j.Payload, err = base64.StdEncoding.DecodeString(p); err != nil {
			return ServerFrame{}, errors.New("payloadEscposB64 is not base64")
		}
		return ServerFrame{Job: &j}, nil
	case "OVERLAY_SYNC":
		if err := keys(m, overKeys); err != nil {
			return ServerFrame{}, err
		}
		o := Overlay{}
		for name, dst := range map[string]*int64{
			"pendingCounterCount": &o.PendingCounterCount, "exceptionReviewCount": &o.ExceptionReviewCount,
			"kotEmergencyCount": &o.KotEmergencyCount, "kotPrintAlertCount": &o.KotPrintAlertCount,
		} {
			if *dst, err = count(m[name]); err != nil {
				return ServerFrame{}, fmt.Errorf("%s: %w", name, err)
			}
		}
		if o.Severity, err = enumField(m, "severity", severities); err != nil {
			return ServerFrame{}, err
		}
		switch string(bytes.TrimSpace(m["chime"])) {
		case "true":
			o.Chime = true
		case "false":
		default:
			return ServerFrame{}, errors.New("chime is not a boolean")
		}
		if o.KotPrintAlertCount > 0 && o.Severity != "RED" { // C2:L488
			return ServerFrame{}, errors.New("kotPrintAlertCount > 0 requires severity RED")
		}
		return ServerFrame{Overlay: &o}, nil
	}
	return ServerFrame{}, errors.New("unknown frame type")
}

// wire re-encodes a decoded frame (tests prove nothing is lost or changed on decode).
func (f ServerFrame) wire() any {
	if f.Overlay != nil {
		return struct {
			Type string `json:"type"`
			Overlay
		}{"OVERLAY_SYNC", *f.Overlay}
	}
	j := f.Job
	return map[string]string{"type": "PRINT_JOB", "jobId": j.ID, "orderId": j.OrderID, "displayCode": j.DisplayCode,
		"printerRole": j.Role, "jobType": j.Type, "payloadEscposB64": base64.StdEncoding.EncodeToString(j.Payload)}
}

type printersHealth struct {
	CounterBill tcp9100.Status `json:"COUNTER_BILL"`
	KitchenKOT  tcp9100.Status `json:"KITCHEN_KOT"`
}

type heartbeatFrame struct {
	Type           string         `json:"type"`
	TS             int64          `json:"ts"`
	AgentVersion   string         `json:"agentVersion"`
	Printers       printersHealth `json:"printers"`
	AudioMuted     bool           `json:"audioMuted"`
	AudioVolumePct int            `json:"audioVolumePct"`
}

type ackFrame struct {
	Type        string `json:"type"`
	JobID       string `json:"jobId"`
	PrinterRole string `json:"printerRole"`
	PrintedAt   string `json:"printedAt"`
}

type failFrame struct {
	Type        string `json:"type"`
	JobID       string `json:"jobId"`
	PrinterRole string `json:"printerRole"`
	ErrorCode   string `json:"errorCode"`
	Detail      string `json:"detail"`
}

// Heartbeat is the 15 s HEARTBEAT frame; ts is Unix seconds (C2:L481 example 1796826100).
func Heartbeat(now time.Time, version string, status map[string]tcp9100.Status, muted bool, volumePct int) any {
	get := func(role string) tcp9100.Status {
		if s, ok := status[role]; ok {
			return s
		}
		return tcp9100.Offline
	}
	return heartbeatFrame{Type: "HEARTBEAT", TS: now.Unix(), AgentVersion: version,
		Printers:   printersHealth{CounterBill: get("COUNTER_BILL"), KitchenKOT: get("KITCHEN_KOT")},
		AudioMuted: muted, AudioVolumePct: min(100, max(0, volumePct))}
}

// Answer is PRINT_ACK for a printed job, PRINT_FAIL otherwise.
func Answer(o printer.Outcome) any {
	if o.Printed {
		return ackFrame{Type: "PRINT_ACK", JobID: o.JobID, PrinterRole: o.Role, PrintedAt: o.PrintedAt.UTC().Format("2006-01-02T15:04:05.000Z07:00")}
	}
	return failFrame{Type: "PRINT_FAIL", JobID: o.JobID, PrinterRole: o.Role, ErrorCode: string(o.Code), Detail: cutUTF16(o.Detail, 500)}
}

// cutUTF16 keeps whole characters from the start until n UTF-16 code units (zod string .max counts those).
func cutUTF16(s string, n int) string {
	units := 0
	for i, r := range s {
		w := len(utf16.Encode([]rune{r}))
		if units+w > n {
			return s[:i]
		}
		units += w
	}
	return s
}

func set(v ...string) map[string]bool {
	m := make(map[string]bool, len(v))
	for _, s := range v {
		m[s] = true
	}
	return m
}

func keys(m map[string]json.RawMessage, want map[string]bool) error {
	if len(m) != len(want) {
		return errors.New("frame has missing or extra keys")
	}
	for k := range m {
		if !want[k] {
			return errors.New("frame has an unknown key")
		}
	}
	return nil
}

func str(raw json.RawMessage) (string, error) {
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 || raw[0] != '"' {
		return "", errors.New("not a string")
	}
	var s string
	if err := json.Unmarshal(raw, &s); err != nil {
		return "", errors.New("not a string")
	}
	return s, nil
}

func uuidField(m map[string]json.RawMessage, name string) (string, error) {
	s, err := str(m[name])
	if err != nil || !uuidRe.MatchString(s) {
		return "", fmt.Errorf("%s is not a uuid", name)
	}
	return s, nil
}

func enumField(m map[string]json.RawMessage, name string, allowed map[string]bool) (string, error) {
	s, err := str(m[name])
	if err != nil || !allowed[s] {
		return "", fmt.Errorf("%s has an unknown value", name)
	}
	return s, nil
}

// count matches z.number().int().nonnegative(): any JSON number whose value is a safe integer >= 0 (1e2 included).
func count(raw json.RawMessage) (int64, error) {
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 || !(raw[0] == '-' || (raw[0] >= '0' && raw[0] <= '9')) {
		return 0, errors.New("not a number")
	}
	var n json.Number
	if err := json.Unmarshal(raw, &n); err != nil {
		return 0, errors.New("not a number")
	}
	f, err := strconv.ParseFloat(string(n), 64)
	if err != nil || f != math.Trunc(f) || math.Abs(f) > maxSafeInteger {
		return 0, errors.New("not a safe integer")
	}
	if f < 0 {
		return 0, errors.New("negative")
	}
	return int64(f), nil
}
