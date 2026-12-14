// Package config loads and validates %ProgramData%\NagarajuPrintAgent\config.json (DX §4.4 L133-150).
//
// The file is hand-edited during commissioning, so it is strict: an unknown key or trailing data is an
// error, never silently ignored. Errors name the field and never echo a token.
package config

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
)

// WSSPath is the only endpoint the agent talks to (#84, C2 §6.3 L476).
const WSSPath = "/api/wss/print-agent"

// File is the JSON shape of config.json, field for field as DX §4.4 shows it.
type File struct {
	WSSURL                 string `json:"wss_url"`
	CounterBillIP          string `json:"counter_bill_ip"`
	CounterBillPort        int    `json:"counter_bill_port"`
	KitchenKotIP           string `json:"kitchen_kot_ip"`
	KitchenKotPort         int    `json:"kitchen_kot_port"`
	DeviceAPITokenDPAPIB64 string `json:"device_api_token_dpapi_b64"`
	DevPlaintextToken      string `json:"dev_plaintext_token"`
	UpdateManifestURL      string `json:"update_manifest_url"`
	AgentEd25519PublicKey  string `json:"agent_ed25519_public_key"`
}

// Printer is one raw :9100 ESC/POS printer on the restaurant LAN.
type Printer struct {
	IP   netip.Addr
	Port int
}

// Addr is the host:port to dial.
func (p Printer) Addr() string { return net.JoinHostPort(p.IP.String(), strconv.Itoa(p.Port)) }

// Config is a validated File.
type Config struct {
	WSSURL            *url.URL
	CounterBill       Printer
	KitchenKot        Printer
	TokenDPAPI        []byte // DPAPI blob, decrypted by the Windows token store (3.7d)
	DevPlaintextToken string // dev only: allowed with a loopback ws:// URL
	UpdateManifestURL *url.URL
	UpdatePublicKey   []byte // Ed25519, 32 bytes; nil = updates off
}

// DefaultPath is %ProgramData%\NagarajuPrintAgent\config.json (C2:L640).
func DefaultPath() string {
	base := os.Getenv("ProgramData")
	if base == "" {
		base = `C:\ProgramData`
	}
	return filepath.Join(base, "NagarajuPrintAgent", "config.json")
}

// Load reads and validates the file at path.
func Load(path string) (*Config, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("config: read %s: %w", path, err)
	}
	return Parse(raw)
}

// Parse validates the JSON body of a config file.
func Parse(raw []byte) (*Config, error) {
	f, err := decode(raw)
	if err != nil {
		return nil, err
	}
	return f.validate()
}

func decode(raw []byte) (File, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	var f File
	if err := dec.Decode(&f); err != nil {
		return File{}, fmt.Errorf("config: %w", err)
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return File{}, errors.New("config: trailing data after the JSON object")
	}
	return f, nil
}

// Update changes config.json from the loopback UI (3.7d2): it reads the file strictly, applies change, validates
// the whole result, then replaces the file atomically (temp file in the same folder, fsync, rename), so a crash
// or a bad value never leaves a half-written or invalid config. It returns the validated result.
func Update(path string, change func(*File)) (*Config, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("config: read %s: %w", path, err)
	}
	f, err := decode(raw)
	if err != nil {
		return nil, err
	}
	change(&f)
	c, err := f.validate()
	if err != nil {
		return nil, err
	}
	out, err := json.MarshalIndent(f, "", "  ")
	if err != nil {
		return nil, err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".config-*.tmp")
	if err != nil {
		return nil, fmt.Errorf("config: %w", err)
	}
	defer os.Remove(tmp.Name()) // a no-op after the rename
	if _, err = tmp.Write(append(out, '\n')); err == nil {
		err = tmp.Sync()
	}
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmp.Name(), path)
	}
	if err != nil {
		return nil, fmt.Errorf("config: write %s: %w", path, err)
	}
	return c, nil
}

// ValidPrinterIP applies the printer rule (C2:L667, RT-05): IPv4 on the private LAN, or loopback for the dev mock.
func ValidPrinterIP(ip string) (netip.Addr, bool) {
	a, err := netip.ParseAddr(ip)
	if err != nil || !a.Is4() || !(a.IsLoopback() || a.IsPrivate()) {
		return netip.Addr{}, false
	}
	return a, true
}

func (f File) validate() (*Config, error) {
	c := &Config{}
	u, err := url.Parse(f.WSSURL)
	if err != nil || u.Host == "" || u.Path != WSSPath || u.RawQuery != "" || u.Fragment != "" || u.User != nil {
		return nil, fmt.Errorf("config: wss_url must be ws(s)://host%s with no query", WSSPath)
	}
	loopbackURL := isLoopbackHost(u.Hostname())
	switch {
	case u.Scheme == "wss":
	case u.Scheme == "ws" && loopbackURL:
	case u.Scheme == "ws":
		return nil, errors.New("config: wss_url must use wss:// unless it points at this machine (the token is in the header)")
	default:
		return nil, errors.New("config: wss_url scheme must be ws or wss")
	}
	c.WSSURL = u

	if c.CounterBill, err = printer("counter_bill", f.CounterBillIP, f.CounterBillPort); err != nil {
		return nil, err
	}
	if c.KitchenKot, err = printer("kitchen_kot", f.KitchenKotIP, f.KitchenKotPort); err != nil {
		return nil, err
	}

	if f.DeviceAPITokenDPAPIB64 != "" {
		if c.TokenDPAPI, err = base64.StdEncoding.DecodeString(f.DeviceAPITokenDPAPIB64); err != nil || len(c.TokenDPAPI) == 0 {
			return nil, errors.New("config: device_api_token_dpapi_b64 is not valid Base64")
		}
	}
	if f.DevPlaintextToken != "" {
		if !ValidToken(f.DevPlaintextToken) {
			return nil, errors.New("config: dev_plaintext_token must be 32-256 characters of A-Z a-z 0-9 . _ ~ - (the server's token rule)")
		}
		// RT-10: a plaintext token at rest is a dev convenience; it must never reach a remote server.
		if !(u.Scheme == "ws" && loopbackURL) {
			return nil, errors.New("config: dev_plaintext_token is allowed only with a loopback ws:// wss_url; use the DPAPI token")
		}
		c.DevPlaintextToken = f.DevPlaintextToken
	}
	if c.TokenDPAPI == nil && c.DevPlaintextToken == "" {
		return nil, errors.New("config: no device token (device_api_token_dpapi_b64 is empty)")
	}

	if f.UpdateManifestURL != "" {
		m, err := url.Parse(f.UpdateManifestURL)
		if err != nil || m.Scheme != "https" || m.Host == "" || m.User != nil {
			return nil, errors.New("config: update_manifest_url must be an https:// URL")
		}
		c.UpdateManifestURL = m
	}
	if f.AgentEd25519PublicKey != "" {
		k, err := base64.StdEncoding.DecodeString(f.AgentEd25519PublicKey)
		if err != nil || len(k) != 32 {
			return nil, errors.New("config: agent_ed25519_public_key must be 32 bytes, Base64")
		}
		c.UpdatePublicKey = k
	}
	return c, nil
}

// printer accepts an IPv4 literal on loopback (the dev mock) or RFC 1918 private space (C2:L667, RT-05).
func printer(name, ip string, port int) (Printer, error) {
	a, ok := ValidPrinterIP(ip)
	if !ok {
		return Printer{}, fmt.Errorf("config: %s_ip must be an IPv4 address on the private LAN (10/8, 172.16/12, 192.168/16) or loopback", name)
	}
	if port < 1 || port > 65535 {
		return Printer{}, fmt.Errorf("config: %s_port must be 1-65535", name)
	}
	return Printer{IP: a, Port: port}, nil
}

func isLoopbackHost(h string) bool {
	if h == "localhost" {
		return true
	}
	a, err := netip.ParseAddr(h)
	return err == nil && a.IsLoopback()
}

// tokenRe is the hub's rule (apps/api/src/realtime/printWssHub.ts TOKEN): a token outside it can never
// authenticate, and it keeps CR/LF and spaces out of the Authorization header.
var tokenRe = regexp.MustCompile(`^[A-Za-z0-9._~-]{32,256}$`)

// ValidToken reports whether s can be a device API token.
func ValidToken(s string) bool { return tokenRe.MatchString(s) }
