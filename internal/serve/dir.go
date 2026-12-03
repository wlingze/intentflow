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
	// GroupStart 标记同一仓库的第一行，只用于表格分隔线。
	GroupStart bool `json:"-"`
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
	Title    string
	Root     string
	Branches []DirBranch
	Count    int
	Error    string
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
		Title:    h.cfg.IndexTitle,
		Root:     h.cfg.Source.Root(),
		Branches: markGroupStarts(items),
		Count:    len(items),
	}
	if data.Title == "" {
		data.Title = "intentflow · 目录里的分支"
	}
	if err != nil {
		data.Error = err.Error()
	}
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

func markGroupStarts(items []DirBranch) []DirBranch {
	out := append([]DirBranch(nil), items...)
	previous := ""
	for i := range out {
		out[i].GroupStart = i == 0 || out[i].Repo != previous
		previous = out[i].Repo
	}
	return out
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
:root{color-scheme:light dark;--bg:#f6f5f1;--fg:#1f2328;--muted:#656d76;--line:#e4e0d6;--line-strong:#c9c3b4;--card:#fff;--accent:#4a6fa5;--ok:#2f7d4f;--warn:#a8611b;--tag-bg:#ece9e0;--cols:140px 240px minmax(280px,1fr) 104px 104px 128px;--gap:16px;--row:60px}
@media (prefers-color-scheme:dark){:root{--bg:#161b22;--fg:#e6edf3;--muted:#8b949e;--line:#262c36;--line-strong:#3a424d;--card:#0d1117;--accent:#7aa2d6;--ok:#6fcf97;--warn:#e0a458;--tag-bg:#21262d}}
*{box-sizing:border-box}
html{color-scheme:light dark}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1280px;margin:0 auto;padding:40px 32px 72px}
h1{font-size:26px;line-height:1.25;margin:0 0 6px}
.lead{margin:0;color:var(--muted);font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.toolbar{display:flex;align-items:center;gap:12px;margin:24px 0 14px;min-width:0}
.search{flex:0 1 360px;min-width:200px}
.search input{width:100%;height:36px;padding:0 12px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--fg);font:inherit}
.search input::placeholder{color:var(--muted)}
.search input:focus{outline:2px solid var(--accent);outline-offset:1px;border-color:transparent}
.button,.link{height:36px;display:inline-flex;align-items:center;padding:0 14px;border-radius:8px;font-size:13px;text-decoration:none;white-space:nowrap}
.button{background:var(--accent);color:#fff}
.link{color:var(--accent);border:1px solid var(--line)}
.toolbar-meta{margin-left:auto;color:var(--muted);font-size:13px;font-variant-numeric:tabular-nums;white-space:nowrap}
.table{border-top:1px solid var(--line-strong)}
.thead,.tr{display:grid;grid-template-columns:var(--cols);column-gap:var(--gap);align-items:center}
.thead{position:sticky;top:0;z-index:2;height:36px;background:var(--bg);color:var(--muted);font-size:12px;font-weight:600;letter-spacing:.03em;border-bottom:1px solid var(--line)}
.thead span{white-space:nowrap}
.head-num{text-align:right}
.tr{height:var(--row);padding:0 10px;margin:0 -10px;border-bottom:1px solid var(--line);border-radius:6px;color:inherit;text-decoration:none;overflow:hidden}
.tr.group-start{border-top:1px solid var(--line-strong)}
.tr:hover{background:var(--card)}
.tr[hidden]{display:none}
.td{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.repo{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:var(--muted)}
.branch{display:flex;align-items:center;gap:8px;min-width:0}
.branch-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;font-weight:600}
.commit{display:flex;flex-direction:column;justify-content:center;gap:2px;min-width:0}
.subject{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px}
.commit-meta{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted);font-size:12px}
.commit-meta code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:var(--fg)}
.num{text-align:right;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;font-size:13px;white-space:nowrap}
.num .arrow{font-size:11px;margin-right:1px}
.num .up{color:var(--ok)}
.num .down{color:var(--warn)}
.state{display:flex;align-items:center;justify-content:flex-end;gap:6px}
.tag{display:inline-flex;align-items:center;justify-content:center;height:24px;border:1px solid var(--line);border-radius:999px;background:var(--tag-bg);font-size:12px;line-height:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tag-detached{flex:0 0 72px;width:72px;color:var(--muted);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px}
.tag-dirty{width:96px;color:var(--warn);border-color:currentColor;background:transparent}
.tag-none{width:96px;color:var(--muted);border-color:transparent;background:transparent}
.error-row{color:var(--warn)}
.empty{margin-top:12px;padding:28px 24px;border:1px dashed var(--line-strong);border-radius:10px;color:var(--muted);font-size:14px}
.empty code{color:var(--fg)}
.error{color:#b3261e;margin:0 0 16px}
.note{margin:18px 0 0;color:var(--muted);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.note code{color:var(--fg)}
@media (max-width:1199px){
  :root{--cols:136px 220px minmax(220px,1fr) 90px 90px 116px;--gap:12px}
  main{padding:32px 20px 64px}
  h1{font-size:22px}
}
@media (max-width:820px){
  .thead{display:none}
  .tr{grid-template-columns:minmax(0,1fr);height:auto;row-gap:8px;padding:14px 6px}
  .td{white-space:normal;overflow:visible;text-overflow:clip}
  .branch-name,.subject,.commit-meta,.lead,.note{white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere}
  .num{text-align:left}
  .state{justify-content:flex-start}
  .toolbar{flex-wrap:wrap}
  .search{flex:1 1 100%;max-width:none}
  .toolbar-meta{margin-left:0}
}
</style>
</head>
<body><main>
<header>
  <h1>{{.Title}}</h1>
  <p class="lead">点击分支进入同一个端口的 diff 工作台。根目录：<code>{{.Root}}</code></p>
</header>
<section class="toolbar" aria-label="工具">
  <label class="search"><input id="filter" type="search" placeholder="筛选仓库、分支、路径或提交" aria-label="筛选分支"></label>
  <a class="button" href="?refresh=1">重新扫描</a>
  <a class="link" href="api/repos.json">JSON</a>
  <span class="toolbar-meta" id="count">{{.Count}} 个分支</span>
</section>
{{if .Error}}<p class="error">{{.Error}}</p>{{end}}
{{if .Branches}}<div class="table" role="table" aria-label="目录里的分支">
  <div class="thead" role="row">
    <span role="columnheader">仓库</span>
    <span role="columnheader">分支</span>
    <span role="columnheader">最后提交</span>
    <span role="columnheader" class="head-num">领先/落后</span>
    <span role="columnheader" class="head-num">改动文件</span>
    <span role="columnheader" class="head-num">工作区</span>
  </div>
  {{range .Branches}}{{if .Error}}
  <div class="tr error-row" role="row" data-search="{{.Repo}} {{.Branch}} {{.Path}} {{.Error}}">
    <span class="td repo" title="{{.Repo}}">{{if .Repo}}{{.Repo}}{{else}}—{{end}}</span>
    <span class="td branch"><span class="branch-name" title="{{.Branch}}">{{if .Branch}}{{.Branch}}{{else}}—{{end}}</span></span>
    <span class="td commit"><span class="subject" title="{{.Error}}">{{.Error}}</span><span class="commit-meta" title="{{.Path}}">{{.Path}}</span></span>
    <span class="td num">—</span>
    <span class="td num">—</span>
    <span class="td state"><span class="tag tag-none">—</span></span>
  </div>
  {{else}}<a class="tr{{if .GroupStart}} group-start{{end}}" role="row" href="wt/{{.ID}}/" data-repo="{{.Repo}}" data-search="{{.Repo}} {{.Branch}} {{.Path}} {{.Subject}} {{.Commit}}">
    <span class="td repo" title="{{.Repo}}">{{if .Repo}}{{.Repo}}{{else}}—{{end}}</span>
    <span class="td branch"><span class="branch-name" title="{{.Branch}}">{{if .Branch}}{{.Branch}}{{else}}—{{end}}</span>{{if .Detached}}<span class="tag tag-detached">detached</span>{{end}}</span>
    <span class="td commit">
      <span class="subject" title="{{.Subject}}">{{if .Subject}}{{.Subject}}{{else}}—{{end}}</span>
      <span class="commit-meta" title="{{if .Commit}}{{.Commit}}{{else}}—{{end}} · {{if .CommittedAt}}{{datetime .CommittedAt}}{{else}}—{{end}} · {{.Path}}">{{if .Commit}}<code>{{.Commit}}</code>{{else}}—{{end}} · {{if .CommittedAt}}{{ago .CommittedAt}}{{else}}—{{end}} · {{.Path}}</span>
    </span>
    <span class="td num" title="基线 {{if .Base}}{{.Base}}{{else}}—{{end}}">{{if .Base}}<span class="up">↑</span>{{.Ahead}} <span class="down">↓</span>{{.Behind}}{{else}}—{{end}}</span>
    <span class="td num" title="相对基线改动的文件数">{{.Changed}}</span>
    <span class="td state">{{if gt .Dirty 0}}<span class="tag tag-dirty" title="{{.Dirty}} 个未提交文件">未提交 {{.Dirty}}</span>{{else}}<span class="tag tag-none">—</span>{{end}}</span>
  </a>{{end}}{{end}}
</div>{{else}}<p class="empty">这个目录下没有 Git 仓库或 worktree。<br>检查路径 <code>{{.Root}}</code>，或确认目录里有 <code>.git</code>。扫描深度最多 4 层；隐藏目录会被跳过。</p>{{end}}
<p class="note">根目录：<code>{{.Root}}</code> · 共 {{.Count}} 个分支</p>
<script>
(() => {
  const input = document.getElementById('filter');
  const count = document.getElementById('count');
  const rows = Array.from(document.querySelectorAll('.tr[data-search]'));
  if (!input || !count || rows.length === 0) return;
  const total = rows.length;
  const apply = () => {
    const query = input.value.trim().toLowerCase();
    let visible = 0;
    let previous = null;
    for (const row of rows) {
      const hit = !query || row.dataset.search.toLowerCase().includes(query);
      row.hidden = !hit;
      if (!hit) continue;
      visible += 1;
      const repo = row.dataset.repo || '';
      row.classList.toggle('group-start', previous !== null && repo !== previous);
      previous = repo;
    }
    count.textContent = query ? visible + ' / ' + total + ' 个分支' : total + ' 个分支';
  };
  input.addEventListener('input', apply);
})();
</script>
</main></body></html>`
