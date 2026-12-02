//go:build !windows

package payload

import (
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

// FIFO 没有写端时 os.ReadFile 会永久阻塞；解析必须跳过它。
func TestReadTreeSkipsFIFO(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "ok.txt"), []byte("ok"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(filepath.Join(dir, "pipe"), 0o644); err != nil {
		t.Skipf("mkfifo: %v", err)
	}
	done := make(chan map[string]string, 1)
	go func() {
		tree, _ := readTree(dir, "before")
		done <- tree
	}()
	select {
	case tree := <-done:
		if _, ok := tree["ok.txt"]; !ok {
			t.Fatalf("ok.txt missing: %v", tree)
		}
		if _, ok := tree["pipe"]; ok {
			t.Fatal("FIFO must be skipped")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("readTree 阻塞在 FIFO 上")
	}
}

// 符号链接可能指向设备、超大文件或仓库外；payload 只读普通文件。
func TestReadTreeSkipsSymlink(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(t.TempDir(), "outside.txt")
	if err := os.WriteFile(target, []byte("secret"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, filepath.Join(dir, "link.txt")); err != nil {
		t.Skipf("symlink: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "real.txt"), []byte("real"), 0o644); err != nil {
		t.Fatal(err)
	}
	tree, err := readTree(dir, "before")
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := tree["link.txt"]; ok {
		t.Fatal("symlink must be skipped")
	}
	if tree["real.txt"] != "real" {
		t.Fatalf("tree = %v", tree)
	}
}

// GBK 等非 UTF-8 文本不阻塞解析；JSON 阶段会用替换字符。
func TestReadTreeKeepsInvalidUTF8(t *testing.T) {
	dir := t.TempDir()
	raw := []byte{0xD6, 0xD0, 0xCE, 0xC4, '\n'} // GBK "中文"
	if err := os.WriteFile(filepath.Join(dir, "gbk.txt"), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	tree, err := readTree(dir, "before")
	if err != nil {
		t.Fatal(err)
	}
	if tree["gbk.txt"] != string(raw) {
		t.Fatalf("tree = %q", tree["gbk.txt"])
	}
}
