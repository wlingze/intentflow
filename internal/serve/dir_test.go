package serve

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/wlingze/intentflow/internal/contract"
	"github.com/wlingze/intentflow/internal/reviewctx"
)

type fakeDirSource struct {
	root      string
	branches  []DirBranch
	state     DirState
	opens     int
	lists     int
	refreshed int
	events    chan DirDelta
}

func (s *fakeDirSource) Root() string { return s.root }

func (s *fakeDirSource) List(_ context.Context, refresh bool) ([]DirBranch, error) {
	s.lists++
	if refresh {
		s.refreshed++
	}
	return append([]DirBranch(nil), s.branches...), nil
}

func (s *fakeDirSource) State() DirState { return s.state }

func (s *fakeDirSource) Subscribe(ctx context.Context) (<-chan DirDelta, func()) {
	if s.events == nil {
		s.events = make(chan DirDelta, 4)
	}
	return s.events, func() {}
}

func (s *fakeDirSource) Open(id string) (DirWorkbench, error) {
	s.opens++
	for _, item := range s.branches {
		if item.ID == id {
			return newFakeDirWorkbench(item), nil
		}
	}
	return nil, fmt.Errorf("%w: %s", ErrWorkbenchNotFound, id)
}

type fakeDirWorkbench struct {
	payload     contract.Payload
	revisions   contract.RevisionList
	loaded      []string
	fingerprint int
}

func newFakeDirWorkbench(item DirBranch) *fakeDirWorkbench {
	ctx := reviewctx.NewContext(item.Path, item.Branch, "main", "HEAD", "range", "", contract.CodeBundle{})
	return &fakeDirWorkbench{
		payload:   contract.Payload{Session: reviewctx.Empty(ctx)},
		revisions: contract.RevisionList{Base: "main", Head: "HEAD", Current: "range"},
	}
}

func (w *fakeDirWorkbench) Current() contract.Payload { return w.payload }

func (w *fakeDirWorkbench) Load(revision string) (contract.Payload, error) {
	w.loaded = append(w.loaded, revision)
	payload := w.payload
	payload.Session.Context.Revision = revision
	return payload, nil
}

func (w *fakeDirWorkbench) Revisions() (contract.RevisionList, error) { return w.revisions, nil }

func (w *fakeDirWorkbench) Fingerprint() (string, error) {
	w.fingerprint++
	return "fp", nil
}

func dirTestDist() fs.FS {
	return fstest.MapFS{
		"index.html":    {Data: []byte(`<script type="module" src="./assets/app.js"></script>`)},
		"dirindex.html": {Data: []byte(`<div id="dirindex-entry"></div>`)},
		"assets/app.js": {Data: []byte("console.log(1)")},
		"assets/dir.js": {Data: []byte("console.log(2)")},
	}
}

func newDirTestHandler(t *testing.T, source *fakeDirSource) http.Handler {
	t.Helper()
	handler, err := NewDirHandler(DirConfig{
		DistFS: dirTestDist(),
		Source: source,
	})
	if err != nil {
		t.Fatal(err)
	}
	return handler
}

func dirRequest(t *testing.T, handler http.Handler, target string) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, target, nil))
	return w
}

func testDirBranch(id, repo, branch string) DirBranch {
	return DirBranch{
		ID: id, Repo: repo, Branch: branch, Path: "/src/" + branch,
		Base: "main", Ahead: 2, Behind: 1, Changed: 3, Dirty: 4,
		Commit: "abc12345", Subject: "feat: directory index",
		CommittedAt: time.Now().Add(-2 * time.Hour),
	}
}

func TestDirIndexAndWorkbenchRouting(t *testing.T) {
	source := &fakeDirSource{root: "/src", branches: []DirBranch{testDirBranch("abcd1234", "intentflow", "feat/dir")}}
	handler := newDirTestHandler(t, source)

	index := dirRequest(t, handler, "/")
	body := index.Body.String()
	if index.Code != 200 || !strings.Contains(body, "dirindex-entry") {
		t.Fatalf("index = %d %s", index.Code, body)
	}

	repos := dirRequest(t, handler, "/api/repos.json")
	if repos.Code != 200 {
		t.Fatalf("repos = %d %s", repos.Code, repos.Body)
	}
	var decoded struct {
		Root     string      `json:"root"`
		Branches []DirBranch `json:"branches"`
		Version  string      `json:"version"`
		Commit   string      `json:"commit"`
		BuiltAt  string      `json:"built_at"`
	}
	if err := json.Unmarshal(repos.Body.Bytes(), &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.Root != "/src" || len(decoded.Branches) != 1 || decoded.Branches[0].ID != "abcd1234" {
		t.Fatalf("repos = %+v", decoded)
	}
	if decoded.Version == "" || decoded.Commit == "" || decoded.BuiltAt == "" {
		t.Fatalf("build identity = %q %q %q", decoded.Version, decoded.Commit, decoded.BuiltAt)
	}
	if strings.Contains(repos.Body.String(), "repo_key") {
		t.Fatalf("repo key leaked: %s", repos.Body)
	}

	redirect := dirRequest(t, handler, "/wt/abcd1234")
	if redirect.Code != http.StatusPermanentRedirect || redirect.Header().Get("Location") != "/wt/abcd1234/" {
		t.Fatalf("redirect = %d %q", redirect.Code, redirect.Header().Get("Location"))
	}

	page := dirRequest(t, handler, "/wt/abcd1234/")
	if page.Code != 200 || !strings.Contains(page.Body.String(), "assets/app.js") {
		t.Fatalf("page = %d %s", page.Code, page.Body)
	}

	asset := dirRequest(t, handler, "/wt/abcd1234/assets/app.js")
	if asset.Code != 200 || asset.Body.String() != "console.log(1)" {
		t.Fatalf("asset = %d %q", asset.Code, asset.Body)
	}

	payload := dirRequest(t, handler, "/wt/abcd1234/api/payload.json")
	if payload.Code != 200 {
		t.Fatalf("payload = %d %s", payload.Code, payload.Body)
	}
	var decodedPayload contract.Payload
	if err := json.Unmarshal(payload.Body.Bytes(), &decodedPayload); err != nil {
		t.Fatal(err)
	}
	if decodedPayload.Session.Context.Branch != "feat/dir" {
		t.Fatalf("payload branch = %q", decodedPayload.Session.Context.Branch)
	}
	if decodedPayload.Capabilities == nil || !decodedPayload.Capabilities.Watch {
		t.Fatalf("capabilities = %+v, want watch", decodedPayload.Capabilities)
	}

	revisions := dirRequest(t, handler, "/wt/abcd1234/api/revisions.json")
	if revisions.Code != 200 || !strings.Contains(revisions.Body.String(), `"range"`) {
		t.Fatalf("revisions = %d %s", revisions.Code, revisions.Body)
	}

	// 同一 worktree 的多个请求只打开一次；打开后命中缓存。
	if source.opens != 1 {
		t.Fatalf("opens = %d, want 1", source.opens)
	}

	if missing := dirRequest(t, handler, "/wt/ffffffff/"); missing.Code != 404 {
		t.Fatalf("missing = %d", missing.Code)
	}
	if bad := dirRequest(t, handler, "/wt/../etc/"); bad.Code != 404 {
		t.Fatalf("bad id = %d", bad.Code)
	}
	if health := dirRequest(t, handler, "/healthz"); health.Code != 200 || health.Body.String() != "ok\n" {
		t.Fatalf("health = %d %q", health.Code, health.Body)
	}
}

func TestDirIndexRefreshBypassesSourceCache(t *testing.T) {
	source := &fakeDirSource{root: "/src"}
	handler := newDirTestHandler(t, source)
	_ = dirRequest(t, handler, "/")
	_ = dirRequest(t, handler, "/api/repos.json?refresh=1")
	_ = dirRequest(t, handler, "/api/repos.json")
	if source.lists != 2 || source.refreshed != 1 {
		t.Fatalf("lists = %d refreshed = %d", source.lists, source.refreshed)
	}
}

func TestDirIndexEmptyState(t *testing.T) {
	handler := newDirTestHandler(t, &fakeDirSource{root: "/empty"})
	index := dirRequest(t, handler, "/")
	if index.Code != 200 || !strings.Contains(index.Body.String(), "dirindex-entry") {
		t.Fatalf("empty index = %d %s", index.Code, index.Body)
	}
	repos := dirRequest(t, handler, "/api/repos.json")
	if !strings.Contains(repos.Body.String(), `"branches":[]`) {
		t.Fatalf("empty repos = %s", repos.Body)
	}
}

func TestDirWorktreeShutdown(t *testing.T) {
	source := &fakeDirSource{root: "/src", branches: []DirBranch{testDirBranch("abcd1234", "intentflow", "feat/dir")}}
	shutdown := NewShutdown()
	handler, err := NewDirHandler(DirConfig{DistFS: dirTestDist(), Source: source, Shutdown: shutdown})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/wt/abcd1234/api/shutdown", nil)
	req.RemoteAddr = "127.0.0.1:1234"
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatalf("shutdown = %d %s", w.Code, w.Body)
	}
	select {
	case <-shutdown.Done():
	default:
		t.Fatal("shutdown channel not closed")
	}
}

func TestDirWorktreeRevisionLoad(t *testing.T) {
	source := &fakeDirSource{root: "/src", branches: []DirBranch{testDirBranch("abcd1234", "intentflow", "feat/dir")}}
	handler := newDirTestHandler(t, source)
	response := dirRequest(t, handler, "/wt/abcd1234/api/payload.json?revision=worktree")
	if response.Code != 200 {
		t.Fatalf("payload = %d %s", response.Code, response.Body)
	}
	var payload contract.Payload
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Session.Context.Revision != "worktree" {
		t.Fatalf("revision = %q", payload.Session.Context.Revision)
	}
}

func TestDirEventsSendsSnapshotThenDelta(t *testing.T) {
	source := &fakeDirSource{root: "/src", branches: []DirBranch{testDirBranch("abcd1234", "intentflow", "feat/dir")}}
	handler := newDirTestHandler(t, source)
	server := httptest.NewServer(handler)
	defer server.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, server.URL+"/api/events", nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if got := resp.Header.Get("Content-Type"); !strings.HasPrefix(got, "text/event-stream") {
		t.Fatalf("content type = %q", got)
	}
	reader := bufio.NewReader(resp.Body)
	event, data := readSSE(t, reader)
	if event != "snapshot" || !strings.Contains(data, "feat/dir") {
		t.Fatalf("snapshot event = %q data=%s", event, data)
	}

	changed := testDirBranch("abcd1234", "intentflow", "feat/dir")
	changed.Dirty = 0
	source.events <- DirDelta{Updated: []DirBranch{changed}, DirState: DirState{Scanning: false}}
	event, data = readSSE(t, reader)
	if event != "delta" || !strings.Contains(data, "abcd1234") {
		t.Fatalf("delta event = %q data=%s", event, data)
	}
	if strings.Contains(data, "feat/other") {
		t.Fatalf("unexpected row in delta: %s", data)
	}
}

func readSSE(t *testing.T, reader *bufio.Reader) (string, string) {
	t.Helper()
	event, data := "", ""
	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			t.Fatal(err)
		}
		line = strings.TrimRight(line, "\n")
		if line == "" {
			if event == "" && data == "" {
				continue
			}
			return event, data
		}
		if strings.HasPrefix(line, "event: ") {
			event = strings.TrimPrefix(line, "event: ")
		}
		if strings.HasPrefix(line, "data: ") {
			data = strings.TrimPrefix(line, "data: ")
		}
	}
}
