package serve

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"html/template"
	"io/fs"
	"net/http"
	"path"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/wlingze/intentflow/internal/contract"
	"github.com/wlingze/intentflow/internal/updatecheck"
)

// ErrWorkbenchNotFound 表示目录索引里没有这个 worktree。
var ErrWorkbenchNotFound = errors.New("worktree 不存在")

// DirBranch 是主页的一行：仓库 + 分支 + worktree 路径。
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
	Detached    bool      `json:"detached"`
	Error       string    `json:"error,omitempty"`
}

// DirSource 扫描一个目录，并按需打开某个 worktree 的工作台。
// List 与 Open 都可能执行 Git 命令，调用方不需要串行化它们。
type DirSource interface {
	Root() string
	List(ctx context.Context, refresh bool) ([]DirBranch, error)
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
}

type dirHandler struct {
	cfg   DirConfig
	dist  fs.FS
	index *template.Template

	mu       sync.Mutex
	handlers map[string]http.Handler
	locks    map[string]*sync.Mutex
}

type dirIndexData struct {
	Title   string
	Root    string
	Repos   []dirRepo
	Count   int
	Error   string
	Scanned string
}

type dirRepo struct {
	Name     string
	Branches []DirBranch
}

// NewDirHandler 提供主页、/api/repos.json 与每个分支的 /wt/<id>/ 工作台。
func NewDirHandler(cfg DirConfig) (http.Handler, error) {
	if cfg.Source == nil {
		return nil, errors.New("缺少目录来源")
	}
	dist, err := distFS(Config{DistDir: cfg.DistDir, DistFS: cfg.DistFS})
	if err != nil {
		return nil, err
	}
	if _, err := fs.Stat(dist, "index.html"); err != nil {
		return nil, fmt.Errorf("二进制里没有前端产物；先运行 scripts/build.sh")
	}
	parse, err := template.New("index").Funcs(template.FuncMap{
		"datetime": func(t time.Time) string {
			if t.IsZero() {
				return "—"
			}
			return t.Local().Format("2006-01-02 15:04")
		},
		"ago": relativeTime,
	}).Parse(dirIndexHTML)
	if err != nil {
		return nil, err
	}
	return gzipMiddleware(&dirHandler{
		cfg: cfg, dist: dist, index: parse,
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
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if clean == "/" {
		h.serveIndex(w, r)
		return
	}
	switch clean {
	case "/api/repos", "/api/repos.json":
		h.serveRepos(w, r)
		return
	}
	h.serveAsset(w, r, strings.TrimPrefix(clean, "/"))
}

func (h *dirHandler) serveIndex(w http.ResponseWriter, r *http.Request) {
	refresh := r.URL.Query().Get("refresh") != ""
	items, err := h.cfg.Source.List(r.Context(), refresh)
	data := dirIndexData{
		Title: h.cfg.IndexTitle,
		Root:  h.cfg.Source.Root(),
		Count: len(items),
	}
	if data.Title == "" {
		data.Title = "intentflow · 目录里的分支"
	}
	if err != nil {
		data.Error = err.Error()
	}
	data.Scanned = time.Now().Local().Format("2006-01-02 15:04:05")
	data.Repos = groupBranches(items)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_ = h.index.Execute(w, data)
}

func (h *dirHandler) serveRepos(w http.ResponseWriter, r *http.Request) {
	items, err := h.cfg.Source.List(r.Context(), r.URL.Query().Get("refresh") != "")
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if items == nil {
		items = []DirBranch{}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"root":       h.cfg.Source.Root(),
		"scanned_at": time.Now().UTC().Format(time.RFC3339),
		"branches":   items,
	})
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

func groupBranches(items []DirBranch) []dirRepo {
	sorted := append([]DirBranch(nil), items...)
	sort.SliceStable(sorted, func(i, j int) bool {
		if sorted[i].Repo != sorted[j].Repo {
			return sorted[i].Repo < sorted[j].Repo
		}
		return sorted[i].Branch < sorted[j].Branch
	})
	groups := []dirRepo{}
	for _, item := range sorted {
		if len(groups) == 0 || groups[len(groups)-1].Name != item.Repo {
			groups = append(groups, dirRepo{Name: item.Repo})
		}
		groups[len(groups)-1].Branches = append(groups[len(groups)-1].Branches, item)
	}
	return groups
}

func relativeTime(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	delta := time.Since(t)
	switch {
	case delta < time.Minute:
		return "刚刚"
	case delta < time.Hour:
		return fmt.Sprintf("%d 分钟前", int(delta.Minutes()))
	case delta < 24*time.Hour:
		return fmt.Sprintf("%d 小时前", int(delta.Hours()))
	case delta < 30*24*time.Hour:
		return fmt.Sprintf("%d 天前", int(delta.Hours()/24))
	default:
		return t.Local().Format("2006-01-02")
	}
}

const dirIndexHTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{{.Title}}</title>
<style>
:root{color-scheme:light dark;--bg:#f6f5f1;--fg:#1f2328;--muted:#656d76;--line:#d8d4ca;--card:#fff;--accent:#4a6fa5;--ok:#2f7d4f;--warn:#a8611b}
@media (prefers-color-scheme:dark){:root{--bg:#161b22;--fg:#e6edf3;--muted:#8b949e;--line:#30363d;--card:#0d1117;--accent:#7aa2d6;--ok:#6fcf97;--warn:#e0a458}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1080px;margin:0 auto;padding:48px 24px 72px}
h1{font-size:26px;margin:0 0 4px}h2{font-size:15px;margin:34px 0 8px;color:var(--muted);font-weight:600}
p.lead{margin:0 0 24px;color:var(--muted)}
.top{display:flex;align-items:baseline;justify-content:space-between;gap:16px;flex-wrap:wrap}
.tools{display:flex;gap:12px;align-items:center;color:var(--muted);font-size:13px}
a.button{background:var(--accent);color:#fff;border-radius:8px;padding:7px 14px;text-decoration:none;font-size:13px}
ul{list-style:none;margin:0;padding:0;border-top:1px solid var(--line)}
li{border-bottom:1px solid var(--line)}
li>a{display:grid;grid-template-columns:minmax(180px,1.1fr) minmax(240px,2.4fr) auto;gap:16px;align-items:center;padding:12px 6px;color:inherit;text-decoration:none}
li>a:hover{background:var(--card)}
li.disabled>span{display:grid;grid-template-columns:minmax(180px,1.1fr) minmax(240px,2.4fr) auto;gap:16px;align-items:center;padding:12px 6px;color:var(--muted)}
.branch{font-weight:600;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:14px;word-break:break-all}
.commit{min-width:0}.subject{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.meta{white-space:nowrap;text-align:right;color:var(--muted);font-size:13px;font-variant-numeric:tabular-nums}
.pill{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:1px 8px;margin-left:6px;font-size:12px}
.ahead{color:var(--ok)}.behind{color:var(--warn)}.dirty{color:var(--warn)}
.path{display:block;color:var(--muted);font-size:12px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px}
.empty{color:var(--muted);padding:28px 6px;border:1px dashed var(--line);border-radius:10px;margin-top:12px}
.error{color:#b3261e;margin:0 0 20px}.note{color:var(--muted);font-size:13px;margin-top:28px}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px}
@media (max-width:720px){li>a,li.disabled>span{grid-template-columns:1fr}.meta{text-align:left}}
</style>
</head>
<body><main>
<div class="top">
  <div><h1>{{.Title}}</h1><p class="lead">点击分支进入同一个端口的 diff 工作台。</p></div>
  <div class="tools"><a class="button" href="?refresh=1">重新扫描</a><a href="api/repos.json">JSON</a></div>
</div>
{{if .Error}}<p class="error">{{.Error}}</p>{{end}}
{{if .Repos}}{{range .Repos}}<h2>{{.Name}}</h2><ul>
{{range .Branches}}{{if .Error}}<li class="disabled"><span><span class="branch">{{.Branch}}</span><span class="commit"><span class="subject">{{.Error}}</span><span class="path">{{.Path}}</span></span><span class="meta">—</span></span></li>{{else}}<li><a href="wt/{{.ID}}/"><span class="branch">{{.Branch}}{{if .Detached}}<span class="pill">detached</span>{{end}}</span><span class="commit"><span class="subject">{{if .Subject}}{{.Subject}}{{else}}（无提交）{{end}}</span><span class="path">{{.Path}}</span></span><span class="meta">{{if .Commit}}<code title="最后提交">{{.Commit}}</code> · <span title="最后提交 {{datetime .CommittedAt}}">{{ago .CommittedAt}}</span>{{end}}{{if .Base}}<span class="pill" title="基线 {{.Base}}"><span class="ahead">↑{{.Ahead}}</span> <span class="behind">↓{{.Behind}}</span></span>{{end}}{{if .Changed}}<span class="pill">{{.Changed}} 文件</span>{{end}}{{if .Dirty}}<span class="pill dirty">工作区 {{.Dirty}}</span>{{end}}</span></a></li>{{end}}{{end}}
</ul>{{end}}{{else}}<p class="empty">这个目录下没有 Git 仓库或 worktree。<br>检查路径，或确认目录里有 <code>.git</code>。扫描深度最多 4 层；隐藏目录会被跳过。</p>{{end}}
<p class="note">根目录：<code>{{.Root}}</code> · 共 {{.Count}} 个分支 · 生成于 {{.Scanned}}</p>
</main></body></html>`
