// Package dedup is the printed-job ring of C2:L658: the newest 1,000 printed job ids, shared by both printer
// pipelines, written with fsync and an atomic rename before the agent sends PRINT_ACK. The server resends an
// unanswered job after a reconnect with the same job id (BD-74 g); the ring turns that into a re-ACK, not a
// second slip.
package dedup

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
)

// Capacity is the ring size C2:L658 fixes.
const Capacity = 1000

// Ring is safe for concurrent use by both printer pipelines.
type Ring struct {
	mu   sync.Mutex
	path string
	cap  int
	ids  []string // oldest first
	set  map[string]struct{}
}

// Open loads the ring at path. A missing or damaged file starts an empty ring: a lost ring can at worst print a
// resent slip twice, while refusing to start would print nothing at all.
func Open(path string, capacity int) (*Ring, error) {
	if capacity < 1 {
		return nil, errors.New("dedup: capacity must be at least 1")
	}
	r := &Ring{path: path, cap: capacity, set: make(map[string]struct{})}
	raw, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("dedup: read: %w", err)
	}
	var ids []string
	if err == nil && json.Unmarshal(raw, &ids) == nil {
		for _, id := range ids {
			r.add(id)
		}
	}
	return r, nil
}

// Seen reports whether id was printed.
func (r *Ring) Seen(id string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	_, ok := r.set[id]
	return ok
}

// Len is the number of ids kept.
func (r *Ring) Len() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.ids)
}

// Remember records id and persists the ring (fsync + atomic rename) before it returns.
func (r *Ring) Remember(id string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, ok := r.set[id]; ok {
		return nil
	}
	r.add(id)
	return r.persist()
}

func (r *Ring) add(id string) {
	if _, ok := r.set[id]; ok {
		return
	}
	r.ids = append(r.ids, id)
	r.set[id] = struct{}{}
	for len(r.ids) > r.cap {
		delete(r.set, r.ids[0])
		r.ids = r.ids[1:]
	}
}

func (r *Ring) persist() error {
	raw, err := json.Marshal(r.ids)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(r.path), ".printed_job_ids-*.tmp")
	if err != nil {
		return fmt.Errorf("dedup: temp file: %w", err)
	}
	defer os.Remove(tmp.Name()) // a no-op after the rename succeeds
	if _, err := tmp.Write(raw); err != nil {
		tmp.Close()
		return fmt.Errorf("dedup: write: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return fmt.Errorf("dedup: fsync: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("dedup: close: %w", err)
	}
	if err := os.Rename(tmp.Name(), r.path); err != nil {
		return fmt.Errorf("dedup: rename: %w", err)
	}
	return nil
}
