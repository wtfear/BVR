// Package printertest is a fake raw :9100 ESC/POS printer for Go tests (OPS:L181 "net.Listen Mock"). It answers
// DLE EOT n with Epson status bytes exactly as tools/mock-printer does, and records every other byte it receives.
package printertest

import (
	"bytes"
	"net"
	"sync"
	"testing"
)

// Fault is the printer state the fake reports.
type Fault int

const (
	Online Fault = iota
	PaperOut
	CoverOpen
	Hung               // accepts the connection, never reads or answers
	PaperOutAfterWrite // fine before a slip, paper end once it has received slip bytes
)

// Printer is one fake printer.
type Printer struct {
	ln    net.Listener
	mu    sync.Mutex
	fault Fault
	data  [][]byte // payload bytes per connection, status queries removed
	conns []net.Conn
	wg    sync.WaitGroup
}

// Start listens on 127.0.0.1 on a free port. It is closed when the test ends.
func Start(t testing.TB, f Fault) *Printer {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	p := &Printer{ln: ln, fault: f}
	p.wg.Add(1)
	go p.accept()
	t.Cleanup(p.Close)
	return p
}

// Addr is host:port to dial.
func (p *Printer) Addr() string { return p.ln.Addr().String() }

// SetFault changes the state for later status queries.
func (p *Printer) SetFault(f Fault) { p.mu.Lock(); p.fault = f; p.mu.Unlock() }

// Payloads are the non-status bytes received, one entry per connection that sent any.
func (p *Printer) Payloads() [][]byte {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := make([][]byte, 0, len(p.data))
	for _, d := range p.data {
		if len(d) > 0 {
			out = append(out, append([]byte(nil), d...))
		}
	}
	return out
}

// Close stops the listener and drops open connections.
func (p *Printer) Close() {
	p.ln.Close()
	p.mu.Lock()
	for _, c := range p.conns {
		c.Close()
	}
	p.mu.Unlock()
	p.wg.Wait()
}

func (p *Printer) accept() {
	defer p.wg.Done()
	for {
		c, err := p.ln.Accept()
		if err != nil {
			return
		}
		p.mu.Lock()
		p.conns = append(p.conns, c)
		idx := len(p.data)
		p.data = append(p.data, nil)
		hung := p.fault == Hung
		p.mu.Unlock()
		if hung {
			continue // never read: the client's deadlines must fire
		}
		p.wg.Add(1)
		go p.serve(c, idx)
	}
}

func (p *Printer) serve(c net.Conn, idx int) {
	defer p.wg.Done()
	defer c.Close()
	buf := make([]byte, 4096)
	var pending []byte
	for {
		n, err := c.Read(buf)
		if n > 0 {
			pending = append(pending, buf[:n]...)
			var replies []byte
			for {
				i := bytes.Index(pending, []byte{0x10, 0x04})
				if i < 0 || i+2 >= len(pending) {
					break
				}
				p.mu.Lock()
				p.data[idx] = append(p.data[idx], pending[:i]...)
				replies = append(replies, p.status(pending[i+2], len(p.data[idx]) > 0))
				p.mu.Unlock()
				pending = pending[i+3:]
			}
			// Keep a possible partial DLE EOT for the next read; the rest is slip data.
			keep := 0
			if len(pending) > 0 && pending[len(pending)-1] == 0x10 {
				keep = 1
			} else if len(pending) > 1 && pending[len(pending)-2] == 0x10 && pending[len(pending)-1] == 0x04 {
				keep = 2
			}
			p.mu.Lock()
			p.data[idx] = append(p.data[idx], pending[:len(pending)-keep]...)
			p.mu.Unlock()
			pending = append([]byte(nil), pending[len(pending)-keep:]...)
			if len(replies) > 0 {
				if _, werr := c.Write(replies); werr != nil {
					return
				}
			}
		}
		if err != nil {
			return
		}
	}
}

// status mirrors tools/mock-printer statusByte: 0x12 = fine; n=2 bit 2 cover open, bit 5 paper end; n=4 bits 5-6
// paper end; n=1 bit 3 offline.
func (p *Printer) status(n byte, afterData bool) byte {
	f := p.fault
	if f == PaperOutAfterWrite {
		f = Online
		if afterData {
			f = PaperOut
		}
	}
	switch n {
	case 2:
		switch f {
		case CoverOpen:
			return 0x16
		case PaperOut:
			return 0x32
		}
	case 4:
		if f == PaperOut {
			return 0x72
		}
	case 1:
		if f != Online {
			return 0x1a
		}
	}
	return 0x12
}
