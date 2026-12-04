package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wlingze/intentflow/internal/contract"
	"github.com/wlingze/intentflow/internal/serve"
)

const (
	dirScanInterval  = 10 * time.Second
	dirWatchDebounce = 300 * time.Millisecond
	dirDiscoveryTTL  = 60 * time.Second
	dirBaseTTL       = 30 * time.Second
	dirFullTTL       = 60 * time.Second
	dirGitTimeout    = 2 * time.Second
	dirPRTimeout     = 8 * time.Second
	dirScanWorkers   = 8
	dirScanDepth     = 4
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
	gitDir string
	err    string
}

type dirBranchCache struct {
	fingerprint string
	head        string
	branch      string
	statusKey   string
	row         serve.DirBranch
	updated     time.Time
	baseAt      time.Time
	baseRef     string
	baseSHA     string
	baseAhead   int
	baseBehind  int
	baseChanged int
}

type dirApp struct {
	app *app
}

type prInfo struct {
	number  int
	state   string
	ci      string
	url     string
	merged  bool
	updated string
}

type dirPRCache struct {
	at        time.Time
	branchKey string
	byBranch  map[string]prInfo
}

// dirIndexSource 扫描一个目录，缓存结果，并按需打开分支工作台。
type dirIndexSource struct {
	root  string
	depth int

	now        func() time.Time
	git        func(context.Context, string, ...string) (string, error)
	agentProbe func([]string) map[string]agentHit
	prLookup   func(context.Context, string, []string) map[string]prInfo

	mu         sync.Mutex
	branches   []serve.DirBranch
	scannedAt  time.Time
	scanning   bool
	scanErr    string
	checkouts  []dirCheckout
	discovered time.Time
	subs       map[chan serve.DirDelta]struct{}
	agentCPU   map[string]uint64

	cacheMu sync.Mutex
	cache   map[string]*dirBranchCache
	prMu    sync.Mutex
	prCache map[string]dirPRCache

	scanMu sync.Mutex

	// 文件监听只负责元数据（refs/HEAD/index/worktree 管理目录）；
	// 工作区脏文件仍按 pollInterval 轮询，避免递归 inotify 数量超限。
	pollInterval  time.Duration
	watchEnabled  bool
	watchDebounce time.Duration

	apps  map[string]*dirApp
	locks map[string]*sync.Mutex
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
	s := &dirIndexSource{
		root: abs, depth: dirScanDepth,
		now: time.Now, cache: map[string]*dirBranchCache{},
		prCache: map[string]dirPRCache{}, subs: map[chan serve.DirDelta]struct{}{},
		apps: map[string]*dirApp{}, locks: map[string]*sync.Mutex{},
		scanning:     true,
		pollInterval: dirScanInterval, watchEnabled: true, watchDebounce: dirWatchDebounce,
	}
	s.git = s.gitOutput
	s.agentProbe = probeAgents
	s.prLookup = lookupGitHubPRs
	// 单元测试不访问 GitHub；需要验证 PR 解析时由测试替换 prLookup。
	if os.Getenv("INTENTFLOW_NO_GH") != "" || strings.HasSuffix(os.Args[0], ".test") {
		s.prLookup = nil
	}
	return s, nil
}

func (s *dirIndexSource) Root() string { return s.root }

func (s *dirIndexSource) checkoutsSnapshot() []dirCheckout {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]dirCheckout(nil), s.checkouts...)
}

func (s *dirIndexSource) branchesSnapshot() []serve.DirBranch {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]serve.DirBranch(nil), s.branches...)
}

func (s *dirIndexSource) hasRow(path string) bool {
	id := branchID(path)
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, row := range s.branches {
		if row.ID == id {
			return true
		}
	}
	return false
}

// Warm 同步扫描一次。服务启动时调用，保证第一个页面请求能直接命中缓存。
func (s *dirIndexSource) Warm(ctx context.Context) {
	s.scan(ctx, true)
}

// Start 启动文件监听，并按 pollInterval 轮询兜底。
// 监听不可用时只轮询；forceDiscovery=false 时复用仓库发现结果。
func (s *dirIndexSource) Start(ctx context.Context) {
	if s.watchEnabled {
		watcher, err := newDirIndexWatcher(s)
		if err != nil {
			log.Printf("dirindex：文件监听不可用，回退到轮询：%v", err)
		} else {
			go watcher.Run(ctx)
		}
	}
	interval := s.pollInterval
	if interval <= 0 {
		interval = dirScanInterval
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.scan(ctx, false)
		}
	}
}

// List 返回目录下的分支。refresh=true 时同步重扫；普通请求只读缓存。
func (s *dirIndexSource) List(ctx context.Context, refresh bool) ([]serve.DirBranch, error) {
	if refresh {
		s.scan(ctx, true)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]serve.DirBranch(nil), s.branches...), nil
}

func (s *dirIndexSource) State() serve.DirState {
	s.mu.Lock()
	defer s.mu.Unlock()
	return serve.DirState{Scanning: s.scanning, ScannedAt: s.scannedAt, Error: s.scanErr}
}

func (s *dirIndexSource) Subscribe(ctx context.Context) (<-chan serve.DirDelta, func()) {
	ch := make(chan serve.DirDelta, 32)
	s.mu.Lock()
	s.subs[ch] = struct{}{}
	s.mu.Unlock()
	once := sync.Once{}
	cancel := func() {
		once.Do(func() {
			s.mu.Lock()
			delete(s.subs, ch)
			s.mu.Unlock()
		})
	}
	go func() {
		<-ctx.Done()
		cancel()
	}()
	return ch, cancel
}

func (s *dirIndexSource) broadcast(delta serve.DirDelta) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for ch := range s.subs {
		select {
		case ch <- delta:
		default:
			// 页面读得太慢时丢掉这一帧，下一次扫描会再发完整差异。
		}
	}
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

// scan 全量刷新：用于启动预热、手动刷新和轮询兜底。
func (s *dirIndexSource) scan(ctx context.Context, forceDiscovery bool) {
	s.scanMu.Lock()
	defer s.scanMu.Unlock()
	s.refreshLocked(ctx, nil, forceDiscovery, true, false)
}

// refreshPaths 只重算监听事件涉及的 checkout。rediscover 为 true 时先
// 重新发现仓库和 worktree；已有的行直接复用列表，不再跑 git。
func (s *dirIndexSource) refreshPaths(ctx context.Context, paths map[string]struct{}, rediscover bool) {
	s.scanMu.Lock()
	defer s.scanMu.Unlock()
	if rediscover {
		s.refreshLocked(ctx, paths, true, false, true)
		return
	}
	s.refreshKnownLocked(ctx, paths)
}

// refreshKnown 只基于当前 checkout 列表重算，不做仓库发现。
func (s *dirIndexSource) refreshKnown(ctx context.Context, paths map[string]struct{}) {
	s.scanMu.Lock()
	defer s.scanMu.Unlock()
	s.refreshKnownLocked(ctx, paths)
}

func (s *dirIndexSource) refreshKnownLocked(ctx context.Context, paths map[string]struct{}) {
	s.commitRefresh(ctx, s.checkoutsSnapshot(), paths, false, true)
}

// applyWatchChanges 在 scanMu 下补/删 checkout 并只重算相关行，避免和轮询
// 扫描交错导致刚加的行又被旧结果覆盖。
func (s *dirIndexSource) applyWatchChanges(ctx context.Context, add, remove []string, only map[string]struct{}) []string {
	s.scanMu.Lock()
	defer s.scanMu.Unlock()
	added := s.addCheckoutsLocked(ctx, add)
	s.removeCheckoutsLocked(remove)
	for _, path := range added {
		only[path] = struct{}{}
	}
	if len(added) > 0 || len(remove) > 0 || len(only) > 0 {
		s.refreshKnownLocked(ctx, only)
	}
	return added
}

// addCheckoutsLocked 把监听事件里的新目录补进 checkout 列表；不重扫整个根目录。
// 调用方必须持有 scanMu。
func (s *dirIndexSource) addCheckoutsLocked(ctx context.Context, paths []string) []string {
	added := make([]string, 0, len(paths))
	for _, raw := range paths {
		path := filepath.Clean(raw)
		if s.hasCheckout(path) {
			continue
		}
		co, ok := s.inspectCheckout(ctx, path)
		if !ok {
			continue
		}
		s.mu.Lock()
		duplicate := false
		for _, existing := range s.checkouts {
			if existing.path == co.path {
				duplicate = true
				break
			}
		}
		if !duplicate {
			s.checkouts = append(s.checkouts, co)
		}
		s.mu.Unlock()
		if !duplicate {
			added = append(added, co.path)
		}
	}
	return added
}

// removeCheckoutsLocked 从列表里删掉监听事件里消失的目录。
// 调用方必须持有 scanMu。
func (s *dirIndexSource) removeCheckoutsLocked(paths []string) {
	if len(paths) == 0 {
		return
	}
	remove := make(map[string]bool, len(paths))
	for _, path := range paths {
		remove[filepath.Clean(path)] = true
	}
	s.mu.Lock()
	next := s.checkouts[:0]
	for _, co := range s.checkouts {
		if !remove[co.path] {
			next = append(next, co)
		}
	}
	s.checkouts = next
	s.mu.Unlock()
}

func (s *dirIndexSource) hasCheckout(path string) bool {
	path = filepath.Clean(path)
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, co := range s.checkouts {
		if co.path == path {
			return true
		}
	}
	return false
}

// inspectCheckout 只检查一个目录能否作为 checkout 展示。
func (s *dirIndexSource) inspectCheckout(ctx context.Context, dir string) (dirCheckout, bool) {
	dir = filepath.Clean(dir)
	if !underRoot(s.root, dir) {
		return dirCheckout{}, false
	}
	info, err := os.Stat(filepath.Join(dir, ".git"))
	if err != nil {
		return dirCheckout{}, false
	}
	if !info.IsDir() && !info.Mode().IsRegular() {
		return dirCheckout{}, false
	}
	top, err := s.git(ctx, dir, "rev-parse", "--show-toplevel")
	if err != nil || filepath.Clean(strings.TrimSpace(top)) != dir {
		return dirCheckout{}, false
	}
	common := filepath.Join(dir, ".git")
	if value, err := s.git(ctx, dir, "rev-parse", "--path-format=absolute", "--git-common-dir"); err == nil {
		common = strings.TrimSpace(value)
	} else if value, err := s.git(ctx, dir, "rev-parse", "--git-common-dir"); err == nil {
		common = strings.TrimSpace(value)
		if !filepath.IsAbs(common) {
			common = filepath.Join(dir, common)
		}
	}
	return dirCheckout{path: dir, common: filepath.Clean(common), gitDir: resolveGitDir(dir)}, true
}

func (s *dirIndexSource) refreshLocked(ctx context.Context, only map[string]struct{}, forceDiscovery, updatePRs, reuseExisting bool) {
	checkouts, err := s.discoverCached(ctx, forceDiscovery)
	if err != nil {
		s.mu.Lock()
		s.scanErr = err.Error()
		state := serve.DirState{ScannedAt: s.scannedAt, Error: s.scanErr}
		s.mu.Unlock()
		s.broadcast(serve.DirDelta{DirState: state})
		return
	}
	s.commitRefresh(ctx, checkouts, only, updatePRs, reuseExisting)
}

func (s *dirIndexSource) commitRefresh(ctx context.Context, checkouts []dirCheckout, only map[string]struct{}, updatePRs, reuseExisting bool) {
	s.mu.Lock()
	s.scanning = true
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		s.scanning = false
		s.mu.Unlock()
	}()

	items, ok := s.describeCheckouts(ctx, checkouts, only, reuseExisting)
	if !ok {
		return
	}
	items = assignRepoNames(items, s.root)
	sort.SliceStable(items, func(i, j int) bool {
		if items[i].Repo != items[j].Repo {
			return items[i].Repo < items[j].Repo
		}
		return items[i].Branch < items[j].Branch
	})
	if updatePRs {
		s.applyPRs(ctx, items)
	}

	s.mu.Lock()
	previous := s.branches
	s.branches = items
	s.scannedAt = s.now()
	s.scanErr = ""
	state := serve.DirState{ScannedAt: s.scannedAt}
	s.mu.Unlock()

	delta := diffBranches(previous, items)
	delta.DirState = state
	// 没有行变化也要推一次状态，页面才能结束「扫描中」。
	s.broadcast(delta)
}

// describeCheckouts 并发读取 checkout 状态。only 非 nil 时只重算这些路径；
// reuseExisting 为 true 时，已有行直接复用，只描述新增的 checkout。
func (s *dirIndexSource) describeCheckouts(ctx context.Context, checkouts []dirCheckout, only map[string]struct{}, reuseExisting bool) ([]serve.DirBranch, bool) {
	s.mu.Lock()
	previous := append([]serve.DirBranch(nil), s.branches...)
	previousCPU := s.agentCPU
	s.mu.Unlock()

	prevByID := make(map[string]serve.DirBranch, len(previous))
	for _, row := range previous {
		prevByID[row.ID] = row
	}

	probePaths := make([]string, 0, len(checkouts))
	if only == nil {
		for _, co := range checkouts {
			probePaths = append(probePaths, co.path)
		}
	} else {
		for path := range only {
			probePaths = append(probePaths, path)
		}
	}
	hits := s.agentProbe(probePaths)

	agents := make(map[string]string, len(probePaths))
	agentStates := make(map[string]string, len(probePaths))
	nextCPU := make(map[string]uint64, len(previousCPU)+len(hits))
	for path, cpu := range previousCPU {
		nextCPU[path] = cpu
	}
	for _, path := range probePaths {
		hit, ok := hits[path]
		if !ok {
			delete(nextCPU, path)
			continue
		}
		state := "idle"
		if previousCPU == nil {
			// 首次采样没有基线，先按空闲显示；下一轮用 CPU 增量判断。
		} else if previous, exists := previousCPU[path]; !exists || hit.cpu > previous+3 {
			state = "working"
		}
		agents[path] = hit.name
		agentStates[path] = state
		nextCPU[path] = hit.cpu
	}
	s.mu.Lock()
	s.agentCPU = nextCPU
	s.mu.Unlock()

	items := make([]serve.DirBranch, len(checkouts))
	sem := make(chan struct{}, dirScanWorkers)
	var wg sync.WaitGroup
	for i, co := range checkouts {
		if co.err == "" && checkoutBusy(co) {
			// git worktree add 还在写 index；此时 status 会把正在检出的文件
			// 当成未跟踪，先复用旧行，等 index.lock 删除事件再刷新。
			if prev, ok := prevByID[branchID(co.path)]; ok {
				items[i] = prev
			}
			continue
		}
		reuse := false
		if only != nil {
			_, want := only[co.path]
			reuse = !want
		} else if reuseExisting {
			reuse = true
		}
		if reuse {
			if prev, ok := prevByID[branchID(co.path)]; ok {
				items[i] = prev
				continue
			}
		}
		wg.Add(1)
		go func(i int, co dirCheckout) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			if ctx.Err() != nil {
				return
			}
			items[i] = s.describeCheckout(ctx, co, agents[co.path], agentStates[co.path])
		}(i, co)
	}
	wg.Wait()
	if err := ctx.Err(); err != nil {
		return nil, false
	}
	// 正在 checkout 且没有旧行的分支先不展示，等 index.lock 消失后再补。
	compacted := items[:0]
	for _, item := range items {
		if item.ID == "" && item.Path == "" {
			continue
		}
		compacted = append(compacted, item)
	}
	return compacted, true
}

func (s *dirIndexSource) describeCheckout(ctx context.Context, co dirCheckout, agent, agentState string) serve.DirBranch {
	row := serve.DirBranch{ID: branchID(co.path), Path: co.path, RepoKey: co.common, Agent: agent}
	if agent != "" {
		row.AgentState = agentState
	}
	if co.err != "" {
		row.Error = co.err
		return row
	}
	now := s.now()
	fingerprint := checkoutFingerprint(co)

	s.cacheMu.Lock()
	prev := s.cache[row.ID]
	s.cacheMu.Unlock()

	// 快路径：HEAD/index/logs 的 mtime 没变时，只跑一次 status 探测工作区，
	// 复用上次的提交、基线、改动文件数。定时扫描不再对每个分支跑全套 git。
	if prev != nil && prev.fingerprint != "" && prev.fingerprint == fingerprint && now.Sub(prev.baseAt) < dirBaseTTL {
		statusRaw, err := s.git(ctx, co.path, "status", "--porcelain=v1", "-z", "-uall")
		if err != nil {
			row.Error = gitError("读取工作区状态", err)
			return row
		}
		dirtyPaths := parseStatusPaths(statusRaw)
		row = prev.row
		row.Agent, row.AgentState = agent, agentState
		row.Dirty = len(dirtyPaths)
		row.LastActivity = lastActivity(co.path, prev.row.CommittedAt, dirtyPaths)
		row.CanRebase = row.Behind > 0 && row.Dirty == 0 && !row.Detached && row.Base != ""
		prev.row = row
		prev.statusKey = hashText(statusRaw)
		prev.updated = now
		prev.fingerprint = fingerprint
		s.cacheMu.Lock()
		s.cache[row.ID] = prev
		s.cacheMu.Unlock()
		return row
	}

	meta, err := s.git(ctx, co.path, "log", "-1", "--format=%H%x1f%h%x1f%ct%x1f%s")
	if err != nil {
		row.Error = gitError("读取最后提交", err)
		return row
	}
	parts := strings.SplitN(strings.TrimSpace(meta), "\x1f", 4)
	if len(parts) < 4 {
		row.Error = "无法解析最后提交"
		return row
	}
	head, short, subject := parts[0], parts[1], parts[3]
	row.Commit, row.Subject = short, subject
	if seconds, err := parseInt64(parts[2]); err == nil {
		row.CommittedAt = time.Unix(seconds, 0)
	}
	row.LastActivity = row.CommittedAt

	branch, detached, ok := branchFromGitDir(co.gitDir)
	if !ok {
		branch, _ = s.git(ctx, co.path, "symbolic-ref", "--quiet", "--short", "HEAD")
		branch = strings.TrimSpace(branch)
		detached = branch == ""
	}
	if detached || branch == "" {
		branch = "detached@" + short
		row.Detached = true
	}
	row.Branch = branch

	statusRaw, err := s.git(ctx, co.path, "status", "--porcelain=v1", "-z", "-uall")
	if err != nil {
		row.Error = gitError("读取工作区状态", err)
		return row
	}
	dirtyPaths := parseStatusPaths(statusRaw)
	row.Dirty = len(dirtyPaths)
	row.LastActivity = lastActivity(co.path, row.CommittedAt, dirtyPaths)
	statusKey := hashText(statusRaw)

	if prev != nil && prev.head == head && prev.branch == branch && prev.statusKey == statusKey && now.Sub(prev.updated) < dirFullTTL && now.Sub(prev.baseAt) < dirBaseTTL {
		row = prev.row
		row.Agent, row.AgentState = agent, agentState
		row.Dirty, row.LastActivity = len(dirtyPaths), lastActivity(co.path, prev.row.CommittedAt, dirtyPaths)
		prev.row = row
		prev.fingerprint = fingerprint
		prev.updated = now
		s.cacheMu.Lock()
		s.cache[row.ID] = prev
		s.cacheMu.Unlock()
		return row
	}

	baseRef, baseSHA, ahead, behind, baseAt, canReuseBase := "", "", 0, 0, time.Time{}, false
	if prev != nil && prev.head == head && prev.baseRef != "" && now.Sub(prev.baseAt) < dirBaseTTL {
		baseRef, baseSHA, ahead, behind = prev.baseRef, prev.baseSHA, prev.baseAhead, prev.baseBehind
		baseAt, canReuseBase = prev.baseAt, true
	}
	if !canReuseBase {
		baseRef, baseSHA, ahead, behind = s.detectBase(ctx, co.path, head)
		baseAt = now
	}
	row.Base, row.Ahead, row.Behind = baseRef, ahead, behind
	row.CanRebase = behind > 0 && row.Dirty == 0 && !row.Detached && baseSHA != ""
	changed := 0
	if baseSHA != "" {
		changed, err = s.changedFiles(ctx, co.path, baseSHA, head)
		if err != nil {
			row.Error = gitError("读取改动文件", err)
		}
	}
	if canReuseBase && prev != nil && prev.head == head && prev.statusKey != statusKey {
		changed = prev.baseChanged
	}
	row.Changed = changed
	// 分支尖端已经在基线里就是已合并；汇总页与日报默认剔除。
	// ahead>0 时不可能已合并，先短路掉大部分 git 调用。
	row.Merged = row.Merged || s.mergedIntoBase(ctx, co.path, head, baseRef, ahead, behind, row.Detached)

	cache := &dirBranchCache{
		fingerprint: fingerprint,
		head:        head, branch: branch, statusKey: statusKey, row: row, updated: now,
		baseAt: baseAt, baseRef: baseRef, baseSHA: baseSHA,
		baseAhead: ahead, baseBehind: behind, baseChanged: changed,
	}
	s.cacheMu.Lock()
	s.cache[row.ID] = cache
	s.cacheMu.Unlock()
	return row
}

// mergedIntoBase asks git whether the branch tip is an ancestor of the base
// commit. A squash merge is not an ancestor; the PR lookup marks those.
func (s *dirIndexSource) mergedIntoBase(ctx context.Context, dir, head, baseRef string, ahead, behind int, detached bool) bool {
	// ahead>0 不可能已合并；behind==0 表示基线没有前进，此时 head 就是
	// 基线尖端（main 自身或刚建的空分支），不能算「已合并」。
	if detached || ahead > 0 || behind == 0 || baseRef == "" {
		return false
	}
	runCtx, cancel := context.WithTimeout(ctx, dirGitTimeout)
	defer cancel()
	tipRaw, err := s.git(runCtx, dir, "rev-parse", "--verify", baseRef+"^{commit}")
	if err != nil {
		return false
	}
	tip := strings.TrimSpace(tipRaw)
	if tip == "" || tip == head {
		return false
	}
	_, err = s.git(runCtx, dir, "merge-base", "--is-ancestor", head, tip)
	return err == nil
}

// checkoutBusy 表示 Git 正在写 index（checkout / rebase 进行中）；
// 此时读数会拿到瞬时状态，watcher 需要等它结束。
func checkoutBusy(co dirCheckout) bool {
	if co.gitDir == "" {
		return false
	}
	_, err := os.Stat(filepath.Join(co.gitDir, "index.lock"))
	return err == nil
}

func checkoutFingerprint(co dirCheckout) string {
	paths := []string{
		filepath.Join(co.path, ".git"),
		filepath.Join(co.gitDir, "HEAD"),
		filepath.Join(co.gitDir, "index"),
		filepath.Join(co.gitDir, "logs", "HEAD"),
		co.path,
	}
	parts := make([]string, 0, len(paths))
	for _, p := range paths {
		if p == "" {
			continue
		}
		info, err := os.Stat(p)
		if err != nil {
			continue
		}
		parts = append(parts, fmt.Sprintf("%s:%d:%d", p, info.ModTime().UnixNano(), info.Size()))
	}
	return hashText(strings.Join(parts, "|"))
}

func (s *dirIndexSource) detectBase(ctx context.Context, dir, head string) (string, string, int, int) {
	candidates := []string{"main", "master", "origin/main", "origin/master", "origin/HEAD"}
	if up, err := s.git(ctx, dir, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"); err == nil {
		if value := strings.TrimSpace(up); value != "" {
			candidates = append(candidates, value)
		}
	}
	seenRef := map[string]bool{}
	seenTip := map[string]bool{}
	bestRef, bestSHA, bestAhead, bestBehind := "", "", 0, 0
	found := false
	for _, candidate := range candidates {
		if seenRef[candidate] {
			continue
		}
		seenRef[candidate] = true
		tip, err := s.git(ctx, dir, "rev-parse", "--verify", candidate+"^{commit}")
		if err != nil {
			continue
		}
		tip = strings.TrimSpace(tip)
		if seenTip[tip] {
			continue
		}
		seenTip[tip] = true
		mb, err := s.git(ctx, dir, "merge-base", head, tip)
		if err != nil {
			continue
		}
		mb = strings.TrimSpace(mb)
		ahead, err := s.revCount(ctx, dir, mb+".."+head)
		if err != nil {
			continue
		}
		behind, err := s.revCount(ctx, dir, mb+".."+tip)
		if err != nil {
			continue
		}
		if found && (ahead > bestAhead || (ahead == bestAhead && behind <= bestBehind)) {
			continue
		}
		bestRef, bestSHA, bestAhead, bestBehind = candidate, mb, ahead, behind
		found = true
		if ahead == 0 && behind == 0 {
			// 分支正好落在基线上，已经是理论最优，不再试其它候选。
			break
		}
	}
	return bestRef, bestSHA, bestAhead, bestBehind
}

func (s *dirIndexSource) revCount(ctx context.Context, dir, revisionRange string) (int, error) {
	out, err := s.git(ctx, dir, "rev-list", "--count", revisionRange)
	if err != nil {
		return 0, err
	}
	n, err := strconv.Atoi(strings.TrimSpace(out))
	if err != nil {
		return 0, err
	}
	return n, nil
}

func (s *dirIndexSource) changedFiles(ctx context.Context, dir, base, head string) (int, error) {
	out, err := s.git(ctx, dir, "diff", "--name-only", "--no-color", "-z", base, head)
	if err != nil {
		return 0, err
	}
	count := 0
	for _, field := range strings.Split(out, "\x00") {
		if field != "" {
			count++
		}
	}
	return count, nil
}

func (s *dirIndexSource) gitOutput(ctx context.Context, dir string, args ...string) (string, error) {
	runCtx, cancel := context.WithTimeout(ctx, dirGitTimeout)
	defer cancel()
	cmd := exec.CommandContext(runCtx, "git", append([]string{"-C", dir}, args...)...)
	// status 默认会刷新 index 并写锁；读操作显式关闭可选锁，超时被杀也不会
	// 留下 index.lock 把后续扫描卡死。
	cmd.Env = append(os.Environ(), "GIT_OPTIONAL_LOCKS=0")
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	raw, err := cmd.Output()
	if err != nil {
		if errors.Is(runCtx.Err(), context.DeadlineExceeded) {
			return "", fmt.Errorf("git 超时（单分支上限 %s）", dirGitTimeout)
		}
		message := strings.TrimSpace(stderr.String())
		if message == "" {
			message = err.Error()
		}
		if strings.Contains(strings.ToLower(message), "permission denied") {
			return "", errors.New("permission denied")
		}
		return "", errors.New(message)
	}
	return string(raw), nil
}

func (s *dirIndexSource) discoverCached(ctx context.Context, force bool) ([]dirCheckout, error) {
	s.mu.Lock()
	cached := append([]dirCheckout(nil), s.checkouts...)
	at := s.discovered
	s.mu.Unlock()
	if !force && len(cached) > 0 && s.now().Sub(at) < dirDiscoveryTTL {
		return cached, nil
	}
	checkouts, err := s.discover(ctx)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	s.checkouts = checkouts
	s.discovered = s.now()
	s.mu.Unlock()
	return append([]dirCheckout(nil), checkouts...), nil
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
		if err != nil {
			if os.IsPermission(err) {
				seen[dir] = true
				out = append(out, dirCheckout{path: dir, common: filepath.Join(dir, ".git"), err: "permission denied: " + filepath.Join(dir, ".git")})
			}
			return
		}
		if !info.IsDir() && !info.Mode().IsRegular() {
			return
		}
		top, err := s.git(ctx, dir, "rev-parse", "--show-toplevel")
		if err != nil || filepath.Clean(strings.TrimSpace(top)) != dir {
			if dir == s.root && err != nil && strings.Contains(err.Error(), "must be run in a work tree") {
				// 根目录只是一个裸仓库的容器（yaklang-workspace/.bare）。
				seen[dir] = true
				return
			}
			seen[dir] = true
			message := "不是 Git 仓库工作区"
			if err != nil {
				message = gitError("打开仓库", err)
			}
			out = append(out, dirCheckout{path: dir, common: filepath.Join(dir, ".git"), err: message})
			return
		}
		common := filepath.Join(dir, ".git")
		if value, err := s.git(ctx, dir, "rev-parse", "--path-format=absolute", "--git-common-dir"); err == nil {
			common = strings.TrimSpace(value)
		} else if value, err := s.git(ctx, dir, "rev-parse", "--git-common-dir"); err == nil {
			common = strings.TrimSpace(value)
			if !filepath.IsAbs(common) {
				common = filepath.Join(dir, common)
			}
		}
		seen[dir] = true
		out = append(out, dirCheckout{path: dir, common: filepath.Clean(common), gitDir: resolveGitDir(dir)})
	}
	walkErr := filepath.WalkDir(s.root, func(p string, entry fs.DirEntry, err error) error {
		if err != nil {
			if p == s.root {
				return err
			}
			if os.IsPermission(err) {
				seen[p] = true
				out = append(out, dirCheckout{path: p, common: p, err: "permission denied: " + p})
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
		for _, worktree := range s.gitWorktrees(ctx, p) {
			add(worktree)
		}
		return fs.SkipDir
	})
	if walkErr != nil {
		return nil, walkErr
	}
	return out, nil
}

func resolveGitDir(dir string) string {
	dotGit := filepath.Join(dir, ".git")
	info, err := os.Stat(dotGit)
	if err != nil {
		return ""
	}
	if info.IsDir() {
		return dotGit
	}
	raw, err := os.ReadFile(dotGit)
	if err != nil {
		return ""
	}
	line := strings.TrimSpace(string(raw))
	if !strings.HasPrefix(line, "gitdir:") {
		return ""
	}
	target := strings.TrimSpace(strings.TrimPrefix(line, "gitdir:"))
	if !filepath.IsAbs(target) {
		target = filepath.Join(dir, target)
	}
	return filepath.Clean(target)
}

func branchFromGitDir(gitDir string) (string, bool, bool) {
	if gitDir == "" {
		return "", false, false
	}
	raw, err := os.ReadFile(filepath.Join(gitDir, "HEAD"))
	if err != nil {
		return "", false, false
	}
	value := strings.TrimSpace(string(raw))
	if strings.HasPrefix(value, "ref: refs/heads/") {
		return strings.TrimPrefix(value, "ref: refs/heads/"), false, true
	}
	if len(value) >= 40 {
		return "", true, true
	}
	return "", false, false
}

func (s *dirIndexSource) gitWorktrees(ctx context.Context, dir string) []string {
	out, err := s.git(ctx, dir, "worktree", "list", "--porcelain")
	if err != nil {
		return nil
	}
	paths := []string{}
	current := ""
	bare := false
	flush := func() {
		if current != "" && !bare {
			paths = append(paths, current)
		}
		current, bare = "", false
	}
	for _, line := range strings.Split(out, "\n") {
		switch {
		case strings.HasPrefix(line, "worktree "):
			flush()
			current = strings.TrimSpace(strings.TrimPrefix(line, "worktree "))
		case line == "bare":
			bare = true
		}
	}
	flush()
	return paths
}

func (s *dirIndexSource) applyPRs(ctx context.Context, items []serve.DirBranch) {
	type repoQuery struct {
		sample   string
		branches []string
	}
	byRepo := map[string]*repoQuery{}
	for _, item := range items {
		if item.Detached || item.Branch == "" || item.RepoKey == "" {
			continue
		}
		query := byRepo[item.RepoKey]
		if query == nil {
			query = &repoQuery{sample: item.Path}
			byRepo[item.RepoKey] = query
		}
		query.branches = append(query.branches, item.Branch)
	}
	if len(byRepo) == 0 {
		return
	}
	infos := map[string]map[string]prInfo{}
	remotes := map[string]string{}
	for common, query := range byRepo {
		infos[common] = s.prForRepo(ctx, common, query.sample, query.branches)
		remotes[common] = githubRemote(common)
	}
	for i := range items {
		remote := remotes[items[i].RepoKey]
		items[i].Remote = remote
		info, ok := infos[items[i].RepoKey][items[i].Branch]
		if ok {
			items[i].PRNumber, items[i].PRState, items[i].CI = info.number, info.state, info.ci
			items[i].Merged = items[i].Merged || info.merged
			items[i].GitHubURL = info.url
		}
		if items[i].GitHubURL == "" && remote != "" && !items[i].Detached && items[i].Branch != "" {
			items[i].GitHubURL = githubBranchURL(remote, items[i].Branch)
		}
	}
}

func (s *dirIndexSource) prForRepo(ctx context.Context, common, sample string, branches []string) map[string]prInfo {
	if s.prLookup == nil || !hasGitHubRemote(common) {
		return nil
	}
	sort.Strings(branches)
	key := strings.Join(branches, "\x00")
	s.prMu.Lock()
	cached, ok := s.prCache[common]
	s.prMu.Unlock()
	if ok && cached.branchKey == key && s.now().Sub(cached.at) < dirFullTTL {
		return cached.byBranch
	}
	result := s.prLookup(ctx, sample, branches)
	if result == nil {
		result = map[string]prInfo{}
	}
	s.prMu.Lock()
	s.prCache[common] = dirPRCache{at: s.now(), branchKey: key, byBranch: result}
	s.prMu.Unlock()
	return result
}

func hasGitHubRemote(common string) bool {
	raw, err := os.ReadFile(filepath.Join(common, "config"))
	if err != nil {
		return false
	}
	return strings.Contains(strings.ToLower(string(raw)), "github.com")
}

func lookupGitHubPRs(ctx context.Context, repoDir string, branches []string) map[string]prInfo {
	if _, err := exec.LookPath("gh"); err != nil {
		return nil
	}
	runCtx, cancel := context.WithTimeout(ctx, dirPRTimeout)
	defer cancel()
	// --state all 一次拿到 open / merged / closed，合并过的分支才能从
	// 「待 review」里剔除，而不是一直挂着。
	cmd := exec.CommandContext(runCtx, "gh", "pr", "list", "--state", "all", "--limit", "200", "--json", "number,headRefName,state,url,statusCheckRollup,updatedAt,mergedAt")
	cmd.Dir = repoDir
	raw, err := cmd.Output()
	if err != nil {
		return nil
	}
	var list []struct {
		Number            int    `json:"number"`
		HeadRefName       string `json:"headRefName"`
		State             string `json:"state"`
		URL               string `json:"url"`
		UpdatedAt         string `json:"updatedAt"`
		MergedAt          string `json:"mergedAt"`
		StatusCheckRollup []struct {
			Conclusion string `json:"conclusion"`
			State      string `json:"state"`
			Status     string `json:"status"`
		} `json:"statusCheckRollup"`
	}
	if err := json.Unmarshal(raw, &list); err != nil {
		return nil
	}
	wanted := map[string]bool{}
	for _, branch := range branches {
		wanted[branch] = true
	}
	out := map[string]prInfo{}
	for _, pr := range list {
		if !wanted[pr.HeadRefName] || pr.Number == 0 {
			continue
		}
		state := strings.ToUpper(strings.TrimSpace(pr.State))
		merged := state == "MERGED" || pr.MergedAt != ""
		candidate := prInfo{
			number: pr.Number, state: state, ci: ciStatus(pr.StatusCheckRollup),
			url: pr.URL, merged: merged, updated: pr.UpdatedAt,
		}
		previous, ok := out[pr.HeadRefName]
		if !ok || preferPR(candidate, previous) {
			out[pr.HeadRefName] = candidate
		}
	}
	return out
}

// preferPR keeps the most actionable PR for one branch: open first, then the
// most recently merged/closed one.
func preferPR(candidate, previous prInfo) bool {
	rank := func(pr prInfo) int {
		switch pr.state {
		case "OPEN":
			return 2
		case "MERGED":
			return 1
		default:
			return 0
		}
	}
	if rank(candidate) != rank(previous) {
		return rank(candidate) > rank(previous)
	}
	return candidate.updated > previous.updated
}

func githubRemote(common string) string {
	raw, err := os.ReadFile(filepath.Join(common, "config"))
	if err != nil {
		return ""
	}
	text := string(raw)
	// origin 优先；fork 仓库可能还有 upstream / other remote。
	if match := githubOriginPattern.FindStringSubmatch(text); match != nil {
		if remote := parseGitHubRemote(match[1]); remote != "" {
			return remote
		}
	}
	for _, match := range githubURLPattern.FindAllStringSubmatch(text, -1) {
		if remote := parseGitHubRemote(match[1]); remote != "" {
			return remote
		}
	}
	return ""
}

var (
	githubOriginPattern = regexp.MustCompile(`(?ms)\[remote "origin"\][^\[]*?\burl\s*=\s*(\S+)`)
	githubURLPattern    = regexp.MustCompile(`(?m)^\s*url\s*=\s*(\S+)\s*$`)
)

func parseGitHubRemote(raw string) string {
	lower := strings.ToLower(raw)
	index := strings.Index(lower, "github.com")
	if index < 0 {
		return ""
	}
	rest := raw[index+len("github.com"):]
	rest = strings.TrimLeft(rest, ":/")
	rest = strings.TrimSuffix(rest, ".git")
	rest = strings.Trim(rest, "/")
	parts := strings.Split(rest, "/")
	if len(parts) < 2 || parts[0] == "" || parts[1] == "" {
		return ""
	}
	return parts[0] + "/" + parts[1]
}

func githubBranchURL(remote, branch string) string {
	segments := strings.Split(branch, "/")
	for i := range segments {
		segments[i] = url.PathEscape(segments[i])
	}
	return "https://github.com/" + remote + "/tree/" + strings.Join(segments, "/")
}

func ciStatus(checks []struct {
	Conclusion string `json:"conclusion"`
	State      string `json:"state"`
	Status     string `json:"status"`
}) string {
	failed, pending, passed := false, false, false
	for _, check := range checks {
		value := strings.ToUpper(strings.TrimSpace(check.Conclusion))
		if value == "" {
			value = strings.ToUpper(strings.TrimSpace(check.State))
		}
		if value == "" {
			value = strings.ToUpper(strings.TrimSpace(check.Status))
		}
		switch value {
		case "FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE":
			failed = true
		case "PENDING", "QUEUED", "IN_PROGRESS", "WAITING", "EXPECTED":
			pending = true
		case "SUCCESS", "NEUTRAL", "SKIPPED":
			passed = true
		}
	}
	switch {
	case failed:
		return "failure"
	case pending:
		return "pending"
	case passed:
		return "success"
	default:
		return ""
	}
}

func diffBranches(previous, current []serve.DirBranch) serve.DirDelta {
	oldByID := make(map[string]serve.DirBranch, len(previous))
	for _, item := range previous {
		oldByID[item.ID] = item
	}
	seen := make(map[string]bool, len(current))
	delta := serve.DirDelta{Updated: []serve.DirBranch{}}
	for _, item := range current {
		seen[item.ID] = true
		// DirBranch 现在带 Followers 切片，不能再直接用 ==。
		if old, ok := oldByID[item.ID]; !ok || !reflect.DeepEqual(old, item) {
			delta.Updated = append(delta.Updated, item)
		}
	}
	for _, item := range previous {
		if !seen[item.ID] {
			delta.Removed = append(delta.Removed, item.ID)
		}
	}
	return delta
}

func parseStatusPaths(raw string) []string {
	fields := strings.Split(raw, "\x00")
	paths := make([]string, 0, len(fields)/2)
	for i := 0; i < len(fields); i++ {
		field := fields[i]
		if len(field) < 4 {
			continue
		}
		code := field[:2]
		path := field[3:]
		if code[0] == 'R' || code[0] == 'C' {
			if i+1 < len(fields) {
				i++
				path = fields[i]
			}
		}
		if path != "" {
			paths = append(paths, path)
		}
	}
	return paths
}

func lastActivity(root string, committed time.Time, paths []string) time.Time {
	latest := committed
	for _, p := range paths {
		info, err := os.Lstat(filepath.Join(root, filepath.FromSlash(p)))
		if err == nil && info.ModTime().After(latest) {
			latest = info.ModTime()
		}
	}
	return latest
}

func gitError(prefix string, err error) string {
	message := err.Error()
	if strings.Contains(message, "超时") {
		return prefix + "：" + message
	}
	if strings.Contains(strings.ToLower(message), "permission denied") {
		return prefix + "：permission denied"
	}
	return prefix + "：" + message
}

func hashText(text string) string {
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:8])
}

type agentHit struct {
	name string
	cpu  uint64
}

// probeAgents 在 Linux 上扫 /proc，找出 cwd 位于某个 worktree 的 pi/agy。
func probeAgents(paths []string) map[string]agentHit {
	if runtime.GOOS != "linux" || len(paths) == 0 {
		return nil
	}
	clean := make([]string, 0, len(paths))
	for _, p := range paths {
		clean = append(clean, filepath.Clean(p))
	}
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return nil
	}
	found := map[string]map[string]bool{}
	cpu := map[string]uint64{}
	self := strconv.Itoa(os.Getpid())
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		pid := entry.Name()
		if pid == self {
			continue
		}
		if _, err := strconv.Atoi(pid); err != nil {
			continue
		}
		cwd, err := os.Readlink(filepath.Join("/proc", pid, "cwd"))
		if err != nil {
			continue
		}
		cwd = filepath.Clean(cwd)
		hit := ""
		for _, candidate := range clean {
			if cwd == candidate || strings.HasPrefix(cwd, candidate+string(os.PathSeparator)) {
				hit = candidate
				break
			}
		}
		if hit == "" {
			continue
		}
		raw, err := os.ReadFile(filepath.Join("/proc", pid, "cmdline"))
		if err != nil {
			continue
		}
		matched := false
		for _, arg := range strings.Split(string(raw), "\x00") {
			if arg == "" {
				continue
			}
			base := filepath.Base(arg)
			name := ""
			switch {
			case base == "pi" || strings.Contains(arg, "pi-coding-agent"):
				name = "pi"
			case base == "agy":
				name = "agy"
			}
			if name == "" {
				continue
			}
			if found[hit] == nil {
				found[hit] = map[string]bool{}
			}
			found[hit][name] = true
			matched = true
		}
		if matched {
			cpu[hit] += processCPU(pid)
		}
	}
	if len(found) == 0 {
		return nil
	}
	out := map[string]agentHit{}
	for path, names := range found {
		list := make([]string, 0, len(names))
		for name := range names {
			list = append(list, name)
		}
		sort.Strings(list)
		out[path] = agentHit{name: strings.Join(list, "+"), cpu: cpu[path]}
	}
	return out
}

func processCPU(pid string) uint64 {
	raw, err := os.ReadFile(filepath.Join("/proc", pid, "stat"))
	if err != nil {
		return 0
	}
	text := string(raw)
	closeParen := strings.LastIndex(text, ")")
	if closeParen < 0 {
		return 0
	}
	fields := strings.Fields(text[closeParen+2:])
	// 去掉 comm 后，state 是 fields[0]；utime/stime 是原 stat 的第 14/15 列。
	if len(fields) < 13 {
		return 0
	}
	u, _ := strconv.ParseUint(fields[11], 10, 64)
	s, _ := strconv.ParseUint(fields[12], 10, 64)
	return u + s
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
