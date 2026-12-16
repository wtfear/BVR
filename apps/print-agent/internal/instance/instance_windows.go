//go:build windows

package instance

import (
	"errors"

	"golang.org/x/sys/windows"
)

// Acquire creates the named mutex. Its existence is the lock: Windows destroys it when the last handle closes, so a
// crashed agent never leaves a stale lock behind. ERROR_ACCESS_DENIED means another user's agent made it.
func Acquire(name string) (func(), error) {
	n, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return nil, err
	}
	h, err := windows.CreateMutex(nil, false, n)
	if errors.Is(err, windows.ERROR_ALREADY_EXISTS) || errors.Is(err, windows.ERROR_ACCESS_DENIED) {
		if h != 0 {
			windows.CloseHandle(h)
		}
		return nil, ErrAlreadyRunning
	}
	if err != nil {
		return nil, err
	}
	return func() { windows.CloseHandle(h) }, nil
}
