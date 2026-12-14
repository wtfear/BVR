//go:build windows

// Package secure keeps the device token encrypted at rest with Windows DPAPI and checks that config.json is not
// readable by other local users (C2 §9.2, RT-10).
package secure

import (
	"errors"
	"fmt"
	"unsafe"

	"golang.org/x/sys/windows"
)

// entropy binds a blob to this agent: another program protecting data for the same user cannot produce a blob
// that this agent accepts, and this agent's blob does not decrypt without it.
var entropy = []byte("NagarajuPrintAgent/device_api_token/v1")

// Protect encrypts for the current Windows user (user scope, not machine scope: the agent runs as the Counter user
// at logon, C2:L640), with no UI.
func Protect(plain []byte) ([]byte, error) { return protectWith(plain, entropy) }

func protectWith(plain, ent []byte) ([]byte, error) {
	if len(plain) == 0 {
		return nil, errors.New("dpapi: nothing to protect")
	}
	in := blob(plain)
	var out windows.DataBlob
	if err := windows.CryptProtectData(&in, nil, entropyBlob(ent), 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out); err != nil {
		return nil, fmt.Errorf("dpapi: protect: %w", err)
	}
	return take(out), nil
}

// Unprotect decrypts a blob made by Protect for the same Windows user.
func Unprotect(b []byte) ([]byte, error) {
	if len(b) == 0 {
		return nil, errors.New("dpapi: empty blob")
	}
	in := blob(b)
	var out windows.DataBlob
	if err := windows.CryptUnprotectData(&in, nil, entropyBlob(entropy), 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out); err != nil {
		return nil, fmt.Errorf("dpapi: unprotect: %w", err)
	}
	return take(out), nil
}

func blob(b []byte) windows.DataBlob { return windows.DataBlob{Size: uint32(len(b)), Data: &b[0]} }

func entropyBlob(e []byte) *windows.DataBlob {
	if len(e) == 0 {
		return nil
	}
	b := blob(e)
	return &b
}

// take copies DPAPI's LocalAlloc'd output into Go memory, wipes it and frees it.
func take(out windows.DataBlob) []byte {
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.Data)))
	src := unsafe.Slice(out.Data, out.Size)
	res := append([]byte(nil), src...)
	clear(src)
	return res
}

// CheckNotWorldReadable fails if Everyone, Authenticated Users or BUILTIN\Users are granted read on path, or if the
// file has no DACL at all (which grants everyone everything).
func CheckNotWorldReadable(path string) error {
	sd, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return fmt.Errorf("acl: %w", err)
	}
	dacl, _, err := sd.DACL()
	if err != nil || dacl == nil {
		return errors.New("acl: the file has no DACL, so every local user can read it")
	}
	const read = windows.FILE_READ_DATA | windows.GENERIC_READ | windows.GENERIC_ALL
	for i := uint32(0); i < uint32(dacl.AceCount); i++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if err := windows.GetAce(dacl, i, &ace); err != nil {
			return fmt.Errorf("acl: %w", err)
		}
		if ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE || ace.Mask&read == 0 {
			continue
		}
		sid := (*windows.SID)(unsafe.Pointer(&ace.SidStart))
		for _, w := range []windows.WELL_KNOWN_SID_TYPE{windows.WinWorldSid, windows.WinAuthenticatedUserSid, windows.WinBuiltinUsersSid} {
			if sid.IsWellKnown(w) {
				return fmt.Errorf("acl: %s can read the file; run the commissioning icacls step (RT-10)", sid.String())
			}
		}
	}
	return nil
}
