package main

import (
	"context"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/fsnotify/fsnotify"
)

// dirIndexWatcher 把文件系统事件收敛成两类刷新：
//   - rediscover：根目录新增/删除 worktree，重新走发现流程；
//   - pending：Git 元数据或工作区顶层文件变化，只重算涉及的 checkout。
//
// 深层的未提交改动没有递归 inotify，仍由 dirIndexSource 的轮询兜底。
type dirIndexWatcher struct {
	src      *dirIndexSource
	watcher  *fsnotify.Watcher
	debounce time.Duration

	watched map[string]dirWatchEntry

	// 下面这些状态只在 Run goroutine 里读写。
	byCommon      map[string][]string
	byBranch      map[string][]string
	mainCheckout  map[string]string
	knownCheckout map[string]bool
	adminCheckout map[string]string

	pending      map[string]struct{}
	probeDirs    map[string]struct{}
	probeTries   map[string]int
	removedPaths map[string]struct{}
	rediscover   bool
}

type dirWatchKind int

const (
	dirWatchRoot dirWatchKind = iota
	dirWatchCheckout
	dirWatchGit
	dirWatchAdmin
)

type dirWatchEntry struct {
	kind     dirWatchKind
	checkout string
	common   string
}

const dirWatchProbeTries = 20

func newDirIndexWatcher(src *dirIndexSource) (*dirIndexWatcher, error) {
	watcher, err := fsnotify.NewWatcher()
	if err != nil {
		return nil, err
	}
	w := &dirIndexWatcher{
		src:           src,
		watcher:       watcher,
		debounce:      src.watchDebounce,
		watched:       map[string]dirWatchEntry{},
		byCommon:      map[string][]string{},
		byBranch:      map[string][]string{},
		mainCheckout:  map[string]string{},
		knownCheckout: map[string]bool{},
		adminCheckout: map[string]string{},
		pending:       map[string]struct{}{},
		probeDirs:     map[string]struct{}{},
		probeTries:    map[string]int{},
		removedPaths:  map[string]struct{}{},
	}
	if w.debounce <= 0 {
		w.debounce = dirWatchDebounce
	}
	if err := w.syncWatches(); err != nil {
		_ = watcher.Close()
		return nil, err
	}
	log.Printf("dirindex：文件监听已启动，共 %d 个目录", len(w.watched))
	return w, nil
}

func (w *dirIndexWatcher) Run(ctx context.Context) {
	defer w.watcher.Close()

	timer := time.NewTimer(w.debounce)
	if !timer.Stop() {
		<-timer.C
	}
	defer timer.Stop()

	syncEvery := w.src.pollInterval
	if syncEvery < 5*time.Second {
		syncEvery = 5 * time.Second
	}
	syncTicker := time.NewTicker(syncEvery)
	defer syncTicker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case event, ok := <-w.watcher.Events:
			if !ok {
				return
			}
			if w.record(event) {
				resetTimer(timer, w.debounce)
			}
		case err, ok := <-w.watcher.Errors:
			if !ok {
				return
			}
			log.Printf("dirindex：监听错误：%v", err)
		case <-timer.C:
			w.flush(ctx)
			if err := w.syncWatches(); err != nil {
				log.Printf("dirindex：更新监听失败，回退到轮询：%v", err)
				return
			}
			if len(w.pending) > 0 || len(w.probeDirs) > 0 {
				resetTimer(timer, 300*time.Millisecond)
			}
		case <-syncTicker.C:
			if err := w.syncWatches(); err != nil {
				log.Printf("dirindex：更新监听失败，回退到轮询：%v", err)
				return
			}
		}
	}
}

func resetTimer(timer *time.Timer, d time.Duration) {
	if !timer.Stop() {
		select {
		case <-timer.C:
		default:
		}
	}
	timer.Reset(d)
}

func (w *dirIndexWatcher) record(event fsnotify.Event) bool {
	// 只有 Chmod 的事件不改变内容。
	if event.Op&^fsnotify.Chmod == 0 {
		return false
	}
	path := filepath.Clean(event.Name)
	entry, ok := w.lookup(path)
	if !ok {
		return false
	}
	switch entry.kind {
	case dirWatchRoot:
		return w.recordRoot(event, path)
	case dirWatchCheckout:
		return w.recordCheckout(event, path, entry)
	case dirWatchGit:
		return w.recordGit(event, path, entry)
	case dirWatchAdmin:
		return w.recordAdmin(event, path, entry)
	}
	return false
}

func (w *dirIndexWatcher) lookup(path string) (dirWatchEntry, bool) {
	for {
		if entry, ok := w.watched[path]; ok {
			return entry, true
		}
		parent := filepath.Dir(path)
		if parent == path {
			return dirWatchEntry{}, false
		}
		path = parent
	}
}

func (w *dirIndexWatcher) recordRoot(event fsnotify.Event, path string) bool {
	if event.Op&fsnotify.Create != 0 {
		info, err := os.Stat(path)
		if err != nil || !info.IsDir() {
			return false
		}
		// .git 可能稍后才写入；flush 时再确认。
		w.probeDirs[path] = struct{}{}
		w.probeTries[path] = 0
		return true
	}
	if event.Op&(fsnotify.Remove|fsnotify.Rename) != 0 {
		if w.knownCheckout[path] {
			w.removedPaths[path] = struct{}{}
			return true
		}
		// 父目录被删时可能带走多个 checkout，交给完整发现兜底。
		for checkout := range w.knownCheckout {
			if strings.HasPrefix(checkout, path+string(os.PathSeparator)) {
				w.rediscover = true
				return true
			}
		}
		return false
	}
	return false
}

func (w *dirIndexWatcher) recordCheckout(event fsnotify.Event, path string, entry dirWatchEntry) bool {
	if event.Op&fsnotify.Chmod != 0 || isGitLockFile(path) {
		return false
	}
	if event.Op&(fsnotify.Remove|fsnotify.Rename) != 0 && filepath.Clean(path) == filepath.Clean(entry.checkout) {
		w.removedPaths[path] = struct{}{}
		return true
	}
	if skippedDirNames[filepath.Base(path)] {
		return false
	}
	w.pending[entry.checkout] = struct{}{}
	return true
}

func (w *dirIndexWatcher) recordGit(event fsnotify.Event, path string, entry dirWatchEntry) bool {
	// .lock 是 git 的临时锁；真正的写入会落到同名文件上，
	// 监听锁文件只会被并发 git 操作刷屏。
	if event.Op&fsnotify.Chmod != 0 || isGitLockFile(path) {
		return false
	}
	switch filepath.Base(path) {
	case "index", "COMMIT_EDITMSG", "ORIG_HEAD", "MERGE_MSG":
		// 这些只在主 worktree 的 .git 根下，变化不影响其它 worktree。
		if main := w.mainCheckout[entry.common]; main != "" {
			w.pending[main] = struct{}{}
			return true
		}
	}
	if rel, err := filepath.Rel(entry.common, path); err == nil {
		rel = filepath.ToSlash(rel)
		if rel == "logs/HEAD" {
			if main := w.mainCheckout[entry.common]; main != "" {
				w.pending[main] = struct{}{}
				return true
			}
		}
		for _, prefix := range []string{"refs/heads/", "logs/refs/heads/"} {
			if !strings.HasPrefix(rel, prefix) {
				continue
			}
			// 新分支还没有对应 checkout；等根目录/.worktree 的新建
			// 事件补行，不要把所有 worktree 都重算一遍。
			for _, checkout := range w.byBranch[strings.TrimPrefix(rel, prefix)] {
				w.pending[checkout] = struct{}{}
			}
			return true
		}
	}
	for _, checkout := range w.byCommon[entry.common] {
		w.pending[checkout] = struct{}{}
	}
	return true
}

func isGitLockFile(path string) bool {
	return strings.HasSuffix(filepath.Base(path), ".lock")
}

func (w *dirIndexWatcher) recordAdmin(event fsnotify.Event, path string, entry dirWatchEntry) bool {
	if event.Op&fsnotify.Chmod != 0 || isGitLockFile(path) {
		return false
	}
	adminRoot := filepath.Clean(filepath.Join(entry.common, "worktrees"))
	if path == adminRoot {
		// 根目录和 .worktree 的监听已经负责新增/删除 worktree；
		// 这里只处理已有 admin 目录里的元数据。
		return false
	}
	if event.Op&(fsnotify.Remove|fsnotify.Rename) != 0 && filepath.Dir(path) == adminRoot {
		return false
	}
	if entry.checkout == "" {
		return false
	}
	w.pending[entry.checkout] = struct{}{}
	return true
}

func (w *dirIndexWatcher) flush(ctx context.Context) {
	newPaths := w.probeNewPaths()
	removed := w.removedPaths
	pending := w.pending
	rediscover := w.rediscover
	w.pending = map[string]struct{}{}
	w.removedPaths = map[string]struct{}{}
	w.rediscover = false
	if !rediscover && len(newPaths) == 0 && len(removed) == 0 && len(pending) == 0 {
		return
	}
	start := time.Now()
	if rediscover {
		only := map[string]struct{}{}
		for path := range pending {
			only[path] = struct{}{}
		}
		w.src.refreshPaths(ctx, only, true)
	} else {
		only := map[string]struct{}{}
		for path := range pending {
			only[path] = struct{}{}
		}
		w.src.applyWatchChanges(ctx, newPaths, mapKeys(removed), only)
		for _, path := range newPaths {
			if !w.src.hasCheckout(path) {
				w.probeDirs[path] = struct{}{}
			}
		}
	}
	// 新 checkout 的 index.lock 还在时先不展示；锁删除后需要再描述一次。
	// 已有行遇到锁只复用旧值，不在这里反复 refresh。
	for _, co := range w.src.checkoutsSnapshot() {
		if checkoutBusy(co) && !w.src.hasRow(co.path) {
			w.pending[co.path] = struct{}{}
		}
	}
	log.Printf("dirindex：监听刷新 rediscover=%v new=%d removed=%d paths=%d 用时 %s", rediscover, len(newPaths), len(removed), len(pending), time.Since(start).Round(time.Millisecond))
}

// probeNewPaths 等待新目录里的 .git 写完；确认后只补充这个 checkout。
func (w *dirIndexWatcher) probeNewPaths() []string {
	if len(w.probeDirs) == 0 {
		return nil
	}
	ready := []string{}
	next := map[string]struct{}{}
	for path := range w.probeDirs {
		info, err := os.Stat(path)
		if err != nil {
			continue
		}
		if !info.IsDir() {
			continue
		}
		if _, err := os.Stat(filepath.Join(path, ".git")); err == nil {
			ready = append(ready, path)
			continue
		}
		if w.probeTries[path] >= dirWatchProbeTries {
			continue
		}
		w.probeTries[path]++
		next[path] = struct{}{}
	}
	w.probeDirs = next
	return ready
}

func mapKeys(values map[string]struct{}) []string {
	keys := make([]string, 0, len(values))
	for key := range values {
		keys = append(keys, key)
	}
	return keys
}

// syncWatches 让监听集合与当前 checkout 保持一致。新增/删除仓库和
// worktree 后都会调用它。
func (w *dirIndexWatcher) syncWatches() error {
	desired := map[string]dirWatchEntry{}
	add := func(path string, entry dirWatchEntry) {
		if path == "" {
			return
		}
		if _, ok := desired[path]; ok {
			return
		}
		info, err := os.Stat(path)
		if err != nil || !info.IsDir() {
			return
		}
		desired[path] = entry
	}

	root := w.src.Root()
	add(root, dirWatchEntry{kind: dirWatchRoot})
	add(filepath.Join(root, ".worktree"), dirWatchEntry{kind: dirWatchRoot})

	checkouts := w.src.checkoutsSnapshot()
	w.knownCheckout = make(map[string]bool, len(checkouts))
	w.adminCheckout = map[string]string{}
	byCommon := map[string][]string{}
	for _, co := range checkouts {
		if co.err != "" || co.common == "" {
			continue
		}
		w.knownCheckout[co.path] = true
		byCommon[co.common] = append(byCommon[co.common], co.path)
		add(co.path, dirWatchEntry{kind: dirWatchCheckout, checkout: co.path})
		if co.gitDir != "" {
			w.adminCheckout[filepath.Clean(co.gitDir)] = co.path
		}
	}
	w.byCommon = byCommon
	w.byBranch = map[string][]string{}
	for _, row := range w.src.branchesSnapshot() {
		if row.Branch != "" && row.Path != "" {
			w.byBranch[row.Branch] = append(w.byBranch[row.Branch], row.Path)
		}
	}
	w.mainCheckout = map[string]string{}
	for _, co := range checkouts {
		if co.common != "" && filepath.Clean(co.gitDir) == filepath.Clean(co.common) {
			w.mainCheckout[co.common] = co.path
		}
	}

	for common := range byCommon {
		commonEntry := dirWatchEntry{kind: dirWatchGit, common: common}
		add(common, commonEntry)
		addWatchTree(desired, filepath.Join(common, "refs"), commonEntry)
		addWatchTree(desired, filepath.Join(common, "logs"), commonEntry)

		adminRoot := filepath.Join(common, "worktrees")
		add(adminRoot, dirWatchEntry{kind: dirWatchAdmin, common: common})
		entries, err := os.ReadDir(adminRoot)
		if err != nil {
			continue
		}
		for _, entry := range entries {
			if !entry.IsDir() {
				continue
			}
			path := filepath.Join(adminRoot, entry.Name())
			add(path, dirWatchEntry{kind: dirWatchAdmin, common: common, checkout: w.adminCheckout[filepath.Clean(path)]})
		}
	}

	for path := range w.watched {
		if _, ok := desired[path]; !ok {
			_ = w.watcher.Remove(path)
		}
	}
	for path, entry := range desired {
		if _, ok := w.watched[path]; ok {
			w.watched[path] = entry
			continue
		}
		if err := w.watcher.Add(path); err != nil {
			return fmt.Errorf("监听 %s：%w", path, err)
		}
		w.watched[path] = entry
	}
	return nil
}

func addWatchTree(desired map[string]dirWatchEntry, base string, entry dirWatchEntry) {
	info, err := os.Stat(base)
	if err != nil || !info.IsDir() {
		return
	}
	_ = filepath.WalkDir(base, func(path string, d fs.DirEntry, err error) error {
		if err != nil || !d.IsDir() {
			return nil
		}
		if _, ok := desired[path]; !ok {
			desired[path] = entry
		}
		return nil
	})
}
