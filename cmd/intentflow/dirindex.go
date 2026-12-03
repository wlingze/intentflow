package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/wlingze/intentflow/internal/contract"
	"github.com/wlingze/intentflow/internal/gitcompare"
	"github.com/wlingze/intentflow/internal/serve"
)

const (
	dirScanTTL     = 10 * time.Second
	dirScanWorkers = 8
	dirScanDepth   = 4
)

// skippedDirNames 是扫描时整棵跳过的目录：它们几乎不会放独立仓库，
// 但子树很大。
var skippedDirNames = map[string]bool{
	"node_modules": true, "vendor": true, "target": true,
	"dist": true, "build": true, "out": true, "bin": true,
}

type dirCheckout struct {
	path   string
	common string
}

// dirIndexSource 扫描一个目录，缓存结果，并按需打开分支工作台。
type dirIndexSource struct {
	root  string
	depth int

	mu        sync.Mutex
	branches  []serve.DirBranch
	scannedAt time.Time

	scanMu sync.Mutex

	apps  map[string]*dirApp
	locks map[string]*sync.Mutex
}

type dirApp struct {
	app *app
}

func newDirIndexSource(root string) (*dirIndexSource, error) {
	if strings.TrimSpace(root) == "" {
		return nil, errors.New("--dir 不能为空")
	}
	abs, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	if resolved, err := filepath.EvalSymlinks(abs); err == nil {
		abs = resolved
	}
	info, err := os.Stat(abs)
	if err != nil {
		return nil, fmt.Errorf("目录不可用: %w", err)
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("%s 不是目录", abs)
	}
	if _, err := exec.LookPath("git"); err != nil {
		return nil, errors.New("找不到 git；目录模式需要 Git")
	}
	return &dirIndexSource{
		root: abs, depth: dirScanDepth,
		apps: map[string]*dirApp{}, locks: map[string]*sync.Mutex{},
	}, nil
}

func (s *dirIndexSource) Root() string { return s.root }

// List 返回目录下的分支。10 秒内复用缓存；refresh 跳过缓存。
func (s *dirIndexSource) List(ctx context.Context, refresh bool) ([]serve.DirBranch, error) {
	if !refresh {
		s.mu.Lock()
		if !s.scannedAt.IsZero() && time.Since(s.scannedAt) < dirScanTTL {
			items := append([]serve.DirBranch(nil), s.branches...)
			s.mu.Unlock()
			return items, nil
		}
		s.mu.Unlock()
	}
	s.scanMu.Lock()
	defer s.scanMu.Unlock()
	// 等锁期间别的请求可能已经扫完。
	if !refresh {
		s.mu.Lock()
		if !s.scannedAt.IsZero() && time.Since(s.scannedAt) < dirScanTTL {
			items := append([]serve.DirBranch(nil), s.branches...)
			s.mu.Unlock()
			return items, nil
		}
		s.mu.Unlock()
	}
	items, err := s.scan(ctx)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	s.branches, s.scannedAt = items, time.Now()
	s.mu.Unlock()
	return append([]serve.DirBranch(nil), items...), nil
}

// Open 打开一个分支的工作台。首次访问才构建 diff；同一分支只构建一次。
func (s *dirIndexSource) Open(id string) (serve.DirWorkbench, error) {
	entry, ok := s.entry(id)
	if !ok {
		if _, err := s.List(context.Background(), true); err != nil {
			return nil, err
		}
		entry, ok = s.entry(id)
	}
	if !ok {
		return nil, fmt.Errorf("%w: %s", serve.ErrWorkbenchNotFound, id)
	}
	s.mu.Lock()
	if existing := s.apps[id]; existing != nil {
		s.mu.Unlock()
		return existing, nil
	}
	lock := s.locks[id]
	if lock == nil {
		lock = &sync.Mutex{}
		s.locks[id] = lock
	}
	s.mu.Unlock()

	lock.Lock()
	defer lock.Unlock()
	s.mu.Lock()
	if existing := s.apps[id]; existing != nil {
		s.mu.Unlock()
		return existing, nil
	}
	s.mu.Unlock()

	opt := options{target: entry.Path, head: "HEAD", log: os.Stdout}
	a, err := newApp(opt)
	if err != nil {
		// 没有 main/master/upstream 的仓库仍可看工作区；用 HEAD 当基线。
		opt.base = "HEAD"
		a, err = newApp(opt)
	}
	if err != nil {
		return nil, err
	}
	opened := &dirApp{app: a}
	s.mu.Lock()
	s.apps[id] = opened
	s.mu.Unlock()
	return opened, nil
}

func (s *dirIndexSource) entry(id string) (serve.DirBranch, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, item := range s.branches {
		if item.ID == id {
			return item, true
		}
	}
	return serve.DirBranch{}, false
}

func (d *dirApp) Current() contract.Payload { return d.app.payload() }

func (d *dirApp) Load(revision string) (contract.Payload, error) { return d.app.load(revision) }

func (d *dirApp) Revisions() (contract.RevisionList, error) { return d.app.revisions() }

func (d *dirApp) Fingerprint() (string, error) { return d.app.worktreeFingerprint() }

func (s *dirIndexSource) scan(ctx context.Context) ([]serve.DirBranch, error) {
	checkouts, err := s.discover(ctx)
	if err != nil {
		return nil, err
	}
	items := make([]serve.DirBranch, len(checkouts))
	sem := make(chan struct{}, dirScanWorkers)
	var wg sync.WaitGroup
	for i, co := range checkouts {
		wg.Add(1)
		go func(i int, co dirCheckout) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			if ctx.Err() != nil {
				return
			}
			items[i] = describeCheckout(co)
		}(i, co)
	}
	wg.Wait()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	items = assignRepoNames(items, s.root)
	sort.SliceStable(items, func(i, j int) bool {
		if items[i].Repo != items[j].Repo {
			return items[i].Repo < items[j].Repo
		}
		return items[i].Branch < items[j].Branch
	})
	return items, nil
}

func describeCheckout(co dirCheckout) serve.DirBranch {
	entry := serve.DirBranch{ID: branchID(co.path), Path: co.path, RepoKey: co.common}
	repo, err := gitcompare.Open(co.path, "")
	if err != nil {
		entry.Error = err.Error()
		return entry
	}
	branch, err := repo.Branch()
	if err != nil {
		entry.Error = err.Error()
		return entry
	}
	entry.Branch = branch
	entry.Detached = strings.HasPrefix(branch, "detached:")
	head, err := repo.Resolve("HEAD")
	if err != nil {
		entry.Branch = "（空仓库）"
		entry.Error = "还没有提交"
		return entry
	}
	if entry.Detached {
		entry.Branch = "detached@" + shortSHA(head)
	}
	if out, err := gitOutput(co.path, "log", "-1", "--format=%h%x1f%ct%x1f%s"); err == nil {
		parts := strings.SplitN(strings.TrimSpace(out), "\x1f", 3)
		if len(parts) == 3 {
			entry.Commit, entry.Subject = parts[0], parts[2]
			if seconds, err := parseInt64(parts[1]); err == nil {
				entry.CommittedAt = time.Unix(seconds, 0)
			}
		}
	}
	if files, err := repo.StatusFiles(); err == nil {
		entry.Dirty = len(files)
	}
	if base, err := detectBase(repo, head); err == nil {
		entry.Base = base.Ref
		entry.Ahead, entry.Behind = base.Ahead, base.Behind
		if changed, err := repo.ChangedFiles(base.SHA, head); err == nil {
			entry.Changed = len(changed)
		}
	}
	return entry
}

func assignRepoNames(items []serve.DirBranch, root string) []serve.DirBranch {
	// 同一个 common dir 的所有 worktree 属于同一个仓库；重名时用
	// 相对根目录的仓库路径区分，而不是给每个 worktree 另起名字。
	keyName := map[string]string{}
	nameKeys := map[string]map[string]bool{}
	for _, item := range items {
		key := item.RepoKey
		if key == "" {
			key = item.Path
		}
		if key == "" {
			continue
		}
		if _, ok := keyName[key]; ok {
			continue
		}
		name := ""
		if item.RepoKey != "" {
			name = repoNameFromCommon(item.RepoKey)
		}
		if name == "" {
			name = filepath.Base(item.Path)
		}
		keyName[key] = name
		if nameKeys[name] == nil {
			nameKeys[name] = map[string]bool{}
		}
		nameKeys[name][key] = true
	}
	for key, name := range keyName {
		if len(nameKeys[name]) < 2 {
			continue
		}
		repoRoot := repoRootFromCommon(key)
		if rel, err := filepath.Rel(root, repoRoot); err == nil && rel != "." && !strings.HasPrefix(rel, "..") {
			keyName[key] = filepath.ToSlash(rel)
		}
	}
	for i := range items {
		key := items[i].RepoKey
		if key == "" {
			key = items[i].Path
		}
		items[i].Repo = keyName[key]
		if items[i].Repo == "" {
			items[i].Repo = "（未知仓库）"
		}
	}
	return items
}

func repoRootFromCommon(common string) string {
	base := filepath.Base(strings.TrimRight(common, string(os.PathSeparator)))
	if base == ".git" || base == ".bare" {
		return filepath.Dir(strings.TrimRight(common, string(os.PathSeparator)))
	}
	if strings.HasSuffix(base, ".git") {
		return strings.TrimSuffix(common, ".git")
	}
	return common
}

func repoNameFromCommon(common string) string {
	base := filepath.Base(strings.TrimRight(common, string(os.PathSeparator)))
	if base == ".git" || base == ".bare" {
		return filepath.Base(filepath.Dir(strings.TrimRight(common, string(os.PathSeparator))))
	}
	return strings.TrimSuffix(base, ".git")
}

func (s *dirIndexSource) discover(ctx context.Context) ([]dirCheckout, error) {
	seen := map[string]bool{}
	out := []dirCheckout{}
	add := func(dir string) {
		dir = filepath.Clean(dir)
		if seen[dir] || !underRoot(s.root, dir) {
			return
		}
		info, err := os.Stat(filepath.Join(dir, ".git"))
		if err != nil || (!info.IsDir() && !info.Mode().IsRegular()) {
			return
		}
		top, err := gitOutput(dir, "rev-parse", "--show-toplevel")
		if err != nil || filepath.Clean(strings.TrimSpace(top)) != dir {
			return
		}
		common := filepath.Join(dir, ".git")
		if value, err := gitOutput(dir, "rev-parse", "--path-format=absolute", "--git-common-dir"); err == nil {
			common = strings.TrimSpace(value)
		} else if value, err := gitOutput(dir, "rev-parse", "--git-common-dir"); err == nil {
			common = strings.TrimSpace(value)
			if !filepath.IsAbs(common) {
				common = filepath.Join(dir, common)
			}
		}
		seen[dir] = true
		out = append(out, dirCheckout{path: dir, common: filepath.Clean(common)})
	}
	walkErr := filepath.WalkDir(s.root, func(p string, entry fs.DirEntry, err error) error {
		if err != nil {
			if p == s.root {
				return err
			}
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if !entry.IsDir() {
			return nil
		}
		if p != s.root {
			rel, relErr := filepath.Rel(s.root, p)
			if relErr != nil {
				return fs.SkipDir
			}
			depth := strings.Count(filepath.ToSlash(rel), "/") + 1
			if depth > s.depth || strings.HasPrefix(entry.Name(), ".") || skippedDirNames[entry.Name()] {
				return fs.SkipDir
			}
		}
		if _, statErr := os.Stat(filepath.Join(p, ".git")); statErr != nil {
			return nil
		}
		add(p)
		// 主仓库的其它 worktree 可能在这个目录之外；只在根目录内收录。
		for _, worktree := range gitWorktrees(p) {
			add(worktree)
		}
		return fs.SkipDir
	})
	if walkErr != nil {
		return nil, walkErr
	}
	return out, nil
}

func gitWorktrees(dir string) []string {
	out, err := gitOutput(dir, "worktree", "list", "--porcelain")
	if err != nil {
		return nil
	}
	paths := []string{}
	for _, line := range strings.Split(out, "\n") {
		if strings.HasPrefix(line, "worktree ") {
			paths = append(paths, strings.TrimSpace(strings.TrimPrefix(line, "worktree ")))
		}
	}
	return paths
}

func gitOutput(dir string, args ...string) (string, error) {
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	raw, err := cmd.Output()
	if err != nil {
		message := strings.TrimSpace(stderr.String())
		if message == "" {
			message = err.Error()
		}
		return "", errors.New(message)
	}
	return string(raw), nil
}

func underRoot(root, p string) bool {
	rel, err := filepath.Rel(root, p)
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(os.PathSeparator)))
}

func branchID(path string) string {
	sum := sha256.Sum256([]byte(filepath.Clean(path)))
	return hex.EncodeToString(sum[:])[:12]
}

func parseInt64(text string) (int64, error) {
	var n int64
	_, err := fmt.Sscanf(strings.TrimSpace(text), "%d", &n)
	return n, err
}
