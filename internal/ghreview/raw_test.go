package ghreview

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRawFileRequestsContentsWithRawAccept(t *testing.T) {
	var request *http.Request
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		request = r
		w.Header().Set("Content-Type", "application/vnd.github.raw")
		_, _ = w.Write([]byte("PNG"))
	}))
	defer server.Close()

	client := NewClient(server.URL, "secret")
	raw, err := client.RawFile(context.Background(), "o", "r", "head/sha", "assets/media/a b.png")
	if err != nil {
		t.Fatalf("RawFile error = %v", err)
	}
	if string(raw) != "PNG" {
		t.Errorf("RawFile = %q; want PNG", raw)
	}
	if request.URL.Path != "/repos/o/r/contents/assets/media/a b.png" {
		t.Errorf("path = %q", request.URL.Path)
	}
	if request.URL.Query().Get("ref") != "head/sha" {
		t.Errorf("ref = %q", request.URL.Query().Get("ref"))
	}
	if got := request.Header.Get("Accept"); got != "application/vnd.github.raw" {
		t.Errorf("Accept = %q", got)
	}
	if got := request.Header.Get("Authorization"); got != "Bearer secret" {
		t.Errorf("Authorization = %q", got)
	}
}

func TestRawFileRejectsUnsafePath(t *testing.T) {
	client := NewClient("http://127.0.0.1:1", "")
	for _, path := range []string{"", "../a.png", "a/../../b.png", "a\x00b"} {
		if _, err := client.RawFile(context.Background(), "o", "r", "head", path); err == nil {
			t.Errorf("RawFile(%q) succeeded; want error", path)
		}
	}
	if _, err := client.RawFile(context.Background(), "o", "r", "", "a.png"); err == nil {
		t.Error("RawFile with empty ref succeeded; want error")
	}
}
