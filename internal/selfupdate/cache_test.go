package selfupdate

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestLatestCacheTTLAndRateLimit(t *testing.T) {
	for _, code := range []int{403, 429} {
		t.Run(strconv.Itoa(code), func(t *testing.T) {
			const repo = "acme/tool"
			start := time.Date(2026, 12, 2, 6, 0, 0, 0, time.UTC)
			now := start
			reset := start.Add(7 * time.Hour)
			calls := 0
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				switch calls {
				case 1:
					http.Redirect(w, r, "/acme/tool/releases/tag/v1.0.0", 302)
				case 2:
					w.Header().Set("X-RateLimit-Remaining", "0")
					w.Header().Set("X-RateLimit-Reset", strconv.FormatInt(reset.Unix(), 10))
					w.WriteHeader(code)
				case 3:
					http.Redirect(w, r, "/acme/tool/releases/tag/v1.1.0", 302)
				default:
					t.Errorf("unexpected request %s", r.URL.Path)
					http.NotFound(w, r)
				}
			}))
			defer srv.Close()
			g := &GitHub{Web: srv.URL, Repo: repo, HTTP: srv.Client()}
			cache := VersionCache{Path: filepath.Join(t.TempDir(), "update-check.json"), Now: func() time.Time { return now }}
			check := func(background bool) VersionInfo {
				t.Helper()
				i, err := cache.Latest(context.Background(), repo, g.Lookup, background)
				if err != nil {
					t.Fatal(err)
				}
				return i
			}
			if i := check(false); i.Latest != "v1.0.0" {
				t.Fatal(i)
			}
			now = start.Add(6*time.Hour - time.Nanosecond)
			if i := check(true); calls != 1 || i.Latest != "v1.0.0" {
				t.Fatalf("fresh: %+v calls=%d", i, calls)
			}
			now = start.Add(6 * time.Hour)
			if i := check(true); calls != 2 || i.Warning == nil || !i.CheckedAt.Equal(start) {
				t.Fatalf("expired: %+v calls=%d", i, calls)
			}
			if b, err := os.ReadFile(cache.Path); err == nil {
				var saved versionEntry
				if json.Unmarshal(b, &saved) != nil || saved.Limit == nil || !saved.RetryAt.Equal(reset) {
					t.Fatalf("cached rate limit: %s", b)
				}
			}
			var out bytes.Buffer
			u := Updater{Repo: repo, Current: "0.9.0", Releases: g, Out: &out, Cache: cache}
			r, err := u.Run(context.Background())
			if err != nil || calls != 2 || r.Updated || !r.Available || r.Latest != "v1.0.0" {
				t.Fatalf("backoff: %+v %v calls=%d", r, err, calls)
			}
			for _, s := range []string{"使用缓存版本 v1.0.0", strconv.Itoa(code), reset.Format(time.RFC3339)} {
				if !strings.Contains(out.String(), s) {
					t.Fatalf("output: %s", out.String())
				}
			}
			now = reset
			if i := check(false); i.Latest != "v1.1.0" || i.Warning != nil || calls != 3 {
				t.Fatalf("reset: %+v calls=%d", i, calls)
			}
		})
	}
}

func TestLimitWithoutCachedVersionIsNotUpToDate(t *testing.T) {
	cache := VersionCache{Path: filepath.Join(t.TempDir(), "cache.json")}
	calls := 0
	lookup := func(context.Context, string) (Release, error) {
		calls++
		return Release{}, &rateLimitError{Code: 429, Reset: time.Now().Add(time.Hour).UTC()}
	}
	for _, bg := range []bool{true, false} {
		i, err := cache.Latest(context.Background(), DefaultRepo, lookup, bg)
		var limit *rateLimitError
		if i.Latest != "" || !errors.As(err, &limit) || limit.Code != 429 || calls != 1 {
			t.Fatalf("info=%+v err=%v calls=%d", i, err, calls)
		}
	}
}

func TestReleaseCachesSeparateRepositories(t *testing.T) {
	official, fork := repoCacheDir(DefaultRepo), repoCacheDir("acme/intentflow")
	if official == "" || fork == "" || official == fork || repoCacheDir("../intentflow") != "" {
		t.Fatalf("cache dirs: %q %q", official, fork)
	}
}
