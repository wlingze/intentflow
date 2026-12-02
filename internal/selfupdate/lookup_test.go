package selfupdate

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
)

func TestPublicReleaseLookup(t *testing.T) {
	const root = "/acme/intentflow/releases/"
	for _, tc := range []struct {
		name, tag, redirect string
		wantPaths           []string
	}{
		{"latest", "", root + "tag/v2.0.0", []string{"latest"}},
		{"no redirect", "", "", []string{"latest", "latest/download/checksums.txt"}},
		{"foreign redirect", "", "https://example.invalid" + root + "tag/v8.0.0", []string{"latest", "latest/download/checksums.txt"}},
		{"wrong repo", "", "/other/repo/releases/tag/v8.0.0", []string{"latest", "latest/download/checksums.txt"}},
		{"pinned", "v2.0.0", "", []string{"tag/v2.0.0"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var paths []string
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				paths = append(paths, r.URL.Path)
				if r.Header.Get("Authorization") != "" || r.Method != http.MethodHead {
					t.Errorf("unexpected headers or method on public lookup")
				}
				switch r.URL.Path {
				case root + "latest":
					if tc.redirect != "" {
						http.Redirect(w, r, tc.redirect, http.StatusFound)
					}
				case root + "latest/download/checksums.txt":
					http.Redirect(w, r, root+"download/v2.0.0/checksums.txt", http.StatusFound)
				case root + "tag/v2.0.0":
				default:
					t.Errorf("unexpected path: %s", r.URL.Path)
					http.NotFound(w, r)
				}
			}))
			defer srv.Close()
			g := GitHub{HTTP: srv.Client(), Web: srv.URL, API: srv.URL, Repo: "acme/intentflow", Token: "test-token"}
			rel, err := g.Lookup(context.Background(), tc.tag)
			if err != nil || rel.Tag != "v2.0.0" || rel.HTMLURL != srv.URL+root+"tag/v2.0.0" {
				t.Fatalf("release=%+v err=%v", rel, err)
			}
			var want []string
			for _, p := range tc.wantPaths {
				want = append(want, root+p)
			}
			if !slices.Equal(paths, want) {
				t.Fatalf("requests=%v want %v", paths, want)
			}
		})
	}
}
