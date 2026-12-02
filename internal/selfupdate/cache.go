package selfupdate

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/wlingze/intentflow/internal/fsutil"
)

// VersionCache is shared by the CLI and the startup banner. The zero value
// uses the user's cache directory and a six-hour TTL.
type VersionCache struct {
	Path     string
	Interval time.Duration
	Now      func() time.Time
}

type VersionInfo struct {
	Latest    string    `json:"latest,omitempty"`
	URL       string    `json:"url,omitempty"`
	CheckedAt time.Time `json:"checked_at"`
	Warning   error     `json:"-"` // a stale result, not a successful revalidation
}

type versionEntry struct {
	VersionInfo
	RetryAt time.Time       `json:"retry_at,omitzero"`
	Limit   *rateLimitError `json:"rate_limit,omitempty"`
}

func repoCacheDir(repo string) string {
	dir, err := os.UserCacheDir()
	if err != nil || validateRepo(repo) != nil {
		return ""
	}
	dir = filepath.Join(dir, "intentflow")
	if repo != DefaultRepo {
		return filepath.Join(dir, "repos", filepath.FromSlash(repo))
	}
	return dir // keep reading existing startup-banner caches
}

// Latest keeps the last successful version on error. Only background checks
// honor backoff for ordinary network errors; both callers honor rate limits.
func (c VersionCache) Latest(ctx context.Context, repo string, lookup func(context.Context, string) (Release, error), background bool) (VersionInfo, error) {
	if c.Path == "" {
		if dir := repoCacheDir(repo); dir != "" {
			c.Path = filepath.Join(dir, "update-check.json")
		}
	}
	if c.Interval <= 0 {
		c.Interval = 6 * time.Hour
	}
	if c.Now == nil {
		c.Now = time.Now
	}
	var e versionEntry
	if !readCache(c.Path, &e) || (e.Latest != "" && !validReleaseTag(e.Latest)) {
		e = versionEntry{}
	}
	now := c.Now()
	fallback := func(err error) (VersionInfo, error) {
		if e.Latest == "" {
			return e.VersionInfo, err
		}
		e.Warning = err
		return e.VersionInfo, nil
	}
	if now.Before(e.RetryAt) {
		if e.Limit != nil {
			return fallback(e.Limit)
		}
		if background {
			return fallback(errors.New("上次更新检查失败"))
		}
	}
	age := now.Sub(e.CheckedAt)
	if e.RetryAt.IsZero() && age >= 0 && age < c.Interval && (e.Latest != "" || background) {
		return e.VersionInfo, nil
	}
	rel, err := lookup(ctx, "")
	now = c.Now()
	if err != nil {
		if e.Latest == "" {
			e.CheckedAt = now
		}
		if !errors.Is(err, context.Canceled) {
			e.RetryAt = now.Add(c.Interval)
			e.Limit = nil
			if errors.As(err, &e.Limit) && e.Limit.Reset.After(now) {
				e.RetryAt = e.Limit.Reset
			}
			writeCache(c.Path, e)
		}
		return fallback(err)
	}
	info := VersionInfo{Latest: rel.Tag, URL: rel.HTMLURL, CheckedAt: now}
	if info.URL == "" {
		info.URL = "https://github.com/" + repo + "/releases/tag/" + rel.Tag
	}
	writeCache(c.Path, versionEntry{VersionInfo: info})
	return info, nil
}

// Cache I/O is best effort. Readers see either complete version of the file.
func readCache(path string, v any) bool {
	if path == "" {
		return false
	}
	data, err := os.ReadFile(path)
	return err == nil && json.Unmarshal(data, v) == nil
}

func writeCache(path string, v any) {
	if path == "" {
		return
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return
	}
	f, err := os.CreateTemp(dir, ".update-*")
	if err != nil {
		return
	}
	defer os.Remove(f.Name())
	writeErr := json.NewEncoder(f).Encode(v)
	if err := f.Close(); err == nil && writeErr == nil {
		_ = fsutil.ReplaceFile(f.Name(), path)
	}
}
