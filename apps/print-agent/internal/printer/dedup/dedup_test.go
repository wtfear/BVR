package dedup

import (
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
)

// C2:L658: both pipelines share a mutex-protected, fsynced printed_job_ids.json ring of 1,000 entries, checked
// before printing and written before PRINT_ACK, so a job the server resends after a reconnect never prints twice.

func TestRememberSurvivesRestart(t *testing.T) {
	p := filepath.Join(t.TempDir(), "printed_job_ids.json")
	r, err := Open(p, 1000)
	if err != nil {
		t.Fatal(err)
	}
	if r.Seen("job-1") {
		t.Fatal("a new ring has seen nothing")
	}
	if err := r.Remember("job-1"); err != nil {
		t.Fatal(err)
	}
	r2, err := Open(p, 1000)
	if err != nil {
		t.Fatal(err)
	}
	if !r2.Seen("job-1") {
		t.Fatal("a printed job must still be known after a restart")
	}
}

func TestKeepsTheNewestThousand(t *testing.T) {
	p := filepath.Join(t.TempDir(), "printed_job_ids.json")
	r, _ := Open(p, 1000)
	for i := 0; i < 1005; i++ {
		if err := r.Remember(fmt.Sprintf("job-%04d", i)); err != nil {
			t.Fatal(err)
		}
	}
	r2, _ := Open(p, 1000)
	if r2.Len() != 1000 {
		t.Fatalf("len %d, want 1000", r2.Len())
	}
	for i := 0; i < 5; i++ {
		if r2.Seen(fmt.Sprintf("job-%04d", i)) {
			t.Fatalf("job-%04d is older than the newest 1,000 and must be gone", i)
		}
	}
	if !r2.Seen("job-0005") || !r2.Seen("job-1004") {
		t.Fatal("the newest 1,000 must all be kept")
	}
}

func TestRememberingTwiceKeepsOneEntry(t *testing.T) {
	r, _ := Open(filepath.Join(t.TempDir(), "ids.json"), 3)
	for _, id := range []string{"a", "b", "a", "c"} {
		_ = r.Remember(id)
	}
	if r.Len() != 3 || !r.Seen("a") || !r.Seen("b") || !r.Seen("c") {
		t.Fatalf("a repeat must not push out another id: len %d", r.Len())
	}
}

func TestCorruptOrMissingFileStartsEmptyAndIsRepaired(t *testing.T) {
	p := filepath.Join(t.TempDir(), "ids.json")
	if err := os.WriteFile(p, []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	r, err := Open(p, 10)
	if err != nil {
		t.Fatalf("a damaged ring must not stop printing: %v", err)
	}
	if r.Len() != 0 {
		t.Fatal("a damaged ring starts empty")
	}
	if err := r.Remember("x"); err != nil {
		t.Fatal(err)
	}
	r2, err := Open(p, 10)
	if err != nil || !r2.Seen("x") {
		t.Fatalf("the next write repairs the file: %v", err)
	}
}

func TestNoTempFileLeftBehind(t *testing.T) {
	dir := t.TempDir()
	r, _ := Open(filepath.Join(dir, "ids.json"), 10)
	_ = r.Remember("a")
	entries, _ := os.ReadDir(dir)
	if len(entries) != 1 {
		t.Fatalf("the atomic write must leave only the ring file, found %d entries", len(entries))
	}
}

// Both printer goroutines share one ring (C2:L658): concurrent Remember/Seen must neither race nor lose an id.
func TestSharedByBothPipelines(t *testing.T) {
	p := filepath.Join(t.TempDir(), "ids.json")
	r, _ := Open(p, 1000)
	var wg sync.WaitGroup
	for w := 0; w < 2; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			for i := 0; i < 100; i++ {
				id := fmt.Sprintf("w%d-%d", w, i)
				if err := r.Remember(id); err != nil {
					t.Error(err)
				}
				if !r.Seen(id) {
					t.Errorf("%s not seen right after Remember", id)
				}
			}
		}(w)
	}
	wg.Wait()
	r2, _ := Open(p, 1000)
	if r2.Len() != 200 {
		t.Fatalf("len after a restart %d, want 200", r2.Len())
	}
}
