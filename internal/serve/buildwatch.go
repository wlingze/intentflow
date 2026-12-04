package serve

import (
	"sync"
	"time"

	"github.com/wlingze/intentflow/internal/diag"
)

// BuildWatcher polls the executable file and broadcasts settled rebuilds.
//
// 一次 go build 会整体替换文件（rename），但中间可能有极短的缺失窗口；
// 连续两次读到同一个 ID 之后才广播，和 Watcher 的 settle 规则一致。
type BuildWatcher struct {
	read     func() (Build, error)
	base     Build
	interval time.Duration
	settle   time.Duration

	mu      sync.Mutex
	subs    map[int]chan Build
	next    int
	started bool
	stop    chan struct{}
}

func NewBuildWatcher(path string) *BuildWatcher {
	read := func() (Build, error) { return ReadBuild(path) }
	base, _ := read()
	return newBuildWatcher(read, base)
}

func newBuildWatcher(read func() (Build, error), base Build) *BuildWatcher {
	return &BuildWatcher{
		read:     read,
		base:     base,
		interval: time.Second,
		settle:   400 * time.Millisecond,
		subs:     map[int]chan Build{},
		stop:     make(chan struct{}),
	}
}

// Current 是进程启动时读到的构建，磁盘上的新文件不算。
// 页面在 SSE 重连时比较这个 ID，判断服务是否已经换了二进制。
func (w *BuildWatcher) Current() Build {
	return w.base
}

func (w *BuildWatcher) Subscribe() (<-chan Build, func()) {
	ch := make(chan Build, 1)
	w.mu.Lock()
	id := w.next
	w.next++
	w.subs[id] = ch
	if !w.started {
		w.started = true
		go w.run()
	}
	w.mu.Unlock()
	var once sync.Once
	return ch, func() {
		once.Do(func() {
			w.mu.Lock()
			delete(w.subs, id)
			w.mu.Unlock()
		})
	}
}

func (w *BuildWatcher) Stop() {
	select {
	case <-w.stop:
	default:
		close(w.stop)
	}
}

func (w *BuildWatcher) hasSubscribers() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return len(w.subs) > 0
}

func (w *BuildWatcher) broadcast(b Build) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for _, ch := range w.subs {
		select {
		case ch <- b:
		default:
		}
	}
}

func (w *BuildWatcher) run() {
	ticker := time.NewTicker(w.interval)
	defer ticker.Stop()
	last := w.base
	pending := Build{}
	var since time.Time
	for {
		select {
		case <-w.stop:
			return
		case <-ticker.C:
		}
		if !w.hasSubscribers() {
			pending = Build{}
			continue
		}
		next, err := w.read()
		if err != nil {
			// 构建中途文件可能短暂不存在；下一轮再看。
			continue
		}
		if next.ID == last.ID {
			pending = Build{}
			continue
		}
		if next.ID != pending.ID {
			pending, since = next, time.Now()
			continue
		}
		if time.Since(since) < w.settle {
			continue
		}
		diag.Infof("watcher: 可执行文件已更新 build=%s built_at=%s", next.ID, next.BuiltAt)
		last = next
		pending = Build{}
		w.broadcast(next)
	}
}
