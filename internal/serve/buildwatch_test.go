package serve

import (
	"sync"
	"testing"
	"time"
)

type fakeBuildSource struct {
	mu    sync.Mutex
	value Build
}

func (f *fakeBuildSource) read() (Build, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.value, nil
}

func (f *fakeBuildSource) set(b Build) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.value = b
}

func testBuildWatcher(source *fakeBuildSource, base Build) *BuildWatcher {
	w := newBuildWatcher(source.read, base)
	w.interval = 10 * time.Millisecond
	w.settle = 20 * time.Millisecond
	return w
}

// 启动时读到的就是基线：第一个订阅者连上不应该收到「变化」。
func TestBuildWatcherKeepsStartupBuild(t *testing.T) {
	source := &fakeBuildSource{value: Build{ID: "old"}}
	w := testBuildWatcher(source, Build{ID: "old"})
	defer w.Stop()
	changes, unsubscribe := w.Subscribe()
	defer unsubscribe()

	if got := w.Current(); got.ID != "old" {
		t.Fatalf("Current = %q", got.ID)
	}
	source.set(Build{ID: "new"})
	select {
	case <-changes:
	case <-time.After(2 * time.Second):
		t.Fatal("no build change event")
	}
	// 磁盘上换了文件，但进程还是旧二进制；Current 不能跟着变。
	if got := w.Current(); got.ID != "old" {
		t.Fatalf("Current changed after rebuild: %q", got.ID)
	}
}

func TestBuildWatcherIgnoresRacyWrites(t *testing.T) {
	source := &fakeBuildSource{value: Build{ID: "v1"}}
	w := testBuildWatcher(source, Build{ID: "v1"})
	defer w.Stop()
	changes, unsubscribe := w.Subscribe()
	defer unsubscribe()
	time.Sleep(30 * time.Millisecond)

	// 构建中途写一半又换回原值，不应广播。
	source.set(Build{ID: "v2"})
	time.Sleep(5 * time.Millisecond)
	source.set(Build{ID: "v1"})
	select {
	case b := <-changes:
		t.Fatalf("transient build reported: %+v", b)
	case <-time.After(150 * time.Millisecond):
	}
}

func TestBuildWatcherSkipsReadErrors(t *testing.T) {
	var mu sync.Mutex
	value := Build{ID: "v1"}
	failing := false
	w := newBuildWatcher(func() (Build, error) {
		mu.Lock()
		defer mu.Unlock()
		if failing {
			return Build{}, errReadBuild
		}
		return value, nil
	}, value)
	w.interval = 10 * time.Millisecond
	w.settle = 20 * time.Millisecond
	defer w.Stop()
	changes, unsubscribe := w.Subscribe()
	defer unsubscribe()
	time.Sleep(30 * time.Millisecond)

	mu.Lock()
	failing = true
	mu.Unlock()
	time.Sleep(50 * time.Millisecond)
	mu.Lock()
	failing = false
	value = Build{ID: "v2"}
	mu.Unlock()

	select {
	case b := <-changes:
		if b.ID != "v2" {
			t.Fatalf("build = %+v", b)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no event after the file came back")
	}
}

type readError struct{}

func (readError) Error() string { return "file disappeared" }

var errReadBuild = readError{}
