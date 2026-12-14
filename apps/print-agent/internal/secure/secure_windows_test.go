//go:build windows

package secure

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// C2 §9.2 (RT-10): device_api_token at rest via DPAPI CryptProtectData.
func TestDPAPIRoundTrip(t *testing.T) {
	token := []byte("bvr_dev_" + strings.Repeat("A1b2C3d4", 6))
	blob, err := Protect(token)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(blob, token) || len(blob) < len(token) {
		t.Fatal("the blob must not hold the token in clear")
	}
	got, err := Unprotect(blob)
	if err != nil || !bytes.Equal(got, token) {
		t.Fatalf("round trip: %q %v", got, err)
	}
}

func TestDPAPIRejectsTamperAndForeignBlobs(t *testing.T) {
	blob, err := Protect([]byte("bvr_dev_tokentokentokentokentokentoken"))
	if err != nil {
		t.Fatal(err)
	}
	bad := append([]byte(nil), blob...)
	bad[len(bad)-5] ^= 0xff
	if _, err := Unprotect(bad); err == nil {
		t.Fatal("a tampered blob must not decrypt")
	}
	if _, err := Unprotect([]byte("not a dpapi blob at all")); err == nil {
		t.Fatal("garbage must not decrypt")
	}
	if _, err := Unprotect(nil); err == nil {
		t.Fatal("an empty blob must not decrypt")
	}
	// A blob made by another program (no BVR entropy) is refused: the entropy binds it to this agent.
	other, err := protectWith([]byte("bvr_dev_tokentokentokentokentokentoken"), nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Unprotect(other); err == nil {
		t.Fatal("a blob without the agent entropy must not decrypt")
	}
}

func icacls(t *testing.T, args ...string) {
	t.Helper()
	if out, err := exec.Command("icacls", args...).CombinedOutput(); err != nil {
		t.Fatalf("icacls %v: %v %s", args, err, out)
	}
}

// RT-10: config.json must not be readable by Everyone, Authenticated Users or Users.
func TestConfigACLCheck(t *testing.T) {
	dir := t.TempDir()
	locked := filepath.Join(dir, "config.json")
	if err := os.WriteFile(locked, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	// The commissioning script's shape: no inheritance, SYSTEM + Administrators + the Counter user.
	icacls(t, locked, "/inheritance:r", "/grant:r", "*S-1-5-18:F", "*S-1-5-32-544:F", os.Getenv("USERNAME")+":M")
	if err := CheckNotWorldReadable(locked); err != nil {
		t.Fatalf("a locked file must pass: %v", err)
	}
	for _, sid := range []string{"*S-1-1-0", "*S-1-5-11", "*S-1-5-32-545"} { // Everyone, Authenticated Users, Users
		f := filepath.Join(dir, strings.Trim(sid, "*")+".json")
		os.WriteFile(f, []byte("{}"), 0o600)
		icacls(t, f, "/inheritance:r", "/grant:r", os.Getenv("USERNAME")+":F", sid+":R")
		if err := CheckNotWorldReadable(f); err == nil {
			t.Errorf("%s can read the file: must fail", sid)
		}
	}
	// A deny entry for Everyone is not a grant.
	denied := filepath.Join(dir, "denied.json")
	os.WriteFile(denied, []byte("{}"), 0o600)
	icacls(t, denied, "/inheritance:r", "/grant:r", os.Getenv("USERNAME")+":F", "/deny", "*S-1-1-0:R")
	if err := CheckNotWorldReadable(denied); err != nil {
		t.Fatalf("a deny entry must not fail the check: %v", err)
	}
	if err := CheckNotWorldReadable(filepath.Join(dir, "missing.json")); err == nil {
		t.Fatal("a missing file must fail")
	}
}
