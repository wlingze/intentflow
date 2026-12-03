package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/wlingze/intentflow/internal/monitor"
	"github.com/wlingze/intentflow/internal/serve"
)

func TestParseGitHubRemote(t *testing.T) {
	cases := map[string]string{
		"git@github.com:wlingze/intentflow.git":             "wlingze/intentflow",
		"https://github.com/wlingze/intentflow.git":         "wlingze/intentflow",
		"https://github.com/wlingze/intentflow":             "wlingze/intentflow",
		"ssh://git@github.com/wlingze/intentflow.git":       "wlingze/intentflow",
		"git@gitlab.com:wlingze/intentflow.git":             "",
		"https://example.com/github.com/wlingze/intentflow": "wlingze/intentflow",
		"git@github.com:wlingze":                            "",
	}
	for raw, want := range cases {
		if got := parseGitHubRemote(raw); got != want {
			t.Errorf("parseGitHubRemote(%q) = %q, want %q", raw, got, want)
		}
	}
}

func TestGithubBranchURL(t *testing.T) {
	got := githubBranchURL("wlingze/intentflow", "feat/monitor watch")
	if got != "https://github.com/wlingze/intentflow/tree/feat/monitor%20watch" {
		t.Fatalf("url = %q", got)
	}
}

func TestPreferPR(t *testing.T) {
	open := prInfo{number: 1, state: "OPEN", updated: "2026-01-01"}
	merged := prInfo{number: 2, state: "MERGED", updated: "2026-02-01"}
	closed := prInfo{number: 3, state: "CLOSED", updated: "2026-03-01"}
	if !preferPR(open, merged) || preferPR(merged, open) {
		t.Fatal("open PR must win over merged")
	}
	if !preferPR(merged, closed) {
		t.Fatal("merged PR must win over closed")
	}
	if !preferPR(closed, prInfo{number: 4, state: "CLOSED", updated: "2025-01-01"}) {
		t.Fatal("newer closed PR must win")
	}
}

func TestReorderWatchArgs(t *testing.T) {
	got := reorderWatchArgs(
		[]string{"feat/x", "--by", "bot a", "--body", "先看权限位", "--json"},
		map[string]bool{"by": true, "body": true},
	)
	want := []string{"--by", "bot a", "--body", "先看权限位", "--json", "feat/x"}
	if strings.Join(got, "\x00") != strings.Join(want, "\x00") {
		t.Fatalf("got %q want %q", got, want)
	}
	inline := reorderWatchArgs([]string{"--body=hello", "id"}, map[string]bool{"body": true})
	if strings.Join(inline, " ") != "--body=hello id" {
		t.Fatalf("inline = %q", inline)
	}
}

type watchSource struct {
	rows  []serve.DirBranch
	state serve.DirState
}

func (s *watchSource) Root() string { return "/projects" }
func (s *watchSource) List(context.Context, bool) ([]serve.DirBranch, error) {
	return append([]serve.DirBranch(nil), s.rows...), nil
}
func (s *watchSource) State() serve.DirState { return s.state }
func (s *watchSource) Subscribe(context.Context) (<-chan serve.DirDelta, func()) {
	return make(chan serve.DirDelta), func() {}
}
func (s *watchSource) Open(string) (serve.DirWorkbench, error) {
	return nil, serve.ErrWorkbenchNotFound
}

func watchTestServer(t *testing.T) (*httptest.Server, *watchSource, *monitor.Store) {
	t.Helper()
	source := &watchSource{
		state: serve.DirState{ScannedAt: time.Now()},
		rows: []serve.DirBranch{
			{
				ID: "aaaa1111", Repo: "intentflow", Branch: "feat/monitor", Path: "/projects/feat-monitor",
				Base: "main", Ahead: 2, Changed: 3, Dirty: 1, LastActivity: time.Now().Add(-time.Minute),
				PRNumber: 12, PRState: "OPEN", GitHubURL: "https://github.com/wlingze/intentflow/pull/12",
				Remote: "wlingze/intentflow",
			},
			{
				ID: "bbbb2222", Repo: "intentflow", Branch: "feat/merged", Path: "/projects/feat-merged",
				Base: "main", Merged: true, LastActivity: time.Now().Add(-48 * time.Hour),
			},
		},
	}
	store, err := monitor.Open(filepath.Join(t.TempDir(), "monitor.json"))
	if err != nil {
		t.Fatal(err)
	}
	handler, err := serve.NewDirHandler(serve.DirConfig{
		DistFS: fstest.MapFS{
			"index.html":    {Data: []byte("index")},
			"dirindex.html": {Data: []byte("dirindex")},
		},
		Source: source, Monitor: store,
	})
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	return server, source, store
}

func captureWatchStdout(t *testing.T, fn func() error) (string, error) {
	t.Helper()
	old := os.Stdout
	read, write, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stdout = write
	runErr := fn()
	_ = write.Close()
	os.Stdout = old
	raw, readErr := io.ReadAll(read)
	_ = read.Close()
	if readErr != nil {
		t.Fatal(readErr)
	}
	return string(raw), runErr
}

func TestWatchCLIAddPinNoteListReport(t *testing.T) {
	server, _, _ := watchTestServer(t)

	if _, err := captureWatchStdout(t, func() error {
		return runWatch([]string{"add", "intentflow/feat/monitor", "--addr", server.URL, "--by", "bot-a", "--json"})
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := captureWatchStdout(t, func() error {
		return runWatch([]string{"pin", "aaaa1111", "--addr", server.URL, "--json"})
	}); err != nil {
		t.Fatal(err)
	}
	noteOutput, err := captureWatchStdout(t, func() error {
		return runWatch([]string{"note", "aaaa1111", "--addr", server.URL, "--by", "bot-a", "--body", "先看权限位", "--json"})
	})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(noteOutput, `"body": "先看权限位"`) {
		t.Fatalf("note output = %s", noteOutput)
	}

	listOutput, err := captureWatchStdout(t, func() error {
		return runWatch([]string{"list", "--addr", server.URL, "--json"})
	})
	if err != nil {
		t.Fatal(err)
	}
	var page struct {
		Counts struct {
			Pending int `json:"pending"`
			Pinned  int `json:"pinned"`
			Merged  int `json:"merged"`
		} `json:"counts"`
		Items []struct {
			ID            string   `json:"id"`
			Pinned        bool     `json:"pinned"`
			NotesCount    int      `json:"notes_count"`
			Followers     []string `json:"followers"`
			IntentflowURL string   `json:"intentflow_url"`
			GitHubURL     string   `json:"github_url"`
		} `json:"items"`
	}
	if err := json.Unmarshal([]byte(listOutput), &page); err != nil {
		t.Fatalf("list JSON: %v\n%s", err, listOutput)
	}
	if page.Counts.Pinned != 1 || page.Counts.Pending != 1 || page.Counts.Merged != 1 {
		t.Fatalf("counts = %+v", page.Counts)
	}
	if len(page.Items) == 0 || page.Items[0].ID != "aaaa1111" || !page.Items[0].Pinned || page.Items[0].NotesCount != 1 {
		t.Fatalf("items = %+v", page.Items)
	}
	if page.Items[0].IntentflowURL != server.URL+"/wt/aaaa1111/" {
		t.Fatalf("intentflow_url = %q", page.Items[0].IntentflowURL)
	}
	if page.Items[0].GitHubURL != "https://github.com/wlingze/intentflow/pull/12" {
		t.Fatalf("github_url = %q", page.Items[0].GitHubURL)
	}

	reportPath := filepath.Join(t.TempDir(), "daily.md")
	if _, err := captureWatchStdout(t, func() error {
		return runWatch([]string{"report", "--addr", server.URL, "--out", reportPath, "--public-url", "http://192.168.5.6:18123"})
	}); err != nil {
		t.Fatal(err)
	}
	report, err := os.ReadFile(reportPath)
	if err != nil {
		t.Fatal(err)
	}
	text := string(report)
	for _, want := range []string{
		"http://192.168.5.6:18123/wt/aaaa1111/",
		"https://github.com/wlingze/intentflow/pull/12",
		"★ intentflow/feat/monitor",
		"先看权限位",
		"已合并剔除：1",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("report missing %q:\n%s", want, text)
		}
	}

	// The merged branch is excluded by default.
	if strings.Contains(text, "feat/merged") {
		t.Fatalf("report includes merged branch:\n%s", text)
	}
}

func TestWatchCLIExitCodes(t *testing.T) {
	server, source, _ := watchTestServer(t)

	// Unknown selector: 3.
	_, err := captureWatchStdout(t, func() error {
		return runWatch([]string{"pin", "does/not/exist", "--addr", server.URL})
	})
	var failure *watchFailure
	if !errors.As(err, &failure) || failure.code != watchExitNotFound {
		t.Fatalf("unknown selector err = %v", err)
	}

	// Empty note: 2.
	_, err = captureWatchStdout(t, func() error {
		return runWatch([]string{"note", "aaaa1111", "--addr", server.URL, "--body", "   "})
	})
	if !errors.As(err, &failure) || failure.code != watchExitUsage {
		t.Fatalf("empty note err = %v", err)
	}

	// Stale scan: 3 with an explicit reason.
	source.state.ScannedAt = time.Now().Add(-time.Hour)
	_, err = captureWatchStdout(t, func() error {
		return runWatch([]string{"status", "--addr", server.URL, "--max-stale", "5m"})
	})
	if !errors.As(err, &failure) || failure.code != watchExitNotFound || !strings.Contains(failure.message, "陈旧") {
		t.Fatalf("stale status err = %v", err)
	}

	// Fresh again, but no server: 4.
	source.state.ScannedAt = time.Now()
	server.Close()
	_, err = captureWatchStdout(t, func() error {
		return runWatch([]string{"list", "--addr", server.URL})
	})
	if !errors.As(err, &failure) || failure.code != watchExitUnreachable {
		t.Fatalf("unreachable err = %v", err)
	}
}
