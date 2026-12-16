// Package updater is the print agent's signed self-update (C2:L667, RT-06, RT-10, BD-95). At start and at 03:30
// IST it fetches the manifest, and installs a release only if all of these hold:
//   - the Ed25519 signature over version, URL and SHA-256 verifies with the agent's public key;
//   - the version is strictly newer (SemVer; older is errDowngradeBlocked, AT-05);
//   - the download matches the signed SHA-256;
//   - the new binary's --self-check prints exactly that version.
//
// It then swaps agent.exe -> agent.old.exe and agent.new.exe -> agent.exe (rolling back if the second step fails),
// starts the new binary detached with --wait-parent-pid, and asks the agent to exit.
package updater

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata" // Asia/Kolkata without relying on the host's zone database

	"golang.org/x/mod/semver"
)

// Manifest is the JSON at update_manifest_url (BD-95).
type Manifest struct {
	Version   string `json:"version"`   // strict MAJOR.MINOR.PATCH
	URL       string `json:"url"`       // https download of the .exe
	SHA256    string `json:"sha256"`    // lowercase hex of the .exe
	Signature string `json:"signature"` // base64 Ed25519 over signedBytes()
}

// signedBytes is the exact message the release key signs: a domain tag and every field that decides what runs.
func (m Manifest) signedBytes() []byte {
	return []byte("nagaraju-print-agent-update/v1\nversion=" + m.Version + "\nurl=" + m.URL + "\nsha256=" + m.SHA256 + "\n")
}

// Result of one check.
type Result int

const (
	Refused   Result = iota // an error explains why; nothing changed
	UpToDate                // the manifest is not newer
	Installed               // swapped and relaunched: the caller must exit now
)

var errDowngradeBlocked = errors.New("updater: manifest version is older than the running agent (downgrade blocked)")

// ErrDowngradeBlocked is exported for callers that log it.
var ErrDowngradeBlocked = errDowngradeBlocked

const (
	maxManifest = 64 << 10
	MaxBinary   = 64 << 20
)

var (
	strictVersion = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`)
	hexSHA256     = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

// Updater checks and installs releases.
type Updater struct {
	ManifestURL string
	Key         ed25519.PublicKey
	Current     string // the running Version
	ExePath     string // the running agent.exe
	HTTP        *http.Client
	Log         *slog.Logger
	// SelfCheck runs the downloaded binary's --self-check and returns the version it prints.
	SelfCheck func(ctx context.Context, path string) (string, error)
	// Relaunch starts exe detached with args.
	Relaunch func(exe string, args ...string) error
	PID      int

	rename func(from, to string) error // tests inject failures
}

// Check runs one update check.
func (u *Updater) Check(ctx context.Context) (Result, error) {
	if len(u.Key) != ed25519.PublicKeySize {
		return Refused, errors.New("updater: no release public key")
	}
	m, err := u.fetchManifest(ctx)
	if err != nil {
		return Refused, err
	}
	if err := verifyManifest(u.Key, m); err != nil {
		return Refused, err
	}
	switch c := semver.Compare("v"+m.Version, "v"+u.Current); {
	case !semver.IsValid("v" + u.Current):
		return Refused, fmt.Errorf("updater: running version %q is not SemVer", u.Current)
	case c < 0:
		return Refused, errDowngradeBlocked
	case c == 0:
		return UpToDate, nil
	}
	dir := filepath.Dir(u.ExePath)
	newPath := filepath.Join(dir, "agent.new.exe")
	if err := u.download(ctx, m, newPath); err != nil {
		os.Remove(newPath)
		return Refused, err
	}
	got, err := u.SelfCheck(ctx, newPath)
	if err != nil || strings.TrimSpace(got) != m.Version {
		os.Remove(newPath)
		return Refused, fmt.Errorf("updater: self-check of %s failed (reported %q): %v", m.Version, strings.TrimSpace(got), err)
	}
	if err := u.swap(newPath); err != nil {
		os.Remove(newPath)
		return Refused, err
	}
	if err := u.Relaunch(u.ExePath, "--wait-parent-pid", strconv.Itoa(u.PID)); err != nil {
		// The new binary is in place; Task Scheduler's restart (PT1M) brings it up if this process ends.
		return Refused, fmt.Errorf("updater: installed %s but could not start it: %w", m.Version, err)
	}
	u.Log.Info("update installed, restarting", "from", u.Current, "to", m.Version)
	return Installed, nil
}

// verifyManifest is the signature and format check (BD-95 a, b). The release signer is tools/sign-agent-manifest.mjs;
// TestNodeSignedManifestFixture runs its output through this function.
func verifyManifest(key ed25519.PublicKey, m Manifest) error {
	sig, err := base64.StdEncoding.DecodeString(m.Signature)
	if err != nil || !ed25519.Verify(key, m.signedBytes(), sig) {
		return errors.New("updater: manifest signature does not verify")
	}
	if !strictVersion.MatchString(m.Version) || !hexSHA256.MatchString(m.SHA256) {
		return errors.New("updater: manifest version or sha256 malformed")
	}
	return nil
}

func (u *Updater) client() *http.Client {
	c := *u.HTTP
	c.Timeout = 5 * time.Minute
	c.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if req.URL.Scheme != "https" || len(via) > 3 {
			return errors.New("updater: redirect refused")
		}
		return nil
	}
	return &c
}

func (u *Updater) get(ctx context.Context, raw string) (*http.Response, error) {
	p, err := url.Parse(raw)
	if err != nil || p.Scheme != "https" || p.Host == "" || p.User != nil {
		return nil, errors.New("updater: only plain https URLs")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, raw, nil)
	if err != nil {
		return nil, err
	}
	resp, err := u.client().Do(req)
	if err != nil {
		return nil, fmt.Errorf("updater: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		return nil, fmt.Errorf("updater: %s answered %d", p.Host, resp.StatusCode)
	}
	return resp, nil
}

func (u *Updater) fetchManifest(ctx context.Context) (Manifest, error) {
	resp, err := u.get(ctx, u.ManifestURL)
	if err != nil {
		return Manifest{}, err
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, maxManifest+1))
	if err != nil || len(b) > maxManifest {
		return Manifest{}, errors.New("updater: manifest too large or unreadable")
	}
	return parseManifest(b)
}

// parseManifest is strict JSON: the four keys only, nothing after the object (BD-95 a).
func parseManifest(b []byte) (Manifest, error) {
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	var m Manifest
	if err := dec.Decode(&m); err != nil {
		return Manifest{}, errors.New("updater: manifest is not the expected JSON")
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return Manifest{}, errors.New("updater: trailing data after the manifest")
	}
	return m, nil
}

func (u *Updater) download(ctx context.Context, m Manifest, dst string) error {
	resp, err := u.get(ctx, m.URL)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	f, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o755)
	if err != nil {
		return fmt.Errorf("updater: %w", err)
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(resp.Body, MaxBinary+1))
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return fmt.Errorf("updater: download: %w", err)
	}
	if n > MaxBinary {
		return errors.New("updater: release binary too large")
	}
	if hex.EncodeToString(h.Sum(nil)) != m.SHA256 {
		return errors.New("updater: downloaded binary does not match the signed sha256")
	}
	return nil
}

// swap renames agent.exe -> agent.old.exe, then agent.new.exe -> agent.exe. Windows allows renaming a running
// executable. If the second rename fails the first is undone, so agent.exe always exists.
func (u *Updater) swap(newPath string) error {
	rename := u.rename
	if rename == nil {
		rename = os.Rename
	}
	oldPath := filepath.Join(filepath.Dir(u.ExePath), "agent.old.exe")
	os.Remove(oldPath) // a leftover from the previous update
	if err := rename(u.ExePath, oldPath); err != nil {
		return fmt.Errorf("updater: swap: %w", err)
	}
	if err := rename(newPath, u.ExePath); err != nil {
		if rerr := rename(oldPath, u.ExePath); rerr != nil {
			return fmt.Errorf("updater: swap failed (%v) and rollback failed: %w", err, rerr)
		}
		return fmt.Errorf("updater: swap: %w", err)
	}
	return nil
}

// CleanupOld deletes agent.old.exe once the new agent has been healthy (C2:L667: after a healthy 15 s boot).
func CleanupOld(ctx context.Context, exePath string, healthy <-chan struct{}, log *slog.Logger) {
	old := filepath.Join(filepath.Dir(exePath), "agent.old.exe")
	if _, err := os.Stat(old); err != nil {
		return
	}
	select {
	case <-ctx.Done():
		return
	case <-healthy:
	}
	if err := os.Remove(old); err != nil && !errors.Is(err, os.ErrNotExist) {
		log.Warn("could not delete agent.old.exe", "error", err.Error())
	}
}

var kolkata = func() *time.Location {
	l, err := time.LoadLocation("Asia/Kolkata")
	if err != nil {
		panic(err) // embedded tzdata always has it
	}
	return l
}()

// NextRun is the next 03:30 Asia/Kolkata strictly after now.
func NextRun(now time.Time) time.Time {
	n := now.In(kolkata)
	at := time.Date(n.Year(), n.Month(), n.Day(), 3, 30, 0, 0, kolkata)
	if !at.After(n) {
		at = at.AddDate(0, 0, 1)
	}
	return at
}

// Run checks at start and every day at 03:30 IST until ctx ends; after an install it calls restart and returns.
func (u *Updater) Run(ctx context.Context, restart func()) {
	for {
		res, err := u.Check(ctx)
		switch {
		case res == Installed:
			restart()
			return
		case errors.Is(err, errDowngradeBlocked):
			u.Log.Error("update refused", "error", err.Error())
		case err != nil && ctx.Err() == nil:
			u.Log.Warn("update check failed", "error", err.Error())
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Until(NextRun(time.Now()))):
		}
	}
}

// ExecSelfCheck runs "<path> --self-check" with a 15 s limit and returns its first output line.
func ExecSelfCheck(ctx context.Context, path string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, path, "--self-check").Output()
	line, _, _ := strings.Cut(string(out), "\n")
	return line, err
}

// ExecDetached starts exe with args and does not wait for it.
func ExecDetached(exe string, args ...string) error {
	cmd := exec.Command(exe, args...)
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}
