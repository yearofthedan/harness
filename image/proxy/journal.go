package main

import (
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const relogAfter = time.Minute

// journal writes each worker's files. A full file moves to <file>.1, so each takes at most twice `most` bytes.
type journal struct {
	dir  string
	most int64
	now  func() time.Time
	mu   sync.Mutex
	last map[string]time.Time
}

func newJournal(dir string) *journal {
	return &journal{dir: dir, most: 1_000_000, now: time.Now, last: map[string]time.Time{}}
}

type entry struct {
	At       int64   `json:"at"`
	Host     string  `json:"host"`
	Sent     *uint64 `json:"sent,omitempty"`
	Received *uint64 `json:"received,omitempty"`
}

// asked records a host once a minute at most, however often a worker asks for it.
func (j *journal) asked(worker, kind, host string) {
	if worker == "" {
		return
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	now, key := j.now(), worker+" "+kind+" "+host
	if last, found := j.last[key]; found && now.Sub(last) < relogAfter {
		return
	}
	if len(j.last) > 1000 {
		clear(j.last)
	}
	j.last[key] = now
	j.append(worker, kind, entry{At: now.UnixMilli(), Host: host})
}

func (j *journal) closed(worker, host string, sent, received uint64) {
	if worker == "" {
		return
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	j.append(worker, "closed", entry{At: j.now().UnixMilli(), Host: host, Sent: &sent, Received: &received})
}

func (j *journal) append(worker, kind string, e entry) {
	path := filepath.Join(j.dir, worker+"."+kind+".jsonl")
	if info, err := os.Stat(path); err == nil && info.Size() >= j.most {
		if err := os.Rename(path, path+".1"); err != nil {
			log.Print(err)
		}
	}
	line, _ := json.Marshal(e)
	file, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		log.Print(err)
		return
	}
	defer file.Close()
	if _, err := file.Write(append(line, '\n')); err != nil {
		log.Print(err)
	}
}
