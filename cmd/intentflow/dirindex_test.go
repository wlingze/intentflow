package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/wlingze/intentflow/internal/contract"
	"github.com/wlingze/intentflow/internal/serve"
)

func gitIn(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(),
		"GIT_AUTHOR_NAME=fixture", "GIT_AUTHOR_EMAIL=fixture@example.invalid",
		"GIT_COMMITTER_NAME=fixture", "GIT_COMMITTER_EMAIL=fixture@example.invalid",
	)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return string(out)
}

func findDirBranch(t *testing.T, items []serve.DirBranch, branch string) serve.DirBranch {
	t.Helper()
	for _, item := range items {
		if item.Branch == branch {
			return item
		}
	}
	t.Fatalf("branch %q not found in %+v", branch, items)
	return serve.DirBranch{}
}

func TestScanDirectoryFindsReposAndWorktrees(t *testing.T) {
	f := newFixture(t)
	f.write("a.txt", "a\n")
	f.commit("c1")

	// 工作树放在仓库目录内：主仓库会被 WalkDir 先看到，必须靠
	// git worktree list 补全其它工作树。
	worktree := filepath.Join(f.root, "wt-feature")
	gitIn(t, f.root, "worktree", "add", "-q", "-b", "feature/x", worktree)
	if err := os.WriteFile(filepath.Join(worktree, "a.txt"), []byte("a2\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	gitIn(t, worktree, "add", "-A")
	gitIn(t, worktree, "commit", "-qm", "feature change")
	if err := os.WriteFile(filepath.Join(worktree, "b.txt"), []byte("dirty\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	source, err := newDirIndexSource(f.root)
	if err != nil {
		t.Fatal(err)
	}
	items, err := source.List(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 2 {
		t.Fatalf("items = %+v, want main + feature/x", items)
	}
	repoName := filepath.Base(f.root)
	feature := findDirBranch(t, items, "feature/x")
	if feature.Repo != repoName || feature.Path != worktree {
		t.Fatalf("feature = %+v, want repo %q path %q", feature, repoName, worktree)
	}
	if feature.Ahead != 1 || feature.Behind != 0 {
		t.Fatalf("ahead/behind = %d/%d, want 1/0", feature.Ahead, feature.Behind)
	}
	if feature.Changed != 1 || feature.Dirty != 1 {
		t.Fatalf("changed/dirty = %d/%d, want 1/1", feature.Changed, feature.Dirty)
	}
	if feature.Commit == "" || feature.Subject != "feature change" {
		t.Fatalf("commit = %q %q", feature.Commit, feature.Subject)
	}
	if feature.Base == "" || feature.ID == "" {
		t.Fatalf("base/id missing: %+v", feature)
	}
	if main := findDirBranch(t, items, "main"); main.Path != f.root || main.Changed != 0 {
		t.Fatalf("main = %+v", main)
	}

	// 打开分支工作台：默认 revision 是分支范围，不是只有工作区改动。
	workbench, err := source.Open(feature.ID)
	if err != nil {
		t.Fatal(err)
	}
	payload := workbench.Current()
	if len(payload.Code.Files) != 1 || payload.Code.Files[0].Path != "a.txt" {
		t.Fatalf("payload files = %+v", payload.Code.Files)
	}
	revisions, err := workbench.Revisions()
	if err != nil {
		t.Fatal(err)
	}
	if revisions.Current != "range" {
		t.Fatalf("current revision = %q, want range", revisions.Current)
	}
	// 切到工作区 revision 不需要重启服务，也能看到未提交文件。
	dirty, err := workbench.Load("worktree")
	if err != nil {
		t.Fatal(err)
	}
	if len(dirty.Code.Files) != 1 || dirty.Code.Files[0].Path != "b.txt" {
		t.Fatalf("worktree files = %+v", dirty.Code.Files)
	}
}

func TestDirSourceRejectsMissingDirectory(t *testing.T) {
	if _, err := newDirIndexSource(filepath.Join(t.TempDir(), "missing")); err == nil {
		t.Fatal("missing directory must fail")
	}
}

func TestServeRejectsConflictingDirectoryFlags(t *testing.T) {
	cases := [][]string{
		{"--dir", t.TempDir(), "--root", t.TempDir()},
		{"--dir", t.TempDir(), "--pr-dir", t.TempDir()},
		{"--dir", t.TempDir(), "--patch", "x.patch"},
	}
	for _, args := range cases {
		err := runServe(args)
		if err == nil || !strings.Contains(err.Error(), "不能同时使用") && !strings.Contains(err.Error(), "指向不同目录") {
			t.Fatalf("runServe(%v) = %v", args, err)
		}
	}
}

func TestListRefreshPicksUpNewWorktree(t *testing.T) {
	f := newFixture(t)
	f.write("a.txt", "a\n")
	f.commit("c1")
	source, err := newDirIndexSource(f.root)
	if err != nil {
		t.Fatal(err)
	}
	first, err := source.List(context.Background(), true)
	if err != nil || len(first) != 1 {
		t.Fatalf("first = %+v, %v", first, err)
	}
	worktree := filepath.Join(f.root, "wt-new")
	gitIn(t, f.root, "worktree", "add", "-q", "-b", "feature/new", worktree)

	cached, err := source.List(context.Background(), false)
	if err != nil || len(cached) != 1 {
		t.Fatalf("cached = %+v, %v; want 1 until TTL expires", cached, err)
	}
	refreshed, err := source.List(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	findDirBranch(t, refreshed, "feature/new")
}

func TestScanDirectoryEmpty(t *testing.T) {
	root := t.TempDir()
	source, err := newDirIndexSource(root)
	if err != nil {
		t.Fatal(err)
	}
	items, err := source.List(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 0 {
		t.Fatalf("items = %+v, want none", items)
	}
}

func TestScanDirectoryGroupsSeparateRepos(t *testing.T) {
	root := t.TempDir()
	for _, name := range []string{"repo-a", "repo-b"} {
		dir := filepath.Join(root, name)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		gitIn(t, dir, "init", "-q", "-b", "main")
		gitIn(t, dir, "config", "user.name", "fixture")
		gitIn(t, dir, "config", "user.email", "fixture@example.invalid")
		if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("a\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		gitIn(t, dir, "add", "-A")
		gitIn(t, dir, "commit", "-qm", "c1")
	}
	source, err := newDirIndexSource(root)
	if err != nil {
		t.Fatal(err)
	}
	items, err := source.List(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 2 {
		t.Fatalf("items = %+v", items)
	}
	if items[0].Repo != "repo-a" || items[1].Repo != "repo-b" {
		t.Fatalf("repos = %q, %q", items[0].Repo, items[1].Repo)
	}
}

func TestDirServerServesBranchWorkbench(t *testing.T) {
	f := newFixture(t)
	f.write("a.txt", "a\n")
	f.commit("c1")
	gitIn(t, f.root, "switch", "-qc", "feature/x")
	f.write("b.txt", "b\n")
	f.commit("feature change")

	source, err := newDirIndexSource(f.root)
	if err != nil {
		t.Fatal(err)
	}
	items, err := source.List(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	feature := findDirBranch(t, items, "feature/x")

	handler, err := serve.NewDirHandler(serve.DirConfig{
		DistFS: fstest.MapFS{
			"index.html":    {Data: []byte("frontend")},
			"dirindex.html": {Data: []byte("dirindex")},
			"assets/app.js": {Data: []byte("js")},
		},
		Source: source,
	})
	if err != nil {
		t.Fatal(err)
	}
	request := func(target string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, target, nil))
		return w
	}

	index := request("/")
	if index.Code != 200 || !strings.Contains(index.Body.String(), "dirindex") {
		t.Fatalf("index = %d %s", index.Code, index.Body)
	}
	repos := request("/api/repos.json")
	if repos.Code != 200 || !strings.Contains(repos.Body.String(), "feature/x") {
		t.Fatalf("repos = %d %s", repos.Code, repos.Body)
	}
	page := request("/wt/" + feature.ID + "/")
	if page.Code != 200 || page.Body.String() != "frontend" {
		t.Fatalf("page = %d %s", page.Code, page.Body)
	}
	payloadResponse := request("/wt/" + feature.ID + "/api/payload.json")
	if payloadResponse.Code != 200 {
		t.Fatalf("payload = %d %s", payloadResponse.Code, payloadResponse.Body)
	}
	var payload contract.Payload
	if err := json.Unmarshal(payloadResponse.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Session.Context.Branch != "feature/x" || len(payload.Code.Files) != 1 {
		t.Fatalf("payload = branch %q files %+v", payload.Session.Context.Branch, payload.Code.Files)
	}
}

func TestDirScanCacheUpdatesDirtyAndCommit(t *testing.T) {
	f := newFixture(t)
	f.write("a.txt", "a\n")
	f.commit("c1")
	source, err := newDirIndexSource(f.root)
	if err != nil {
		t.Fatal(err)
	}
	first, err := source.List(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	firstRow := findDirBranch(t, first, "main")
	if firstRow.Dirty != 0 || firstRow.Commit == "" {
		t.Fatalf("first = %+v", firstRow)
	}

	if err := os.WriteFile(filepath.Join(f.root, "a.txt"), []byte("dirty\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	dirty, err := source.List(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	dirtyRow := findDirBranch(t, dirty, "main")
	if dirtyRow.Dirty != 1 || dirtyRow.Commit != firstRow.Commit {
		t.Fatalf("dirty = %+v, want same commit and dirty=1", dirtyRow)
	}

	gitIn(t, f.root, "add", "-A")
	gitIn(t, f.root, "commit", "-qm", "c2")
	cleaned, err := source.List(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	cleanRow := findDirBranch(t, cleaned, "main")
	if cleanRow.Dirty != 0 || cleanRow.Commit == firstRow.Commit || cleanRow.Subject != "c2" {
		t.Fatalf("clean = %+v, want new commit and clean tree", cleanRow)
	}
}

func TestDirScanBroadcastsOnlyChangedRows(t *testing.T) {
	f := newFixture(t)
	f.write("a.txt", "a\n")
	f.commit("c1")
	source, err := newDirIndexSource(f.root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := source.List(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	events, unsubscribe := source.Subscribe(ctx)
	defer unsubscribe()

	if err := os.WriteFile(filepath.Join(f.root, "a.txt"), []byte("dirty\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := source.List(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	select {
	case delta := <-events:
		if len(delta.Updated) != 1 {
			t.Fatalf("updated = %+v, want exactly one row", delta.Updated)
		}
		if delta.Updated[0].Branch != "main" || delta.Updated[0].Dirty != 1 {
			t.Fatalf("delta row = %+v", delta.Updated[0])
		}
		if len(delta.Removed) != 0 {
			t.Fatalf("removed = %+v", delta.Removed)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("no delta event")
	}
}

func TestDirScanTimeoutIsIsolated(t *testing.T) {
	root := t.TempDir()
	dirs := []string{filepath.Join(root, "ok"), filepath.Join(root, "slow")}
	for _, dir := range dirs {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		gitIn(t, dir, "init", "-q", "-b", "main")
		gitIn(t, dir, "config", "user.name", "fixture")
		gitIn(t, dir, "config", "user.email", "fixture@example.invalid")
		if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("a\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		gitIn(t, dir, "add", "-A")
		gitIn(t, dir, "commit", "-qm", "c1")
	}
	source, err := newDirIndexSource(root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := source.List(context.Background(), true); err != nil {
		t.Fatal(err)
	}

	orig := source.git
	source.git = func(ctx context.Context, dir string, args ...string) (string, error) {
		if dir == filepath.Join(root, "slow") {
			return "", context.DeadlineExceeded
		}
		return orig(ctx, dir, args...)
	}
	items, err := source.List(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	var slow, ok serve.DirBranch
	for _, item := range items {
		switch item.Path {
		case filepath.Join(root, "slow"):
			slow = item
		case filepath.Join(root, "ok"):
			ok = item
		}
	}
	if slow.Error == "" {
		t.Fatalf("slow row = %+v, want explicit error", slow)
	}
	if ok.Error != "" || ok.Branch != "main" {
		t.Fatalf("ok row = %+v, want healthy row", ok)
	}
}

func TestCIStatus(t *testing.T) {
	type check = struct {
		Conclusion string `json:"conclusion"`
		State      string `json:"state"`
		Status     string `json:"status"`
	}
	cases := []struct {
		name   string
		checks []check
		want   string
	}{
		{"none", nil, ""},
		{"success", []check{{Conclusion: "SUCCESS"}}, "success"},
		{"failure wins", []check{{Conclusion: "SUCCESS"}, {Conclusion: "FAILURE"}}, "failure"},
		{"pending", []check{{Status: "IN_PROGRESS"}}, "pending"},
		{"neutral", []check{{Conclusion: "NEUTRAL"}}, "success"},
	}
	for _, tc := range cases {
		if got := ciStatus(tc.checks); got != tc.want {
			t.Fatalf("%s: ciStatus = %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestDiffBranchesKeepsEmptyUpdatedArray(t *testing.T) {
	delta := diffBranches(nil, nil)
	if delta.Updated == nil {
		t.Fatal("updated must be an empty slice, not null")
	}
	raw, err := json.Marshal(delta)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"updated":[]`) {
		t.Fatalf("delta JSON = %s, want updated:[]", raw)
	}
}

func TestScanMarksMergedBranches(t *testing.T) {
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
	gitIn(t, repo, "commit", "-qm", "c1")
	gitIn(t, repo, "checkout", "-qb", "feat/merged")
	if err := os.WriteFile(filepath.Join(repo, "b.txt"), []byte("b\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	gitIn(t, repo, "add", "-A")
	gitIn(t, repo, "commit", "-qm", "c2")
	gitIn(t, repo, "checkout", "-q", "main")
	gitIn(t, repo, "merge", "-q", "--no-ff", "feat/merged", "-m", "merge feat/merged")
	worktree := filepath.Join(root, "wt-merged")
	gitIn(t, repo, "worktree", "add", "-q", worktree, "feat/merged")

	source, err := newDirIndexSource(root)
	if err != nil {
		t.Fatal(err)
	}
	items, err := source.List(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	merged := findDirBranch(t, items, "feat/merged")
	if !merged.Merged || merged.Ahead != 0 {
		t.Fatalf("merged row = %+v, want merged=true ahead=0", merged)
	}
	if merged.GitHubURL != "" {
		t.Fatalf("github url without remote = %q", merged.GitHubURL)
	}
}
