package main

import (
	"context"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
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
	knownCheckout map[string]bool
	adminCheckout map[string]string

	pending    map[string]struct{}
	probeDirs  map[string]struct{}
	probeTries map[string]int
	rediscover bool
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
		knownCheckout: map[string]bool{},
		adminCheckout: map[string]string{},
		pending:       map[string]struct{}{},
		probeDirs:     map[string]struct{}{},
		probeTries:    map[string]int{},
	}
	if w.debounce <= 0 {
		w.debounce = dirWatchDebounce
	}
	if err := w.syncWatches(); err != nil {
		_ = watcher.Close()
		return nil, err
	}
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
			if len(w.probeDirs) > 0 {
				resetTimer(timer, time.Second)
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
			w.rediscover = true
			return true
		}
		return false
	}
	return false
}

func (w *dirIndexWatcher) recordCheckout(event fsnotify.Event, path string, entry dirWatchEntry) bool {
	if event.Op&fsnotify.Chmod != 0 {
		return false
	}
	if skippedDirNames[filepath.Base(path)] {
		return false
	}
	w.pending[entry.checkout] = struct{}{}
	return true
}

func (w *dirIndexWatcher) recordGit(event fsnotify.Event, path string, entry dirWatchEntry) bool {
	if event.Op&fsnotify.Chmod != 0 {
		return false
	}
	for _, checkout := range w.byCommon[entry.common] {
		w.pending[checkout] = struct{}{}
	}
	return true
}

func (w *dirIndexWatcher) recordAdmin(event fsnotify.Event, path string, entry dirWatchEntry) bool {
	adminRoot := filepath.Clean(filepath.Join(entry.common, "worktrees"))
	if path == adminRoot {
		if event.Op&(fsnotify.Create|fsnotify.Remove|fsnotify.Rename) != 0 {
			w.rediscover = true
			return true
		}
		return false
	}
	if event.Op&(fsnotify.Remove|fsnotify.Rename) != 0 && filepath.Dir(path) == adminRoot {
		w.rediscover = true
		return true
	}
	if entry.checkout != "" {
		w.pending[entry.checkout] = struct{}{}
		return true
	}
	w.rediscover = true
	return true
}

func (w *dirIndexWatcher) flush(ctx context.Context) {
	rediscover := w.rediscover || w.probeRediscover()
	pending := w.pending
	w.pending = map[string]struct{}{}
	w.rediscover = false
	if !rediscover && len(pending) == 0 {
		return
	}
	start := time.Now()
	if rediscover {
		w.src.refreshPaths(ctx, nil, true)
	} else {
		w.src.refreshPaths(ctx, pending, false)
	}
	log.Printf("dirindex：监听刷新 rediscover=%v paths=%d 用时 %s", rediscover, len(pending), time.Since(start).Round(time.Millisecond))
}

// probeRediscover 等待新目录里的 .git 写完；确认后触发一次重新发现。
func (w *dirIndexWatcher) probeRediscover() bool {
	if len(w.probeDirs) == 0 {
		return false
	}
	rediscover := false
	next := map[string]struct{}{}
	for path := range w.probeDirs {
		info, err := os.Stat(path)
		if err != nil {
			// 目录已消失：可能刚建就删，重新发现一次即可收敛。
			rediscover = true
			continue
		}
		if !info.IsDir() {
			continue
		}
		if _, err := os.Stat(filepath.Join(path, ".git")); err == nil {
			rediscover = true
			continue
		}
		if w.probeTries[path] >= dirWatchProbeTries {
			continue
		}
		w.probeTries[path]++
		next[path] = struct{}{}
	}
	w.probeDirs = next
	return rediscover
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
