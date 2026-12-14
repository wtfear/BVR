package config

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// DX §4.4 L133-150 (schema and dev values; the sample token is lengthened to the hub's 32-char minimum, BD-94 n), C2:L667 (printer IPs: private LAN only, RT-05), BD-93.
const devJSON = `{
  "wss_url": "ws://127.0.0.1:3000/api/wss/print-agent",
  "counter_bill_ip": "127.0.0.1",
  "counter_bill_port": 9100,
  "kitchen_kot_ip": "127.0.0.1",
  "kitchen_kot_port": 9101,
  "device_api_token_dpapi_b64": "",
  "dev_plaintext_token": "dev_st13_print_token_local_only_0001",
  "update_manifest_url": "",
  "agent_ed25519_public_key": ""
}`

func write(t *testing.T, body string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "config.json")
	if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestLoadDevConfig(t *testing.T) {
	c, err := Load(write(t, devJSON))
	if err != nil {
		t.Fatalf("dev config refused: %v", err)
	}
	if c.CounterBill.Addr() != "127.0.0.1:9100" || c.KitchenKot.Addr() != "127.0.0.1:9101" {
		t.Fatalf("printer addresses: %s / %s", c.CounterBill.Addr(), c.KitchenKot.Addr())
	}
	if c.DevPlaintextToken != "dev_st13_print_token_local_only_0001" {
		t.Fatal("dev token not read")
	}
}

func TestProductionShape(t *testing.T) {
	body := strings.NewReplacer(
		`ws://127.0.0.1:3000`, `wss://order.example.test`,
		`"counter_bill_ip": "127.0.0.1"`, `"counter_bill_ip": "192.168.1.200"`,
		`"kitchen_kot_ip": "127.0.0.1"`, `"kitchen_kot_ip": "192.168.1.201"`,
		`"kitchen_kot_port": 9101`, `"kitchen_kot_port": 9100`,
		`"dev_plaintext_token": "dev_st13_print_token_local_only_0001"`, `"dev_plaintext_token": ""`,
		`"device_api_token_dpapi_b64": ""`, `"device_api_token_dpapi_b64": "`+base64.StdEncoding.EncodeToString([]byte("dpapi blob"))+`"`,
		`"update_manifest_url": ""`, `"update_manifest_url": "https://order.example.test/agent/latest.json"`,
		`"agent_ed25519_public_key": ""`, `"agent_ed25519_public_key": "`+base64.StdEncoding.EncodeToString(make([]byte, 32))+`"`,
	).Replace(devJSON)
	if _, err := Load(write(t, body)); err != nil {
		t.Fatalf("production config refused: %v", err)
	}
}

func TestRefusals(t *testing.T) {
	cases := []struct{ name, from, to, want string }{
		// RT-05: a printer must be on the private LAN (or loopback for the dev mock), never a public host.
		{"public printer IP", `"counter_bill_ip": "127.0.0.1"`, `"counter_bill_ip": "8.8.8.8"`, "counter_bill_ip"},
		{"hostname printer", `"kitchen_kot_ip": "127.0.0.1"`, `"kitchen_kot_ip": "printer.example.com"`, "kitchen_kot_ip"},
		{"link-local printer", `"kitchen_kot_ip": "127.0.0.1"`, `"kitchen_kot_ip": "169.254.1.5"`, "kitchen_kot_ip"},
		{"172.32 is public", `"counter_bill_ip": "127.0.0.1"`, `"counter_bill_ip": "172.32.0.1"`, "counter_bill_ip"},
		{"IPv6 printer", `"counter_bill_ip": "127.0.0.1"`, `"counter_bill_ip": "fd00::1"`, "counter_bill_ip"},
		{"port zero", `"counter_bill_port": 9100`, `"counter_bill_port": 0`, "counter_bill_port"},
		{"port too big", `"kitchen_kot_port": 9101`, `"kitchen_kot_port": 70000`, "kitchen_kot_port"},
		// The token travels in the Authorization header: plain ws:// only to this machine.
		{"ws to a remote host", `ws://127.0.0.1:3000`, `ws://order.example.test`, "wss_url"},
		{"http scheme", `ws://127.0.0.1:3000`, `http://127.0.0.1:3000`, "wss_url"},
		{"wrong path", `/api/wss/print-agent`, `/api/sse/stream`, "wss_url"},
		{"query in url", `/api/wss/print-agent"`, `/api/wss/print-agent?token=x"`, "wss_url"},
		// A plaintext token is a dev convenience only; production must use DPAPI (RT-10).
		{"dev token with remote wss", `ws://127.0.0.1:3000`, `wss://order.example.test`, "dev_plaintext_token"},
		{"no token at all", `"dev_plaintext_token": "dev_st13_print_token_local_only_0001"`, `"dev_plaintext_token": ""`, "token"},
		{"manifest over http", `"update_manifest_url": ""`, `"update_manifest_url": "http://order.example.test/latest.json"`, "update_manifest_url"},
		{"short public key", `"agent_ed25519_public_key": ""`, `"agent_ed25519_public_key": "AAAA"`, "agent_ed25519_public_key"},
		// A typo in a hand-edited file must not be silently ignored.
		{"unknown key", `"update_manifest_url": ""`, `"update_manifest_url": "", "kitchen_ip": "192.168.1.201"`, "kitchen_ip"},
		{"trailing data", `"agent_ed25519_public_key": ""
}`, `"agent_ed25519_public_key": ""
} {}`, "trailing"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			body := strings.Replace(devJSON, tc.from, tc.to, 1)
			if body == devJSON {
				t.Fatalf("fixture did not change: %q", tc.from)
			}
			_, err := Load(write(t, body))
			if err == nil {
				t.Fatalf("accepted; want an error naming %q", tc.want)
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("error %q does not name %q", err, tc.want)
			}
		})
	}
}

func TestErrorsNeverEchoTheToken(t *testing.T) {
	body := strings.Replace(devJSON, `ws://127.0.0.1:3000`, `wss://order.example.test`, 1)
	_, err := Load(write(t, body))
	if err == nil || strings.Contains(err.Error(), "dev_st13_print_token_local_only_0001") {
		t.Fatalf("error must exist and must not contain the token: %v", err)
	}
}

func TestMissingFile(t *testing.T) {
	if _, err := Load(filepath.Join(t.TempDir(), "nope.json")); err == nil {
		t.Fatal("a missing config must be an error")
	}
}

// The token travels in the Authorization header, so plain ws:// may only reach this machine. Checked on a
// DPAPI-token config, so the dev-token rule cannot be what refuses it.
func TestPlainWsOnlyToLoopback(t *testing.T) {
	dpapi := strings.NewReplacer(
		`"dev_plaintext_token": "dev_st13_print_token_local_only_0001"`, `"dev_plaintext_token": ""`,
		`"device_api_token_dpapi_b64": ""`, `"device_api_token_dpapi_b64": "`+base64.StdEncoding.EncodeToString([]byte("dpapi blob"))+`"`,
	).Replace(devJSON)
	for _, host := range []string{"127.0.0.1:3000", "localhost:3000", "[::1]:3000"} {
		if _, err := Load(write(t, strings.Replace(dpapi, "127.0.0.1:3000", host, 1))); err != nil {
			t.Errorf("ws://%s refused: %v", host, err)
		}
	}
	for _, host := range []string{"order.example.test", "192.168.1.10:3000", "localhost.example.test"} {
		_, err := Load(write(t, strings.Replace(dpapi, "127.0.0.1:3000", host, 1)))
		if err == nil || !strings.Contains(err.Error(), "must use wss://") {
			t.Errorf("ws://%s: want the wss:// refusal, got %v", host, err)
		}
	}
}

// The hub accepts only ^Bearer ([A-Za-z0-9._~-]{32,256})$ (printWssHub.ts TOKEN). A token it can never accept
// fails here with a clear message instead of a 401 loop; it also keeps header-breaking bytes out (BD-94 n).
func TestDevTokenMatchesTheHubTokenRule(t *testing.T) {
	for _, tok := range []string{"dev_st13_print_token_local_only", "has space in it but is long enough!!", "line\\nbreak_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", strings.Repeat("a", 257)} {
		body := strings.Replace(devJSON, "dev_st13_print_token_local_only_0001", tok, 1)
		if _, err := Parse([]byte(body)); err == nil || !strings.Contains(err.Error(), "32") {
			t.Errorf("token %q: want a 32-256 character rule error, got %v", tok, err)
		}
	}
	if !ValidToken(strings.Repeat("A", 32)) || !ValidToken(strings.Repeat("z9._~-", 43)[:256]) || ValidToken(strings.Repeat("A", 31)) {
		t.Fatal("ValidToken bounds")
	}
}

// 3.7d2: the loopback UI rewrites config.json through Update: a valid change lands whole, an invalid one leaves the
// file untouched, and no temp file is left behind.
func TestUpdate(t *testing.T) {
	p := write(t, devJSON)
	c, err := Update(p, func(f *File) { f.KitchenKotIP = "192.168.1.201"; f.KitchenKotPort = 9100 })
	if err != nil || c.KitchenKot.Addr() != "192.168.1.201:9100" {
		t.Fatalf("update: %v %+v", err, c)
	}
	again, err := Load(p)
	if err != nil || again.KitchenKot.Addr() != "192.168.1.201:9100" || again.DevPlaintextToken != "dev_st13_print_token_local_only_0001" {
		t.Fatalf("reload: %v", err)
	}
	before, _ := os.ReadFile(p)
	if _, err := Update(p, func(f *File) { f.CounterBillIP = "8.8.8.8" }); err == nil {
		t.Fatal("a public printer IP must be refused")
	}
	after, _ := os.ReadFile(p)
	if string(before) != string(after) {
		t.Fatal("a refused update must not touch the file")
	}
	entries, _ := os.ReadDir(filepath.Dir(p))
	if len(entries) != 1 {
		t.Fatalf("temp files left: %d entries", len(entries))
	}
	if _, ok := ValidPrinterIP("8.8.8.8"); ok {
		t.Fatal("public")
	}
	if _, ok := ValidPrinterIP("172.16.0.9"); !ok {
		t.Fatal("RFC1918")
	}
}
