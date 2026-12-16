//go:build !windows

package instance

// Acquire is a no-op off Windows (the agent runs only on the Counter PC; other builds are for tests).
func Acquire(string) (func(), error) { return func() {}, nil }
