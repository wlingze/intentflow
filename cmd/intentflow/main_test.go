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

// 真实 Git 提交与工作区比较都要显示 .github 下的 YAML 改动。
func TestGitComparisonIncludesGitHubWorkflowYAML(t *testing.T) {
	root, git := newGitFixture(t)
	workflow := ".github/workflows/ssa2llvm-test.yml"
	before := "name: SSA2LLVM\njobs:\n  test:\n    steps:\n      - run: go test ./...\n"
	writeFixture(t, root, workflow, before)
	git("add", workflow)
	git("commit", "-qm", "add workflow")
	git("switch", "-qc", "feature/workflow")

	committed := "name: SSA2LLVM\njobs:\n  test:\n    steps:\n      - run: go test ./common/yak/ssa2llvm/...\n"
	writeFixture(t, root, workflow, committed)
	git("add", workflow)
	git("commit", "-qm", "update workflow")

	assertWorkflow := func(p contract.Payload, revision, wantBefore, wantAfter string) {
		t.Helper()
		if p.Session.Context.Revision != revision {
			t.Fatalf("revision = %q, want %q", p.Session.Context.Revision, revision)
		}
		for _, file := range p.Code.Files {
			if file.Path == workflow {
				if file.Status != contract.CodeStatusModified || file.Language != "yaml" || file.Before != wantBefore || file.After != wantAfter {
					t.Fatalf("workflow diff = %+v", file)
				}
				return
			}
		}
		t.Fatalf("workflow missing from payload files: %+v", p.Code.Files)
	}

	branchApp, err := newApp(options{target: root, base: "main"})
	if err != nil {
		t.Fatal(err)
	}
	assertWorkflow(branchApp.payload(), "range", before, committed)

	worktree := "name: SSA2LLVM\njobs:\n  test:\n    steps:\n      - run: go test ./common/yak/ssa2llvm/...\n      - run: echo uncommitted\n"
	writeFixture(t, root, workflow, worktree)
	worktreeApp, err := newApp(options{target: root, head: "WORKTREE"})
	if err != nil {
		t.Fatal(err)
	}
	assertWorkflow(worktreeApp.payload(), "worktree", committed, worktree)
	list, err := worktreeApp.revisions()
	if err != nil {
		t.Fatal(err)
	}
	if !list.Dirty || list.Current != "worktree" {
		t.Fatalf("worktree revisions = %+v", list)
	}

	refreshed := "name: SSA2LLVM\njobs:\n  test:\n    steps:\n      - run: go test ./common/yak/ssa2llvm/...\n      - run: echo refreshed\n"
	writeFixture(t, root, workflow, refreshed)
	assertWorkflow(worktreeApp.payload(), "worktree", committed, refreshed)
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

// 未提交改动只取 git status 报出的路径：依赖和构建目录不能进 payload，
// 否则每次保存都要遍历整个仓库。
func TestWorktreePayloadSkipsIgnoredDirs(t *testing.T) {
	root, _ := newGitFixture(t)
	writeFixture(t, root, "node_modules/pkg/index.js", "module.exports = 1\n")
	writeFixture(t, root, "build/out.go", "package out\n")
	writeFixture(t, root, "dist/app.js", "console.log(1)\n")

	a, err := newApp(options{target: root, head: "WORKTREE"})
	if err != nil {
		t.Fatal(err)
	}
	p := a.payload()
	if len(p.Code.Files) != 0 {
		t.Fatalf("ignored files leaked into payload: %+v", p.Code.Files)
	}
	list, err := a.revisions()
	if err != nil {
		t.Fatal(err)
	}
	if list.Dirty {
		t.Fatal("ignored dirs marked the worktree dirty")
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

func TestOutsideDistinguishesDotDotPrefix(t *testing.T) {
	if !outside("..") || !outside(".."+string(filepath.Separator)+"x") {
		t.Fatal("parent paths must be outside")
	}
	if outside("..foo") || outside("pkg") || outside(".") {
		t.Fatal("..foo is a legal filename, not a parent path")
	}
}
