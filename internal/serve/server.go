// Package serve provides the diff workbench API and embedded frontend.
package serve

import (
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/wlingze/intentflow/internal/contract"
	"github.com/wlingze/intentflow/internal/diag"
	"github.com/wlingze/intentflow/internal/reviewflow"
	"github.com/wlingze/intentflow/internal/updatecheck"
)

// Config 描述一个只读的 diff 工作台。评审状态由浏览器保存，服务端不落盘。
type Config struct {
	Host string
	Port int
	// APIOnly serves /api/v1 JSON without the embedded frontend.
	APIOnly bool
	// APIVersion is the reported binary version in /api/v1/health.
	APIVersion string
	DistDir    string
	DistFS     fs.FS
	Payload    func() contract.Payload
	Revisions  func() (contract.RevisionList, error)
	Load       func(string) (contract.Payload, error)
	// Sync reports the local watcher state. Nil hides the status endpoint.
	Sync func() any
	// WriteFile persists an edited worktree file. Nil disables full-file editing.
	WriteFile func(path string, content []byte) error
	// OpenBrowser 在终端里启动时自动打开工作台；无图形环境时静默跳过。
	OpenBrowser bool
	// Submission 非空时启用审阅提交：页面可提交一次，SSE 跟踪在线页面。
	Submission *reviewflow.Waiter
	// Ready 在监听成功后调用，用于写 ready 文件。
	Ready func(urls []string, port int)
	// Stop 关闭时优雅停止 HTTP 服务。
	Stop <-chan struct{}
	// Out 接收人类日志；默认 os.Stdout。JSON 模式传 stderr。
	Out io.Writer
	// Log 接收 /api 访问日志；默认与 Out 相同。
	Log io.Writer
	// Shutdown 非空时页面可以 POST /api/shutdown 优雅停止服务。
	Shutdown *Shutdown
	// Watcher 非空时 /api/events 推送工作区变化，页面据此刷新 diff。
	Watcher *Watcher
	// Build 是当前进程的构建信息；写进 capabilities.build，页面在 SSE
	// 重连后用它判断服务是否已经换了二进制。
	Build Build
	// BuildWatcher 非空时 /api/events 推送 server-updated，提示磁盘上的
	// 可执行文件已被重新构建。
	BuildWatcher *BuildWatcher
	// Version 非空时 /api/payload 用它做字节缓存与 ETag：版本没变就复用
	// 上次序列化的 JSON，并让 If-None-Match 直接拿到 304。
	Version func() string
	// Update 非空时 /api/update 返回最新版本状态；静态导出没有该接口。
	Update func() updatecheck.Status
	// File 非空时 /api/file 返回文件原始字节，供图片预览使用。补丁模式
	// 没有仓库内容，保持为空，页面回退到文本视图。
	File FileLoader
}

// payloadBytes 缓存默认 revision 的序列化结果与 ETag。
// 页面自动刷新时内容常常没变，复用 body 可以少一次 JSON 序列化与 gzip。
type payloadBytes struct {
	mu      sync.Mutex
	version string
	etag    string
	body    []byte
}

func (c *payloadBytes) get(version string, build func() ([]byte, error)) ([]byte, string, error) {
	if version != "" {
		c.mu.Lock()
		if c.version == version && c.body != nil {
			body, etag := c.body, c.etag
			c.mu.Unlock()
			return body, etag, nil
		}
		c.mu.Unlock()
	}
	body, err := build()
	if err != nil {
		return nil, "", err
	}
	sum := sha256.Sum256(body)
	etag := `"` + hex.EncodeToString(sum[:8]) + `"`
	if version != "" {
		c.mu.Lock()
		c.version, c.etag, c.body = version, etag, body
		c.mu.Unlock()
	}
	return body, etag, nil
}

// etagMatch 兼容 If-None-Match 的列表与弱校验写法。
func etagMatch(header, etag string) bool {
	for _, candidate := range strings.Split(header, ",") {
		candidate = strings.TrimSpace(candidate)
		candidate = strings.TrimPrefix(candidate, "W/")
		if candidate == etag || candidate == "*" {
			return true
		}
	}
	return false
}

func NewHandler(cfg Config) (http.Handler, error) {
	if cfg.APIOnly {
		return newAPIHandler(cfg)
	}
	dist, err := distFS(cfg)
	if err != nil {
		return nil, err
	}
	if _, err := fs.Stat(dist, "index.html"); err != nil {
		return nil, fmt.Errorf("二进制里没有前端产物；先运行 scripts/build.sh")
	}
	mux := http.NewServeMux()
	withState := func(p contract.Payload) contract.Payload {
		p.Submission = contract.SubmissionState{Enabled: cfg.Submission != nil}
		// 页面根据 capabilities 决定显不显示「关闭服务」，以及要不要连 SSE。
		// 静态导出没有这些能力，字段为 nil。
		if cfg.Shutdown != nil || cfg.Watcher != nil {
			p.Capabilities = &contract.Capabilities{Shutdown: cfg.Shutdown != nil, Watch: cfg.Watcher != nil, Build: cfg.Build.ID}
		}
		return p
	}
	payloadCache := &payloadBytes{}
	payloadHandler := func(w http.ResponseWriter, r *http.Request) {
		var p contract.Payload
		revision := r.URL.Query().Get("revision")
		if revision != "" {
			if cfg.Load == nil {
				writeError(w, 400, "当前比较不支持切换 revision")
				return
			}
			next, err := cfg.Load(revision)
			if err != nil {
				writeError(w, 400, err.Error())
				return
			}
			p = next
		} else {
			p = cfg.Payload()
		}
		p = withState(p)
		// 显式 revision 每次重建，不做跨请求缓存；默认 revision 用内容版本。
		version := ""
		if cfg.Version != nil && revision == "" {
			version = cfg.Version()
		}
		body, etag, err := payloadCache.get(version, func() ([]byte, error) {
			return json.Marshal(p)
		})
		if err != nil {
			writeError(w, 500, err.Error())
			return
		}
		header := w.Header()
		header.Set("Content-Type", "application/json; charset=utf-8")
		header.Set("Cache-Control", "no-store")
		header.Set("ETag", etag)
		if etagMatch(r.Header.Get("If-None-Match"), etag) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(body)
	}
	// The .json names are what a static export writes next to index.html.
	mux.HandleFunc("GET /api/payload", payloadHandler)
	mux.HandleFunc("GET /api/payload.json", payloadHandler)
	revisionsHandler := func(w http.ResponseWriter, r *http.Request) {
		if cfg.Revisions == nil {
			writeJSON(w, 200, contract.RevisionList{Revisions: []contract.Revision{}})
			return
		}
		list, err := cfg.Revisions()
		if err != nil {
			writeError(w, 500, err.Error())
			return
		}
		writeJSON(w, 200, list)
	}
	mux.HandleFunc("GET /api/revisions", revisionsHandler)
	mux.HandleFunc("GET /api/revisions.json", revisionsHandler)
	mux.HandleFunc("GET /api/file", fileHandler(cfg.File))
	mux.HandleFunc("GET /api/sync", func(w http.ResponseWriter, r *http.Request) {
		if cfg.Sync == nil {
			writeJSON(w, 200, map[string]any{"state": "synced"})
			return
		}
		writeJSON(w, 200, cfg.Sync())
	})
	mux.HandleFunc("PUT /api/v1/file", fileWriteHandler(cfg))
	mux.HandleFunc("POST /api/submission", func(w http.ResponseWriter, r *http.Request) {
		if cfg.Submission == nil {
			writeError(w, 404, "当前工作台不接受提交；用 intentflow review --wait 启动")
			return
		}
		var req contract.ReviewSubmission
		if err := decode(w, r, &req); err != nil {
			writeError(w, 400, err.Error())
			return
		}
		current := cfg.Payload().Session.Context
		if req.ComparisonId == "" || req.ComparisonId != current.ComparisonId {
			writeError(w, 409, "比较范围已变化，请刷新页面后再提交")
			return
		}
		switch req.Action {
		case contract.Cancel:
			if !cfg.Submission.Cancel(reviewflow.ReasonUser, "用户取消了审阅") {
				writeError(w, 409, "本次审阅已结束")
				return
			}
			writeJSON(w, 200, contract.SubmissionResponse{Status: contract.Cancelled})
			flush(w)
		case contract.Submit:
			sub, err := reviewflow.FromRequest(req)
			if err != nil {
				writeError(w, 400, err.Error())
				return
			}
			if !cfg.Submission.Submit(sub) {
				writeError(w, 409, "本次审阅已结束")
				return
			}
			writeJSON(w, 200, contract.SubmissionResponse{Status: contract.Submitted})
			flush(w)
		default:
			writeError(w, 400, fmt.Sprintf("未知 action %q", req.Action))
		}
	})
	if cfg.Shutdown != nil {
		mux.HandleFunc("POST /api/shutdown", shutdownHandler(cfg.Shutdown))
	}
	if cfg.Update != nil {
		updateHandler := func(w http.ResponseWriter, r *http.Request) {
			writeJSON(w, 200, cfg.Update())
		}
		mux.HandleFunc("GET /api/update", updateHandler)
		mux.HandleFunc("GET /api/update.json", updateHandler)
	}
	mux.HandleFunc("GET /api/events", func(w http.ResponseWriter, r *http.Request) {
		serveEvents(w, r, cfg)
	})
	mux.Handle("/", spaHandler(dist))
	return gzipMiddleware(mux), nil
}

// serveEvents 同时服务两件事：审阅模式的页面在线状态，以及本地工作区
// 变化。SSE 不能被 gzip 包，否则事件会卡在压缩缓冲区里；gzipMiddleware
// 对这条路径直接放行。
func serveEvents(w http.ResponseWriter, r *http.Request, cfg Config) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, 500, "当前连接不支持流式响应")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(200)
	_, _ = io.WriteString(w, "retry: 1000\n\n")
	flusher.Flush()
	// 每次连接都先报一次当前构建：页面在断线重连后拿这个 ID 和加载时
	// 的 ID 比较，不同就说明服务换了二进制，自动重新加载前端产物。
	if cfg.BuildWatcher != nil {
		if !writeEvent(w, flusher, "build", cfg.BuildWatcher.Current()) {
			return
		}
	}
	var submissionDone <-chan struct{}
	if cfg.Submission != nil {
		cfg.Submission.ClientConnected()
		defer cfg.Submission.ClientDisconnected()
		submissionDone = cfg.Submission.Done()
	}
	var changes <-chan struct{}
	if cfg.Watcher != nil {
		var unsubscribe func()
		changes, unsubscribe = cfg.Watcher.Subscribe()
		defer unsubscribe()
	}
	var builds <-chan Build
	if cfg.BuildWatcher != nil {
		var unsubscribe func()
		builds, unsubscribe = cfg.BuildWatcher.Subscribe()
		defer unsubscribe()
	}
	// net/http only notices a dead SSE client on the next write. CloseNotify
	// fires on the socket close, so a closed tab cancels promptly.
	var closed <-chan bool
	if notifier, ok := w.(http.CloseNotifier); ok {
		closed = notifier.CloseNotify()
	}
	// 审阅模式用短心跳维持页面在线；普通模式只保活连接。
	interval := 15 * time.Second
	if cfg.Submission != nil {
		interval = 2 * time.Second
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-closed:
			return
		case <-submissionDone:
			return
		case <-cfg.Shutdown.Done():
			return
		case <-ticker.C:
			if _, err := io.WriteString(w, ": ping\n\n"); err != nil {
				return
			}
			flusher.Flush()
		case <-changes:
			if _, err := io.WriteString(w, "event: repo-changed\ndata: {\"type\":\"repo-changed\"}\n\n"); err != nil {
				return
			}
			flusher.Flush()
		case build := <-builds:
			if !writeEvent(w, flusher, "server-updated", build) {
				return
			}
		}
	}
}

// writeEvent 写一条 SSE 事件并立即 flush。返回 false 表示连接已断开。
func writeEvent(w io.Writer, flusher http.Flusher, name string, data any) bool {
	raw, err := json.Marshal(data)
	if err != nil {
		return false
	}
	if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", name, raw); err != nil {
		return false
	}
	flusher.Flush()
	return true
}

// 12 MB 的 payload 会拖慢局域网首屏；JSON 与静态文本用 gzip 传输。
// 图片、字体与已压缩内容跳过，避免无意义的重编码。
type gzipResponseWriter struct {
	http.ResponseWriter
	writer *gzip.Writer
	wrote  bool
	plain  bool
}

func (g *gzipResponseWriter) WriteHeader(status int) {
	if g.wrote {
		return
	}
	g.wrote = true
	contentType := g.Header().Get("Content-Type")
	// 304 没有正文：不能声明 gzip，也不该让 Close 写一个空的 gzip 流。
	// 图片、字体同理直接透传。
	if status == http.StatusNotModified || g.Header().Get("Content-Encoding") != "" || strings.HasPrefix(contentType, "image/") || strings.HasPrefix(contentType, "font/") {
		g.plain = true
		g.ResponseWriter.WriteHeader(status)
		return
	}
	g.Header().Del("Content-Length")
	g.Header().Set("Content-Encoding", "gzip")
	g.Header().Add("Vary", "Accept-Encoding")
	g.ResponseWriter.WriteHeader(status)
}

func (g *gzipResponseWriter) Write(data []byte) (int, error) {
	if !g.wrote {
		g.WriteHeader(http.StatusOK)
	}
	if g.plain {
		return g.ResponseWriter.Write(data)
	}
	return g.writer.Write(data)
}

// Flush 让一次性响应（submission、shutdown）在服务关闭前写完。
func (g *gzipResponseWriter) Flush() {
	if !g.wrote {
		g.WriteHeader(http.StatusOK)
	}
	if !g.plain {
		_ = g.writer.Flush()
	}
	if flusher, ok := g.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}

func gzipMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodHead || !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") || strings.HasSuffix(r.URL.Path, "/api/events") {
			next.ServeHTTP(w, r)
			return
		}
		gw := &gzipResponseWriter{ResponseWriter: w, writer: gzip.NewWriter(w)}
		next.ServeHTTP(gw, r)
		// 透传的响应没走 gzip writer；Close 只用于收尾真正压缩过的正文。
		if gw.wrote && !gw.plain {
			_ = gw.writer.Close()
		}
	})
}

func decode(w http.ResponseWriter, r *http.Request, dst any) error {
	defer r.Body.Close()
	r.Body = http.MaxBytesReader(w, r.Body, 16<<20)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return err
	}
	if err := dec.Decode(new(any)); err != io.EOF {
		return errors.New("JSON 后有多余内容")
	}
	return nil
}

// Port 0 lets the kernel atomically reserve a free port.
func Listen(cfg Config) error {
	handler, err := NewHandler(cfg)
	if err != nil {
		return err
	}
	// 服务返回后不再有页面订阅；显式结束轮询协程。
	if cfg.Watcher != nil {
		defer cfg.Watcher.Stop()
	}
	title := "review 工作台"
	if cfg.APIOnly {
		title = "headless API"
	}
	return listenServe(cfg.Host, cfg.Port, cfg.OpenBrowser, handler, title, cfg.Out, cfg.Log, cfg.Ready, cfg.Stop, cfg.Shutdown)
}

// listen shares socket, URL and browser handling between one-diff and
// multi-PR modes.
func listen(host string, port int, open bool, handler http.Handler, title string, shutdown *Shutdown) error {
	return listenServe(host, port, open, handler, title, nil, nil, nil, nil, shutdown)
}

func listenServe(host string, port int, open bool, handler http.Handler, title string, out, logOut io.Writer, ready func([]string, int), stop <-chan struct{}, shutdown *Shutdown) error {
	// 解析已完成，服务进入空闲等待；看门狗不应把「没有请求」当成卡住。
	diag.Idle("serve")
	if host == "" {
		host = "0.0.0.0"
	}
	ln, err := net.Listen("tcp", net.JoinHostPort(host, fmt.Sprint(port)))
	if err != nil {
		return fmt.Errorf("监听失败: %w", err)
	}
	actual := ln.Addr().(*net.TCPAddr).Port
	urls := accessURLs(host, actual)
	if out == nil {
		out = os.Stdout
	}
	fmt.Fprintln(out, title+":")
	for _, url := range urls {
		fmt.Fprintln(out, "  "+url)
	}
	fmt.Fprintln(out, "端口:", actual)
	if logOut == nil {
		logOut = out
	}
	server := &http.Server{Handler: logRequests(handler, logOut)}
	served := make(chan error, 1)
	go func() { served <- server.Serve(ln) }()
	if ready != nil {
		ready(urls, actual)
	}
	if open {
		go openBrowser(urls[0])
	}
	// 主动关闭时先停止接收新连接，再等处理中的请求结束。超时后强制
	// Close，保证命令一定能返回，不会被长连接拖住。
	drain := func() error {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := server.Shutdown(ctx); err != nil {
			_ = server.Close()
		}
		return normalizeServeError(<-served)
	}
	select {
	case err := <-served:
		return normalizeServeError(err)
	case <-stop:
		err := drain()
		fmt.Fprintln(out, "· 服务已关闭")
		return err
	case <-shutdown.Done():
		err := drain()
		fmt.Fprintln(out, "· 服务已关闭")
		return err
	}
}

func normalizeServeError(err error) error {
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

func accessURLs(host string, port int) []string {
	add := func(ip string) string { return "http://" + net.JoinHostPort(ip, fmt.Sprint(port)) }
	switch host {
	case "", "0.0.0.0", "::":
		out := []string{add("127.0.0.1")}
		for _, ip := range localIPv4() {
			out = append(out, add(ip))
		}
		return out
	default:
		return []string{add(host)}
	}
}

func localIPv4() []string {
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return nil
	}
	seen := map[string]bool{}
	var out []string
	for _, addr := range addrs {
		ipnet, ok := addr.(*net.IPNet)
		if !ok || ipnet.IP.To4() == nil || ipnet.IP.IsLoopback() {
			continue
		}
		ip := ipnet.IP.String()
		if !seen[ip] {
			seen[ip] = true
			out = append(out, ip)
		}
	}
	return out
}

// openBrowser 打开默认浏览器。
//
// Windows 上没有 DISPLAY，之前的实现直接 return，用户看不到页面，
// 很容易以为「解析卡住」。这里按 GOOS 选择系统启动器。
func openBrowser(url string) {
	name, args, ok := browserCommand(runtime.GOOS, url)
	if !ok {
		diag.Debugf("没有可用的浏览器启动器 os=%s", runtime.GOOS)
		return
	}
	cmd := exec.Command(name, args...)
	cmd.Stdout, cmd.Stderr = nil, nil
	if err := cmd.Start(); err != nil {
		diag.Warnf("启动浏览器失败 os=%s name=%s err=%v", runtime.GOOS, name, err)
		return
	}
	go func() { _ = cmd.Wait() }()
	diag.Debugf("已请求打开浏览器 os=%s name=%s url=%s", runtime.GOOS, name, url)
}

// browserCommand 把平台映射成启动器。纯函数，便于测试。
func browserCommand(goos, url string) (string, []string, bool) {
	switch goos {
	case "windows":
		return "rundll32.exe", []string{"url.dll,FileProtocolHandler", url}, true
	case "darwin":
		return "open", []string{url}, true
	default:
		return "xdg-open", []string{url}, true
	}
}

func distFS(cfg Config) (fs.FS, error) {
	if cfg.DistDir != "" {
		info, err := os.Stat(cfg.DistDir)
		if err != nil || !info.IsDir() {
			return nil, fmt.Errorf("--dist 目录不存在: %s", cfg.DistDir)
		}
		return os.DirFS(cfg.DistDir), nil
	}
	if cfg.DistFS == nil {
		return nil, fmt.Errorf("没有前端产物；先运行 scripts/build.sh")
	}
	return cfg.DistFS, nil
}

func spaHandler(dist fs.FS) http.Handler {
	files := http.FileServer(http.FS(dist))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rel := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		if rel == "" || rel == "." {
			serveIndex(w, r, dist)
			return
		}
		if info, err := fs.Stat(dist, rel); err == nil && !info.IsDir() {
			files.ServeHTTP(w, r)
			return
		}
		if strings.HasPrefix(rel, "api/") || path.Ext(rel) != "" {
			http.NotFound(w, r)
			return
		}
		serveIndex(w, r, dist)
	})
}
func serveIndex(w http.ResponseWriter, r *http.Request, dist fs.FS) {
	raw, err := fs.ReadFile(dist, "index.html")
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write(raw)
}
func logRequests(next http.Handler, out io.Writer) http.Handler {
	if out == nil {
		out = os.Stdout
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		next.ServeHTTP(w, r)
		if strings.Contains(r.URL.Path, "/api/") {
			fmt.Fprintf(out, "  %s %s %s\n", r.Method, r.URL.Path, time.Since(start).Round(time.Millisecond))
		}
	})
}
func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

func flush(w http.ResponseWriter) {
	if flusher, ok := w.(http.Flusher); ok {
		flusher.Flush()
	}
}
