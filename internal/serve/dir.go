package serve

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"path"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/wlingze/intentflow/internal/contract"
	"github.com/wlingze/intentflow/internal/monitor"
	"github.com/wlingze/intentflow/internal/updatecheck"
	"github.com/wlingze/intentflow/internal/version"
)

// ErrWorkbenchNotFound 表示目录索引里没有这个 worktree。
var ErrWorkbenchNotFound = errors.New("worktree 不存在")

// DirBranch 是项目视图的一行：仓库 + 分支 + worktree 路径。
type DirBranch struct {
	ID   string `json:"id"`
	Repo string `json:"repo"`
	// RepoKey 是 git common dir，只用于分组和命名，不对外输出。
	RepoKey     string    `json:"-"`
	Branch      string    `json:"branch"`
	Path        string    `json:"path"`
	Base        string    `json:"base,omitempty"`
	Ahead       int       `json:"ahead"`
	Behind      int       `json:"behind"`
	Changed     int       `json:"changed"`
	Dirty       int       `json:"dirty"`
	Commit      string    `json:"commit,omitempty"`
	Subject     string    `json:"subject,omitempty"`
	CommittedAt time.Time `json:"committed_at,omitempty"`
	// LastActivity 是提交时间与未提交文件 mtime 的较大值。
	LastActivity time.Time `json:"last_activity,omitempty"`
	Detached     bool      `json:"detached"`
	// Agent 非空表示 pi/agy 进程在这个 worktree 里；AgentState 区分
	// working（本轮 CPU 有增长）与 idle。
	Agent      string `json:"agent,omitempty"`
	AgentState string `json:"agent_state,omitempty"`
	// CanRebase 表示落后基线、工作区干净且不是 detached。
	CanRebase bool `json:"can_rebase"`
	// PRNumber/PRState/CI 来自 gh；拿不到时保持空值。
	PRNumber int    `json:"pr_number,omitempty"`
	PRState  string `json:"pr_state,omitempty"`
	CI       string `json:"ci,omitempty"`
	// Remote 是 owner/repo；GitHubURL 指向 PR，没有 PR 时指向分支。
	Remote    string `json:"remote,omitempty"`
	GitHubURL string `json:"github_url,omitempty"`
	// Merged 表示分支尖端已经在基线里；汇总页与日报默认剔除。
	Merged bool   `json:"merged"`
	Error  string `json:"error,omitempty"`

	// 监控标注由 dirHandler 从 monitor.Store 合并进来，扫描器不写这些字段。
	Pinned     bool      `json:"pinned"`
	PinnedAt   time.Time `json:"pinned_at,omitempty"`
	Followers  []string  `json:"followers"`
	NotesCount int       `json:"notes_count"`
	Attention  int       `json:"attention"`
}

// DirState 描述目录扫描的进度与最近一次错误。
type DirState struct {
	Scanning  bool      `json:"scanning"`
	ScannedAt time.Time `json:"scanned_at,omitempty"`
	Error     string    `json:"error,omitempty"`
}

// DirSnapshot 是页面与 API 的完整快照。
type DirSnapshot struct {
	Root     string      `json:"root"`
	Title    string      `json:"title,omitempty"`
	Branches []DirBranch `json:"branches"`
	// 构建身份：用于确认页面确实由新二进制提供。
	Version string `json:"version,omitempty"`
	Commit  string `json:"commit,omitempty"`
	BuiltAt string `json:"built_at,omitempty"`
	DirState
}

// DirDelta 只包含发生变化的行，SSE 用它做局部更新。
type DirDelta struct {
	Updated []DirBranch `json:"updated"`
	Removed []string    `json:"removed,omitempty"`
	DirState
}

// DirSource 扫描一个目录，并按需打开某个 worktree 的工作台。
// List 与 Open 都可能执行 Git 命令，调用方不需要串行化它们。
type DirSource interface {
	Root() string
	List(ctx context.Context, refresh bool) ([]DirBranch, error)
	State() DirState
	Subscribe(ctx context.Context) (<-chan DirDelta, func())
	Open(id string) (DirWorkbench, error)
}

// DirWorkbench 是一个已经加载的 worktree 工作台。
type DirWorkbench interface {
	Current() contract.Payload
	Load(revision string) (contract.Payload, error)
	Revisions() (contract.RevisionList, error)
	Fingerprint() (string, error)
}

// DirConfig 描述目录模式的服务。
type DirConfig struct {
	Host        string
	Port        int
	DistDir     string
	DistFS      fs.FS
	Source      DirSource
	IndexTitle  string
	OpenBrowser bool
	Shutdown    *Shutdown
	Update      func() updatecheck.Status
	// Monitor 持久化置顶、关注者与备注；nil 表示监控接口关闭。
	Monitor *monitor.Store
}

type dirHandler struct {
	cfg  DirConfig
	dist fs.FS

	mu       sync.Mutex
	handlers map[string]http.Handler
	locks    map[string]*sync.Mutex
}

// NewDirHandler 提供主页、/api/repos.json、/api/events 与每个分支的 /wt/<id>/ 工作台。
func NewDirHandler(cfg DirConfig) (http.Handler, error) {
	if cfg.Source == nil {
		return nil, errors.New("缺少目录来源")
	}
	dist, err := distFS(Config{DistDir: cfg.DistDir, DistFS: cfg.DistFS})
	if err != nil {
		return nil, err
	}
	for _, name := range []string{"index.html", "dirindex.html"} {
		if _, err := fs.Stat(dist, name); err != nil {
			return nil, fmt.Errorf("二进制里没有前端产物 %s；先运行 scripts/build.sh", name)
		}
	}
	return gzipMiddleware(&dirHandler{
		cfg: cfg, dist: dist,
		handlers: map[string]http.Handler{}, locks: map[string]*sync.Mutex{},
	}), nil
}

// ListenDir 启动目录模式服务。
func ListenDir(cfg DirConfig) error {
	handler, err := NewDirHandler(cfg)
	if err != nil {
		return err
	}
	return listen(cfg.Host, cfg.Port, cfg.OpenBrowser, handler, "目录工作台", cfg.Shutdown)
}

var dirIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{4,64}$`)

func (h *dirHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/healthz" {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = w.Write([]byte("ok\n"))
		return
	}
	clean := path.Clean("/" + r.URL.Path)
	// 分支工作台自带 POST /api/shutdown，不能在这里按方法拦掉。
	if strings.HasPrefix(clean, "/wt/") {
		h.serveWorktree(w, r, clean)
		return
	}
	if clean == "/api/monitor" || clean == "/api/monitor.json" || strings.HasPrefix(clean, "/api/monitor/") {
		h.serveMonitorRoute(w, r, clean)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	switch clean {
	case "/":
		h.serveIndex(w, r)
		return
	case "/api/repos", "/api/repos.json":
		h.serveRepos(w, r)
		return
	case "/api/events":
		h.serveEvents(w, r)
		return
	}
	h.serveAsset(w, r, strings.TrimPrefix(clean, "/"))
}

// serveIndex 返回 dirindex 的 React 入口。页面自己拉快照与 SSE，HTML 不随
// 扫描结果变化，所以可以直接长缓存以外的静态处理。
func (h *dirHandler) serveIndex(w http.ResponseWriter, r *http.Request) {
	data, err := fs.ReadFile(h.dist, "dirindex.html")
	if err != nil {
		http.Error(w, "二进制里没有 dirindex.html；先运行 scripts/build.sh", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(data)
}

func (h *dirHandler) snapshot(ctx context.Context, refresh bool) DirSnapshot {
	items, err := h.cfg.Source.List(ctx, refresh)
	if items == nil {
		items = []DirBranch{}
	}
	items = h.enrichRows(items)
	data := DirSnapshot{
		Root:     h.cfg.Source.Root(),
		Title:    h.cfg.IndexTitle,
		Branches: items,
		Version:  version.Version,
		Commit:   version.Commit,
		BuiltAt:  version.Date,
		DirState: h.cfg.Source.State(),
	}
	if data.Title == "" {
		data.Title = "intentflow · 项目监控"
	}
	if err != nil {
		data.Error = err.Error()
	}
	return data
}

func (h *dirHandler) serveRepos(w http.ResponseWriter, r *http.Request) {
	data := h.snapshot(r.Context(), r.URL.Query().Get("refresh") != "")
	writeJSON(w, http.StatusOK, data)
}

// serveEvents 推送增量行。首帧发完整快照，之后只发变化的行。
func (h *dirHandler) serveEvents(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	_, _ = fmt.Fprint(w, "retry: 3000\n\n")
	flusher.Flush()

	events, cancel := h.cfg.Source.Subscribe(r.Context())
	defer cancel()

	if err := writeSSE(w, "snapshot", h.snapshot(r.Context(), false)); err != nil {
		return
	}
	flusher.Flush()

	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	// 增量帧可能被丢弃（慢客户端或瞬时断线）；定期补发完整快照，
	// 页面无需刷新即可回到一致状态。
	snapshotTicker := time.NewTicker(10 * time.Second)
	defer snapshotTicker.Stop()
	for {
		select {
		case delta, ok := <-events:
			if !ok {
				return
			}
			delta.Updated = h.enrichRows(delta.Updated)
			if err := writeSSE(w, "delta", delta); err != nil {
				return
			}
			flusher.Flush()
		case <-snapshotTicker.C:
			if err := writeSSE(w, "snapshot", h.snapshot(r.Context(), false)); err != nil {
				return
			}
			flusher.Flush()
		case <-ticker.C:
			if _, err := fmt.Fprint(w, ": ping\n\n"); err != nil {
				return
			}
			flusher.Flush()
		case <-r.Context().Done():
			return
		}
	}
}

func writeSSE(w http.ResponseWriter, event string, value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, data)
	return err
}

func (h *dirHandler) serveWorktree(w http.ResponseWriter, r *http.Request, clean string) {
	rest := strings.TrimPrefix(clean, "/wt/")
	id, tail, found := strings.Cut(rest, "/")
	if !found {
		if !strings.HasSuffix(r.URL.Path, "/") {
			target := r.URL.Path + "/"
			if r.URL.RawQuery != "" {
				target += "?" + r.URL.RawQuery
			}
			http.Redirect(w, r, target, http.StatusPermanentRedirect)
			return
		}
		tail = ""
	}
	if !dirIDPattern.MatchString(id) {
		http.NotFound(w, r)
		return
	}
	handler, err := h.worktreeHandler(r.Context(), id)
	if err != nil {
		status := http.StatusBadGateway
		if errors.Is(err, ErrWorkbenchNotFound) {
			status = http.StatusNotFound
		}
		http.Error(w, err.Error(), status)
		return
	}
	next := r.Clone(r.Context())
	next.URL.Path = "/" + tail
	if tail == "" {
		next.URL.Path = "/"
	}
	handler.ServeHTTP(w, next)
}

func (h *dirHandler) worktreeHandler(ctx context.Context, id string) (http.Handler, error) {
	h.mu.Lock()
	if existing := h.handlers[id]; existing != nil {
		h.mu.Unlock()
		return existing, nil
	}
	lock := h.locks[id]
	if lock == nil {
		lock = &sync.Mutex{}
		h.locks[id] = lock
	}
	h.mu.Unlock()

	lock.Lock()
	defer lock.Unlock()
	h.mu.Lock()
	if existing := h.handlers[id]; existing != nil {
		h.mu.Unlock()
		return existing, nil
	}
	h.mu.Unlock()

	workbench, err := h.cfg.Source.Open(id)
	if err != nil {
		return nil, err
	}
	handler, err := NewHandler(Config{
		DistDir: h.cfg.DistDir, DistFS: h.cfg.DistFS,
		Payload: workbench.Current, Load: workbench.Load, Revisions: workbench.Revisions,
		Watcher:  NewWatcher(workbench.Fingerprint),
		Shutdown: h.cfg.Shutdown, Update: h.cfg.Update,
	})
	if err != nil {
		return nil, err
	}
	h.mu.Lock()
	h.handlers[id] = handler
	h.mu.Unlock()
	return handler, nil
}

func (h *dirHandler) serveAsset(w http.ResponseWriter, r *http.Request, rel string) {
	rel = strings.TrimPrefix(path.Clean("/"+rel), "/")
	if rel == "" || rel == "." {
		http.NotFound(w, r)
		return
	}
	info, err := fs.Stat(h.dist, rel)
	if err != nil || info.IsDir() {
		http.NotFound(w, r)
		return
	}
	data, err := fs.ReadFile(h.dist, rel)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if strings.HasPrefix(rel, "assets/") {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	}
	http.ServeContent(w, r, rel, info.ModTime(), bytes.NewReader(data))
}
