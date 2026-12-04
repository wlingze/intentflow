package main

import (
	"errors"
	"flag"
	"strings"
	"testing"
	"time"
)

func TestDirIndexCommandDefaults(t *testing.T) {
	cfg, err := parseDirIndex([]string{"--dir", "/tmp/repo"})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.host != "0.0.0.0" || cfg.port != 18123 {
		t.Fatalf("host/port = %q/%d, want 0.0.0.0/18123", cfg.host, cfg.port)
	}
	if cfg.noOpen || cfg.dist != "" {
		t.Fatalf("defaults = %+v", cfg)
	}
	if !cfg.watch || cfg.pollInterval != dirScanInterval {
		t.Fatalf("watch defaults = %+v", cfg)
	}
}

func TestDirIndexPollOptions(t *testing.T) {
	cfg, err := parseDirIndex([]string{"--dir", "/tmp/repo", "--watch=false", "--poll-interval", "3s"})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.watch || cfg.pollInterval != 3*time.Second {
		t.Fatalf("cfg = %+v", cfg)
	}
	if _, err := parseDirIndex([]string{"--dir", "/tmp/repo", "--poll-interval", "0s"}); err == nil || !strings.Contains(err.Error(), "poll-interval") {
		t.Fatalf("zero poll interval error = %v", err)
	}
}

func TestDirIndexRequiresDir(t *testing.T) {
	for _, args := range [][]string{nil, {"--host", "127.0.0.1"}, {"--dir", "   "}} {
		_, err := parseDirIndex(args)
		if err == nil || !strings.Contains(err.Error(), "--dir") {
			t.Fatalf("parseDirIndex(%v) = %v, want --dir hint", args, err)
		}
	}
}

func TestDirIndexRejectsPositionalArgs(t *testing.T) {
	_, err := parseDirIndex([]string{"--dir", "/tmp/repo", "extra"})
	if err == nil || !strings.Contains(err.Error(), "位置参数") {
		t.Fatalf("error = %v", err)
	}
}

func TestDirIndexHelp(t *testing.T) {
	if _, err := parseDirIndex([]string{"--help"}); !errors.Is(err, flag.ErrHelp) {
		t.Fatalf("parseDirIndex(--help) = %v, want flag.ErrHelp", err)
	}
	out := captureStdout(t, func() error { return run([]string{"dirindex", "--help"}) })
	for _, want := range []string{"--dir", "0.0.0.0", "18123", "/wt/<id>/", "/api/repos.json"} {
		if !strings.Contains(out, want) {
			t.Fatalf("help missing %q:\n%s", want, out)
		}
	}
}

func TestDirIndexSubcommandRequiresFlag(t *testing.T) {
	err := run([]string{"dirindex"})
	if err == nil || !strings.Contains(err.Error(), "--dir") {
		t.Fatalf("run(dirindex) = %v, want --dir hint", err)
	}
}

func TestResolveServeDirRoot(t *testing.T) {
	cases := []struct {
		name                             string
		dir, root, prDir, patch, wantDir string
		wantErr                          string
	}{
		{name: "dir", dir: "/srv/repo", wantDir: "/srv/repo"},
		{name: "root alias", root: "/srv/repo", wantDir: "/srv/repo"},
		{name: "same value", dir: "/srv/repo", root: "/srv/repo", wantDir: "/srv/repo"},
		{name: "conflict", dir: "/a", root: "/b", wantErr: "指向不同目录"},
		{name: "with pr-dir", dir: "/a", prDir: "/prs", wantErr: "不能同时使用"},
		{name: "with patch", dir: "/a", patch: "x.patch", wantErr: "不能同时使用"},
		{name: "pr-dir with patch", prDir: "/prs", patch: "x.patch", wantErr: "不能同时使用"},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			got, err := resolveServeDirRoot(test.dir, test.root, test.prDir, test.patch)
			if test.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), test.wantErr) {
					t.Fatalf("err = %v, want %q", err, test.wantErr)
				}
				return
			}
			if err != nil || got != test.wantDir {
				t.Fatalf("dir = %q, err = %v, want %q", got, err, test.wantDir)
			}
		})
	}
}
