// Package updatecheck presents the shared release check to the workbench.
// Network and disk I/O run in the background; failures are not shown in the UI.
package updatecheck

import (
	"context"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/wlingze/intentflow/internal/selfupdate"
	"github.com/wlingze/intentflow/internal/version"
)

const (
	DisableEnv     = "INTENTFLOW_NO_UPDATE_CHECK"
	DefaultTimeout = 3 * time.Second
)

// Status 是页面只读接口返回的版本状态。
type Status struct {
	Current   string `json:"current"`
	Latest    string `json:"latest,omitempty"`
	Available bool   `json:"available"`
	URL       string `json:"url,omitempty"`
	CheckedAt string `json:"checked_at,omitempty"`
}

type Options struct {
	Current   string
	Repo      string
	CachePath string
	Interval  time.Duration
	Timeout   time.Duration
	Now       func() time.Time
	Releases  selfupdate.Releases
}

type Checker struct {
	repo     string
	cache    selfupdate.VersionCache
	timeout  time.Duration
	releases selfupdate.Releases
	once     sync.Once
	mu       sync.Mutex
	status   Status
}

// New only configures the checker. Start does the actual I/O.
func New(opts Options) *Checker {
	if opts.Current == "" {
		opts.Current = version.Version
	}
	if opts.Repo == "" {
		opts.Repo = selfupdate.DefaultRepo
	}
	if opts.Timeout <= 0 {
		opts.Timeout = DefaultTimeout
	}
	if opts.Releases == nil {
		opts.Releases = selfupdate.NewReleases(opts.Repo, opts.Current)
	}
	return &Checker{
		repo: opts.Repo, timeout: opts.Timeout, releases: opts.Releases,
		cache:  selfupdate.VersionCache{Path: opts.CachePath, Interval: opts.Interval, Now: opts.Now},
		status: Status{Current: opts.Current},
	}
}

func (c *Checker) Start(ctx context.Context) {
	c.once.Do(func() { go c.Run(ctx) })
}

func (c *Checker) Run(ctx context.Context) {
	if Disabled() {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()
	info, _ := c.cache.Latest(ctx, c.repo, c.releases.Lookup, true)
	c.mu.Lock()
	defer c.mu.Unlock()
	c.status.Latest = info.Latest
	c.status.URL = info.URL
	c.status.Available = selfupdate.Newer(c.status.Current, info.Latest)
	if !info.CheckedAt.IsZero() {
		c.status.CheckedAt = info.CheckedAt.Format(time.RFC3339)
	}
}

// Status never waits for the release check to finish.
func (c *Checker) Status() Status {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.status
}

func Disabled() bool {
	value := strings.TrimSpace(os.Getenv(DisableEnv))
	return value == "1" || strings.EqualFold(value, "true")
}
