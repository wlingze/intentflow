package main

import (
	"flag"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wlingze/intentflow/internal/contract"
	"github.com/wlingze/intentflow/internal/version"
)

func TestVersionFlagPrintsVersion(t *testing.T) {
	for _, arg := range []string{"version", "--version", "-version"} {
		got := captureStdout(t, func() error { return run([]string{arg}) })
		if strings.TrimSpace(got) != version.String() {
			t.Fatalf("%s printed %q, want %q", arg, got, version.String())
		}
	}
}

func captureStdout(t *testing.T, fn func() error) string {
	t.Helper()
	old := os.Stdout
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stdout = w
	defer func() { os.Stdout = old }()
	if err := fn(); err != nil {
		w.Close()
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	out, err := io.ReadAll(r)
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}

func TestDefaultIsPureDiff(t *testing.T) {
	var opt options
	opt.register(flag.NewFlagSet("test", flag.ContinueOnError))
	if opt.mode != "diff" {
		t.Fatalf("default mode = %q", opt.mode)
	}
	if opt.rebase {
		t.Fatal("--rebase must default to off; it moves the worktree")
	}
	for _, mode := range []string{"scan", "review"} {
		if _, err := newApp(options{mode: mode}); err == nil {
			t.Fatalf("accepted mode %q", mode)
		}
	}
}

func TestRebaseOnlyAppliesToGitComparisons(t *testing.T) {
	before, after := t.TempDir(), t.TempDir()
	if _, err := newApp(options{before: before, after: after, rebase: true}); err == nil {
		t.Fatal("--rebase must be rejected for folder comparisons")
	}
}

func TestFolderComparisonIsReadOnly(t *testing.T) {
	before, after := t.TempDir(), t.TempDir()
	if err := os.WriteFile(filepath.Join(after, "main.go"), []byte("package main\nfunc main() {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	opt := options{before: before, after: after}
	a, err := newApp(opt)
	if err != nil {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(before)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("server wrote next to the compared directories: %v", entries)
	}
	p := a.payload()
	if len(p.Code.Files) != 1 || p.Session.Version != 1 {
		t.Fatalf("payload: %+v", p.Code)
	}
	if len(p.Session.Comments) != 0 || len(p.Session.Viewed) != 0 {
		t.Fatal("server must hand out an empty document")
	}
	if p.Review.Scan.Status != contract.ScanStatusSkipped {
		t.Fatal("diff must never scan")
	}
}

func TestBranchSessionsDoNotMix(t *testing.T) {
	root := t.TempDir()
	git := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", root}, args...)...)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	git("init", "-q", "-b", "main")
	git("config", "user.name", "fixture")
	git("config", "user.email", "fixture@example.invalid")
	if err := os.WriteFile(filepath.Join(root, "a.go"), []byte("package a\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	git("add", ".")
	git("commit", "-qm", "init")
	git("switch", "-qc", "feature/a")
	opt := options{target: root, base: "main"}
	a, err := newApp(opt)
	if err != nil {
		t.Fatal(err)
	}
	first := a.payload().Session.Context
	git("switch", "-qc", "feature/b")
	b, err := newApp(opt)
	if err != nil {
		t.Fatal(err)
	}
	if b.payload().Session.Context.Revision != "range" {
		t.Fatal("review metadata polluted git status and selected the worktree")
	}
	if b.payload().Session.Context.SessionId == first.SessionId {
		t.Fatal("same commit on two branches shares one session id")
	}
}

// 页面自动刷新依赖：工作区改动后重新读取 payload 必须看到新内容。
func TestWorktreePayloadRefreshesAfterEdit(t *testing.T) {
	root := t.TempDir()
	git := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", root}, args...)...)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	git("init", "-q", "-b", "main")
	git("config", "user.name", "fixture")
	git("config", "user.email", "fixture@example.invalid")
	path := filepath.Join(root, "a.go")
	if err := os.WriteFile(path, []byte("package a\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	git("add", ".")
	git("commit", "-qm", "init")
	if err := os.WriteFile(path, []byte("package a\n\nfunc one() {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	a, err := newApp(options{target: root})
	if err != nil {
		t.Fatal(err)
	}
	if got := a.payload().Session.Context.Revision; got != "worktree" {
		t.Fatalf("revision = %q, want worktree", got)
	}

	if err := os.WriteFile(path, []byte("package a\n\nfunc one() {}\n\nfunc two() {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	p := a.payload()
	if len(p.Code.Files) != 1 {
		t.Fatalf("files = %d", len(p.Code.Files))
	}
	if !strings.Contains(p.Code.Files[0].After, "func two()") {
		t.Fatalf("payload kept the old worktree content:\n%s", p.Code.Files[0].After)
	}
}

// newGitFixture 建一个带初始提交的仓库，供工作区刷新用例复用。
func newGitFixture(t *testing.T) (string, func(...string)) {
	t.Helper()
	root := t.TempDir()
	git := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", root}, args...)...)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	git("init", "-q", "-b", "main")
	git("config", "user.name", "fixture")
	git("config", "user.email", "fixture@example.invalid")
	writeFixture(t, root, "a.go", "package a\n")
	git("add", ".")
	git("commit", "-qm", "init")
	return root, git
}

func writeFixture(t *testing.T, root, name, body string) {
	t.Helper()
	path := filepath.Join(root, name)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

// 真实 Git 提交与工作区 diff 都原样返回隐藏目录、dist、vendor 等路径。
func TestGitComparisonIncludesAllDiffPaths(t *testing.T) {
	root, git := newGitFixture(t)
	git("config", "core.quotePath", "true")
	paths := []string{
		".github/workflows/ssa2llvm-test.yml",
		".hidden/config.yml",
		".intentflow/review.json",
		"docs/数据-étude-🚦.md",
		"dist/app.js",
		"vendor/lib/util.go",
		"node_modules/pkg/index.js",
		"build/out.go",
		"bin/tool.sh",
	}
	contents := func(tag string) map[string]string {
		return map[string]string{
			".github/workflows/ssa2llvm-test.yml": "name: ssa2llvm-" + tag + "\n",
			".hidden/config.yml":                  "mode: " + tag + "\n",
			".intentflow/review.json":             "{\"version\":\"" + tag + "\"}\n",
			"docs/数据-étude-🚦.md":                  "说明 " + tag + "\n",
			"dist/app.js":                         "console.log(\"" + tag + "\");\n",
			"vendor/lib/util.go":                  "package lib\n// " + tag + "\n",
			"node_modules/pkg/index.js":           "module.exports = \"" + tag + "\";\n",
			"build/out.go":                        "package out\n// " + tag + "\n",
			"bin/tool.sh":                         "#!/bin/sh\necho " + tag + "\n",
		}
	}
	writeSet := func(set map[string]string) {
		for path, body := range set {
			writeFixture(t, root, path, body)
		}
	}
	writeSet(contents("base"))
	git("add", ".")
	git("commit", "-qm", "base files")
	git("switch", "-qc", "feature/diff-paths")
	writeSet(contents("committed"))
	git("add", ".")
	git("commit", "-qm", "update all diff paths")

	assertPayload := func(p contract.Payload, revision string, want map[string]contract.CodeFile) {
		t.Helper()
		if p.Session.Context.Revision != revision {
			t.Fatalf("revision = %q, want %q", p.Session.Context.Revision, revision)
		}
		if p.Code.Truncated || len(p.Code.Skipped) != 0 {
			t.Fatalf("truncated=%v skipped=%v", p.Code.Truncated, p.Code.Skipped)
		}
		if len(p.Code.Files) != len(want) {
			t.Fatalf("files = %+v, want %d paths", p.Code.Files, len(want))
		}
		byPath := make(map[string]contract.CodeFile, len(p.Code.Files))
		for _, file := range p.Code.Files {
			byPath[file.Path] = file
		}
		for path, expected := range want {
			file, ok := byPath[path]
			if !ok {
				t.Errorf("missing diff path %q in %+v", path, p.Code.Files)
				continue
			}
			if file.Status != expected.Status || file.Language != expected.Language || file.Before != expected.Before || file.After != expected.After {
				t.Errorf("file %q = %+v, want %+v", path, file, expected)
			}
		}
	}
	expectedFiles := func(committed, worktree map[string]string) map[string]contract.CodeFile {
		want := make(map[string]contract.CodeFile, len(committed))
		for _, path := range paths {
			want[path] = contract.CodeFile{Path: path, Status: contract.CodeStatusModified, Language: languageOfPath(path), Before: committed[path], After: worktree[path]}
		}
		return want
	}

	branchApp, err := newApp(options{target: root, base: "main"})
	if err != nil {
		t.Fatal(err)
	}
	branchPayload := branchApp.payload()
	assertPayload(branchPayload, "range", expectedFiles(contents("base"), contents("committed")))

	worktreeApp, err := newApp(options{target: root, head: "WORKTREE"})
	if err != nil {
		t.Fatal(err)
	}
	if clean := worktreeApp.payload(); len(clean.Code.Files) != 0 {
		t.Fatalf("clean worktree should be empty, got %+v", clean.Code.Files)
	}
	writeSet(contents("worktree"))
	untracked := "docs/未提交-🚦.md"
	writeFixture(t, root, untracked, "name: untracked\n")
	wantWorktree := expectedFiles(contents("committed"), contents("worktree"))
	wantWorktree[untracked] = contract.CodeFile{Path: untracked, Status: contract.CodeStatusAdded, Language: "markdown", After: "name: untracked\n"}
	assertPayload(worktreeApp.payload(), "worktree", wantWorktree)
	list, err := worktreeApp.revisions()
	if err != nil {
		t.Fatal(err)
	}
	if !list.Dirty || list.Current != "worktree" || list.Revisions[0].Id != "worktree" || int(list.Revisions[0].Files) != len(paths)+1 {
		t.Fatalf("worktree revisions = %+v", list)
	}

	writeSet(contents("refreshed"))
	wantRefreshed := expectedFiles(contents("committed"), contents("refreshed"))
	wantRefreshed[untracked] = contract.CodeFile{Path: untracked, Status: contract.CodeStatusAdded, Language: "markdown", After: "name: untracked\n"}
	assertPayload(worktreeApp.payload(), "worktree", wantRefreshed)
}

func languageOfPath(path string) string {
	switch filepath.Ext(path) {
	case ".yml", ".yaml":
		return "yaml"
	case ".json":
		return "json"
	case ".md":
		return "markdown"
	case ".js":
		return "javascript"
	case ".go":
		return "go"
	case ".sh":
		return "shell"
	}
	return ""
}

// --head WORKTREE 明确要求看工作区：干净时也必须选中 worktree，
// 否则后续编辑只更新脏点，页面不会重新拉 diff。
func TestWorktreeModeStartsAtWorktreeWhenClean(t *testing.T) {
	root, _ := newGitFixture(t)
	a, err := newApp(options{target: root, head: "WORKTREE"})
	if err != nil {
		t.Fatal(err)
	}
	p := a.payload()
	if got := p.Session.Context.Revision; got != "worktree" {
		t.Fatalf("clean start revision = %q, want worktree", got)
	}
	if len(p.Code.Files) != 0 {
		t.Fatalf("clean worktree files = %d, want 0", len(p.Code.Files))
	}
	list, err := a.revisions()
	if err != nil {
		t.Fatal(err)
	}
	if list.Current != "worktree" {
		t.Fatalf("revisions.current = %q, want worktree", list.Current)
	}

	writeFixture(t, root, "b.go", "package a\n\nfunc b() {}\n")
	p = a.payload()
	if len(p.Code.Files) != 1 || p.Code.Files[0].Path != "b.go" || p.Code.Files[0].Status != contract.CodeStatusAdded {
		t.Fatalf("files after add = %+v", p.Code.Files)
	}
}

// 未提交改动只取 git status 报出的路径；目录名不参与过滤。
func TestWorktreePayloadIncludesAllGitPaths(t *testing.T) {
	root, _ := newGitFixture(t)
	paths := []string{
		".github/workflows/ci.yml",
		".hidden/config.yml",
		"dist/app.js",
		"vendor/lib/util.go",
		"node_modules/pkg/index.js",
		"build/out.go",
		"out/app.js",
		"bin/tool.sh",
	}
	for _, path := range paths {
		writeFixture(t, root, path, path+"\n")
	}

	a, err := newApp(options{target: root, head: "WORKTREE"})
	if err != nil {
		t.Fatal(err)
	}
	p := a.payload()
	if len(p.Code.Files) != len(paths) {
		t.Fatalf("files = %+v, want %d paths", p.Code.Files, len(paths))
	}
	byPath := make(map[string]contract.CodeFile, len(p.Code.Files))
	for _, file := range p.Code.Files {
		byPath[file.Path] = file
	}
	for _, path := range paths {
		file, ok := byPath[path]
		if !ok || file.Status != contract.CodeStatusAdded || file.After != path+"\n" {
			t.Errorf("file %q = %+v, ok=%v", path, file, ok)
		}
	}
	list, err := a.revisions()
	if err != nil {
		t.Fatal(err)
	}
	if !list.Dirty || list.Current != "worktree" {
		t.Fatalf("revisions = %+v, want dirty worktree", list)
	}
}

// 删除与重命名都要进 diff；重命名保留旧路径，前端才能显示 R 卡片。
func TestWorktreePayloadReportsDeleteAndRename(t *testing.T) {
	root, git := newGitFixture(t)
	writeFixture(t, root, "gone.go", "package a\n")
	git("add", ".")
	git("commit", "-qm", "add gone")
	git("mv", "a.go", "renamed.go")
	if err := os.Remove(filepath.Join(root, "gone.go")); err != nil {
		t.Fatal(err)
	}

	a, err := newApp(options{target: root, head: "WORKTREE"})
	if err != nil {
		t.Fatal(err)
	}
	byPath := map[string]contract.CodeFile{}
	for _, file := range a.payload().Code.Files {
		byPath[file.Path] = file
	}
	renamed, ok := byPath["renamed.go"]
	if !ok || renamed.Status != contract.CodeStatusRenamed || renamed.OldPath == nil || *renamed.OldPath != "a.go" {
		t.Fatalf("rename card = %+v (all %+v)", renamed, byPath)
	}
	gone, ok := byPath["gone.go"]
	if !ok || gone.Status != contract.CodeStatusRemoved || gone.Before != "package a\n" {
		t.Fatalf("delete card = %+v", gone)
	}
}

// 提交范围只读取改动路径，不把整棵仓库解包到临时目录。
func TestCommittedRevisionReadsOnlyChangedPaths(t *testing.T) {
	f := newFixture(t)
	f.write("a.go", "package a\n")
	f.write("keep.go", "keep\n")
	f.write("gone.go", "gone\n")
	f.write("old.go", "package a\n\nfunc one() {}\n\nfunc two() {}\n")
	f.write("binary.bin", "a\x00b")
	f.commit("base")
	rootSHA := f.head()

	f.git("switch", "-qc", "feature")
	f.write("a.go", "package a\n// changed\n")
	f.write("keep.go", "keep changed\n")
	if err := os.Remove(filepath.Join(f.root, "gone.go")); err != nil {
		t.Fatal(err)
	}
	f.git("mv", "old.go", "new.go")
	f.write("new.go", "package a\n\nfunc one() {}\n\nfunc two() { /* edit */ }\n")
	f.write("added.go", "package added\n")
	f.write("binary.bin", "c\x00d")
	f.commit("change")

	tmpBase := filepath.Join(t.TempDir(), "should-not-exist")
	t.Setenv("INTENTFLOW_TMPDIR", tmpBase)
	a, err := newApp(options{target: f.root, base: "main"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(tmpBase); !os.IsNotExist(err) {
		t.Fatalf("提交范围不应创建临时归档目录 %s: %v", tmpBase, err)
	}
	byPath := map[string]contract.CodeFile{}
	for _, file := range a.payload().Code.Files {
		byPath[file.Path] = file
	}
	if len(byPath) != 5 {
		t.Fatalf("files = %+v, want 5 changed text files", byPath)
	}
	if got := byPath["a.go"]; got.Before != "package a\n" || got.After != "package a\n// changed\n" {
		t.Fatalf("a.go = %+v", got)
	}
	if got := byPath["added.go"]; got.Status != contract.CodeStatusAdded || got.After != "package added\n" {
		t.Fatalf("added.go = %+v", got)
	}
	if got := byPath["gone.go"]; got.Status != contract.CodeStatusRemoved || got.Before != "gone\n" {
		t.Fatalf("gone.go = %+v", got)
	}
	if got := byPath["new.go"]; got.Status != contract.CodeStatusRenamed || got.OldPath == nil || *got.OldPath != "old.go" || got.Before != "package a\n\nfunc one() {}\n\nfunc two() {}\n" {
		t.Fatalf("new.go = %+v", got)
	}
	if _, ok := byPath["binary.bin"]; ok {
		t.Fatal("二进制文件不应进入 payload")
	}

	root, err := a.load("commit:" + rootSHA)
	if err != nil {
		t.Fatal(err)
	}
	if len(root.Code.Files) != 4 {
		t.Fatalf("root commit files = %+v, want 4", root.Code.Files)
	}
	for _, file := range root.Code.Files {
		if file.Status != contract.CodeStatusAdded {
			t.Fatalf("root commit file %s status = %s, want added", file.Path, file.Status)
		}
	}
}

func TestOutsideDistinguishesDotDotPrefix(t *testing.T) {
	if !outside("..") || !outside(".."+string(filepath.Separator)+"x") {
		t.Fatal("parent paths must be outside")
	}
	if outside("..foo") || outside("pkg") || outside(".") {
		t.Fatal("..foo is a legal filename, not a parent path")
	}
}
