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

// VersionCache 由命令行与启动横幅共用。零值使用用户缓存目录与 6 小时 TTL。
type VersionCache struct {
	Path     string
	Channel  Channel
	Interval time.Duration
	Now      func() time.Time
}

type VersionInfo struct {
	Latest    string    `json:"latest,omitempty"`
	URL       string    `json:"url,omitempty"`
	CheckedAt time.Time `json:"checked_at"`
	Warning   error     `json:"-"` // 保留上次版本时的失败原因，不是本次刷新成功
}

type versionEntry struct {
	VersionInfo
	RetryAt time.Time       `json:"retry_at,omitzero"`
	Limit   *rateLimitError `json:"rate_limit,omitempty"`
}

func repoCacheDir(repo string) string {
	return repoCacheDirFor(repo, "")
}

// repoCacheDirFor 按渠道隔离缓存：nightly 与 stable 的「最新版本」
// 来自不同集合，共用一份会让对方读到过期的 tag。
func repoCacheDirFor(repo string, channel Channel) string {
	dir, err := os.UserCacheDir()
	if err != nil || validateRepo(repo) != nil {
		return ""
	}
	dir = filepath.Join(dir, "intentflow")
	if repo != DefaultRepo {
		return filepath.Join(dir, "repos", filepath.FromSlash(repo), channelDirName(channel))
	}
	// 官方仓库继续用 intentflow/，这样已有的启动横幅缓存还能命中。
	if channel == ChannelNightly {
		return filepath.Join(dir, "nightly")
	}
	return dir
}

func channelDirName(channel Channel) string {
	if channel == ChannelNightly {
		return "nightly"
	}
	return "stable"
}

// Latest 出错时保留上次成功的版本。普通网络错误只让后台检查进入退避；
// 限流对两者都生效，因为重试会继续消耗配额。
func (c VersionCache) Latest(ctx context.Context, repo string, lookup func(context.Context, string) (Release, error), background bool) (VersionInfo, error) {
	if c.Path == "" {
		if dir := repoCacheDirFor(repo, c.Channel); dir != "" {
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
	if !readCache(c.Path, &e) || (e.Latest != "" && checkReleaseTag(e.Latest) != nil) {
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
			// 失败也按同一间隔退避；限流则等到配额重置。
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

// 缓存读写都是尽力而为；读取方只会看到完整的一版内容。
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
