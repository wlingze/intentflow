//go:build !windows

package gitcompare

import (
	"archive/tar"
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func makeTar(t *testing.T, entries func(*tar.Writer)) []byte {
	t.Helper()
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	entries(tw)
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func writeEntry(t *testing.T, tw *tar.Writer, name, body string) {
	t.Helper()
	if err := tw.WriteHeader(&tar.Header{Name: name, Mode: 0o644, Size: int64(len(body))}); err != nil {
		t.Fatal(err)
	}
	if _, err := tw.Write([]byte(body)); err != nil {
		t.Fatal(err)
	}
}

// 回归：tar.Reader 在 EOF 标记处停止，但 git 还会写 tar 记录填充。
// 不排空 stdout，git 会阻塞在写满的管道，cmd.Wait 永不返回。
// Linux 管道 64 KiB，这里用 200 KiB 尾部数据强制复现。
func TestArchiveDrainsTrailingPadding(t *testing.T) {
	tarPath := filepath.Join(t.TempDir(), "ok.tar")
	data := makeTar(t, func(tw *tar.Writer) { writeEntry(t, tw, "a.txt", "hello") })
	if err := os.WriteFile(tarPath, data, 0o644); err != nil {
		t.Fatal(err)
	}
	bin := t.TempDir()
	script := "#!/bin/sh\ncat '" + tarPath + "'\nhead -c 200000 /dev/zero\n"
	if err := os.WriteFile(filepath.Join(bin, "git"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))

	repo := &Repo{Root: t.TempDir()}
	done := make(chan error, 1)
	go func() { done <- repo.archive("HEAD", t.TempDir()) }()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("archive: %v", err)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("archive 未返回：cmd.Wait 可能被未排空的 stdout 阻塞")
	}
}

// 解包错误必须快速返回，而不是卡在 Wait。
func TestArchiveExtractErrorDoesNotHang(t *testing.T) {
	bin := t.TempDir()
	script := "#!/bin/sh\nprintf 'this is not a tar archive'\nhead -c 200000 /dev/zero\n"
	if err := os.WriteFile(filepath.Join(bin, "git"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))

	repo := &Repo{Root: t.TempDir()}
	done := make(chan error, 1)
	go func() { done <- repo.archive("HEAD", t.TempDir()) }()
	select {
	case err := <-done:
		if err == nil || !strings.Contains(err.Error(), "解包") {
			t.Fatalf("err = %v, want 解包错误", err)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("解包失败后 archive 仍然阻塞")
	}
}

// Windows 上更容易遇到非法文件名/路径过长。单个条目失败不应中断其余文件。
func TestExtractTarSkipsBadEntryAndContinues(t *testing.T) {
	data := makeTar(t, func(tw *tar.Writer) {
		writeEntry(t, tw, "x", "regular file")
		writeEntry(t, tw, "x/y.txt", "same name used as directory")
		writeEntry(t, tw, "ok.txt", "kept")
	})
	dst := t.TempDir()
	stats, err := extractTar(bytes.NewReader(data), dst)
	if err != nil {
		t.Fatalf("extractTar: %v", err)
	}
	if stats.Skipped == 0 {
		t.Fatalf("stats = %+v, want skipped > 0", stats)
	}
	body, err := os.ReadFile(filepath.Join(dst, "ok.txt"))
	if err != nil || string(body) != "kept" {
		t.Fatalf("ok.txt = %q, %v", body, err)
	}
}

// 归档里的 ../ 路径不能写出目标目录。
func TestExtractTarRejectsTraversal(t *testing.T) {
	data := makeTar(t, func(tw *tar.Writer) {
		writeEntry(t, tw, "../evil.txt", "evil")
		writeEntry(t, tw, "safe.txt", "safe")
	})
	parent := t.TempDir()
	dst := filepath.Join(parent, "dst")
	if err := os.MkdirAll(dst, 0o755); err != nil {
		t.Fatal(err)
	}
	stats, err := extractTar(bytes.NewReader(data), dst)
	if err != nil {
		t.Fatalf("extractTar: %v", err)
	}
	if stats.Skipped != 1 {
		t.Fatalf("stats = %+v, want 1 skipped", stats)
	}
	if _, err := os.Stat(filepath.Join(parent, "evil.txt")); !os.IsNotExist(err) {
		t.Fatalf("evil.txt escaped destination: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dst, "safe.txt")); err != nil {
		t.Fatalf("safe.txt missing: %v", err)
	}
}
