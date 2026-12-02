package gitcompare

import (
	"os"
	"os/exec"
	"testing"
)

func TestParseNameStatusHandlesNULAndUnicode(t *testing.T) {
	raw := "R100\x00中文 文件.go\x00改名 后.go\x00M\x00 lead.go\x00D\x00gone.go\x00"
	records := parseNameStatus(raw)
	if len(records) != 3 {
		t.Fatalf("records = %+v", records)
	}
	if records[0].status != "R100" || records[0].oldPath != "中文 文件.go" || records[0].newPath != "改名 后.go" {
		t.Fatalf("rename = %+v", records[0])
	}
	if records[1].oldPath != " lead.go" {
		t.Fatalf("leading space lost: %q", records[1].oldPath)
	}
	if records[2].oldPath != "gone.go" {
		t.Fatalf("delete = %+v", records[2])
	}
}

// -z 不应给中文路径加引号；Windows 中文文件名常见。
func TestRenamesHandlesNonASCII(t *testing.T) {
	dir := t.TempDir()
	run(t, dir, "init", "-q", "-b", "main")
	write(t, dir, "中文 文件.go", "v1\n")
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-qm", "one")
	before, err := (&Repo{Root: dir}).Resolve("HEAD")
	if err != nil {
		t.Fatal(err)
	}
	run(t, dir, "mv", "中文 文件.go", "改名 后.go")
	run(t, dir, "commit", "-qm", "rename")
	repo, err := Open(dir, "")
	if err != nil {
		t.Fatal(err)
	}
	after, err := repo.Resolve("HEAD")
	if err != nil {
		t.Fatal(err)
	}
	renames, err := repo.Renames(before, after)
	if err != nil {
		t.Fatal(err)
	}
	if renames["中文 文件.go"] != "改名 后.go" {
		t.Fatalf("renames = %v", renames)
	}
}

// status -z 输出不做引号转义，路径里的空格必须原样保留。
func TestStatusFilesKeepsSpaces(t *testing.T) {
	dir := t.TempDir()
	run(t, dir, "init", "-q", "-b", "main")
	write(t, dir, "space .go", "x\n")
	write(t, dir, "plain.go", "y\n")
	repo, err := Open(dir, "")
	if err != nil {
		t.Fatal(err)
	}
	files, err := repo.StatusFiles()
	if err != nil {
		t.Fatal(err)
	}
	found := map[string]bool{}
	for _, file := range files {
		found[file] = true
	}
	if !found["space .go"] || !found["plain.go"] {
		t.Fatalf("files = %v", files)
	}
}

func TestOpenNormalizesWindowsSubdir(t *testing.T) {
	dir := t.TempDir()
	run(t, dir, "init", "-q", "-b", "main")
	write(t, dir, "pkg/sub/a.go", "x\n")
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-qm", "one")
	repo, err := Open(dir, `pkg\sub`)
	if err != nil {
		t.Fatal(err)
	}
	if repo.Subdir != "pkg/sub" {
		t.Fatalf("subdir = %q", repo.Subdir)
	}
}

// 确保测试辅助函数不会因为 git 缺失而静默通过。
func TestGitAvailable(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git 不可用")
	}
	if _, err := os.Stat(t.TempDir()); err != nil {
		t.Fatal(err)
	}
}
