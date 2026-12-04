package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/wlingze/intentflow/internal/serve"
)

func startDirWatcher(t *testing.T, source *dirIndexSource) (<-chan serve.DirDelta, func()) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	events, unsubscribe := source.Subscribe(ctx)
	watcher, err := newDirIndexWatcher(source)
	if err != nil {
		cancel()
		unsubscribe()
		t.Fatalf("newDirIndexWatcher: %v", err)
	}
	watcher.debounce = 100 * time.Millisecond
	go watcher.Run(ctx)
	t.Cleanup(func() {
		cancel()
		unsubscribe()
	})
	return events, unsubscribe
}

func waitDirDelta(t *testing.T, events <-chan serve.DirDelta, what string, match func(serve.DirDelta) bool) serve.DirDelta {
	t.Helper()
	timeout := time.After(10 * time.Second)
	for {
		select {
		case delta := <-events:
			if match(delta) {
				return delta
			}
		case <-timeout:
			t.Fatalf("等待 %s 超时", what)
		}
	}
}

func hasBranch(delta serve.DirDelta, branch string) *serve.DirBranch {
	for i := range delta.Updated {
		if delta.Updated[i].Branch == branch {
			return &delta.Updated[i]
		}
	}
	return nil
}

func TestWatcherPicksUpNewWorktree(t *testing.T) {
	f := newFixture(t)
	f.write("a.txt", "a\n")
	f.commit("c1")

	source, err := newDirIndexSource(f.root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := source.List(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	events, _ := startDirWatcher(t, source)

	worktree := filepath.Join(f.root, "wt-new")
	start := time.Now()
	gitIn(t, f.root, "worktree", "add", "-q", "-b", "feature/new", worktree)
	delta := waitDirDelta(t, events, "新 worktree", func(delta serve.DirDelta) bool {
		return hasBranch(delta, "feature/new") != nil
	})
	row := hasBranch(delta, "feature/new")
	if row.Path != worktree {
		t.Fatalf("row = %+v", row)
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Fatalf("新 worktree 用了 %s，超过 5s", elapsed)
	}
}

func TestWatcherPicksUpCommitAndRemoval(t *testing.T) {
	f := newFixture(t)
	f.write("a.txt", "a\n")
	f.commit("c1")

	worktree := filepath.Join(f.root, "wt-feature")
	gitIn(t, f.root, "worktree", "add", "-q", "-b", "feature/work", worktree)

	source, err := newDirIndexSource(f.root)
	if err != nil {
		t.Fatal(err)
	}
	first, err := source.List(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	old := findDirBranch(t, first, "feature/work")
	events, _ := startDirWatcher(t, source)

	start := time.Now()
	if err := os.WriteFile(filepath.Join(worktree, "b.txt"), []byte("b\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	gitIn(t, worktree, "add", "-A")
	gitIn(t, worktree, "commit", "-qm", "feature change")
	delta := waitDirDelta(t, events, "提交", func(delta serve.DirDelta) bool {
		row := hasBranch(delta, "feature/work")
		return row != nil && row.Commit != old.Commit && row.Subject == "feature change"
	})
	row := hasBranch(delta, "feature/work")
	if row.Dirty != 0 || row.Commit == "" {
		t.Fatalf("commit row = %+v", row)
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Fatalf("提交刷新用了 %s，超过 5s", elapsed)
	}

	start = time.Now()
	gitIn(t, f.root, "worktree", "remove", "--force", worktree)
	waitDirDelta(t, events, "删除 worktree", func(delta serve.DirDelta) bool {
		for _, id := range delta.Removed {
			if id == old.ID {
				return true
			}
		}
		return false
	})
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Fatalf("删除刷新用了 %s，超过 5s", elapsed)
	}
}
