// Package updatecheck 在服务启动后异步查询最新 release。
//
// 检查失败不写日志、不阻塞启动；结果按 6 小时窗口缓存在用户缓存目录。
package updatecheck

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/wlingze/intentflow/internal/fsutil"
	"github.com/wlingze/intentflow/internal/selfupdate"
	"github.com/wlingze/intentflow/internal/version"
)

const (
	// DefaultInterval 是两次网络检查之间的最小间隔。
	DefaultInterval = 6 * time.Hour
	// DisableEnv 设为 1 或 true 时完全关闭检查。
	DisableEnv = "INTENTFLOW_NO_UPDATE_CHECK"
	// DefaultTimeout 是单次 GitHub API 请求的上限。
	DefaultTimeout = 3 * time.Second
	// cacheFileName 相对用户缓存目录。
	cacheFileName = "intentflow/update-check.json"
)

// Status 是页面只读接口返回的版本状态。
type Status struct {
	Current   string `json:"current"`
	Latest    string `json:"latest,omitempty"`
	Available bool   `json:"available"`
	URL       string `json:"url,omitempty"`
	CheckedAt string `json:"checked_at,omitempty"`
}

// Options 覆盖默认值；零值使用官方仓库、当前版本与用户缓存目录。
type Options struct {
	Current   string
	Repo      string
	CachePath string
	Interval  time.Duration
	Timeout   time.Duration
	Now       func() time.Time
	Releases  selfupdate.Releases
}

// Checker 保存一次运行内的版本状态，并负责写缓存。
type Checker struct {
	current   string
	repo      string
	cachePath string
	interval  time.Duration
	timeout   time.Duration
	now       func() time.Time
	releases  selfupdate.Releases

	mu      sync.Mutex
	status  Status
	started bool
}

// New 返回带默认值的检查器。只构造，不发起网络请求。
func New(opts Options) *Checker {
	if opts.Current == "" {
		opts.Current = version.Version
	}
	if opts.Repo == "" {
		opts.Repo = selfupdate.DefaultRepo
	}
	if opts.CachePath == "" {
		opts.CachePath = defaultCachePath()
	}
	if opts.Interval <= 0 {
		opts.Interval = DefaultInterval
	}
	if opts.Timeout <= 0 {
		opts.Timeout = DefaultTimeout
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	if opts.Releases == nil {
		opts.Releases = selfupdate.NewReleases(opts.Repo, opts.Current)
	}
	return &Checker{
		current:   opts.Current,
		repo:      opts.Repo,
		cachePath: opts.CachePath,
		interval:  opts.Interval,
		timeout:   opts.Timeout,
		now:       opts.Now,
		releases:  opts.Releases,
		status:    Status{Current: opts.Current},
	}
}

// Start 在后台执行一次检查。重复调用只启动一次。
func (c *Checker) Start(ctx context.Context) {
	c.mu.Lock()
	if c.started {
		c.mu.Unlock()
		return
	}
	c.started = true
	c.mu.Unlock()
	go c.Run(ctx)
}

// Run 同步执行一次检查；测试直接调用，服务用 Start。
func (c *Checker) Run(ctx context.Context) {
	current := c.current
	if Disabled() {
		c.setStatus(Status{Current: current})
		return
	}
	if entry, ok := c.readCache(); ok {
		if age := c.now().Sub(entry.CheckedAt); age < c.interval {
			c.apply(entry)
			return
		}
	}
	checkCtx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()
	rel, err := c.releases.Release(checkCtx, "")
	now := c.now()
	if err != nil {
		// 失败也记录时间：6 小时内不再重试，避免每次启动都打扰 GitHub。
		c.writeCache(cacheEntry{CheckedAt: now})
		c.setStatus(Status{Current: current, CheckedAt: now.Format(time.RFC3339)})
		return
	}
	entry := cacheEntry{CheckedAt: now, Latest: rel.Tag, URL: releaseURL(c.repo, rel)}
	c.writeCache(entry)
	c.apply(entry)
}

// Status 返回当前已知状态；网络检查未完成时只有 current。
func (c *Checker) Status() Status {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.status
}

// Disabled 报告环境变量是否关闭了检查。
func Disabled() bool {
	value := strings.TrimSpace(os.Getenv(DisableEnv))
	return value == "1" || strings.EqualFold(value, "true")
}

type cacheEntry struct {
	CheckedAt time.Time `json:"checked_at"`
	Latest    string    `json:"latest,omitempty"`
	URL       string    `json:"url,omitempty"`
}

func (c *Checker) apply(entry cacheEntry) {
	status := Status{Current: c.current, CheckedAt: entry.CheckedAt.Format(time.RFC3339)}
	if entry.Latest != "" {
		status.Latest = entry.Latest
		status.URL = entry.URL
		status.Available = selfupdate.Newer(c.current, entry.Latest)
	}
	c.setStatus(status)
}

func (c *Checker) setStatus(status Status) {
	c.mu.Lock()
	c.status = status
	c.mu.Unlock()
}

func (c *Checker) readCache() (cacheEntry, bool) {
	if c.cachePath == "" {
		return cacheEntry{}, false
	}
	data, err := os.ReadFile(c.cachePath)
	if err != nil {
		return cacheEntry{}, false
	}
	var entry cacheEntry
	if err := json.Unmarshal(data, &entry); err != nil {
		return cacheEntry{}, false
	}
	return entry, true
}

func (c *Checker) writeCache(entry cacheEntry) {
	if c.cachePath == "" {
		return
	}
	data, err := json.Marshal(entry)
	if err != nil {
		return
	}
	dir := filepath.Dir(c.cachePath)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return
	}
	tmp, err := os.CreateTemp(dir, ".update-check-*")
	if err != nil {
		return
	}
	name := tmp.Name()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		_ = os.Remove(name)
		return
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(name)
		return
	}
	if err := fsutil.ReplaceFile(name, c.cachePath); err != nil {
		_ = os.Remove(name)
	}
}

func releaseURL(repo string, rel selfupdate.Release) string {
	if rel.HTMLURL != "" {
		return rel.HTMLURL
	}
	return "https://github.com/" + repo + "/releases/tag/" + rel.Tag
}

func defaultCachePath() string {
	dir, err := os.UserCacheDir()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, filepath.FromSlash(cacheFileName))
}
