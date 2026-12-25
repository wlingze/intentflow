package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestDirIndexStatusUsesShadowIndexAndKeepsRealIndex(t *testing.T) {
	root := t.TempDir()
	repo := filepath.Join(root, "repo")
	if err := os.MkdirAll(repo, 0o755); err != nil {
		t.Fatal(err)
	}
	gitIn(t, repo, "init", "-q", "-b", "main")
	gitIn(t, repo, "config", "user.name", "fixture")
	gitIn(t, repo, "config", "user.email", "fixture@example.invalid")
	if err := os.WriteFile(filepath.Join(repo, "a.txt"), []byte("a\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	gitIn(t, repo, "add", "-A")
	gitIn(t, repo, "commit", "-qm", "init")
	realIndex := filepath.Join(repo, ".git", "index")
	beforeIndex, err := os.ReadFile(realIndex)
	if err != nil {
		t.Fatal(err)
	}

	logPath := installGitWrapper(t)
	source, err := newDirIndexSource(root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := source.List(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	raw := readLog(t, logPath)
	sawShadow := false
	for _, line := range strings.Split(raw, "\n") {
		if strings.Contains(line, "status --porcelain") {
			if strings.Contains(line, "GIT_INDEX_FILE=") && !strings.Contains(line, "GIT_INDEX_FILE= ") && !strings.Contains(line, "GIT_INDEX_FILE=\n") {
				sawShadow = true
			}
		}
	}
	if !sawShadow {
		t.Fatalf("status did not use shadow index:\n%s", raw)
	}
	if len(source.indexShadows) == 0 {
		t.Fatal("shadow index cache is empty")
	}
	afterIndex, err := os.ReadFile(realIndex)
	if err != nil {
		t.Fatal(err)
	}
	if string(beforeIndex) != string(afterIndex) {
		t.Fatal("real .git/index was modified by dirindex scan")
	}
	// 修改工作区文件后扫描仍能发现脏改动。
	if err := os.WriteFile(filepath.Join(repo, "a.txt"), []byte("changed\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	items, err := source.List(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, item := range items {
		if item.Path == repo {
			found = true
			if item.Dirty != 1 {
				t.Fatalf("dirty = %d, want 1 (%+v)", item.Dirty, item)
			}
		}
	}
	if !found {
		t.Fatalf("repo row missing: %+v", items)
	}
}

func TestShadowIndexCopyPreservesMtimeAndDetectsRacyEdit(t *testing.T) {
	root := t.TempDir()
	repo := filepath.Join(root, "repo")
	if err := os.MkdirAll(repo, 0o755); err != nil {
		t.Fatal(err)
	}
	gitIn(t, repo, "init", "-q", "-b", "main")
	gitIn(t, repo, "config", "user.name", "fixture")
	gitIn(t, repo, "config", "user.email", "fixture@example.invalid")
	path := filepath.Join(repo, "a.txt")
	if err := os.WriteFile(path, []byte("AAAA\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	gitIn(t, repo, "add", "-A")
	gitIn(t, repo, "commit", "-qm", "init")
	realIndex := filepath.Join(repo, ".git", "index")
	info, err := os.Stat(realIndex)
	if err != nil {
		t.Fatal(err)
	}
	// 模拟 index 写入同一秒内的内容修改：大小和 mtime 都不变，只有内容变。
	if err := os.WriteFile(path, []byte("BBBB\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	shadow := filepath.Join(t.TempDir(), "shadow.index")
	if err := copyIndexPreserveTime(realIndex, shadow, info.ModTime()); err != nil {
		t.Fatal(err)
	}
	shadowInfo, err := os.Stat(shadow)
	if err != nil {
		t.Fatal(err)
	}
	if !shadowInfo.ModTime().Equal(info.ModTime()) {
		t.Fatalf("shadow mtime = %v, want %v", shadowInfo.ModTime(), info.ModTime())
	}
	cmd := exec.Command("git", "-C", repo, "status", "--porcelain=v1")
	cmd.Env = append(os.Environ(), "GIT_OPTIONAL_LOCKS=1", "GIT_INDEX_FILE="+shadow)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git status: %v\n%s", err, out)
	}
	if !strings.Contains(string(out), "a.txt") {
		t.Fatalf("same-second racy edit was missed with copied shadow index: %q", out)
	}
}

func TestDirIndexCloseRemovesShadowDir(t *testing.T) {
	root := t.TempDir()
	repo := filepath.Join(root, "repo")
	if err := os.MkdirAll(repo, 0o755); err != nil {
		t.Fatal(err)
	}
	gitIn(t, repo, "init", "-q", "-b", "main")
	gitIn(t, repo, "config", "user.name", "fixture")
	gitIn(t, repo, "config", "user.email", "fixture@example.invalid")
	if err := os.WriteFile(filepath.Join(repo, "a.txt"), []byte("a\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	gitIn(t, repo, "add", "-A")
	gitIn(t, repo, "commit", "-qm", "init")
	source, err := newDirIndexSource(root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := source.List(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	dir := source.indexDir
	if dir == "" {
		t.Fatal("shadow dir was not created")
	}
	source.close()
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("shadow dir still exists after close: %v", err)
	}
}
