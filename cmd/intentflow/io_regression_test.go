package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// installGitWrapper 在 PATH 前面放一个记录每次 git 调用与 GIT_INDEX_FILE 的包装器。
func installGitWrapper(t *testing.T) (logPath string) {
	t.Helper()
	realGit, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git not available")
	}
	dir := t.TempDir()
	logPath = filepath.Join(dir, "git.log")
	script := "#!/bin/sh\n" +
		"printf 'GIT_INDEX_FILE=%s args=%s\\n' \"${GIT_INDEX_FILE:-}\" \"$*\" >> " + shellQuote(logPath) + "\n" +
		"exec " + shellQuote(realGit) + " \"$@\"\n"
	wrapper := filepath.Join(dir, "git")
	if err := os.WriteFile(wrapper, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	return logPath
}

func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "'\\''") + "'"
}

func readLog(t *testing.T, path string) string {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	return string(raw)
}

func countGitStatus(raw string) int {
	n := 0
	for _, line := range strings.Split(raw, "\n") {
		if strings.Contains(line, "args=-C ") && strings.Contains(line, " status ") {
			n++
		}
	}
	return n
}

func TestRangeRevisionDoesNotExtractWholeTree(t *testing.T) {
	f := newFixture(t)
	for i := 0; i < 24; i++ {
		f.write(filepath.Join("pkg", string(rune('a'+i%8)), string(rune('a'+i/8))+".txt"), "base "+string(rune('a'+i))+"\n")
	}
	f.commit("base")
	f.git("switch", "-qc", "feature/range")
	for i := 0; i < 3; i++ {
		f.write("pkg/a/a.txt", "feature "+string(rune('a'+i))+"\n")
		f.commit("feature")
	}
	f.write("pkg/b/new.txt", "added\n")
	f.commit("add")

	tmp := t.TempDir()
	t.Setenv("INTENTFLOW_TMPDIR", tmp)
	logPath := installGitWrapper(t)
	a, err := newApp(options{target: f.root, base: "main"})
	if err != nil {
		t.Fatal(err)
	}
	raw := readLog(t, logPath)
	if strings.Contains(raw, " archive ") {
		t.Fatalf("range revision must not archive whole tree; git calls:\n%s", raw)
	}
	entries, err := os.ReadDir(tmp)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("range revision wrote temp extraction dirs: %v", entries)
	}
	p := a.payload()
	if len(p.Code.Files) < 2 {
		t.Fatalf("payload files = %d, want changed range files: %+v", len(p.Code.Files), p.Code.Files)
	}
}

func TestRangeRevisionUsesSingleCatFileBatch(t *testing.T) {
	f := newFixture(t)
	for i := 0; i < 20; i++ {
		f.write(filepath.Join("pkg", "f"+string(rune('a'+i))+".txt"), "base\n")
	}
	f.commit("base")
	f.git("switch", "-qc", "feature/cat")
	f.write("pkg/fa.txt", "changed a\n")
	f.write("pkg/fb.txt", "changed b\n")
	f.commit("change two")

	logPath := installGitWrapper(t)
	if _, err := newApp(options{target: f.root, base: "main"}); err != nil {
		t.Fatal(err)
	}
	raw := readLog(t, logPath)
	catCalls := 0
	for _, line := range strings.Split(raw, "\n") {
		if strings.Contains(line, "cat-file --batch") {
			catCalls++
		}
	}
	if catCalls != 1 {
		t.Fatalf("cat-file --batch calls = %d, want 1; git calls:\n%s", catCalls, raw)
	}
}
