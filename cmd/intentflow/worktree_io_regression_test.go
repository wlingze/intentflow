package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestWorktreeFingerprintSkipsIdleGitCalls(t *testing.T) {
	f := newFixture(t)
	f.write("a.txt", "v1\n")
	f.commit("init")
	logPath := installGitWrapper(t)
	a, err := newApp(options{target: f.root})
	if err != nil {
		t.Fatal(err)
	}
	first, err := a.worktreeFingerprint()
	if err != nil {
		t.Fatal(err)
	}
	if a.pollWatcher == nil {
		t.Fatal("fsnotify watcher was not created")
	}
	defer a.pollWatcher.Close()
	// 刚提交时文件与 index 同秒；首次 status 会刷新 index。等秒边界过去并
	// 消费这次 index 事件，避免把 git 自己的 index 写入算进轮询。
	time.Sleep(1100 * time.Millisecond)
	for i := 0; i < 4; i++ {
		time.Sleep(60 * time.Millisecond)
		if fp, err := a.worktreeFingerprint(); err == nil {
			first = fp
		}
	}
	if err := os.WriteFile(logPath, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 25; i++ {
		got, err := a.worktreeFingerprint()
		if err != nil {
			t.Fatal(err)
		}
		if got != first {
			t.Fatalf("idle fingerprint changed: %q -> %q", first, got)
		}
		time.Sleep(10 * time.Millisecond)
	}
	if raw := readLog(t, logPath); countGitStatus(raw) != 0 {
		t.Fatalf("idle polling ran git status %d times:\n%s", countGitStatus(raw), raw)
	}

	// 真实编辑仍要触发重新计算。
	if err := os.WriteFile(filepath.Join(f.root, "a.txt"), []byte("v2\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(3 * time.Second)
	changed := ""
	for time.Now().Before(deadline) {
		if fp, err := a.worktreeFingerprint(); err == nil && fp != first {
			changed = fp
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if changed == "" {
		t.Fatalf("edit did not change fingerprint; status calls=%d", countGitStatus(readLog(t, logPath)))
	}
	if countGitStatus(readLog(t, logPath)) == 0 {
		t.Fatal("edit did not run git status")
	}
	// 事件收敛后再次空闲轮询不再运行 git status。
	for i := 0; i < 4; i++ {
		time.Sleep(60 * time.Millisecond)
		if fp, err := a.worktreeFingerprint(); err == nil {
			changed = fp
		}
	}
	if err := os.WriteFile(logPath, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 15; i++ {
		if fp, err := a.worktreeFingerprint(); err != nil || fp != changed {
			t.Fatalf("idle after edit: fp=%q changed=%q err=%v", fp, changed, err)
		}
		time.Sleep(10 * time.Millisecond)
	}
	if raw := readLog(t, logPath); countGitStatus(raw) != 0 {
		t.Fatalf("idle after edit ran git status %d times:\n%s", countGitStatus(raw), raw)
	}
}
