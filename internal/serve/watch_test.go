package serve

import (
	"bufio"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"github.com/wlingze/intentflow/internal/contract"
	"github.com/wlingze/intentflow/internal/gitcompare"
)

func testWatcher(value *atomic.Value) *Watcher {
	w := NewWatcher(func() (string, error) { return value.Load().(string), nil })
	w.interval = 10 * time.Millisecond
	w.settle = 20 * time.Millisecond
	return w
}

func waitBaseline(t *testing.T, w *Watcher) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		w.mu.Lock()
		ready := w.last != ""
		w.mu.Unlock()
		if ready {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("watcher did not read its baseline")
}

func TestWatcherEmitsOneSettledChange(t *testing.T) {
	var value atomic.Value
	value.Store("v1")
	w := testWatcher(&value)
	defer w.Stop()
	changes, unsubscribe := w.Subscribe()
	defer unsubscribe()
	waitBaseline(t, w)

	value.Store("v2")
	select {
	case <-changes:
	case <-time.After(2 * time.Second):
		t.Fatal("no change event")
	}
	select {
	case <-changes:
		t.Fatal("duplicate change event for one save")
	case <-time.After(150 * time.Millisecond):
	}
}

func TestWatcherDebouncesRapidWrites(t *testing.T) {
	var value atomic.Value
	value.Store("v1")
	w := testWatcher(&value)
	defer w.Stop()
	changes, unsubscribe := w.Subscribe()
	defer unsubscribe()
	waitBaseline(t, w)

	// 保存过程中的中间状态不应各推一次。
	value.Store("tmp")
	time.Sleep(5 * time.Millisecond)
	value.Store("final")
	select {
	case <-changes:
	case <-time.After(2 * time.Second):
		t.Fatal("no change event")
	}
	select {
	case <-changes:
		t.Fatal("rapid writes produced more than one event")
	case <-time.After(150 * time.Millisecond):
	}
}

func TestEventsStreamPushesRepoChanged(t *testing.T) {
	var value atomic.Value
	value.Store("v1")
	w := testWatcher(&value)
	defer w.Stop()
	shutdown := NewShutdown()
	h, err := NewHandler(Config{
		DistFS:   fstest.MapFS{"index.html": {Data: []byte("frontend")}},
		Payload:  func() contract.Payload { return contract.Payload{} },
		Watcher:  w,
		Shutdown: shutdown,
	})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(h)
	defer srv.Close()

	client := &http.Client{Transport: &http.Transport{DisableCompression: true}}
	req, err := http.NewRequest(http.MethodGet, srv.URL+"/api/events", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Accept-Encoding", "gzip")
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if got := resp.Header.Get("Content-Encoding"); got != "" {
		t.Fatalf("SSE was compressed: %q", got)
	}
	if got := resp.Header.Get("Content-Type"); got == "" || got[:17] != "text/event-stream" {
		t.Fatalf("Content-Type = %q", got)
	}

	lines := make(chan string, 32)
	go func() {
		scanner := bufio.NewScanner(resp.Body)
		for scanner.Scan() {
			lines <- scanner.Text()
		}
		close(lines)
	}()
	waitLine := func(want string) {
		t.Helper()
		deadline := time.After(3 * time.Second)
		for {
			select {
			case line, ok := <-lines:
				if !ok {
					t.Fatalf("stream closed before %q", want)
				}
				if line == want {
					return
				}
			case <-deadline:
				t.Fatalf("timeout waiting for %q", want)
			}
		}
	}
	waitLine("retry: 1000")
	waitBaseline(t, w)
	value.Store("v2")
	waitLine("event: repo-changed")
}

func TestPayloadCapabilities(t *testing.T) {
	shutdown := NewShutdown()
	watcher := NewWatcher(func() (string, error) { return "", nil })
	h, err := NewHandler(Config{
		DistFS:   fstest.MapFS{"index.html": {Data: []byte("frontend")}},
		Payload:  func() contract.Payload { return contract.Payload{} },
		Shutdown: shutdown,
		Watcher:  watcher,
		Build:    Build{ID: "build-1"},
	})
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/payload", nil))
	var payload contract.Payload
	if err := json.Unmarshal(w.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Capabilities == nil || !payload.Capabilities.Shutdown || !payload.Capabilities.Watch {
		t.Fatalf("capabilities = %+v", payload.Capabilities)
	}
	if payload.Capabilities.Build != "build-1" {
		t.Fatalf("build = %q", payload.Capabilities.Build)
	}

	// 静态导出没有服务端能力，字段必须缺省。
	plain := newTestHandler(t)
	raw := httptest.NewRecorder()
	plain.ServeHTTP(raw, httptest.NewRequest(http.MethodGet, "/api/payload", nil))
	var static contract.Payload
	if err := json.Unmarshal(raw.Body.Bytes(), &static); err != nil {
		t.Fatal(err)
	}
	if static.Capabilities != nil {
		t.Fatalf("static payload has capabilities: %+v", static.Capabilities)
	}
}

func TestEventsStreamEndsOnShutdown(t *testing.T) {
	shutdown := NewShutdown()
	h, err := NewHandler(Config{
		DistFS:   fstest.MapFS{"index.html": {Data: []byte("frontend")}},
		Payload:  func() contract.Payload { return contract.Payload{} },
		Shutdown: shutdown,
	})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(h)
	defer srv.Close()
	resp, err := http.Get(srv.URL + "/api/events")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	shutdown.Trigger()
	done := make(chan error, 1)
	go func() {
		_, err := io.ReadAll(resp.Body)
		done <- err
	}()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("SSE stream stayed open after shutdown")
	}
}

// 真实仓库上的路径规则：Git 报出的隐藏、构建依赖路径改动都应推送；.gitignore 由 Git 决定。
func TestWatcherTracksAllGitPaths(t *testing.T) {
	dir := t.TempDir()
	runGit := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	writeFile := func(name, body string) {
		t.Helper()
		path := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	runGit("init", "-q", "-b", "main")
	runGit("config", "user.name", "fixture")
	runGit("config", "user.email", "fixture@example.invalid")
	writeFile(".gitignore", "ignored.log\n")
	writeFile("a.go", "package a\n")
	runGit("add", ".")
	runGit("commit", "-qm", "init")

	repo, err := gitcompare.Open(dir, "")
	if err != nil {
		t.Fatal(err)
	}
	w := NewWatcher(repo.WorktreeFingerprint)
	w.interval = 10 * time.Millisecond
	w.settle = 20 * time.Millisecond
	defer w.Stop()
	changes, unsubscribe := w.Subscribe()
	defer unsubscribe()
	waitBaseline(t, w)

	writeFile(".github/workflows/ci.yml", "name: ci\n")
	writeFile(".hidden/settings.yml", "mode: test\n")
	writeFile("dist/app.js", "console.log(1)\n")
	writeFile("vendor/lib/a.go", "package lib\n")
	writeFile("node_modules/pkg/index.js", "module.exports = 1\n")
	writeFile("build/out.go", "package out\n")
	select {
	case <-changes:
	case <-time.After(2 * time.Second):
		t.Fatal("tracked path change did not emit an event")
	}
	select {
	case <-changes:
		t.Fatal("one settled change emitted duplicate events")
	case <-time.After(150 * time.Millisecond):
	}

	writeFile("ignored.log", "ignored\n")
	select {
	case <-changes:
		t.Fatal("gitignored file change emitted an event")
	case <-time.After(200 * time.Millisecond):
	}
}

func TestEventsStreamAnnouncesBuilds(t *testing.T) {
	source := &fakeBuildSource{value: Build{ID: "old", BuiltAt: "2026-12-04T01:02:03Z"}}
	builds := testBuildWatcher(source, source.value)
	defer builds.Stop()
	h, err := NewHandler(Config{
		DistFS:       fstest.MapFS{"index.html": {Data: []byte("frontend")}},
		Payload:      func() contract.Payload { return contract.Payload{} },
		Shutdown:     NewShutdown(),
		Build:        source.value,
		BuildWatcher: builds,
	})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(h)
	defer srv.Close()

	resp, err := http.Get(srv.URL + "/api/events")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	lines := make(chan string, 32)
	go func() {
		scanner := bufio.NewScanner(resp.Body)
		for scanner.Scan() {
			lines <- scanner.Text()
		}
		close(lines)
	}()
	waitLine := func(want, contains string) {
		t.Helper()
		deadline := time.After(3 * time.Second)
		named := false
		for {
			select {
			case line, ok := <-lines:
				if !ok {
					t.Fatalf("stream closed before %q", want)
				}
				if line == "event: "+want {
					named = true
					continue
				}
				if named && strings.HasPrefix(line, "data: ") {
					if !strings.Contains(line, contains) {
						t.Fatalf("%s data = %q, want %q", want, line, contains)
					}
					return
				}
			case <-deadline:
				t.Fatalf("timeout waiting for %q", want)
			}
		}
	}
	waitLine("build", `"old"`)
	source.set(Build{ID: "new", BuiltAt: "2026-12-04T02:03:04Z"})
	waitLine("server-updated", `"new"`)
}
