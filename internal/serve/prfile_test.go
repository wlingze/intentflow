package serve

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestPRSourceRawFile(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/repos/o/r/pulls/7", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"number":7,"base":{"ref":"main","sha":"base123"},"head":{"ref":"feat","sha":"head456"}}`))
	})
	mux.HandleFunc("/repos/o/r/contents/img/before.png", func(w http.ResponseWriter, r *http.Request) {
		if got := r.URL.Query().Get("ref"); got != "base123" {
			t.Errorf("before ref = %q; want base123", got)
		}
		_, _ = w.Write([]byte("BEFORE"))
	})
	mux.HandleFunc("/o/r/refs/pull/7/head/img/after.png", func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("AFTER"))
	})
	server := httptest.NewServer(mux)
	defer server.Close()

	source := &PRSource{
		dir: t.TempDir(), github: true, apiBase: server.URL, rawBase: server.URL,
		client: server.Client(), maxBytes: 1 << 20,
	}
	ref := PRRef{Owner: "o", Repo: "r", Number: 7}
	raw, err := source.RawFile(context.Background(), ref, "img/after.png", "after")
	if err != nil || string(raw) != "AFTER" {
		t.Fatalf("after = %q, err = %v", raw, err)
	}
	raw, err = source.RawFile(context.Background(), ref, "img/before.png", "before")
	if err != nil || string(raw) != "BEFORE" {
		t.Fatalf("before = %q, err = %v", raw, err)
	}
}

func TestPRSourceRawFileWithoutGitHub(t *testing.T) {
	source := &PRSource{dir: t.TempDir()}
	if _, err := source.RawFile(context.Background(), PRRef{Owner: "o", Repo: "r", Number: 1}, "a.png", "after"); err != ErrFileNotFound {
		t.Fatalf("err = %v; want ErrFileNotFound", err)
	}
}
