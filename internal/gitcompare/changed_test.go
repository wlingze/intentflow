package gitcompare

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/wlingze/intentflow/internal/payload"
)

// ChangedTexts 必须与过去「整仓 archive + payload.Build」的结果一致。
func TestChangedTextsMatchesArchiveBuild(t *testing.T) {
	dir := t.TempDir()
	run(t, dir, "init", "-q", "-b", "main")
	write(t, dir, "pkg/a.go", "package pkg\n// a1\n")
	write(t, dir, "pkg/old.go", "package pkg\n// old\n")
	write(t, dir, "pkg/del.go", "package pkg\n// del\n")
	write(t, dir, "bin.dat", "abc\x00def")
	write(t, dir, "script.sh", "#!/bin/sh\necho one\n")
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-qm", "base")
	base, err := (&Repo{Root: dir}).Resolve("main")
	if err != nil {
		t.Fatal(err)
	}

	write(t, dir, "pkg/a.go", "package pkg\n// a2\n")
	run(t, dir, "mv", "pkg/old.go", "pkg/new.go")
	write(t, dir, "pkg/new.go", "package pkg\n// old changed\n")
	if err := os.Remove(filepath.Join(dir, "pkg/del.go")); err != nil {
		t.Fatal(err)
	}
	write(t, dir, "bin.dat", "xyz\x00uvw")
	write(t, dir, "added.go", "package main\n")
	if err := os.Chmod(filepath.Join(dir, "script.sh"), 0o755); err != nil {
		t.Fatal(err)
	}
	run(t, dir, "add", "-A")
	run(t, dir, "commit", "-qm", "head")
	head, err := (&Repo{Root: dir}).Resolve("HEAD")
	if err != nil {
		t.Fatal(err)
	}

	repo, err := Open(dir, "")
	if err != nil {
		t.Fatal(err)
	}
	before, after, renames, err := repo.ChangedTexts(base, head, payload.MaxFileBytes)
	if err != nil {
		t.Fatal(err)
	}
	got := payload.BuildChanges("range", before, after, renames)

	// 旧路径：归档两侧目录再 Build。
	legacyRenames, err := repo.Renames(base, head)
	if err != nil {
		t.Fatal(err)
	}
	tmp := t.TempDir()
	beforeDir, afterDir := filepath.Join(tmp, "before"), filepath.Join(tmp, "after")
	if err := repo.ArchiveRef(base, beforeDir); err != nil {
		t.Fatal(err)
	}
	if err := repo.ArchiveRef(head, afterDir); err != nil {
		t.Fatal(err)
	}
	want, err := payload.Build(beforeDir, afterDir, "range", legacyRenames)
	if err != nil {
		t.Fatal(err)
	}
	gotJSON, _ := json.Marshal(got)
	wantJSON, _ := json.Marshal(want)
	if string(gotJSON) != string(wantJSON) {
		t.Fatalf("ChangedTexts payload mismatch\n got: %s\nwant: %s", gotJSON, wantJSON)
	}
	if len(got.Files) == 0 {
		t.Fatal("expected changed files")
	}
}

func TestChangedTextsOnlyIncludesChangedPaths(t *testing.T) {
	dir := t.TempDir()
	run(t, dir, "init", "-q", "-b", "main")
	for i := 0; i < 80; i++ {
		write(t, dir, filepath.Join("pkg", "f"+strings.Repeat("x", i%5)+string(rune('a'+i%26))+".go"), "package pkg\n")
	}
	write(t, dir, "keep.go", "package pkg\n// keep\n")
	write(t, dir, "edit.go", "package pkg\n// v1\n")
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-qm", "base")
	write(t, dir, "edit.go", "package pkg\n// v2\n")
	write(t, dir, "new.go", "package pkg\n")
	run(t, dir, "add", "-A")
	run(t, dir, "commit", "-qm", "next")
	repo, err := Open(dir, "")
	if err != nil {
		t.Fatal(err)
	}
	base, _ := repo.Resolve("HEAD~1")
	head, _ := repo.Resolve("HEAD")
	before, after, _, err := repo.ChangedTexts(base, head, payload.MaxFileBytes)
	if err != nil {
		t.Fatal(err)
	}
	if len(before) != 1 || before["edit.go"] == "" {
		t.Fatalf("before = %v, want only edit.go", mapKeys(before))
	}
	if len(after) != 2 || after["edit.go"] == "" || after["new.go"] == "" {
		t.Fatalf("after = %v, want edit.go and new.go", mapKeys(after))
	}
	if _, ok := before["keep.go"]; ok {
		t.Fatal("unchanged file must not be read")
	}
}

func TestChangedTextsRootCommitAndSubdir(t *testing.T) {
	dir := t.TempDir()
	run(t, dir, "init", "-q", "-b", "main")
	write(t, dir, "sub/a.go", "package sub\n")
	write(t, dir, "sub/b.go", "package sub\n// b\n")
	write(t, dir, "outside.go", "package outside\n")
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-qm", "root")
	run(t, dir, "rm", "-q", "sub/b.go")
	run(t, dir, "commit", "-qm", "remove")
	repo, err := Open(dir, "sub")
	if err != nil {
		t.Fatal(err)
	}
	root, _ := repo.Resolve("HEAD~1")
	before, after, renames, err := repo.ChangedTexts("", root, payload.MaxFileBytes)
	if err != nil {
		t.Fatal(err)
	}
	if len(before) != 0 || len(renames) != 0 {
		t.Fatalf("root before/renames = %v/%v", before, renames)
	}
	if !reflect.DeepEqual(mapKeys(after), []string{"a.go", "b.go"}) {
		t.Fatalf("root after = %v, want a.go,b.go only (subdir filtered)", mapKeys(after))
	}
	head, _ := repo.Resolve("HEAD")
	before, after, _, err = repo.ChangedTexts(root, head, payload.MaxFileBytes)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(mapKeys(before), []string{"b.go"}) || len(after) != 0 {
		t.Fatalf("remove before=%v after=%v", mapKeys(before), mapKeys(after))
	}
	if _, ok := after["outside.go"]; ok {
		t.Fatal("outside subdir must be filtered")
	}
}

func TestChangedTextsSkipsBinaryAndOversize(t *testing.T) {
	dir := t.TempDir()
	run(t, dir, "init", "-q", "-b", "main")
	write(t, dir, "a.txt", "hello")
	write(t, dir, "bin.dat", "a\x00b")
	write(t, dir, "big.txt", strings.Repeat("x", 64))
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-qm", "base")
	write(t, dir, "a.txt", "hello2")
	write(t, dir, "bin.dat", "a\x00c")
	write(t, dir, "big.txt", strings.Repeat("y", 64))
	run(t, dir, "add", "-A")
	run(t, dir, "commit", "-qm", "next")
	repo, _ := Open(dir, "")
	base, _ := repo.Resolve("HEAD~1")
	head, _ := repo.Resolve("HEAD")
	before, after, _, err := repo.ChangedTexts(base, head, 16)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(mapKeys(before), []string{"a.txt"}) || !reflect.DeepEqual(mapKeys(after), []string{"a.txt"}) {
		t.Fatalf("limit filter before=%v after=%v", mapKeys(before), mapKeys(after))
	}
}

func mapKeys(m map[string]string) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	// 按字典序返回，便于断言。
	for i := 0; i < len(out); i++ {
		for j := i + 1; j < len(out); j++ {
			if out[j] < out[i] {
				out[i], out[j] = out[j], out[i]
			}
		}
	}
	return out
}

func execCommandGit(dir string, args ...string) *exec.Cmd {
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(),
		"GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t",
		"GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t",
	)
	return cmd
}

func writeB(b *testing.B, path, body string) {
	b.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		b.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		b.Fatal(err)
	}
}

func BenchmarkChangedTexts(b *testing.B) {
	dir := b.TempDir()
	runB := func(args ...string) {
		cmd := execCommandGit(dir, args...)
		if out, err := cmd.CombinedOutput(); err != nil {
			b.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	runB("init", "-q", "-b", "main")
	for d := 0; d < 40; d++ {
		for f := 0; f < 25; f++ {
			writeB(b, filepath.Join(dir, "pkg"+string(rune('a'+d%26)), "f"+string(rune('a'+f%26))+".go"), "package p\n// unchanged\n")
		}
	}
	writeB(b, filepath.Join(dir, "edit.go"), "package p\n// v1\n")
	runB("add", ".")
	runB("commit", "-qm", "base")
	writeB(b, filepath.Join(dir, "edit.go"), "package p\n// v2\n")
	runB("add", "-A")
	runB("commit", "-qm", "next")
	repo, err := Open(dir, "")
	if err != nil {
		b.Fatal(err)
	}
	base, _ := repo.Resolve("HEAD~1")
	head, _ := repo.Resolve("HEAD")
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, _, _, err := repo.ChangedTexts(base, head, payload.MaxFileBytes); err != nil {
			b.Fatal(err)
		}
	}
}
