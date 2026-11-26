package gitcompare

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/wlingze/intentflow/internal/payload"
)

func run(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(),
		"GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t",
		"GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t",
	)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return string(out)
}

func write(t *testing.T, dir, name, body string) {
	t.Helper()
	path := filepath.Join(dir, name)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

// 关键语义：只应用所选提交；未选中的提交不能进入比较结果。
func TestMaterializeAppliesOnlySelectedCommits(t *testing.T) {
	dir := t.TempDir()
	run(t, dir, "init", "-q", "-b", "main")
	write(t, dir, "pkg/a.go", "v1\n")
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-qm", "c1")
	write(t, dir, "pkg/a.go", "v2\n")
	write(t, dir, "pkg/b.go", "b\n")
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-qm", "c2")
	write(t, dir, "pkg/a.go", "v3\n")
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-qm", "c3")

	repo, err := Open(dir, "pkg")
	if err != nil {
		t.Fatal(err)
	}
	base, err := repo.Resolve("HEAD~2")
	if err != nil {
		t.Fatal(err)
	}
	head, err := repo.Resolve("HEAD")
	if err != nil {
		t.Fatal(err)
	}
	commits, err := repo.Commits(base, head)
	if err != nil {
		t.Fatal(err)
	}
	if len(commits) != 2 {
		t.Fatalf("commits = %d, want 2", len(commits))
	}

	// 只选 c2：a.go 应该是 v2（不是 v3），b.go 应该存在。
	out := t.TempDir()
	beforeDir, afterDir, err := repo.Materialize(base, []string{commits[0].Sha}, out)
	if err != nil {
		t.Fatal(err)
	}
	if got := read(t, beforeDir, "a.go"); got != "v1\n" {
		t.Errorf("before a.go = %q", got)
	}
	if got := read(t, afterDir, "a.go"); got != "v2\n" {
		t.Errorf("after a.go = %q, want v2", got)
	}
	if got := read(t, afterDir, "b.go"); got != "b\n" {
		t.Errorf("after b.go = %q", got)
	}
	if _, err := os.Stat(filepath.Join(afterDir, "b.go")); err != nil {
		t.Fatalf("b.go missing: %v", err)
	}

	// 全部提交：a.go 到 v3。
	all := make([]string, 0, len(commits))
	for _, commit := range commits {
		all = append(all, commit.Sha)
	}
	_, afterAll, err := repo.Materialize(base, all, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if got := read(t, afterAll, "a.go"); got != "v3\n" {
		t.Errorf("afterAll a.go = %q", got)
	}
}

func read(t *testing.T, dir, name string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

// 单提交入口用「第一父提交」作为基线；subdir 为 "." 时按整仓比较。
func TestSingleCommitAndDotSubdir(t *testing.T) {
	dir := t.TempDir()
	run(t, dir, "init", "-q", "-b", "main")
	write(t, dir, "pkg/a.go", "v1\n")
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-qm", "one")
	write(t, dir, "pkg/a.go", "v2\n")
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-qm", "two")

	repo, err := Open(dir, ".")
	if err != nil {
		t.Fatal(err)
	}
	if repo.Subdir != "" {
		t.Fatalf("subdir %q, want empty", repo.Subdir)
	}
	head, err := repo.Resolve("HEAD")
	if err != nil {
		t.Fatal(err)
	}
	commits, err := repo.Commits("", head)
	if err != nil || len(commits) != 2 {
		t.Fatalf("commits %v %v", commits, err)
	}
	before, after, err := repo.Materialize(commits[1].Parents[0], []string{commits[1].Sha}, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(after, "pkg", "a.go"))
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != "v2\n" {
		t.Fatalf("after = %q", data)
	}
	base, err := os.ReadFile(filepath.Join(before, "pkg", "a.go"))
	if err != nil {
		t.Fatal(err)
	}
	if string(base) != "v1\n" {
		t.Fatalf("before = %q", base)
	}
}

// 提交范围只列出实际改动且为普通文件的路径；符号链接不进入 payload。
func TestChangedTextsReportsRenameAndSkipsSymlink(t *testing.T) {
	dir := t.TempDir()
	run(t, dir, "init", "-q", "-b", "main")
	write(t, dir, "old.go", "package a\n\nfunc one() {}\n\nfunc two() {}\n\nfunc three() {}\n")
	write(t, dir, "gone.go", "gone\n")
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-qm", "base")
	run(t, dir, "mv", "old.go", "new.go")
	write(t, dir, "new.go", "package a\n\nfunc one() {}\n\nfunc two() { /* edit */ }\n\nfunc three() {}\n")
	if err := os.Remove(filepath.Join(dir, "gone.go")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("new.go", filepath.Join(dir, "link.go")); err != nil {
		t.Skipf("symlink: %v", err)
	}
	run(t, dir, "add", "-A")
	run(t, dir, "commit", "-qm", "change")

	repo, err := Open(dir, "")
	if err != nil {
		t.Fatal(err)
	}
	base, err := repo.Resolve("HEAD^")
	if err != nil {
		t.Fatal(err)
	}
	head, err := repo.Resolve("HEAD")
	if err != nil {
		t.Fatal(err)
	}
	before, after, renames, err := repo.ChangedTexts(base, head, payload.MaxFileBytes)
	if err != nil {
		t.Fatal(err)
	}
	if len(before) != 2 || before["old.go"] == "" || before["gone.go"] != "gone\n" {
		t.Fatalf("before = %v, want old.go and gone.go", mapKeys(before))
	}
	if len(after) != 1 || after["new.go"] == "" {
		t.Fatalf("after = %v, want only new.go", mapKeys(after))
	}
	if renames["old.go"] != "new.go" {
		t.Fatalf("renames = %v", renames)
	}
}

func TestRenamesDetectsMovedAndEditedFile(t *testing.T) {
	dir := t.TempDir()
	run(t, dir, "init", "-q", "-b", "main")
	write(t, dir, "pkg/old.go", "package a\n\nfunc one() {}\n\nfunc two() {}\n")
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-qm", "init")
	run(t, dir, "mv", "pkg/old.go", "pkg/new.go")
	write(t, dir, "pkg/new.go", "package a\n\nfunc one() {}\n\nfunc two() { /* edit */ }\n")
	run(t, dir, "add", "-A")
	run(t, dir, "commit", "-qm", "rename")

	repo, err := Open(dir, "")
	if err != nil {
		t.Fatal(err)
	}
	head, err := repo.Resolve("HEAD")
	if err != nil {
		t.Fatal(err)
	}
	base, err := repo.Resolve("HEAD^")
	if err != nil {
		t.Fatal(err)
	}
	renames, err := repo.Renames(base, head)
	if err != nil {
		t.Fatal(err)
	}
	if renames["pkg/old.go"] != "pkg/new.go" {
		t.Fatalf("renames = %v", renames)
	}
	changed, err := repo.ChangedFiles(base, head)
	if err != nil {
		t.Fatal(err)
	}
	if len(changed) != 1 || changed[0] != "pkg/new.go" {
		t.Fatalf("changed = %v, want [pkg/new.go]", changed)
	}
}

// 页面轮询用指纹：任何编辑、暂存或提交都必须改变它。
func TestWorktreeFingerprintTracksLocalChanges(t *testing.T) {
	dir := t.TempDir()
	run(t, dir, "init", "-q", "-b", "main")
	write(t, dir, "pkg/a.go", "v1\n")
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-qm", "init")

	repo, err := Open(dir, "pkg")
	if err != nil {
		t.Fatal(err)
	}
	fingerprint := func() string {
		t.Helper()
		fp, err := repo.WorktreeFingerprint()
		if err != nil {
			t.Fatal(err)
		}
		return fp
	}
	clean := fingerprint()

	// 同一路径再次保存：size 不变，只有 mtime 变。
	write(t, dir, "pkg/a.go", "v2\n")
	edited := fingerprint()
	if edited == clean {
		t.Fatal("edit did not change the fingerprint")
	}

	run(t, dir, "add", "pkg/a.go")
	staged := fingerprint()
	if staged == edited || staged == clean {
		t.Fatalf("staging did not change the fingerprint: clean=%s edited=%s staged=%s", clean, edited, staged)
	}

	run(t, dir, "commit", "-qm", "v2")
	committed := fingerprint()
	if committed == staged || committed == clean {
		t.Fatalf("commit did not change the fingerprint: clean=%s staged=%s committed=%s", clean, staged, committed)
	}

	write(t, dir, "pkg/new.go", "package a\n")
	untracked := fingerprint()
	if untracked == committed {
		t.Fatal("untracked file did not change the fingerprint")
	}
}

// 子目录比较只关心子树；兄弟目录的编辑不应触发刷新。
func TestWorktreeFingerprintIgnoresOutsideSubdir(t *testing.T) {
	dir := t.TempDir()
	run(t, dir, "init", "-q", "-b", "main")
	write(t, dir, "pkg/a.go", "v1\n")
	write(t, dir, "other/b.go", "b1\n")
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-qm", "init")

	repo, err := Open(dir, "pkg")
	if err != nil {
		t.Fatal(err)
	}
	before, err := repo.WorktreeFingerprint()
	if err != nil {
		t.Fatal(err)
	}
	write(t, dir, "other/b.go", "b2 changed\n")
	after, err := repo.WorktreeFingerprint()
	if err != nil {
		t.Fatal(err)
	}
	if after != before {
		t.Fatal("edit outside the subdir changed the fingerprint")
	}
}

// -z 状态解析：重命名取新路径，状态码保留在指纹里。
func TestStatusFilesUsesNewPathForRename(t *testing.T) {
	dir := t.TempDir()
	run(t, dir, "init", "-q", "-b", "main")
	write(t, dir, "pkg/old.go", "package a\n")
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-qm", "init")
	run(t, dir, "mv", "pkg/old.go", "pkg/new.go")

	repo, err := Open(dir, "pkg")
	if err != nil {
		t.Fatal(err)
	}
	files, err := repo.StatusFiles()
	if err != nil {
		t.Fatal(err)
	}
	if len(files) != 1 || files[0] != "new.go" {
		t.Fatalf("status files = %v", files)
	}
}

// 未提交改动保留状态码与重命名旧路径，供增量 payload 只读这些文件。
func TestWorktreeChangesReportsStatusAndOldPath(t *testing.T) {
	dir := t.TempDir()
	run(t, dir, "init", "-q", "-b", "main")
	write(t, dir, "pkg/a.go", "v1\n")
	write(t, dir, "pkg/gone.go", "bye\n")
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-qm", "init")

	write(t, dir, "pkg/a.go", "v2\n")
	write(t, dir, "pkg/new.go", "package a\n")
	if err := os.Remove(filepath.Join(dir, "pkg/gone.go")); err != nil {
		t.Fatal(err)
	}
	run(t, dir, "mv", "pkg/a.go", "pkg/renamed.go")

	repo, err := Open(dir, "pkg")
	if err != nil {
		t.Fatal(err)
	}
	changes, err := repo.WorktreeChanges()
	if err != nil {
		t.Fatal(err)
	}
	byPath := map[string]WorktreeChange{}
	for _, change := range changes {
		byPath[change.Path] = change
	}
	if change := byPath["renamed.go"]; change.Code[0] != 'R' || change.OldPath != "a.go" {
		t.Fatalf("rename change = %+v (all %+v)", change, changes)
	}
	if change := byPath["gone.go"]; change.Code != " D" {
		t.Fatalf("delete change = %+v", change)
	}
	if change := byPath["new.go"]; change.Code != "??" {
		t.Fatalf("untracked change = %+v", change)
	}
}

// Git status 报出的所有路径都保留；.gitignore 由 Git 自己生效。
func TestWorktreeChangesIncludesAllGitPaths(t *testing.T) {
	dir := t.TempDir()
	run(t, dir, "init", "-q", "-b", "main")
	write(t, dir, ".gitignore", "ignored.log\n")
	tracked := []string{
		".github/workflows/ssa2llvm-test.yml",
		".hidden/config.yml",
		".intentflow/review.json",
		"dist/app.js",
		"vendor/lib/util.go",
		"node_modules/pkg/index.js",
		"build/out.go",
		"bin/tool.sh",
	}
	for _, path := range tracked {
		write(t, dir, path, "v1\n")
	}
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-qm", "init")

	repo, err := Open(dir, "")
	if err != nil {
		t.Fatal(err)
	}
	clean, err := repo.WorktreeFingerprint()
	if err != nil {
		t.Fatal(err)
	}

	// 未跟踪且被 .gitignore 匹配的文件由 Git 排除，不进入状态与指纹。
	write(t, dir, "ignored.log", "ignored\n")
	afterIgnored, err := repo.WorktreeFingerprint()
	if err != nil {
		t.Fatal(err)
	}
	if afterIgnored != clean {
		t.Fatal("gitignored file changed the fingerprint")
	}
	changes, err := repo.WorktreeChanges()
	if err != nil {
		t.Fatal(err)
	}
	if len(changes) != 0 {
		t.Fatalf("gitignored changes = %+v", changes)
	}

	for _, path := range tracked {
		write(t, dir, path, "v2\n")
	}
	untracked := ".github/workflows/untracked.yml"
	write(t, dir, untracked, "new\n")
	state, err := repo.WorktreeState()
	if err != nil {
		t.Fatal(err)
	}
	if state.Fingerprint == clean {
		t.Fatal("visible changes did not change the fingerprint")
	}
	got := make(map[string]WorktreeChange, len(state.Changes))
	for _, change := range state.Changes {
		got[change.Path] = change
	}
	if len(got) != len(tracked)+1 {
		t.Fatalf("changes = %+v, want %d tracked + 1 untracked", state.Changes, len(tracked))
	}
	for _, path := range tracked {
		if change, ok := got[path]; !ok || change.Code != " M" {
			t.Errorf("tracked %q change = %+v, ok=%v", path, change, ok)
		}
	}
	if change, ok := got[untracked]; !ok || change.Code != "??" {
		t.Errorf("untracked %q change = %+v, ok=%v", untracked, change, ok)
	}
	if _, ok := got["ignored.log"]; ok {
		t.Fatal("gitignored path leaked into worktree changes")
	}
}

// 前后两侧的读取要跳过二进制与超限文件，避免把整块内容塞进 payload。
func TestReadWorktreeAndRefText(t *testing.T) {
	dir := t.TempDir()
	run(t, dir, "init", "-q", "-b", "main")
	write(t, dir, "pkg/a.go", "v1\n")
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-qm", "init")
	write(t, dir, "pkg/a.go", "v2\n")

	repo, err := Open(dir, "pkg")
	if err != nil {
		t.Fatal(err)
	}
	if got, ok := repo.ReadRefText("HEAD", "a.go", 1024); !ok || got != "v1\n" {
		t.Fatalf("HEAD a.go = %q ok=%v", got, ok)
	}
	if got, ok := repo.ReadWorktreeText("a.go", 1024); !ok || got != "v2\n" {
		t.Fatalf("worktree a.go = %q ok=%v", got, ok)
	}
	write(t, dir, "pkg/bin.dat", "a\x00b")
	if _, ok := repo.ReadWorktreeText("bin.dat", 1024); ok {
		t.Fatal("binary file was read as text")
	}
	if _, ok := repo.ReadRefText("HEAD", "bin.dat", 1024); ok {
		t.Fatal("missing ref file was read")
	}
}

// 一次状态读取同时给出 HEAD、指纹与改动列表，刷新路径不再重复 git status。
func TestWorktreeStateSharesOneStatusRead(t *testing.T) {
	dir := t.TempDir()
	run(t, dir, "init", "-q", "-b", "main")
	write(t, dir, "pkg/a.go", "v1\n")
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-qm", "init")
	write(t, dir, "pkg/a.go", "v2\n")
	write(t, dir, "pkg/new.go", "package a\n")

	repo, err := Open(dir, "pkg")
	if err != nil {
		t.Fatal(err)
	}
	state, err := repo.WorktreeState()
	if err != nil {
		t.Fatal(err)
	}
	if state.HEAD == "" || state.Fingerprint == "" {
		t.Fatalf("state = %+v", state)
	}
	if len(state.Changes) != 2 || state.Changes[0].Path != "a.go" || state.Changes[1].Path != "new.go" {
		t.Fatalf("changes = %+v", state.Changes)
	}
	fingerprint, err := repo.WorktreeFingerprint()
	if err != nil {
		t.Fatal(err)
	}
	if fingerprint != state.Fingerprint {
		t.Fatalf("fingerprint = %s, state = %s", fingerprint, state.Fingerprint)
	}
}

// 多个 before 文件只启动一个 git 进程；缺失、二进制与超限文件跳过。
func TestReadRefTextsBatches(t *testing.T) {
	dir := t.TempDir()
	run(t, dir, "init", "-q", "-b", "main")
	write(t, dir, "pkg/a.go", "v1\n")
	write(t, dir, "pkg/b.go", "package b\n")
	write(t, dir, "pkg/bin.dat", "a\x00b")
	write(t, dir, "pkg/big.txt", "01234567890123456789")
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-qm", "init")
	write(t, dir, "pkg/a.go", "v2\n")

	repo, err := Open(dir, "pkg")
	if err != nil {
		t.Fatal(err)
	}
	texts := repo.ReadRefTexts("HEAD", []string{"a.go", "b.go", "missing.go", "bin.dat", "big.txt"}, 12)
	if texts["a.go"] != "v1\n" || texts["b.go"] != "package b\n" {
		t.Fatalf("texts = %+v", texts)
	}
	for _, name := range []string{"missing.go", "bin.dat", "big.txt"} {
		if _, ok := texts[name]; ok {
			t.Fatalf("%s should be skipped: %+v", name, texts)
		}
	}
	if got, ok := repo.ReadRefText("HEAD", "a.go", 1024); !ok || got != "v1\n" {
		t.Fatalf("single read = %q ok=%v", got, ok)
	}
}

func TestSnapshotRefHardlinksUnchangedAndRestoresModified(t *testing.T) {
	dir := t.TempDir()
	run(t, dir, "init", "-q", "-b", "main")
	write(t, dir, "pkg/a.go", "v1\n")
	write(t, dir, "pkg/keep.go", "keep\n")
	write(t, dir, "gone.go", "gone\n")
	run(t, dir, "add", ".")
	run(t, dir, "commit", "-q", "-m", "base")
	repo, err := Open(dir, "")
	if err != nil {
		t.Fatal(err)
	}
	write(t, dir, "pkg/a.go", "v2\n")
	if err := os.Remove(filepath.Join(dir, "gone.go")); err != nil {
		t.Fatal(err)
	}
	write(t, dir, "untracked.go", "new\n")
	before := filepath.Join(t.TempDir(), "before")
	if err := repo.SnapshotRef("HEAD", before); err != nil {
		t.Fatal(err)
	}
	if body, _ := os.ReadFile(filepath.Join(before, "pkg/a.go")); string(body) != "v1\n" {
		t.Fatalf("modified file = %q, want base content", body)
	}
	if body, _ := os.ReadFile(filepath.Join(before, "gone.go")); string(body) != "gone\n" {
		t.Fatalf("deleted file = %q, want base content", body)
	}
	if _, err := os.Stat(filepath.Join(before, "untracked.go")); !os.IsNotExist(err) {
		t.Fatalf("untracked file must not appear in the base tree")
	}
	keepSrc, _ := os.Stat(filepath.Join(dir, "pkg/keep.go"))
	keepDst, _ := os.Stat(filepath.Join(before, "pkg/keep.go"))
	if !os.SameFile(keepSrc, keepDst) {
		t.Fatalf("unchanged file should be a hardlink")
	}
	changedSrc, _ := os.Stat(filepath.Join(dir, "pkg/a.go"))
	changedDst, _ := os.Stat(filepath.Join(before, "pkg/a.go"))
	if os.SameFile(changedSrc, changedDst) {
		t.Fatalf("modified file must not share the worktree inode")
	}
}
