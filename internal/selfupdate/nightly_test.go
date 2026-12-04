package selfupdate

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

// nightlyServer 模拟 GitHub：REST 发布列表、/releases/latest 重定向与
// /releases 页面。列表里同时有多个 nightly 和一个稳定版，稳定版永远
// 比 nightly 旧。
type nightlyServer struct {
	t      *testing.T
	stable string
	list   []map[string]any
	html   string
	limit  bool // REST 返回 403 限流
	srv    *httptest.Server
}

func newNightlyServer(t *testing.T, stable string, tags ...string) *nightlyServer {
	t.Helper()
	ns := &nightlyServer{t: t, stable: stable}
	for _, tag := range tags {
		ns.list = append(ns.list, map[string]any{
			"tag_name":   tag,
			"prerelease": strings.Contains(tag, "-nightly."),
			"draft":      false,
			"html_url":   "https://example.invalid/releases/tag/" + tag,
		})
	}
	ns.html = `<div><a href="/acme/intentflow/releases/tag/v0.4.0">stable</a></div>`
	for _, tag := range tags {
		ns.html += `<div><a href="/acme/intentflow/releases/tag/` + tag + `">` + tag + `</a></div>`
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/repos/acme/intentflow/releases", func(w http.ResponseWriter, r *http.Request) {
		if ns.limit {
			w.Header().Set("X-RateLimit-Remaining", "0")
			w.Header().Set("X-RateLimit-Reset", "1796355453")
			http.Error(w, `{"message":"API rate limit exceeded"}`, http.StatusForbidden)
			return
		}
		json.NewEncoder(w).Encode(ns.list)
	})
	mux.HandleFunc("/acme/intentflow/releases/latest", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/acme/intentflow/releases/tag/"+ns.stable, http.StatusFound)
	})
	mux.HandleFunc("/acme/intentflow/releases", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		w.Write([]byte(ns.html))
	})
	mux.HandleFunc("/acme/intentflow/releases/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		w.Write([]byte(ns.html))
	})
	mux.HandleFunc("/repos/acme/intentflow/releases/tags/", func(w http.ResponseWriter, r *http.Request) {
		tag := strings.TrimPrefix(r.URL.Path, "/repos/acme/intentflow/releases/tags/")
		json.NewEncoder(w).Encode(Release{Tag: tag})
	})
	ns.srv = httptest.NewServer(mux)
	t.Cleanup(ns.srv.Close)
	return ns
}

func (ns *nightlyServer) updater(t *testing.T, current, channel string) (*Updater, *bytes.Buffer) {
	t.Helper()
	out := &bytes.Buffer{}
	client := ns.srv.Client()
	return &Updater{
		Repo:    "acme/intentflow",
		Current: current,
		Channel: channel,
		Check:   true,
		GOOS:    "linux",
		GOARCH:  "amd64",
		Out:     out,
		HTTP:    client,
		Cache:   VersionCache{Path: filepath.Join(t.TempDir(), "update-check.json")},
		Releases: &GitHub{
			HTTP: client,
			Web:  ns.srv.URL,
			API:  ns.srv.URL,
			Repo: "acme/intentflow",
		},
	}, out
}

func TestNightlyLookupPicksLatestNightly(t *testing.T) {
	ns := newNightlyServer(t, "v0.4.0", "v0.4.0-nightly.20261203", "v0.4.0-nightly.20261205", "v0.4.0")
	rel, err := (&GitHub{HTTP: ns.srv.Client(), API: ns.srv.URL, Web: ns.srv.URL, Repo: "acme/intentflow"}).Nightly(t.Context())
	if err != nil {
		t.Fatalf("Nightly: %v", err)
	}
	if rel.Tag != "v0.4.0-nightly.20261205" {
		t.Fatalf("Nightly picked %q, want the newest nightly", rel.Tag)
	}
}

func TestNightlyLookupSkipsDraftsAndStable(t *testing.T) {
	ns := newNightlyServer(t, "v0.4.0", "v0.4.0-nightly.20261203")
	ns.list = append(ns.list, map[string]any{"tag_name": "v9.9.9-nightly.20991231", "prerelease": true, "draft": true})
	rel, err := (&GitHub{HTTP: ns.srv.Client(), API: ns.srv.URL, Web: ns.srv.URL, Repo: "acme/intentflow"}).Nightly(t.Context())
	if err != nil {
		t.Fatalf("Nightly: %v", err)
	}
	if rel.Tag != "v0.4.0-nightly.20261203" {
		t.Fatalf("Nightly picked %q, want the newest non-draft nightly", rel.Tag)
	}
}

func TestNightlyChannelNeverDowngradesToStable(t *testing.T) {
	ns := newNightlyServer(t, "v0.4.0", "v0.4.0-nightly.20261205", "v0.4.0-nightly.20261203")
	u, out := ns.updater(t, "0.4.0.20261205", "nightly")
	res, err := u.Run(t.Context())
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if res.Channel != ChannelNightly {
		t.Fatalf("channel = %q, want nightly", res.Channel)
	}
	if res.Available {
		t.Fatalf("nightly %s saw an update to %s; stable releases must not downgrade it", u.Current, res.Latest)
	}
	if res.Latest != "v0.4.0-nightly.20261205" {
		t.Fatalf("latest = %q, want the newest nightly", res.Latest)
	}
	for _, want := range []string{"更新渠道 nightly", "最新版本 v0.4.0-nightly.20261205", "已是最新版本"} {
		if !strings.Contains(out.String(), want) {
			t.Errorf("output missing %q:\n%s", want, out.String())
		}
	}
}

func TestNightlyChannelReportsNewerNightly(t *testing.T) {
	ns := newNightlyServer(t, "v0.4.0", "v0.4.0-nightly.20261203", "v0.4.0-nightly.20261205")
	u, out := ns.updater(t, "0.4.0.20261203", "auto")
	res, err := u.Run(t.Context())
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if !res.Available || res.Latest != "v0.4.0-nightly.20261205" {
		t.Fatalf("available=%v latest=%q, want the newer nightly", res.Available, res.Latest)
	}
	if !strings.Contains(out.String(), "有新版本可用") {
		t.Errorf("output missing the update hint:\n%s", out.String())
	}
}

func TestStableChannelIgnoresNightly(t *testing.T) {
	ns := newNightlyServer(t, "v0.4.0", "v0.4.0-nightly.20261205")
	u, out := ns.updater(t, "0.4.0", "auto")
	res, err := u.Run(t.Context())
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if res.Channel != ChannelStable {
		t.Fatalf("channel = %q, want stable", res.Channel)
	}
	if res.Available || res.Latest != "v0.4.0" {
		t.Fatalf("available=%v latest=%q, want the stable release", res.Available, res.Latest)
	}
	if !strings.Contains(out.String(), "更新渠道 stable") {
		t.Errorf("output missing the channel:\n%s", out.String())
	}
}

func TestStableChannelReportsNewerStable(t *testing.T) {
	ns := newNightlyServer(t, "v0.5.0", "v0.5.0-nightly.20261205")
	u, _ := ns.updater(t, "0.4.0", "auto")
	res, err := u.Run(t.Context())
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if !res.Available || res.Latest != "v0.5.0" {
		t.Fatalf("available=%v latest=%q, want v0.5.0", res.Available, res.Latest)
	}
}

func TestNightlyLookupFallsBackToHTMLOnRateLimit(t *testing.T) {
	ns := newNightlyServer(t, "v0.4.0", "v0.4.0-nightly.20261203", "v0.4.0-nightly.20261204")
	ns.limit = true
	rel, err := (&GitHub{HTTP: ns.srv.Client(), API: ns.srv.URL, Web: ns.srv.URL, Repo: "acme/intentflow"}).Nightly(t.Context())
	if err != nil {
		t.Fatalf("Nightly: %v", err)
	}
	if rel.Tag != "v0.4.0-nightly.20261204" {
		t.Fatalf("Nightly picked %q from the releases page", rel.Tag)
	}
}

func TestNightlyLookupReportsRateLimitWhenPageAlsoFails(t *testing.T) {
	ns := newNightlyServer(t, "v0.4.0")
	ns.limit = true
	ns.html = `<html><body>no releases</body></html>`
	_, err := (&GitHub{HTTP: ns.srv.Client(), API: ns.srv.URL, Web: ns.srv.URL, Repo: "acme/intentflow"}).Nightly(t.Context())
	if err == nil {
		t.Fatal("Nightly accepted an empty releases page")
	}
	if !strings.Contains(err.Error(), "限流") {
		t.Fatalf("error = %v, want the rate-limit reason", err)
	}
}

func TestResolveChannelRejectsUnknownChannel(t *testing.T) {
	ns := newNightlyServer(t, "v0.4.0")
	u, _ := ns.updater(t, "0.4.0", "beta")
	if _, err := u.Run(t.Context()); err == nil {
		t.Fatal("Run accepted an unknown channel")
	}
}
