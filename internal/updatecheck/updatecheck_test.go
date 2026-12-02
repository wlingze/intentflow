package updatecheck

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/wlingze/intentflow/internal/selfupdate"
)

type fakeReleases struct {
	mu      sync.Mutex
	calls   int
	release selfupdate.Release
	err     error
	block   time.Duration
}

func (f *fakeReleases) Release(context.Context, string) (selfupdate.Release, error) {
	panic("banner requested installation metadata")
}

func (f *fakeReleases) Lookup(ctx context.Context, _ string) (selfupdate.Release, error) {
	f.mu.Lock()
	f.calls++
	f.mu.Unlock()
	if f.block > 0 {
		<-ctx.Done()
		return selfupdate.Release{}, ctx.Err()
	}
	return f.release, f.err
}

func (f *fakeReleases) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.calls
}

func testChecker(t *testing.T, opts Options) (*Checker, *fakeReleases) {
	t.Helper()
	t.Setenv(DisableEnv, "")
	if opts.CachePath == "" {
		opts.CachePath = filepath.Join(t.TempDir(), "update-check.json")
	}
	if opts.Current == "" {
		opts.Current = "v0.2.0"
	}
	fake := &fakeReleases{}
	if opts.Releases == nil {
		opts.Releases = fake
	}
	return New(opts), fake
}

func TestStatusBeforeRunHasCurrentOnly(t *testing.T) {
	checker, _ := testChecker(t, Options{})
	if got := checker.Status(); got.Current != "v0.2.0" || got.Available || got.Latest != "" {
		t.Fatalf("status = %+v", got)
	}
}

func TestRunUsesFreshCache(t *testing.T) {
	cache := filepath.Join(t.TempDir(), "update-check.json")
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	checker, fake := testChecker(t, Options{
		CachePath: cache,
		Now:       func() time.Time { return now },
	})
	if err := os.WriteFile(cache, []byte(`{"checked_at":"2026-12-01T11:00:00Z","latest":"v0.3.0","url":"https://example.test/v0.3.0"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	checker.Run(context.Background())
	if fake.count() != 0 {
		t.Fatalf("fresh cache still called GitHub %d times", fake.count())
	}
	status := checker.Status()
	if !status.Available || status.Latest != "v0.3.0" || status.URL != "https://example.test/v0.3.0" {
		t.Fatalf("status = %+v", status)
	}
}

func TestRunQueriesAndCaches(t *testing.T) {
	cache := filepath.Join(t.TempDir(), "update-check.json")
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	fake := &fakeReleases{release: selfupdate.Release{Tag: "v0.3.0", HTMLURL: "https://example.test/v0.3.0"}}
	first, _ := testChecker(t, Options{
		CachePath: cache,
		Now:       func() time.Time { return now },
		Releases:  fake,
	})
	first.Run(context.Background())
	if fake.count() != 1 {
		t.Fatalf("calls = %d, want 1", fake.count())
	}
	if status := first.Status(); !status.Available || status.Latest != "v0.3.0" {
		t.Fatalf("status = %+v", status)
	}
	if _, err := os.Stat(cache); err != nil {
		t.Fatalf("cache not written: %v", err)
	}

	// 新进程在 6 小时内直接用缓存，不再请求网络。
	second, secondFake := testChecker(t, Options{
		CachePath: cache,
		Now:       func() time.Time { return now.Add(time.Hour) },
	})
	second.Run(context.Background())
	if secondFake.count() != 0 {
		t.Fatalf("cached run called GitHub %d times", secondFake.count())
	}
	if status := second.Status(); !status.Available || status.Latest != "v0.3.0" {
		t.Fatalf("cached status = %+v", status)
	}
}

func TestRunFailureIsSilentAndThrottled(t *testing.T) {
	cache := filepath.Join(t.TempDir(), "update-check.json")
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	failing := &fakeReleases{err: errors.New("network down")}
	checker, _ := testChecker(t, Options{
		CachePath: cache,
		Now:       func() time.Time { return now },
		Releases:  failing,
	})
	checker.Run(context.Background())
	status := checker.Status()
	if status.Latest != "" || status.Available || status.CheckedAt == "" {
		t.Fatalf("failure status = %+v", status)
	}

	working := &fakeReleases{release: selfupdate.Release{Tag: "v9.9.9"}}
	next, _ := testChecker(t, Options{
		CachePath: cache,
		Now:       func() time.Time { return now.Add(time.Hour) },
		Releases:  working,
	})
	next.Run(context.Background())
	if working.count() != 0 {
		t.Fatalf("failure was not throttled: %d calls", working.count())
	}
	if status := next.Status(); status.Latest != "" {
		t.Fatalf("throttled status = %+v", status)
	}
}

type blockingLookup struct {
	fakeReleases
	entered, done chan struct{}
}

func (f *blockingLookup) Lookup(ctx context.Context, _ string) (selfupdate.Release, error) {
	close(f.entered)
	<-ctx.Done()
	close(f.done)
	return selfupdate.Release{}, ctx.Err()
}

func TestStartAndStatusNeverWaitForNetwork(t *testing.T) {
	f := &blockingLookup{entered: make(chan struct{}), done: make(chan struct{})}
	checker, _ := testChecker(t, Options{Releases: f, Timeout: 5 * time.Second})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	started := make(chan Status, 1)
	go func() { checker.Start(ctx); <-f.entered; checker.Start(ctx); started <- checker.Status() }()
	select {
	case s := <-started:
		if s.Available || s.Latest != "" {
			t.Fatal(s)
		}
	case <-time.After(time.Second):
		t.Fatal("startup/status waited for GitHub")
	}
	cancel()
	select {
	case <-f.done:
	case <-time.After(time.Second):
		t.Fatal("lookup ignored cancellation")
	}
}

func TestRunTimesOut(t *testing.T) {
	checker, _ := testChecker(t, Options{
		Timeout:  50 * time.Millisecond,
		Releases: &fakeReleases{block: 5 * time.Second},
	})
	start := time.Now()
	checker.Run(context.Background())
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("check took %s, timeout not applied", elapsed)
	}
	if status := checker.Status(); status.Latest != "" || status.CheckedAt == "" {
		t.Fatalf("timeout status = %+v", status)
	}
}

func TestDisabledSkipsNetwork(t *testing.T) {
	t.Setenv(DisableEnv, "1")
	fake := &fakeReleases{release: selfupdate.Release{Tag: "v9.9.9"}}
	checker := New(Options{Current: "v0.2.0", CachePath: filepath.Join(t.TempDir(), "x.json"), Releases: fake})
	checker.Run(context.Background())
	if fake.count() != 0 {
		t.Fatalf("disabled checker called GitHub %d times", fake.count())
	}
	if status := checker.Status(); status.Latest != "" || status.Available {
		t.Fatalf("disabled status = %+v", status)
	}
}

func TestNewer(t *testing.T) {
	cases := []struct {
		current, latest string
		want            bool
	}{
		{"v0.2.0", "v0.2.1", true},
		{"v0.2.0", "v0.2.0", false},
		{"v0.2.1", "v0.2.0", false},
		{"dev", "v0.2.1", true},
		{"v0.2.0", "not-a-version", false},
		{"v0.2.0-rc.1", "v0.2.0", true},
	}
	for _, tc := range cases {
		if got := selfupdate.Newer(tc.current, tc.latest); got != tc.want {
			t.Errorf("Newer(%q, %q) = %v, want %v", tc.current, tc.latest, got, tc.want)
		}
	}
}
