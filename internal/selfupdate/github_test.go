package selfupdate

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestTaggedMetadataRevalidation(t *testing.T) {
	const tag, etag = "v1.0.0", `W/"release-1"`
	var calls int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		h := r.Header.Get("If-None-Match")
		if r.Header.Get("Authorization") != "Bearer test-token" {
			t.Error("missing API token")
		}
		switch calls {
		case 1:
			if h != "" {
				t.Errorf("unexpected cold validator: %s", h)
			}
			w.Header().Set("ETag", etag)
			fmt.Fprint(w, `{"tag_name":"v1.0.0","assets":[{"name":"checksums.txt","browser_download_url":"https://example.test/checksums.txt"}]}`)
		case 2, 3:
			if h != etag || !strings.HasSuffix(r.URL.Path, "/tags/"+tag) {
				t.Errorf("wrong validator/path: %s %s", h, r.URL.Path)
			}
			if calls == 2 {
				w.WriteHeader(304)
			} else {
				w.Header().Set("X-RateLimit-Reset", "1796201169")
				w.WriteHeader(429)
			}
		case 4:
			if h != "" || !strings.HasSuffix(r.URL.Path, "/tags/v2.0.0") {
				t.Errorf("validator reused across tags: %s %s", h, r.URL.Path)
			}
			w.WriteHeader(304)
		default:
			t.Errorf("unexpected request: %s", r.URL)
		}
	}))
	defer srv.Close()
	dir := t.TempDir()
	for i := 1; i <= 4; i++ {
		g := GitHub{API: srv.URL, HTTP: srv.Client(), Repo: "acme/test", Token: "test-token", cacheDir: dir}
		requested := tag
		if i == 4 {
			requested = "v2.0.0"
		}
		rel, err := g.Release(context.Background(), requested)
		if i == 4 {
			if err == nil || !strings.Contains(err.Error(), "304") {
				t.Fatalf("unexpected 304: %v", err)
			}
			continue
		}
		if err != nil || rel.Tag != tag || len(rel.Assets) != 1 || rel.Assets[0].URL != "https://example.test/checksums.txt" {
			t.Fatalf("round %d: %+v, %v", i, rel, err)
		}
		if i == 3 && (rel.Warning == nil || !strings.Contains(rel.Warning.Error(), "2026-12-02T08:46:09Z")) {
			t.Fatalf("missing reset: %v", rel.Warning)
		}
	}
}

func TestInstallWithExhaustedQuota(t *testing.T) {
	for _, badSum := range []bool{false, true} {
		t.Run(fmt.Sprint("badChecksum=", badSum), func(t *testing.T) {
			archive := tarGz(t, map[string][]byte{"intentflow": []byte("new binary")})
			const name = "intentflow_1.0.0_linux_amd64.tar.gz"
			const root = "/acme/tool/releases/"
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/repos/acme/tool/releases/tags/v1.0.0" {
					w.Header().Set("X-RateLimit-Remaining", "0")
					w.Header().Set("X-RateLimit-Reset", "1796201169")
					w.WriteHeader(403)
					return
				}
				if r.Header.Get("Authorization") != "" {
					t.Error("token left the API")
				}
				switch r.URL.Path {
				case root + "latest":
					http.Redirect(w, r, root+"tag/v1.0.0", 302)
				case root + "download/v1.0.0/checksums.txt":
					sum := sha256Hex(archive)
					if badSum {
						sum = strings.Repeat("0", 64)
					}
					fmt.Fprintln(w, sum, name)
				case root + "download/v1.0.0/" + name:
					w.Write(archive)
				default:
					t.Errorf("unexpected path %s", r.URL.Path)
					http.NotFound(w, r)
				}
			}))
			defer srv.Close()
			var out bytes.Buffer
			exe := writeExe(t, "old binary")
			g := &GitHub{API: srv.URL, Web: srv.URL, HTTP: srv.Client(), Repo: "acme/tool", Token: "test-token", cacheDir: t.TempDir()}
			u := Updater{Repo: g.Repo, Current: "0.1.0", GOOS: "linux", GOARCH: "amd64", Exe: exe, Out: &out, HTTP: g.HTTP, Releases: g, Cache: VersionCache{Path: filepath.Join(t.TempDir(), "check.json")}}
			r, err := u.Run(context.Background())
			if !strings.Contains(out.String(), "2026-12-02T08:46:09Z") {
				t.Fatalf("missing reset: %s", out.String())
			}
			if badSum {
				if err == nil || !strings.Contains(err.Error(), "校验失败") || readExe(t, exe) != "old binary" {
					t.Fatalf("bad checksum: %+v %v", r, err)
				}
				return
			}
			if err != nil || !r.Updated || readExe(t, exe) != "new binary" {
				t.Fatalf("install: %+v %v", r, err)
			}
		})
	}
}

func TestTokenEnvironmentPrecedence(t *testing.T) {
	t.Setenv("GH_TOKEN", "fallback")
	t.Setenv("GITHUB_TOKEN", "")
	if New().Token != "fallback" {
		t.Fatal("ignored GH_TOKEN")
	}
	t.Setenv("GITHUB_TOKEN", "primary")
	if New().Token != "primary" {
		t.Fatal("ignored GITHUB_TOKEN")
	}
}
