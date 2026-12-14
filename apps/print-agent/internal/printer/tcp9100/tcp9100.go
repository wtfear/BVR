// Package tcp9100 writes raw ESC/POS bytes to a LAN thermal printer on TCP :9100 and reads its real-time status
// with DLE EOT (RT-13c, C2:L658): within 4 s before the write, and within 400 ms after it.
package tcp9100

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"time"
)

// Status is a printer state as the HEARTBEAT frame carries it (contracts PRINTER_STATUSES).
type Status string

const (
	Online          Status = "ONLINE"
	StatusPaperOut  Status = "PAPER_OUT"
	StatusCoverOpen Status = "COVER_OPEN"
	Offline         Status = "OFFLINE"
)

// ErrorCode is a PRINT_FAIL errorCode (contracts wss.ts).
type ErrorCode string

const (
	TCPRefused ErrorCode = "TCP_REFUSED"
	PaperOut   ErrorCode = "PAPER_OUT"
	CoverOpen  ErrorCode = "COVER_OPEN"
	Timeout    ErrorCode = "TIMEOUT"
)

// PrintError is a failed print with its wire code. Detail is safe to send to the server: it never holds slip text.
type PrintError struct {
	Code   ErrorCode
	Detail string
}

func (e *PrintError) Error() string { return string(e.Code) + ": " + e.Detail }

// Timings are the RT-13c budgets.
type Timings struct {
	PreCheck  time.Duration // dial + status before the write
	Write     time.Duration // the slip bytes
	PostCheck time.Duration // status after the write
}

// DefaultTimings are C2:L658: 4 s pre-write, 400 ms post-write. A slip is a few kB on a LAN: 15 s is generous.
var DefaultTimings = Timings{PreCheck: 4 * time.Second, Write: 15 * time.Second, PostCheck: 400 * time.Millisecond}

var statusQuery = []byte{0x10, 0x04, 0x02, 0x10, 0x04, 0x04} // DLE EOT 2 (offline cause), DLE EOT 4 (paper sensor)

// Print sends payload to addr. On a fault before the write nothing is sent. If the post-write status shows paper
// end or an open cover, or does not answer in time, the slip may be incomplete: it is reported as failed so the
// Counter reprints (E26). A duplicate slip is visible and harmless; a silently missing KOT is not.
func Print(ctx context.Context, addr string, payload []byte, t Timings) error {
	pre, cancel := context.WithTimeout(ctx, t.PreCheck)
	defer cancel()
	conn, err := dial(pre, addr)
	if err != nil {
		return err
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { conn.SetDeadline(time.Now()) }) // a cancel ends a blocked read or write
	defer stop()

	deadline, _ := pre.Deadline()
	s, err := query(conn, deadline)
	if err != nil {
		return failure(ctx, err, "status before the write")
	}
	if s != Online {
		return &PrintError{Code: codeFor(s), Detail: "printer reported " + string(s) + " before the slip"}
	}

	if err := conn.SetWriteDeadline(time.Now().Add(t.Write)); err != nil {
		return &PrintError{Code: Timeout, Detail: err.Error()}
	}
	if _, err := conn.Write(payload); err != nil {
		return failure(ctx, err, "writing the slip")
	}

	s, err = query(conn, time.Now().Add(t.PostCheck))
	if err != nil {
		return failure(ctx, err, "status after the write")
	}
	if s != Online {
		return &PrintError{Code: codeFor(s), Detail: "printer reported " + string(s) + " after the slip"}
	}
	return nil
}

// Probe reads the printer state without printing (the 10 s health poll, C2:L658).
func Probe(ctx context.Context, addr string, t Timings) Status {
	c, cancel := context.WithTimeout(ctx, t.PreCheck)
	defer cancel()
	conn, err := dial(c, addr)
	if err != nil {
		return Offline
	}
	defer conn.Close()
	deadline, _ := c.Deadline()
	s, err := query(conn, deadline)
	if err != nil {
		return Offline
	}
	return s
}

func dial(ctx context.Context, addr string) (net.Conn, error) {
	var d net.Dialer
	conn, err := d.DialContext(ctx, "tcp", addr)
	if err == nil {
		return conn, nil
	}
	var ne net.Error
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) || (errors.As(err, &ne) && ne.Timeout()) {
		return nil, &PrintError{Code: Timeout, Detail: "connecting to the printer timed out"}
	}
	return nil, &PrintError{Code: TCPRefused, Detail: "the printer refused the connection"}
}

func query(conn net.Conn, deadline time.Time) (Status, error) {
	if err := conn.SetDeadline(deadline); err != nil {
		return Offline, err
	}
	if _, err := conn.Write(statusQuery); err != nil {
		return Offline, err
	}
	var b [2]byte
	if _, err := io.ReadFull(conn, b[:]); err != nil {
		return Offline, err
	}
	return decode(b[0], b[1])
}

// decode reads the DLE EOT 2 and DLE EOT 4 bytes (Epson: bits 1 and 4 always set, bits 0 and 7 always clear).
func decode(n2, n4 byte) (Status, error) {
	if n2&0x93 != 0x12 || n4&0x93 != 0x12 {
		return Offline, fmt.Errorf("not a printer status byte: %#x %#x", n2, n4)
	}
	switch {
	case n2&0x04 != 0:
		return StatusCoverOpen, nil
	case n2&0x20 != 0 || n4&0x60 != 0:
		return StatusPaperOut, nil
	}
	return Online, nil
}

func codeFor(s Status) ErrorCode {
	switch s {
	case StatusPaperOut:
		return PaperOut
	case StatusCoverOpen:
		return CoverOpen
	}
	return Timeout
}

func failure(ctx context.Context, err error, what string) error {
	if ctx.Err() != nil {
		return &PrintError{Code: Timeout, Detail: what + ": cancelled"}
	}
	var ne net.Error
	if errors.As(err, &ne) && ne.Timeout() {
		return &PrintError{Code: Timeout, Detail: what + ": no answer in time"}
	}
	if errors.Is(err, io.EOF) {
		return &PrintError{Code: Timeout, Detail: what + ": the printer closed the connection"}
	}
	return &PrintError{Code: Timeout, Detail: what + ": " + err.Error()}
}
