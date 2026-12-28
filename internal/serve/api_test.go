package serve

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/wlingze/intentflow/internal/contract"
	"github.com/wlingze/intentflow/internal/reviewctx"
)

func newAPIOnlyHandler(t *testing.T) http.Handler {
	t.Helper()
	ctx := reviewctx.NewContext("/repo", "feature", "base-sha", "head-sha", "range", "", contract.CodeBundle{})
	old := "old.go"
	payload := contract.Payload{
		Session: reviewctx.Empty(ctx),
		Code: contract.CodeBundle{
			Root: "/repo",
			Files: []contract.CodeFile{
				{Path: "a.go", Status: contract.CodeStatusModified, Language: "go", Before: "one\n", After: "one\ntwo\n"},
				{Path: "new.go", OldPath: &old, Status: contract.CodeStatusRenamed, Language: "go", Before: "same\n", After: "same\n"},
			},
		},
	}
	h, err := NewHandler(Config{
		APIOnly:    true,
		APIVersion: "test",
		Payload:    func() contract.Payload { return payload },
		Revisions: func() (contract.RevisionList, error) {
			return contract.RevisionList{Current: "range", Dirty: false, Revisions: []contract.Revision{{Id: "range", Kind: contract.RevisionKindRange, Label: "全部改动"}}}, nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return h
}

func apiJSON(t *testing.T, h http.Handler, target string, out any) int {
	t.Helper()
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, target, nil))
	if out != nil {
		if err := json.Unmarshal(w.Body.Bytes(), out); err != nil {
			t.Fatalf("%s body: %v: %s", target, err, w.Body)
		}
	}
	return w.Code
}

func TestAPIOnlyDoesNotNeedFrontend(t *testing.T) {
	h := newAPIOnlyHandler(t)
	var health map[string]any
	if code := apiJSON(t, h, "/api/v1/health", &health); code != 200 || health["ok"] != true || health["kind"] != "intentflow" {
		t.Fatalf("health = %d %v", code, health)
	}
	if code := apiJSON(t, h, "/", nil); code != http.StatusNotFound {
		t.Fatalf("root in API mode = %d", code)
	}
}

func TestAPIFilesAndFile(t *testing.T) {
	h := newAPIOnlyHandler(t)
	var listing struct {
		Root  string        `json:"root"`
		Files []fileSummary `json:"files"`
	}
	if code := apiJSON(t, h, "/api/v1/files", &listing); code != 200 {
		t.Fatalf("files = %d", code)
	}
	if listing.Root != "/repo" || len(listing.Files) != 2 {
		t.Fatalf("files = %+v", listing)
	}
	if listing.Files[0].BeforeLines != 1 || listing.Files[0].AfterLines != 2 {
		t.Fatalf("line counts = %+v", listing.Files[0])
	}
	if listing.Files[1].OldPath != "old.go" {
		t.Fatalf("old_path = %+v", listing.Files[1])
	}

	var file fileContent
	if code := apiJSON(t, h, "/api/v1/file?path=a.go&side=before", &file); code != 200 || file.Content != "one\n" {
		t.Fatalf("before file = %d %+v", code, file)
	}
	if code := apiJSON(t, h, "/api/v1/file?path=a.go", &file); code != 200 || file.Content != "one\ntwo\n" || file.Side != "after" {
		t.Fatalf("after file = %d %+v", code, file)
	}
	if code := apiJSON(t, h, "/api/v1/file?path=old.go&side=before", &file); code != 200 || file.Path != "new.go" {
		t.Fatalf("old path lookup = %d %+v", code, file)
	}
	if code := apiJSON(t, h, "/api/v1/file?path=missing", nil); code != http.StatusNotFound {
		t.Fatalf("missing file = %d", code)
	}
	if code := apiJSON(t, h, "/api/v1/file", nil); code != http.StatusBadRequest {
		t.Fatalf("missing path param = %d", code)
	}
}

func TestAPIFileWrite(t *testing.T) {
	written := ""
	h, err := NewHandler(Config{
		APIOnly: true, APIVersion: "test",
		Payload:   func() contract.Payload { return contract.Payload{} },
		WriteFile: func(path string, content []byte) error { written = path + ":" + string(content); return nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	body := strings.NewReader(`{"path":"a.go","content":"package a\n"}`)
	req := httptest.NewRequest(http.MethodPut, "/api/v1/file", body)
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != 200 || written != "a.go:package a\n" {
		t.Fatalf("write = %d %q %s", w.Code, written, w.Body)
	}
	req = httptest.NewRequest(http.MethodPut, "/api/v1/file", strings.NewReader(`{"path":"../x","content":"x"}`))
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("bad path = %d", w.Code)
	}
}

func TestAPIRevisionsAndDiff(t *testing.T) {
	h := newAPIOnlyHandler(t)
	var revisions contract.RevisionList
	if code := apiJSON(t, h, "/api/v1/revisions", &revisions); code != 200 || len(revisions.Revisions) != 1 {
		t.Fatalf("revisions = %d %+v", code, revisions)
	}
	var payload contract.Payload
	if code := apiJSON(t, h, "/api/v1/diff", &payload); code != 200 || len(payload.Code.Files) != 2 {
		t.Fatalf("diff = %d %+v", code, payload)
	}
}
