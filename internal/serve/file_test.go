package serve

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCleanFilePath(t *testing.T) {
	valid := []string{"a.png", "assets/media/sample.svg", "./a/b.png", "docs/../a.png"}
	for _, input := range valid {
		if got, ok := CleanFilePath(input); !ok || got == "" {
			t.Errorf("CleanFilePath(%q) = %q, %v; want valid", input, got, ok)
		}
	}
	invalid := []string{"", " ", "/etc/passwd", "../a.png", "a/../../b.png", `a\b.png`, "a\x00b"}
	for _, input := range invalid {
		if got, ok := CleanFilePath(input); ok {
			t.Errorf("CleanFilePath(%q) = %q, true; want rejected", input, got)
		}
	}
}

func TestMediaType(t *testing.T) {
	cases := map[string]string{
		"a.png":    "image/png",
		"a.JPG":    "image/jpeg",
		"a.jpeg":   "image/jpeg",
		"a.gif":    "image/gif",
		"a.webp":   "image/webp",
		"a.bmp":    "image/bmp",
		"a.svg":    "image/svg+xml",
		"a.go":     "text/plain; charset=utf-8",
		"Makefile": "text/plain; charset=utf-8",
	}
	for path, want := range cases {
		if got := MediaType(path); got != want {
			t.Errorf("MediaType(%q) = %q; want %q", path, got, want)
		}
	}
}

func TestFileHandlerServesBytesAndRejectsTraversal(t *testing.T) {
	body := []byte("<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>")
	load := func(_ context.Context, path, side string) ([]byte, error) {
		if path != "assets/sample.svg" || side != "after" {
			return nil, ErrFileNotFound
		}
		return body, nil
	}
	handler := fileHandler(load)

	recorder := httptest.NewRecorder()
	handler(recorder, httptest.NewRequest(http.MethodGet, "/api/file?path=assets/sample.svg&side=after", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d; want 200", recorder.Code)
	}
	if got := recorder.Header().Get("Content-Type"); got != "image/svg+xml" {
		t.Errorf("Content-Type = %q; want image/svg+xml", got)
	}
	if got := recorder.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Errorf("X-Content-Type-Options = %q; want nosniff", got)
	}
	if recorder.Body.String() != string(body) {
		t.Errorf("body = %q; want %q", recorder.Body.String(), body)
	}

	etag := recorder.Header().Get("ETag")
	recorder = httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/file?path=assets/sample.svg&side=after", nil)
	request.Header.Set("If-None-Match", etag)
	handler(recorder, request)
	if recorder.Code != http.StatusNotModified {
		t.Errorf("conditional status = %d; want 304", recorder.Code)
	}

	recorder = httptest.NewRecorder()
	handler(recorder, httptest.NewRequest(http.MethodGet, "/api/file?path=../secret&side=after", nil))
	if recorder.Code != http.StatusBadRequest {
		t.Errorf("traversal status = %d; want 400", recorder.Code)
	}

	recorder = httptest.NewRecorder()
	handler(recorder, httptest.NewRequest(http.MethodGet, "/api/file?path=assets/missing.png", nil))
	if recorder.Code != http.StatusNotFound {
		t.Errorf("missing status = %d; want 404", recorder.Code)
	}

	recorder = httptest.NewRecorder()
	fileHandler(nil)(recorder, httptest.NewRequest(http.MethodGet, "/api/file?path=a.png", nil))
	if recorder.Code != http.StatusNotFound {
		t.Errorf("nil loader status = %d; want 404", recorder.Code)
	}
}

func TestFileHandlerReportsLoaderFailure(t *testing.T) {
	recorder := httptest.NewRecorder()
	fileHandler(func(context.Context, string, string) ([]byte, error) {
		return nil, errors.New("上游失败")
	})(recorder, httptest.NewRequest(http.MethodGet, "/api/file?path=a.png", nil))
	if recorder.Code != http.StatusBadGateway {
		t.Errorf("status = %d; want 502", recorder.Code)
	}
}
