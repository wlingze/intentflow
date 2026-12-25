package main

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"
	"github.com/wlingze/intentflow/internal/gitcompare"
)

const (
	// 监听正常时只靠事件触发指纹重算；周期性兜底只防极端丢事件。
	worktreeWatchMaxDirs       = 4096
	worktreeFingerprintFresh   = 10 * time.Second
	worktreeFingerprintLowFreq = 1 * time.Second
)

// worktreeWatcher 监听工作区子树与 Git 元数据目录，只用来触发指纹重算。
// 页面轮询因此不需要每次运行 git status。
type worktreeWatcher struct {
	w      *fsnotify.Watcher
	events chan struct{}
	stop   chan struct{}

	mu       sync.Mutex
	dirs     map[string]bool
	metaDirs []string
	degraded bool
	closed   bool
}

func newWorktreeWatcher(repo *gitcompare.Repo) *worktreeWatcher {
	watcher, err := fsnotify.NewWatcher()
	if err != nil {
		return nil
	}
	ww := &worktreeWatcher{
		w: watcher, events: make(chan struct{}, 1), stop: make(chan struct{}),
		dirs: map[string]bool{},
	}
	root := repo.Worktree()
	if root != "" {
		ww.addTree(root)
	}
	if gitDir, common := repo.GitDirs(); gitDir != "" {
		common = filepath.Clean(common)
		gitDir = filepath.Clean(gitDir)
		ww.metaDirs = append(ww.metaDirs, gitDir, common)
		ww.addDir(gitDir)
		ww.addDir(filepath.Join(gitDir, "logs"))
		if common != "" {
			ww.addDir(common)
			ww.addTree(filepath.Join(common, "refs"))
		}
	}
	go ww.run()
	return ww
}

func (w *worktreeWatcher) addDir(path string) bool {
	if path == "" {
		return false
	}
	path = filepath.Clean(path)
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.dirs[path] {
		return true
	}
	if w.degraded || len(w.dirs) >= worktreeWatchMaxDirs {
		w.degraded = true
		return false
	}
	info, err := os.Stat(path)
	if err != nil || !info.IsDir() {
		return false
	}
	if err := w.w.Add(path); err != nil {
		w.degraded = true
		return false
	}
	w.dirs[path] = true
	return true
}

func (w *worktreeWatcher) addTree(root string) {
	filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || !entry.IsDir() {
			return nil
		}
		if entry.Name() == ".git" {
			return filepath.SkipDir
		}
		if !w.addDir(path) {
			// 监听配额/权限不足时停止扩树，指纹改走低频兜底轮询。
			if w.isDegraded() {
				return filepath.SkipDir
			}
		}
		return nil
	})
}

func (w *worktreeWatcher) isDegraded() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.degraded
}

func (w *worktreeWatcher) degradedWatch() bool {
	return w == nil || w.isDegraded()
}

func (w *worktreeWatcher) forgetTree(path string) {
	if path == "" {
		return
	}
	path = filepath.Clean(path)
	prefix := path + string(filepath.Separator)
	w.mu.Lock()
	defer w.mu.Unlock()
	for dir := range w.dirs {
		if dir == path || strings.HasPrefix(dir, prefix) {
			delete(w.dirs, dir)
		}
	}
}

func (w *worktreeWatcher) isMetaLock(path string) bool {
	if !strings.HasSuffix(filepath.Base(path), ".lock") {
		return false
	}
	clean := filepath.Clean(path)
	for _, dir := range w.metaDirs {
		if clean == dir || strings.HasPrefix(clean, dir+string(filepath.Separator)) {
			return true
		}
	}
	return false
}

func (w *worktreeWatcher) run() {
	for {
		select {
		case <-w.stop:
			_ = w.w.Close()
			return
		case event, ok := <-w.w.Events:
			if !ok {
				return
			}
			if event.Op&^fsnotify.Chmod == 0 {
				continue
			}
			if w.isMetaLock(event.Name) {
				continue
			}
			if event.Op&(fsnotify.Create|fsnotify.Rename) != 0 {
				if info, err := os.Stat(event.Name); err == nil && info.IsDir() {
					w.addTree(event.Name)
				}
			}
			if event.Op&(fsnotify.Remove|fsnotify.Rename) != 0 {
				w.forgetTree(event.Name)
			}
			w.signal()
		case _, ok := <-w.w.Errors:
			if !ok {
				return
			}
			// 错误可能意味着队列溢出丢事件：触发一次重算，兜底由 TTL 负责。
			w.signal()
		}
	}
}

// Close 停止监听并释放 inotify 实例；测试与进程退出用。
func (w *worktreeWatcher) Close() {
	if w == nil {
		return
	}
	w.mu.Lock()
	if w.closed {
		w.mu.Unlock()
		return
	}
	w.closed = true
	w.mu.Unlock()
	close(w.stop)
}

func (w *worktreeWatcher) signal() {
	select {
	case w.events <- struct{}{}:
	default:
	}
}

// takeEvent 消费一个未处理事件；返回 true 表示指纹缓存可能已过期。
func (w *worktreeWatcher) takeEvent() bool {
	if w == nil {
		return false
	}
	select {
	case <-w.events:
		return true
	default:
		return false
	}
}

// drainEvents 清空重算前的事件：本轮即将读取最新状态，期间新到的事件会保留。
func (w *worktreeWatcher) drainEvents() {
	if w == nil {
		return
	}
	for {
		select {
		case <-w.events:
		default:
			return
		}
	}
}

// worktreeFingerprint 是 Watcher 的轮询源；目录比较没有 Git，不监听。
// 空闲轮询走内存缓存，只有 fsnotify 事件（或低频兜底超时）才运行 git status。
func (a *app) worktreeFingerprint() (string, error) {
	if a.folder || a.repo == nil {
		return "", nil
	}
	a.pollOnce.Do(func() { a.pollWatcher = newWorktreeWatcher(a.repo) })
	a.pollMu.Lock()
	defer a.pollMu.Unlock()
	watcher := a.pollWatcher
	fresh := worktreeFingerprintFresh
	if watcher.degradedWatch() {
		fresh = worktreeFingerprintLowFreq
	}
	changed := watcher.takeEvent()
	if !changed && a.pollValid && time.Since(a.pollAt) < fresh {
		return a.pollValue, nil
	}
	if watcher != nil {
		watcher.drainEvents()
	}
	state, err := a.repo.WorktreeState()
	if err != nil {
		return "", err
	}
	a.pollValue = state.Fingerprint
	a.pollValid = true
	a.pollAt = time.Now()
	return a.pollValue, nil
}
