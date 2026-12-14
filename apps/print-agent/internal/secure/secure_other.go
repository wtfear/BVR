//go:build !windows

// Package secure: DPAPI and NTFS ACLs exist only on Windows; the agent ships for Windows only (C2 §9.2).
package secure

import "errors"

var errNotWindows = errors.New("secure: DPAPI and ACL checks need Windows")

func Protect([]byte) ([]byte, error)     { return nil, errNotWindows }
func Unprotect([]byte) ([]byte, error)   { return nil, errNotWindows }
func CheckNotWorldReadable(string) error { return errNotWindows }
