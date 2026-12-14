// Package scan finds thermal printers on the restaurant LAN for the loopback page (C2:L667): every host of the
// configured printers' /24 subnets is asked DLE EOT on the printer port, 32 at a time. Only private (or loopback)
// /24 subnets, at most 2, so the agent can never sweep the Internet or a large network.
package scan

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"sort"
	"sync"

	"github.com/wtfear/BVR/apps/print-agent/internal/printer/tcp9100"
)

// Found is a host that answered like a printer.
type Found struct {
	IP     netip.Addr
	Status tcp9100.Status
}

const (
	maxSubnets  = 2
	parallelism = 32
)

// Subnets returns the distinct /24 subnets of the given host:port addresses, at most two, in order.
func Subnets(addrs ...string) []netip.Prefix {
	var out []netip.Prefix
	for _, a := range addrs {
		host, _, err := net.SplitHostPort(a)
		if err != nil {
			continue
		}
		ip, err := netip.ParseAddr(host)
		if err != nil || !ip.Is4() {
			continue
		}
		p, _ := ip.Prefix(24)
		if !contains(out, p) && len(out) < maxSubnets {
			out = append(out, p)
		}
	}
	return out
}

func contains(ps []netip.Prefix, p netip.Prefix) bool {
	for _, q := range ps {
		if q == p {
			return true
		}
	}
	return false
}

// Scan probes hosts .1-.254 of each /24 on port. A host counts only if it answers a valid DLE EOT status.
func Scan(ctx context.Context, subnets []netip.Prefix, port int, t tcp9100.Timings) ([]Found, error) {
	if len(subnets) > maxSubnets {
		return nil, errors.New("scan: at most 2 subnets")
	}
	var hosts []netip.Addr
	for _, p := range subnets {
		a := p.Addr()
		if p.Bits() != 24 || !a.Is4() || !(a.IsPrivate() || a.IsLoopback()) {
			return nil, errors.New("scan: only private /24 subnets")
		}
		b := p.Masked().Addr().As4()
		for i := 1; i <= 254; i++ {
			b[3] = byte(i)
			hosts = append(hosts, netip.AddrFrom4(b))
		}
	}
	var (
		mu    sync.Mutex
		found []Found
		wg    sync.WaitGroup
		sem   = make(chan struct{}, parallelism)
	)
	for _, h := range hosts {
		if ctx.Err() != nil {
			break
		}
		sem <- struct{}{}
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() { <-sem }()
			addr := netip.AddrPortFrom(h, uint16(port)).String()
			if s := tcp9100.Probe(ctx, addr, t); s != tcp9100.Offline {
				mu.Lock()
				found = append(found, Found{IP: h, Status: s})
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	sort.Slice(found, func(i, j int) bool { return found[i].IP.Less(found[j].IP) })
	return found, ctx.Err()
}
