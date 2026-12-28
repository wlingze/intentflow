// Package workbench exposes intentflow's diff workbench as an in-process
// library for devplatform. It does not start a subprocess.
package workbench

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/wlingze/intentflow/frontend"
	"github.com/wlingze/intentflow/internal/contract"
	"github.com/wlingze/intentflow/internal/gitcompare"
	"github.com/wlingze/intentflow/internal/model"
	"github.com/wlingze/intentflow/internal/payload"
	"github.com/wlingze/intentflow/internal/reviewctx"
	"github.com/wlingze/intentflow/internal/serve"
	"github.com/wlingze/intentflow/internal/version"
)

// Config selects the comparison shown by the embedded workbench.
type Config struct {
	Target      string
	Base        string
	Head        string
	Before      string
	After       string
	BeforeLabel string
	AfterLabel  string
	Rebase      bool
	// NoWatch skips the local git watcher. Callers that precompute payloads
	// out of band use this to keep request paths free of git work.
	NoWatch bool
	// TempRoot places comparison snapshots. Use a directory on the target's
	// filesystem so SnapshotRef can hardlink instead of copying.
	TempRoot string
}

// Workbench is one in-process diff workbench.
type Workbench struct {
	app *app
}

// SyncStatus is the watcher state exposed to the frontend.
type SyncStatus struct {
	State      string `json:"state"` // syncing | synced | failed
	Error      string `json:"error,omitempty"`
	Revision   string `json:"revision,omitempty"`
	Generation int64  `json:"generation"`
	LastSync   string `json:"last_sync,omitempty"`
	Changed    int    `json:"changed,omitempty"`
}

// New builds a workbench for Target and its base/head refs.
func New(cfg Config) (*Workbench, error) {
	opt := options{
		target: cfg.Target, base: cfg.Base, head: cfg.Head, mode: "diff",
		before: cfg.Before, after: cfg.After,
		beforeLabel: cfg.BeforeLabel, afterLabel: cfg.AfterLabel,
		rebase: cfg.Rebase, tempRoot: cfg.TempRoot,
	}
	if opt.head == "" {
		opt.head = "HEAD"
	}
	app, err := newApp(opt)
	if err != nil {
		return nil, err
	}
	w := &Workbench{app: app}
	if cfg.NoWatch {
		app.syncMu.Lock()
		app.sync = SyncStatus{State: "synced", Revision: app.current.id, LastSync: time.Now().UTC().Format(time.RFC3339), Generation: app.syncGen}
		app.syncMu.Unlock()
	} else {
		app.startWatch()
	}
	return w, nil
}

// Version returns the embedded intentflow version.
func Version() string { return version.String() }

// Handler serves the workbench frontend and API without a listener.
func (w *Workbench) Handler() (http.Handler, error) {
	base, err := serve.NewHandler(serve.Config{
		APIVersion: Version(), DistFS: frontend.Dist(),
		Payload: w.app.payload, Revisions: w.app.revisions, Load: w.app.load,
		File: w.app.fileBytes,
		Sync: func() any { return w.app.syncStatus() }, WriteFile: w.app.writeFile,
	})
	if err != nil {
		return nil, err
	}
	return base, nil
}

// Sync returns the current watcher state.
func (w *Workbench) Sync() SyncStatus { return w.app.syncStatus() }

// Payload returns the current comparison as JSON.
func (w *Workbench) Payload() ([]byte, error) {
	p := w.app.payload()
	return json.Marshal(p)
}

// Close releases temporary comparison directories.
func (w *Workbench) Close() { w.app.stopWatch(); w.app.close() }

type options struct {
	target, language, base, head, mode string
	before, after                      string
	beforeLabel, afterLabel            string
	out                                string
	verbose                            bool
	rebase                             bool
	tempRoot                           string
}

type revision struct {
	id   string
	data contract.Payload
}

type app struct {
	mu                                sync.Mutex
	opt                               options
	repo                              *gitcompare.Repo
	branch, baseRef, baseSHA, headSHA string
	base                              baseInfo
	headIsWorktree                    bool
	folder                            bool
	beforeRoot, afterRoot             string
	watchStop                         chan struct{}
	watchOnce                         sync.Once
	syncMu                            sync.Mutex
	sync                              SyncStatus
	syncGen                           int64
	lastSignature                     string
	current                           *revision
	cache                             map[string]*revision
	dirs                              []string
}

func newApp(opt options) (*app, error) {
	if opt.mode != "" && opt.mode != "diff" {
		return nil, fmt.Errorf("仅支持 --mode diff；当前版本不运行 SSA、扫描或 AI")
	}
	if opt.head == "" {
		opt.head = "HEAD"
	}
	if opt.rebase && (opt.before != "" || opt.after != "") {
		return nil, fmt.Errorf("--rebase 只适用于 Git 比较；目录比较请去掉该参数")
	}
	a := &app{opt: opt, cache: map[string]*revision{}}
	var err error
	if opt.before != "" || opt.after != "" {
		if opt.before == "" || opt.after == "" {
			return nil, fmt.Errorf("--before 与 --after 需要同时提供")
		}
		before, err := ensureRoot(opt.before)
		if err != nil {
			return nil, err
		}
		after, err := ensureRoot(opt.after)
		if err != nil {
			return nil, err
		}
		bl, al := displayPath(before), displayPath(after)
		if opt.beforeLabel != "" {
			bl = opt.beforeLabel
		}
		if opt.afterLabel != "" {
			al = opt.afterLabel
		}
		code, err := payload.Build(before, after, bl+" → "+al, nil)
		if err != nil {
			return nil, err
		}
		comparison := model.Comparison{Mode: contract.Folder, BeforeLabel: bl, AfterLabel: al, Commits: []contract.Commit{}, Selected: []string{}, Note: "目录比较"}
		ctx := reviewctx.NewContext(before+" → "+after, "目录比较", before, after, "range", "", code)
		p, err := a.newPayload(comparison, code, ctx)
		if err != nil {
			return nil, err
		}
		a.folder = true
		a.beforeRoot, a.afterRoot = before, after
		a.current = &revision{id: "range", data: p}
		a.cache["range"] = a.current
		a.printCompare(p)
		return a, nil
	}
	a.repo, err = openTarget(opt.target)
	if err != nil {
		return nil, err
	}
	a.branch, err = a.repo.Branch()
	if err != nil {
		return nil, err
	}
	a.headIsWorktree = strings.EqualFold(opt.head, "WORKTREE") || opt.head == "."
	head := opt.head
	if a.headIsWorktree {
		head = "HEAD"
	}
	a.headSHA, err = a.repo.Resolve(head)
	if err != nil {
		return nil, err
	}
	a.baseRef = opt.base
	if a.baseRef != "" {
		a.base, err = resolveExplicitBase(a.repo, a.baseRef, a.headSHA)
		if err != nil {
			return nil, err
		}
		a.baseSHA = a.base.SHA
	} else {
		a.base, err = detectBase(a.repo, a.headSHA)
		if err != nil {
			return nil, err
		}
		a.baseRef, a.baseSHA = a.base.Ref, a.base.SHA
	}
	if opt.rebase {
		if err := a.tryRebase(a.base); err != nil {
			return nil, err
		}
		// rebase 成功或冲突回退后都重算，避免沿用旧 HEAD 的距离。
		if opt.base != "" {
			a.base, err = resolveExplicitBase(a.repo, a.baseRef, a.headSHA)
			if err != nil {
				return nil, err
			}
			a.baseSHA = a.base.SHA
		} else {
			var next baseInfo
			next, err = detectBase(a.repo, a.headSHA)
			if err != nil {
				return nil, err
			}
			a.base, a.baseRef, a.baseSHA = next, next.Ref, next.SHA
		}
	}
	a.printBase()
	dirty, err := a.repo.StatusFiles()
	if err != nil {
		return nil, err
	}
	id := "range"
	if a.headIsWorktree || (len(dirty) > 0 && a.baseSHA == a.headSHA) {
		id = "worktree"
	}
	if _, err := a.load(id); err != nil {
		a.close()
		return nil, err
	}
	return a, nil
}

// tryRebase 只在显式 --rebase 时调用。冲突或无法执行时保持原 HEAD，
// 继续用 merge-base 基线启动；只有 git rebase --abort 失败才终止。
func (a *app) tryRebase(base baseInfo) error {
	target := base.Ref
	if target == "" {
		return nil
	}
	if !a.headIsWorktree && !strings.EqualFold(a.opt.head, "HEAD") && a.opt.head != "." {
		fmt.Printf("· --rebase：--head %s 不是当前分支，跳过\n", a.opt.head)
		return nil
	}
	tip := base.UpstreamSHA
	if !base.MergeBase {
		tip = base.SHA
	}
	if tip != "" && a.repo.IsAncestor(tip, a.headSHA) {
		fmt.Printf("· --rebase：HEAD 已包含 %s，跳过\n", target)
		return nil
	}
	dirty, err := a.repo.StatusFiles()
	if err != nil {
		return err
	}
	if len(dirty) > 0 {
		fmt.Printf("· --rebase：工作区有 %d 个未提交改动，跳过（不会自动 stash）\n", len(dirty))
		return nil
	}
	res, err := a.repo.Rebase(target)
	if err != nil {
		return err
	}
	if !res.Rebased {
		if res.Conflict {
			fmt.Printf("· --rebase 冲突，已自动 git rebase --abort；继续用 merge-base 基线\n")
		} else {
			fmt.Printf("· --rebase 未执行：%s；继续用 merge-base 基线\n", res.Detail)
		}
	} else {
		fmt.Printf("· --rebase：已 rebase 到 %s\n", target)
	}
	head, err := a.repo.Resolve("HEAD")
	if err != nil {
		return err
	}
	a.headSHA = head
	return nil
}

func (a *app) printBase() {
	b := a.base
	fmt.Printf("· 分支 %s；基线 %s（%s，领先 %d 个提交）\n", a.branch, b.label(), shortSHA(b.SHA), b.Ahead)
	if b.Upstream == "" {
		return
	}
	switch {
	case b.Behind > 0 && !b.Contains:
		fmt.Printf("  落后 %s %d 个提交，建议 rebase\n", b.Upstream, b.Behind)
	case b.Behind > 0:
		fmt.Printf("  基线与 %s 相差 %d 个提交\n", b.Upstream, b.Behind)
	case !b.Contains:
		fmt.Printf("  未包含 %s 最新提交，建议 rebase\n", b.Upstream)
	default:
		fmt.Printf("  已包含 %s 最新提交\n", b.Upstream)
	}
}

func (a *app) newPayload(comparison model.Comparison, code contract.CodeBundle, ctx contract.ReviewContext) (contract.Payload, error) {
	return contract.Payload{Code: code, Session: reviewctx.Empty(ctx), Review: model.Review{
		Before: comparison.BeforeLabel, After: comparison.AfterLabel, Comparison: comparison,
		Notes: []string{}, Signals: []model.Signal{}, Findings: []contract.Finding{},
		Scan:       contract.ScanState{Mode: contract.ScanModeDiff, Status: contract.ScanStatusSkipped},
		BaseLabel:  a.base.label(),
		BaseBehind: int32(a.base.Behind), BaseUpstream: a.base.Upstream, NeedsRebase: a.base.needsRebase(),
	}}, nil
}

func (a *app) buildRevision(id string) (*revision, error) {
	tmp, err := os.MkdirTemp(a.opt.tempRoot, "intentflow-rev-*")
	if err != nil {
		return nil, err
	}
	a.dirs = append(a.dirs, tmp)
	before, after := filepath.Join(tmp, "before"), filepath.Join(tmp, "after")
	base, head := a.baseSHA, a.headSHA
	bl, al, note := "", "", ""
	baseRef, headRef := a.baseRef, a.opt.head
	switch {
	case id == "range":
		bl, al = shortSHA(base), shortSHA(head)
		note = "提交范围；不含未提交改动"
	case id == "worktree":
		// Uncommitted changes are always relative to HEAD, not a custom --head.
		base, err = a.repo.Resolve("HEAD")
		if err != nil {
			return nil, err
		}
		head, headRef = "WORKTREE", "WORKTREE"
		after = a.repo.Worktree()
		bl, al, note = shortSHA(base), "工作区", "HEAD → 工作区；包含未跟踪文件"
	case strings.HasPrefix(id, "commit:"):
		commit, err := a.repo.Show(strings.TrimPrefix(id, "commit:"))
		if err != nil {
			return nil, err
		}
		base = ""
		if len(commit.Parents) > 0 {
			base = commit.Parents[0]
		}
		head = commit.Sha
		bl, al = shortSHA(base), commit.Short
		if base == "" {
			bl = "空树"
		}
		baseRef, headRef, note = bl, al, "单提交："+commit.Subject
	default:
		return nil, fmt.Errorf("未知 revision %q", id)
	}
	if base != "" {
		if err := a.repo.SnapshotRef(base, before); err != nil {
			return nil, err
		}
	} else if err := os.MkdirAll(before, 0o755); err != nil {
		return nil, err
	}
	if head != "WORKTREE" {
		if err := a.repo.SnapshotRef(head, after); err != nil {
			return nil, err
		}
	}
	comparison := model.Comparison{Mode: contract.Git, BeforeLabel: bl, AfterLabel: al,
		Repo: ptr(a.repo.Root), Subdir: ptr(a.repo.Subdir), BaseRef: ptr(baseRef), HeadRef: ptr(headRef),
		Commits: []contract.Commit{}, Selected: []string{}, Note: note}
	renames, err := a.repo.Renames(base, head)
	if err != nil {
		return nil, err
	}
	code, err := payload.Build(before, after, bl+" → "+al, renames)
	if err != nil {
		return nil, err
	}
	ctx := reviewctx.NewContext(a.repo.Root, a.branch, base, head, id, a.repo.Subdir, code)
	p, err := a.newPayload(comparison, code, ctx)
	if err != nil {
		return nil, err
	}
	return &revision{id: id, data: p}, nil
}

func (a *app) load(id string) (contract.Payload, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if id == "" && a.current != nil {
		id = a.current.id
	}
	if rev, ok := a.cache[id]; ok {
		a.current = rev
		return rev.data, nil
	}
	if a.folder {
		return contract.Payload{}, fmt.Errorf("目录比较不支持 revision %q", id)
	}
	rev, err := a.buildRevision(id)
	if err != nil {
		return contract.Payload{}, err
	}
	a.cache[id], a.current = rev, rev
	a.printCompare(rev.data)
	return rev.data, nil
}

func (a *app) payload() contract.Payload {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.current.data
}

func (a *app) revisions() (contract.RevisionList, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.folder {
		return contract.RevisionList{Current: "range", Base: a.current.data.Review.Before, Head: a.current.data.Review.After,
			Revisions: []contract.Revision{{Id: "range", Kind: contract.RevisionKindRange, Label: "目录比较"}}}, nil
	}
	dirty, err := a.repo.StatusFiles()
	if err != nil {
		return contract.RevisionList{}, err
	}
	revs := []contract.Revision{}
	if len(dirty) > 0 || a.headIsWorktree {
		label := "未提交的改动"
		if len(dirty) == 0 {
			label = "工作区（无改动）"
		}
		revs = append(revs, contract.Revision{Id: "worktree", Kind: contract.RevisionKindWorktree, Label: label, Short: "WORKTREE", Files: int32(len(dirty))})
	}
	revs = append(revs, contract.Revision{Id: "range", Kind: contract.RevisionKindRange, Label: "全部改动", Sha: a.headSHA, Short: shortSHA(a.headSHA), Subject: shortSHA(a.baseSHA) + " → " + shortSHA(a.headSHA)})
	commits, err := a.repo.Commits(a.baseSHA, a.headSHA)
	if err != nil {
		return contract.RevisionList{}, err
	}
	for i := len(commits) - 1; i >= 0; i-- {
		c := commits[i]
		revs = append(revs, contract.Revision{Id: "commit:" + c.Sha, Kind: contract.RevisionKindCommit, Label: c.Short + " " + c.Subject, Sha: c.Sha, Short: c.Short, Subject: c.Subject, Author: c.Author, Date: c.Date})
	}
	return contract.RevisionList{Base: a.baseRef, Head: a.opt.head, Current: a.current.id, Dirty: len(dirty) > 0, Revisions: revs}, nil
}

func (a *app) printCompare(p contract.Payload) {
	fmt.Printf("· 比较 %s → %s，%d 个改动文件\n", p.Review.Before, p.Review.After, len(p.Code.Files))
	if p.Code.Truncated {
		fmt.Printf("  注意：%d 个文件超出体积上限，未携带正文\n", len(p.Code.Skipped))
	}
	if p.Session.UpdatedAt != "" {
		fmt.Printf("· 已恢复 session %s：%d 条评论\n", p.Session.Context.SessionId, len(p.Session.Comments))
	}
}

func (a *app) close() {
	for _, dir := range a.dirs {
		_ = os.RemoveAll(dir)
	}
}

func ensureRoot(dir string) (string, error) {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", fmt.Errorf("不是目录: %s", dir)
	}
	return abs, nil
}

// mainRefCandidates 是自动基线的首选 ref，顺序决定距离相同时的优先级。
var mainRefCandidates = []string{"main", "master", "origin/main", "origin/master"}

// baseInfo 描述一次比较所用的基线，以及它与主分支最新提交的关系。
type baseInfo struct {
	Ref         string // 选中的 ref，例如 origin/main 或显式 --base
	SHA         string // 实际基线提交；自动模式是 merge-base
	Ahead       int    // HEAD 比基线多出的提交数
	Upstream    string // 计算落后量所用的主分支 ref
	UpstreamSHA string // 主分支 ref 的最新提交
	Behind      int    // 基线落后主分支的提交数
	Contains    bool   // HEAD 是否已包含主分支最新提交
	MergeBase   bool   // SHA 是否来自 git merge-base
}

func (b baseInfo) label() string {
	if b.MergeBase {
		return "merge-base(" + b.Ref + "@" + shortSHA(b.SHA) + ")"
	}
	return b.Ref
}

func (b baseInfo) needsRebase() bool { return b.Upstream != "" && !b.Contains }

// nearestMain 依次尝试主分支 ref，选 merge-base 距 HEAD 最近的一个。
// 距离相同时取落后主分支更多（更新）的 ref，避免选中过期的本地 main。
func nearestMain(repo *gitcompare.Repo, head string) (baseInfo, bool) {
	groups := [][]string{mainRefCandidates, fallbackRefs(repo)}
	for _, candidates := range groups {
		if best, found := pickNearest(repo, head, candidates); found {
			return best, true
		}
	}
	return baseInfo{}, false
}

func fallbackRefs(repo *gitcompare.Repo) []string {
	refs := []string{"origin/HEAD"}
	if up := repo.Upstream(); up != "" && up != "origin/HEAD" {
		refs = append(refs, up)
	}
	return refs
}

func pickNearest(repo *gitcompare.Repo, head string, candidates []string) (baseInfo, bool) {
	var best baseInfo
	found := false
	for _, candidate := range candidates {
		tip, err := repo.Resolve(candidate)
		if err != nil {
			continue
		}
		mb, err := repo.MergeBase(head, tip)
		if err != nil {
			continue
		}
		distance, err := repo.Distance(mb, head)
		if err != nil {
			continue
		}
		behind, _ := repo.Distance(mb, tip)
		if found && (distance > best.Ahead || (distance == best.Ahead && behind <= best.Behind)) {
			continue
		}
		best = baseInfo{Ref: candidate, SHA: mb, Ahead: distance, Upstream: candidate, UpstreamSHA: tip, Behind: behind, MergeBase: true}
		found = true
	}
	return best, found
}

func detectBase(repo *gitcompare.Repo, head string) (baseInfo, error) {
	info, ok := nearestMain(repo, head)
	if !ok {
		return baseInfo{}, fmt.Errorf("找不到可用基线：main / master / origin/main / origin/master / origin/HEAD / 当前分支上游都不可用；用 --base <ref> 指定基线")
	}
	info.Behind, _ = repo.Distance(info.SHA, info.UpstreamSHA)
	info.Contains = repo.IsAncestor(info.UpstreamSHA, head)
	return info, nil
}

// resolveExplicitBase 保留用户指定的基线，只补充与主分支的差距。
func resolveExplicitBase(repo *gitcompare.Repo, ref, head string) (baseInfo, error) {
	sha, err := repo.Resolve(ref)
	if err != nil {
		return baseInfo{}, err
	}
	info := baseInfo{Ref: ref, SHA: sha}
	info.Ahead, _ = repo.Distance(sha, head)
	if upstream, ok := nearestMain(repo, head); ok {
		info.Upstream, info.UpstreamSHA = upstream.Ref, upstream.UpstreamSHA
		info.Behind, _ = repo.Distance(sha, upstream.UpstreamSHA)
		info.Contains = repo.IsAncestor(upstream.UpstreamSHA, head)
	}
	return info, nil
}

func openTarget(target string) (*gitcompare.Repo, error) {
	if target == "" {
		target = "."
	}
	abs, err := filepath.Abs(target)
	if err != nil {
		return nil, err
	}
	r, err := gitcompare.Open(abs, "")
	if err != nil {
		return nil, err
	}
	if rel, err := filepath.Rel(r.Root, abs); err == nil && rel != "." && !strings.HasPrefix(rel, "..") {
		r.Subdir = filepath.ToSlash(rel)
	}
	return r, nil
}

func displayPath(abs string) string {
	if wd, err := os.Getwd(); err == nil {
		if rel, err := filepath.Rel(wd, abs); err == nil && !strings.HasPrefix(rel, "..") {
			return rel
		}
	}
	return abs
}
func shortSHA(sha string) string {
	if len(sha) > 8 {
		return sha[:8]
	}
	return sha
}
func ptr(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}

const maxFileBytes = 32 << 20

// fileBytes returns raw file contents for previews and media on one side.
func (a *app) fileBytes(_ context.Context, repoPath, side string) ([]byte, error) {
	limit := int64(maxFileBytes)
	a.mu.Lock()
	folder := a.folder
	beforeRoot, afterRoot := a.beforeRoot, a.afterRoot
	id := ""
	if a.current != nil {
		id = a.current.id
	}
	base, head, headIsWorktree := a.baseSHA, a.headSHA, a.headIsWorktree
	repo := a.repo
	a.mu.Unlock()
	if folder {
		root := afterRoot
		if side == "before" {
			root = beforeRoot
		}
		return readRootFile(root, repoPath, limit)
	}
	if repo == nil {
		return nil, serve.ErrFileNotFound
	}
	if id == "worktree" {
		if side == "after" {
			if raw, ok := repo.ReadWorktreeFile(repoPath, limit); ok {
				return raw, nil
			}
			return nil, serve.ErrFileNotFound
		}
		ref, err := repo.Resolve("HEAD")
		if err == nil {
			if raw, ok := repo.ReadRefFile(ref, repoPath, limit); ok {
				return raw, nil
			}
		}
		return nil, serve.ErrFileNotFound
	}
	if strings.HasPrefix(id, "commit:") {
		commit, err := repo.Show(strings.TrimPrefix(id, "commit:"))
		if err != nil {
			return nil, serve.ErrFileNotFound
		}
		ref := commit.Sha
		if side == "before" {
			if len(commit.Parents) == 0 {
				return nil, serve.ErrFileNotFound
			}
			ref = commit.Parents[0]
		}
		if raw, ok := repo.ReadRefFile(ref, repoPath, limit); ok {
			return raw, nil
		}
		return nil, serve.ErrFileNotFound
	}
	ref := head
	if side == "before" {
		ref = base
	}
	if headIsWorktree && side == "after" {
		if raw, ok := repo.ReadWorktreeFile(repoPath, limit); ok {
			return raw, nil
		}
	}
	if ref == "" {
		return nil, serve.ErrFileNotFound
	}
	if raw, ok := repo.ReadRefFile(ref, repoPath, limit); ok {
		return raw, nil
	}
	return nil, serve.ErrFileNotFound
}

func readRootFile(root, repoPath string, limit int64) ([]byte, error) {
	if root == "" {
		return nil, serve.ErrFileNotFound
	}
	full := filepath.Join(root, filepath.FromSlash(repoPath))
	rel, err := filepath.Rel(root, full)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
		return nil, serve.ErrFileNotFound
	}
	info, err := os.Lstat(full)
	if err != nil || !info.Mode().IsRegular() || info.Size() > limit {
		return nil, serve.ErrFileNotFound
	}
	raw, err := os.ReadFile(full)
	if err != nil {
		return nil, serve.ErrFileNotFound
	}
	return raw, nil
}

// writeFile writes one file inside the worktree root. os.Root keeps the path
// inside the comparison target and rejects symlinks that escape it.
func (a *app) writeFile(rel string, content []byte) error {
	if a.folder {
		return fmt.Errorf("folder comparison is read-only")
	}
	rel = filepath.ToSlash(strings.TrimSpace(rel))
	if rel == "" || strings.HasPrefix(rel, "/") || rel == ".." || strings.HasPrefix(rel, "../") {
		return fmt.Errorf("invalid file path")
	}
	rootPath, err := filepath.Abs(a.opt.target)
	if err != nil {
		return err
	}
	root, err := os.OpenRoot(rootPath)
	if err != nil {
		return err
	}
	defer root.Close()
	file, err := root.OpenFile(rel, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	defer file.Close()
	_, err = file.Write(content)
	return err
}

// startWatch begins the local git watcher. It is a no-op for folder compares.
func (a *app) startWatch() {
	if a.folder {
		a.syncMu.Lock()
		a.sync = SyncStatus{State: "synced", LastSync: time.Now().UTC().Format(time.RFC3339)}
		a.syncMu.Unlock()
		return
	}
	a.watchStop = make(chan struct{})
	a.lastSignature = a.syncSignature()
	a.syncMu.Lock()
	a.sync = SyncStatus{State: "synced", Revision: a.current.id, LastSync: time.Now().UTC().Format(time.RFC3339), Generation: a.syncGen}
	a.syncMu.Unlock()
	go a.watchLoop()
}

func (a *app) stopWatch() {
	a.watchOnce.Do(func() {
		if a.watchStop != nil {
			close(a.watchStop)
		}
	})
}

func (a *app) watchLoop() {
	ticker := time.NewTicker(1500 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-a.watchStop:
			return
		case <-ticker.C:
			sig := a.syncSignature()
			if sig == a.lastSignature {
				continue
			}
			a.lastSignature = sig
			a.refreshCurrent()
		}
	}
}

func (a *app) syncSignature() string {
	if a.folder || a.repo == nil {
		return ""
	}
	h := sha1.New()
	head, _ := a.repo.Resolve("HEAD")
	_, _ = h.Write([]byte(head))
	files, _ := a.repo.StatusFiles()
	sort.Strings(files)
	for _, name := range files {
		_, _ = h.Write([]byte(name))
		_, _ = h.Write([]byte{0})
		if info, err := os.Stat(filepath.Join(a.repo.Worktree(), filepath.FromSlash(name))); err == nil {
			_, _ = h.Write([]byte(fmt.Sprintf("%d:%d", info.Size(), info.ModTime().UnixNano())))
		}
	}
	return hex.EncodeToString(h.Sum(nil))
}

func (a *app) syncStatus() SyncStatus {
	a.syncMu.Lock()
	defer a.syncMu.Unlock()
	return a.sync
}

func (a *app) setSync(state, errText string) {
	a.syncMu.Lock()
	a.sync.State = state
	a.sync.Error = errText
	a.sync.Revision = ""
	if a.current != nil {
		a.sync.Revision = a.current.id
	}
	a.sync.Generation = a.syncGen
	a.sync.LastSync = time.Now().UTC().Format(time.RFC3339)
	a.syncMu.Unlock()
}

func (a *app) refreshCurrent() {
	a.syncMu.Lock()
	a.sync.State = "syncing"
	a.sync.Error = ""
	a.syncMu.Unlock()
	if err := a.reload(); err != nil {
		a.setSync("failed", err.Error())
		return
	}
	a.syncGen++
	a.setSync("synced", "")
}

func (a *app) reload() error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.current == nil {
		return nil
	}
	id := a.current.id
	if a.repo != nil {
		head, err := a.repo.Resolve("HEAD")
		if err != nil {
			return err
		}
		a.headSHA = head
		if !a.headIsWorktree {
			base, err := detectBase(a.repo, a.headSHA)
			if err != nil {
				return err
			}
			a.base, a.baseRef, a.baseSHA = base, base.Ref, base.SHA
		}
		dirty, err := a.repo.StatusFiles()
		if err != nil {
			return err
		}
		if len(dirty) > 0 && (a.headIsWorktree || a.baseSHA == a.headSHA) && id == "range" {
			id = "worktree"
		} else if len(dirty) == 0 && id == "worktree" && !a.headIsWorktree {
			id = "range"
		}
	}
	rev, err := a.buildRevision(id)
	if err != nil {
		return err
	}
	a.cache[id], a.current = rev, rev
	for _, dir := range a.dirs {
		_ = os.RemoveAll(dir)
	}
	a.dirs = nil
	return nil
}
