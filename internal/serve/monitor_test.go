package serve

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/wlingze/intentflow/internal/monitor"
)

func newMonitorHandler(t *testing.T, source *fakeDirSource) (http.Handler, *monitor.Store, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "monitor.json")
	store, err := monitor.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	handler, err := NewDirHandler(DirConfig{DistFS: dirTestDist(), Source: source, Monitor: store})
	if err != nil {
		t.Fatal(err)
	}
	return handler, store, path
}

func monitorRequest(t *testing.T, handler http.Handler, method, target, body string) *httptest.ResponseRecorder {
	t.Helper()
	var reader *strings.Reader
	if body == "" {
		reader = strings.NewReader("")
	} else {
		reader = strings.NewReader(body)
	}
	request := httptest.NewRequest(method, target, reader)
	if body != "" {
		request.Header.Set("Content-Type", "application/json")
	}
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, request)
	return w
}

func decodeMonitorPage(t *testing.T, w *httptest.ResponseRecorder) MonitorPage {
	t.Helper()
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d %s", w.Code, w.Body)
	}
	var page MonitorPage
	if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil {
		t.Fatal(err)
	}
	return page
}

func monitorFixtures() *fakeDirSource {
	now := time.Now()
	pending := testDirBranch("aaaa1111", "intentflow", "feat/pending")
	pending.LastActivity = now.Add(-time.Minute)
	pending.Remote = "wlingze/intentflow"
	pending.PRNumber = 12
	pending.GitHubURL = "https://github.com/wlingze/intentflow/pull/12"
	pending.Ahead, pending.Dirty, pending.Changed = 3, 1, 2

	merged := testDirBranch("bbbb2222", "intentflow", "feat/merged")
	merged.Merged = true
	merged.Ahead, merged.Dirty, merged.Changed = 0, 0, 0
	merged.LastActivity = now.Add(-48 * time.Hour)

	other := testDirBranch("cccc3333", "legion", "main")
	other.LastActivity = now.Add(-24 * time.Hour)
	other.Ahead, other.Dirty, other.Changed = 0, 0, 0
	return &fakeDirSource{root: "/src", branches: []DirBranch{pending, merged, other}}
}

func TestMonitorListSortsFiltersAndPaginates(t *testing.T) {
	handler, store, _ := newMonitorHandler(t, monitorFixtures())
	if _, err := store.Pin("cccc3333", true, monitor.Identity{Repo: "legion", Branch: "main"}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Follow("aaaa1111", "bot-a", true, monitor.Identity{Repo: "intentflow", Branch: "feat/pending"}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := store.AddNote("aaaa1111", "bot-a", "先看权限位", monitor.Identity{Repo: "intentflow", Branch: "feat/pending"}); err != nil {
		t.Fatal(err)
	}

	// Default: pinned first, then recent activity. Counts cover the whole set.
	page := decodeMonitorPage(t, monitorRequest(t, handler, http.MethodGet, "/api/monitor", ""))
	if page.Sort != "activity" || page.Total != 3 || page.Counts.Pinned != 1 || page.Counts.Pending != 1 || page.Counts.Merged != 1 {
		t.Fatalf("page header = %+v", page)
	}
	if page.Items[0].ID != "cccc3333" || page.Items[1].ID != "aaaa1111" {
		t.Fatalf("order = %+v", page.Items)
	}
	if page.Items[1].Attention != 2 || page.Items[1].NotesCount != 1 || len(page.Items[1].Followers) != 1 {
		t.Fatalf("annotation = %+v", page.Items[1])
	}

	// Pending excludes merged and clean rows.
	pending := decodeMonitorPage(t, monitorRequest(t, handler, http.MethodGet, "/api/monitor?pending=1", ""))
	if pending.Total != 1 || pending.Items[0].ID != "aaaa1111" {
		t.Fatalf("pending = %+v", pending)
	}

	// Attention order, then name order.
	attention := decodeMonitorPage(t, monitorRequest(t, handler, http.MethodGet, "/api/monitor?sort=attention", ""))
	if attention.Items[0].ID != "cccc3333" || attention.Items[1].ID != "aaaa1111" {
		t.Fatalf("attention = %+v", attention.Items)
	}
	byName := decodeMonitorPage(t, monitorRequest(t, handler, http.MethodGet, "/api/monitor?sort=name", ""))
	if byName.Items[0].ID != "cccc3333" || byName.Items[1].ID != "bbbb2222" || byName.Items[2].ID != "aaaa1111" {
		t.Fatalf("name = %+v", byName.Items)
	}

	// Two pages of one, no row is rendered twice.
	first := decodeMonitorPage(t, monitorRequest(t, handler, http.MethodGet, "/api/monitor?page_size=1&page=1", ""))
	second := decodeMonitorPage(t, monitorRequest(t, handler, http.MethodGet, "/api/monitor?page_size=1&page=2", ""))
	if first.TotalPages != 3 || len(first.Items) != 1 || first.Items[0].ID != "cccc3333" || second.Items[0].ID != "aaaa1111" {
		t.Fatalf("pagination first=%+v second=%+v", first.Items, second.Items)
	}

	// Filters.
	query := decodeMonitorPage(t, monitorRequest(t, handler, http.MethodGet, "/api/monitor?q=legion", ""))
	if query.Total != 1 || query.Items[0].ID != "cccc3333" {
		t.Fatalf("query = %+v", query)
	}
	pinned := decodeMonitorPage(t, monitorRequest(t, handler, http.MethodGet, "/api/monitor?pinned=1", ""))
	if pinned.Total != 1 || pinned.Items[0].ID != "cccc3333" {
		t.Fatalf("pinned = %+v", pinned)
	}
	since := time.Now().Add(-2 * time.Hour).UTC().Format(time.RFC3339)
	recent := decodeMonitorPage(t, monitorRequest(t, handler, http.MethodGet, "/api/monitor?since="+since, ""))
	if recent.Total != 1 || recent.Items[0].ID != "aaaa1111" {
		t.Fatalf("since = %+v", recent)
	}
}

func TestMonitorRejectsBadQueries(t *testing.T) {
	handler, _, _ := newMonitorHandler(t, monitorFixtures())
	for _, target := range []string{
		"/api/monitor?sort=random",
		"/api/monitor?page=0",
		"/api/monitor?page_size=0",
		"/api/monitor?page_size=201",
		"/api/monitor?since=yesterday",
	} {
		w := monitorRequest(t, handler, http.MethodGet, target, "")
		if w.Code != http.StatusBadRequest {
			t.Fatalf("%s = %d %s", target, w.Code, w.Body)
		}
		if !strings.Contains(w.Body.String(), `"error"`) {
			t.Fatalf("%s body = %s", target, w.Body)
		}
	}
}

func TestMonitorPinAndNotesPersist(t *testing.T) {
	source := monitorFixtures()
	handler, _, path := newMonitorHandler(t, source)

	pin := monitorRequest(t, handler, http.MethodPost, "/api/monitor/pin", `{"id":"aaaa1111","pinned":true}`)
	if pin.Code != http.StatusOK || !strings.Contains(pin.Body.String(), `"pinned":true`) {
		t.Fatalf("pin = %d %s", pin.Code, pin.Body)
	}
	follow := monitorRequest(t, handler, http.MethodPost, "/api/monitor/follow", `{"id":"aaaa1111","follower":"bot-a","follow":true}`)
	if follow.Code != http.StatusOK || !strings.Contains(follow.Body.String(), `"attention":1`) {
		t.Fatalf("follow = %d %s", follow.Code, follow.Body)
	}
	note := monitorRequest(t, handler, http.MethodPost, "/api/monitor/notes", `{"id":"aaaa1111","author":"bot-a","body":"先看权限位"}`)
	if note.Code != http.StatusCreated || !strings.Contains(note.Body.String(), `"body":"先看权限位"`) {
		t.Fatalf("note = %d %s", note.Code, note.Body)
	}
	var created struct {
		Note monitor.Note `json:"note"`
	}
	if err := json.Unmarshal(note.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}

	detail := monitorRequest(t, handler, http.MethodGet, "/api/monitor/project/aaaa1111", "")
	if detail.Code != http.StatusOK || !strings.Contains(detail.Body.String(), `"notes":[`) {
		t.Fatalf("detail = %d %s", detail.Code, detail.Body)
	}
	var decoded MonitorDetail
	if err := json.Unmarshal(detail.Body.Bytes(), &decoded); err != nil {
		t.Fatal(err)
	}
	if len(decoded.Notes) != 1 || decoded.Notes[0].Author != "bot-a" || !decoded.Item.Pinned {
		t.Fatalf("detail = %+v", decoded)
	}

	// Reopen the same state file: pins, followers and notes survive.
	reopened, err := monitor.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	newHandler, err := NewDirHandler(DirConfig{DistFS: dirTestDist(), Source: monitorFixtures(), Monitor: reopened})
	if err != nil {
		t.Fatal(err)
	}
	again := decodeMonitorPage(t, monitorRequest(t, newHandler, http.MethodGet, "/api/monitor", ""))
	if !again.Items[0].Pinned || again.Items[0].ID != "aaaa1111" || len(again.Items[0].Followers) != 1 || again.Items[0].NotesCount != 1 {
		t.Fatalf("reloaded = %+v", again.Items)
	}

	deleteNote := monitorRequest(t, handler, http.MethodDelete, "/api/monitor/notes/aaaa1111/"+created.Note.ID, "")
	if deleteNote.Code != http.StatusNoContent {
		t.Fatalf("delete = %d %s", deleteNote.Code, deleteNote.Body)
	}
	after := monitorRequest(t, handler, http.MethodGet, "/api/monitor/project/aaaa1111", "")
	if strings.Contains(after.Body.String(), created.Note.ID) {
		t.Fatalf("note still present: %s", after.Body)
	}
}

func TestMonitorMutationErrors(t *testing.T) {
	handler, _, _ := newMonitorHandler(t, monitorFixtures())
	cases := []struct {
		method, target, body string
		status               int
		code                 string
	}{
		{http.MethodPost, "/api/monitor/pin", "", http.StatusBadRequest, "invalid_json"},
		{http.MethodPost, "/api/monitor/pin", `{"id":"aaaa1111","pinned":true,"extra":1}`, http.StatusBadRequest, "invalid_json"},
		{http.MethodPost, "/api/monitor/pin", `{"id":"missing","pinned":true}`, http.StatusNotFound, "not_found"},
		{http.MethodPost, "/api/monitor/pin", `{"id":"aaaa1111"}`, http.StatusBadRequest, "bad_request"},
		{http.MethodPost, "/api/monitor/follow", `{"id":"aaaa1111","follower":"","follow":true}`, http.StatusBadRequest, "bad_request"},
		{http.MethodPost, "/api/monitor/notes", `{"id":"aaaa1111","author":"bot","body":"   "}`, http.StatusBadRequest, "invalid_note"},
		{http.MethodGet, "/api/monitor/project/missing", "", http.StatusNotFound, "not_found"},
		{http.MethodDelete, "/api/monitor/notes/aaaa1111/missing", "", http.StatusNotFound, "note_not_found"},
	}
	for _, item := range cases {
		w := monitorRequest(t, handler, item.method, item.target, item.body)
		if w.Code != item.status || !strings.Contains(w.Body.String(), `"code":"`+item.code+`"`) {
			t.Fatalf("%s %s = %d %s, want %d %s", item.method, item.target, w.Code, w.Body, item.status, item.code)
		}
	}

	wrongMethod := monitorRequest(t, handler, http.MethodGet, "/api/monitor/pin", "")
	if wrongMethod.Code != http.StatusMethodNotAllowed || wrongMethod.Header().Get("Allow") != "POST" {
		t.Fatalf("method = %d allow=%q", wrongMethod.Code, wrongMethod.Header().Get("Allow"))
	}
}

func TestMonitorStatusAndDisabled(t *testing.T) {
	source := monitorFixtures()
	source.state = DirState{Scanning: false, ScannedAt: time.Now().Add(-time.Minute)}
	handler, _, _ := newMonitorHandler(t, source)
	status := monitorRequest(t, handler, http.MethodGet, "/api/monitor/status", "")
	if status.Code != http.StatusOK {
		t.Fatalf("status = %d %s", status.Code, status.Body)
	}
	var decoded MonitorStatus
	if err := json.Unmarshal(status.Body.Bytes(), &decoded); err != nil {
		t.Fatal(err)
	}
	if !decoded.OK || decoded.Counts.Total != 3 || decoded.Counts.Pending != 1 || decoded.AgeSeconds < 50 {
		t.Fatalf("status = %+v", decoded)
	}
	if decoded.StatePath == "" {
		t.Fatalf("state path missing: %+v", decoded)
	}

	disabled, err := NewDirHandler(DirConfig{DistFS: dirTestDist(), Source: source})
	if err != nil {
		t.Fatal(err)
	}
	w := monitorRequest(t, disabled, http.MethodGet, "/api/monitor", "")
	if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), "monitor_disabled") {
		t.Fatalf("disabled = %d %s", w.Code, w.Body)
	}
}

func TestReposSnapshotCarriesMonitorFields(t *testing.T) {
	handler, store, _ := newMonitorHandler(t, monitorFixtures())
	if _, err := store.Pin("aaaa1111", true, monitor.Identity{}); err != nil {
		t.Fatal(err)
	}
	w := monitorRequest(t, handler, http.MethodGet, "/api/repos.json", "")
	if w.Code != http.StatusOK {
		t.Fatalf("repos = %d %s", w.Code, w.Body)
	}
	var snapshot DirSnapshot
	if err := json.Unmarshal(w.Body.Bytes(), &snapshot); err != nil {
		t.Fatal(err)
	}
	for _, row := range snapshot.Branches {
		if row.ID == "aaaa1111" {
			if !row.Pinned || row.Attention != 0 {
				t.Fatalf("row = %+v", row)
			}
			return
		}
	}
	t.Fatal("pinned row missing")
}
