package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestVersionAndCheckConfig(t *testing.T) {
	var out, errOut bytes.Buffer
	if code := run([]string{"--version"}, &out, &errOut); code != 0 || strings.TrimSpace(out.String()) != Version {
		t.Fatalf("--version: code %d, out %q", code, out.String())
	}

	good := filepath.Join(t.TempDir(), "config.json")
	body := `{"wss_url":"ws://127.0.0.1:3000/api/wss/print-agent","counter_bill_ip":"127.0.0.1","counter_bill_port":9100,` +
		`"kitchen_kot_ip":"127.0.0.1","kitchen_kot_port":9101,"device_api_token_dpapi_b64":"","dev_plaintext_token":"dev_token_value_here",` +
		`"update_manifest_url":"","agent_ed25519_public_key":""}`
	if err := os.WriteFile(good, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	out.Reset()
	if code := run([]string{"--config", good, "--check-config"}, &out, &errOut); code != 0 || !strings.Contains(out.String(), "config OK") {
		t.Fatalf("--check-config on a good file: code %d, err %q", code, errOut.String())
	}

	errOut.Reset()
	bad := filepath.Join(t.TempDir(), "config.json")
	if err := os.WriteFile(bad, []byte(strings.Replace(body, "127.0.0.1\",\"counter_bill_port", "8.8.8.8\",\"counter_bill_port", 1)), 0o600); err != nil {
		t.Fatal(err)
	}
	if code := run([]string{"--config", bad, "--check-config"}, &out, &errOut); code != 1 || !strings.Contains(errOut.String(), "counter_bill_ip") {
		t.Fatalf("--check-config on a public printer IP: code %d, err %q", code, errOut.String())
	}
}
