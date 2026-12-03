package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/wlingze/intentflow/internal/monitor"
	"github.com/wlingze/intentflow/internal/serve"
)

// Exit codes are part of the skill contract: a bot can branch on them.
const (
	watchExitUsage       = 2
	watchExitNotFound    = 3
	watchExitUnreachable = 4
	watchExitValidation  = 5
)

const watchDefaultAddr = "http://127.0.0.1:18123"

type watchFailure struct {
	code    int
	message string
}

func (e *watchFailure) Error() string { return e.message }

func watchFail(code int, format string, args ...any) error {
	return &watchFailure{code: code, message: fmt.Sprintf(format, args...)}
}

func runWatch(args []string) error {
	if len(args) == 0 {
		watchUsage(os.Stdout)
		return nil
	}
	if args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		watchUsage(os.Stdout)
		return nil
	}
	command, rest := args[0], args[1:]
	switch command {
	case "list":
		return runWatchList(rest)
	case "add":
		return runWatchFollow(rest, true)
	case "remove":
		return runWatchFollow(rest, false)
	case "pin":
		return runWatchPin(rest)
	case "note":
		return runWatchNote(rest)
	case "notes":
		return runWatchNotes(rest)
	case "status":
		return runWatchStatus(rest)
	case "report":
		return runWatchReport(rest)
	default:
		return watchFail(watchExitUsage, "未知子命令 %q；可用 list/add/remove/pin/note/notes/status/report", command)
	}
}

func watchUsage(w io.Writer) {
	fmt.Fprint(w, `intentflow watch — 监控目录里的分支与 PR

  先启动服务：
    intentflow dirindex --dir ~/Developer/work --host 0.0.0.0 --port 18123

  然后从任意目录读取或写入：
    intentflow watch status
    intentflow watch list --sort attention
    intentflow watch list --json --pending
    intentflow watch add <项目> --by bot-a
    intentflow watch pin <项目>
    intentflow watch note <项目> --by bot-a --body "先看权限位"
    intentflow watch notes <项目>
    intentflow watch report --out daily.md --webhook-url https://im.example/hook

  <项目> 可以是 12 位 id、repo/branch、分支名或 worktree 路径；
  匹配到多个时命令失败并列出候选，不会猜。

  --addr <url>     服务地址；默认 $INTENTFLOW_URL 或 http://127.0.0.1:18123
  --json           输出 JSON；list/notes 里的每一项都带 intentflow_url 与 github_url
  --timeout <时长> 请求超时；默认 10s
  --by <名字>      关注者/备注署名；默认 $INTENTFLOW_ACTOR、$USER 或 local
  --max-stale <时长> status/report 的陈旧阈值；默认 5m；0 关闭

  退出码：0 成功；2 用法；3 未找到/歧义/数据陈旧；4 服务不可达；5 校验失败
`)
}

type watchGlobal struct {
	addr    string
	json    bool
	timeout time.Duration
	actor   string
}

func newWatchFlagSet(name string, global *watchGlobal) *flag.FlagSet {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	fs.StringVar(&global.addr, "addr", "", "服务地址")
	fs.BoolVar(&global.json, "json", false, "输出 JSON")
	fs.DurationVar(&global.timeout, "timeout", 10*time.Second, "请求超时")
	fs.StringVar(&global.actor, "by", "", "关注者/备注署名")
	return fs
}

func (g watchGlobal) client() (*watchClient, error) {
	addr := strings.TrimSpace(g.addr)
	if addr == "" {
		addr = strings.TrimSpace(os.Getenv("INTENTFLOW_URL"))
	}
	if addr == "" {
		addr = watchDefaultAddr
	}
	if !strings.Contains(addr, "://") {
		addr = "http://" + addr
	}
	parsed, err := url.Parse(addr)
	if err != nil || parsed.Host == "" {
		return nil, watchFail(watchExitUsage, "--addr 不是合法地址: %q", addr)
	}
	return &watchClient{base: strings.TrimRight(parsed.String(), "/"), http: &http.Client{Timeout: g.timeout}}, nil
}

func (g watchGlobal) actorName() string {
	for _, candidate := range []string{g.actor, os.Getenv("INTENTFLOW_ACTOR"), os.Getenv("USER"), "local"} {
		if value := strings.TrimSpace(candidate); value != "" {
			return value
		}
	}
	return "local"
}

type watchClient struct {
	base string
	http *http.Client
}

type apiFailure struct {
	status  int
	code    string
	message string
}

func (e *apiFailure) Error() string {
	if e.code != "" {
		return e.code + ": " + e.message
	}
	return e.message
}

func (c *watchClient) do(ctx context.Context, method, path string, query url.Values, body, out any) error {
	target := c.base + path
	if len(query) > 0 {
		target += "?" + query.Encode()
	}
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return watchFail(watchExitUsage, "编码请求: %v", err)
		}
		reader = bytes.NewReader(raw)
	}
	request, err := http.NewRequestWithContext(ctx, method, target, reader)
	if err != nil {
		return watchFail(watchExitUsage, "构造请求: %v", err)
	}
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := c.http.Do(request)
	if err != nil {
		return watchFail(watchExitUnreachable,
			"无法连接 %s：%v\n先启动：intentflow dirindex --dir <目录> --host 0.0.0.0 --port 18123", c.base, err)
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(response.Body, 4<<20))
	if err != nil {
		return watchFail(watchExitUnreachable, "读取响应: %v", err)
	}
	if response.StatusCode >= 400 {
		failure := &apiFailure{status: response.StatusCode}
		var envelope struct {
			Error struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal(raw, &envelope) == nil && envelope.Error.Code != "" {
			failure.code, failure.message = envelope.Error.Code, envelope.Error.Message
		} else {
			failure.code = fmt.Sprintf("http_%d", response.StatusCode)
			failure.message = strings.TrimSpace(string(raw))
			if failure.message == "" {
				failure.message = response.Status
			}
		}
		return failure
	}
	if out != nil {
		if err := json.Unmarshal(raw, out); err != nil {
			return watchFail(watchExitUnreachable, "解析响应: %v", err)
		}
	}
	return nil
}

func watchExitFor(err error) error {
	if err == nil {
		return nil
	}
	var failure *watchFailure
	if errors.As(err, &failure) {
		return failure
	}
	var api *apiFailure
	if errors.As(err, &api) {
		code := watchExitUnreachable
		switch {
		case api.status == http.StatusNotFound:
			code = watchExitNotFound
		case api.status >= 400 && api.status < 500:
			code = watchExitValidation
		}
		return &watchFailure{code: code, message: api.Error()}
	}
	return err
}

type watchItem struct {
	serve.DirBranch
	IntentflowURL string `json:"intentflow_url"`
}

func workbenchURL(base, id string) string {
	return strings.TrimRight(base, "/") + "/wt/" + url.PathEscape(id) + "/"
}

func toWatchItem(base string, row serve.DirBranch) watchItem {
	return watchItem{DirBranch: row, IntentflowURL: workbenchURL(base, row.ID)}
}

func (item watchItem) project() string {
	if item.Repo == "" {
		return item.Branch
	}
	return item.Repo + "/" + item.Branch
}

func (item watchItem) links() string {
	github := item.GitHubURL
	if github == "" {
		github = "—"
	}
	return fmt.Sprintf("  工作台: %s\n  GitHub: %s", item.IntentflowURL, github)
}

func ageLabel(at time.Time) string {
	if at.IsZero() || at.Year() < 2000 {
		return "—"
	}
	seconds := int(time.Since(at).Seconds())
	if seconds < 0 {
		seconds = 0
	}
	switch {
	case seconds < 60:
		return fmt.Sprintf("%ds 前", seconds)
	case seconds < 3600:
		return fmt.Sprintf("%dm 前", seconds/60)
	case seconds < 86400:
		return fmt.Sprintf("%dh 前", seconds/3600)
	default:
		return fmt.Sprintf("%d 天前", seconds/86400)
	}
}

func clockLabel(at time.Time) string {
	if at.IsZero() || at.Year() < 2000 {
		return "—"
	}
	return at.Local().Format("2006-01-02 15:04:05")
}

func rowActivity(row serve.DirBranch) time.Time {
	if !row.LastActivity.IsZero() {
		return row.LastActivity
	}
	return row.CommittedAt
}

type watchListOptions struct {
	sort     string
	query    string
	pinned   bool
	pending  bool
	page     int
	pageSize int
	since    string
}

type watchListResponse struct {
	Root       string              `json:"root"`
	Title      string              `json:"title,omitempty"`
	Sort       string              `json:"sort"`
	Page       int                 `json:"page"`
	PageSize   int                 `json:"page_size"`
	Total      int                 `json:"total"`
	TotalPages int                 `json:"total_pages"`
	Counts     serve.MonitorCounts `json:"counts"`
	Items      []watchItem         `json:"items"`
	Scanning   bool                `json:"scanning"`
	ScannedAt  time.Time           `json:"scanned_at"`
	Error      string              `json:"error,omitempty"`
}

func runWatchList(args []string) error {
	args = reorderWatchArgs(args, map[string]bool{"addr": true, "timeout": true, "by": true, "sort": true, "query": true, "page": true, "page-size": true, "since": true})
	var global watchGlobal
	fs := newWatchFlagSet("intentflow watch list", &global)
	var options watchListOptions
	fs.StringVar(&options.sort, "sort", "activity", "排序：activity|name|attention")
	fs.StringVar(&options.query, "query", "", "筛选仓库、分支、路径或提交")
	fs.BoolVar(&options.pinned, "pinned", false, "只看置顶")
	fs.BoolVar(&options.pending, "pending", false, "只看待 review；已合并与读取失败的行会被剔除")
	fs.IntVar(&options.page, "page", 1, "页码")
	fs.IntVar(&options.pageSize, "page-size", 50, "每页行数，最大 200")
	fs.StringVar(&options.since, "since", "", "只看该时间之后有活动的行（RFC3339）")
	if err := fs.Parse(args); err != nil {
		return watchFail(watchExitUsage, "%v", err)
	}
	client, err := global.client()
	if err != nil {
		return err
	}
	query := url.Values{}
	query.Set("sort", options.sort)
	query.Set("page", fmt.Sprint(options.page))
	query.Set("page_size", fmt.Sprint(options.pageSize))
	if options.query != "" {
		query.Set("q", options.query)
	}
	if options.pinned {
		query.Set("pinned", "1")
	}
	if options.pending {
		query.Set("pending", "1")
	}
	if options.since != "" {
		query.Set("since", options.since)
	}
	var page serve.MonitorPage
	if err := client.do(context.Background(), http.MethodGet, "/api/monitor", query, nil, &page); err != nil {
		return watchExitFor(err)
	}
	response := watchListResponse{
		Root: page.Root, Title: page.Title, Sort: page.Sort, Page: page.Page, PageSize: page.PageSize,
		Total: page.Total, TotalPages: page.TotalPages, Counts: page.Counts,
		Scanning: page.Scanning, ScannedAt: page.ScannedAt, Error: page.Error,
		Items: make([]watchItem, 0, len(page.Items)),
	}
	for _, row := range page.Items {
		response.Items = append(response.Items, toWatchItem(client.base, row))
	}
	if global.json {
		return writeWatchJSON(response)
	}
	printWatchPage(client.base, response)
	return nil
}

func printWatchPage(base string, page watchListResponse) {
	fmt.Printf("根目录 %s · 待 review %d · 置顶 %d · 已合并 %d · 共 %d 个项目\n",
		page.Root, page.Counts.Pending, page.Counts.Pinned, page.Counts.Merged, page.Counts.Total)
	fmt.Printf("扫描 %s（%s）· 第 %d/%d 页\n\n", clockLabel(page.ScannedAt), ageLabel(page.ScannedAt), page.Page, maxInt(page.TotalPages, 1))
	if len(page.Items) == 0 {
		fmt.Println("没有匹配的项目。")
		return
	}
	writer := tabwriter.NewWriter(os.Stdout, 0, 4, 2, ' ', 0)
	fmt.Fprintln(writer, "置顶\t项目\tID\t关注\t备注\t最近活动\t工作台\tGitHub")
	for _, item := range page.Items {
		pin := ""
		if item.Pinned {
			pin = "★"
		}
		fmt.Fprintf(writer, "%s\t%s\t%s\t%d\t%d\t%s\t%s\t%s\n",
			pin, item.project(), item.ID, len(item.Followers), item.NotesCount,
			ageLabel(rowActivity(item.DirBranch)), item.IntentflowURL, orDash(item.GitHubURL))
	}
	_ = writer.Flush()
}

type resolveResult struct {
	items []watchItem
	page  serve.MonitorPage
}

func (c *watchClient) fetchAll(ctx context.Context) (resolveResult, error) {
	all := resolveResult{}
	const pageSize = 200
	for page := 1; page <= 10; page++ {
		query := url.Values{}
		query.Set("page", fmt.Sprint(page))
		query.Set("page_size", fmt.Sprint(pageSize))
		query.Set("sort", "name")
		var result serve.MonitorPage
		if err := c.do(ctx, http.MethodGet, "/api/monitor", query, nil, &result); err != nil {
			return all, watchExitFor(err)
		}
		if page == 1 {
			all.page = result
		}
		for _, row := range result.Items {
			all.items = append(all.items, toWatchItem(c.base, row))
		}
		if len(all.items) >= result.Total || len(result.Items) == 0 {
			return all, nil
		}
	}
	return all, watchFail(watchExitValidation, "项目超过 2000 个，无法一次解析；请改用 12 位 id")
}

func resolveProject(ctx context.Context, client *watchClient, selector string) (watchItem, error) {
	selector = strings.TrimSpace(selector)
	if selector == "" {
		return watchItem{}, watchFail(watchExitUsage, "需要一个项目：id、repo/branch、分支名或 worktree 路径")
	}
	all, err := client.fetchAll(ctx)
	if err != nil {
		return watchItem{}, err
	}
	var matches []watchItem
	seen := map[string]bool{}
	add := func(item watchItem) {
		if seen[item.ID] {
			return
		}
		seen[item.ID] = true
		matches = append(matches, item)
	}
	cleanSelector := filepath.Clean(selector)
	for _, item := range all.items {
		switch {
		case item.ID == selector:
			add(item)
		case item.project() == selector:
			add(item)
		case item.Branch == selector:
			add(item)
		case item.Path == selector || filepath.Clean(item.Path) == cleanSelector:
			add(item)
		case !filepath.IsAbs(selector) && strings.HasSuffix(filepath.ToSlash(item.Path), "/"+filepath.ToSlash(selector)):
			add(item)
		}
	}
	switch len(matches) {
	case 0:
		return watchItem{}, watchFail(watchExitNotFound, "没有匹配 %q 的项目；先运行 intentflow watch list", selector)
	case 1:
		return matches[0], nil
	default:
		sort.Slice(matches, func(i, j int) bool {
			if matches[i].project() != matches[j].project() {
				return matches[i].project() < matches[j].project()
			}
			return matches[i].ID < matches[j].ID
		})
		lines := make([]string, 0, len(matches))
		for _, item := range matches {
			lines = append(lines, fmt.Sprintf("  %s  %s  %s", item.ID, item.project(), item.Path))
		}
		return watchItem{}, watchFail(watchExitNotFound,
			"%q 匹配到 %d 个项目；请改用完整的 repo/branch 或 id：\n%s", selector, len(matches), strings.Join(lines, "\n"))
	}
}

type followResponse struct {
	Item serve.DirBranch `json:"item"`
}

func runWatchFollow(args []string, follow bool) error {
	args = reorderWatchArgs(args, map[string]bool{"addr": true, "timeout": true, "by": true})
	var global watchGlobal
	fs := newWatchFlagSet("intentflow watch follow", &global)
	if err := fs.Parse(args); err != nil {
		return watchFail(watchExitUsage, "%v", err)
	}
	if fs.NArg() != 1 {
		return watchFail(watchExitUsage, "用法：intentflow watch %s <项目> [--by 名字]", map[bool]string{true: "add", false: "remove"}[follow])
	}
	client, err := global.client()
	if err != nil {
		return err
	}
	ctx := context.Background()
	item, err := resolveProject(ctx, client, fs.Arg(0))
	if err != nil {
		return err
	}
	actor := global.actorName()
	var result followResponse
	if err := client.do(ctx, http.MethodPost, "/api/monitor/follow", nil,
		map[string]any{"id": item.ID, "follower": actor, "follow": follow}, &result); err != nil {
		return watchExitFor(err)
	}
	updated := toWatchItem(client.base, result.Item)
	if global.json {
		return writeWatchJSON(updated)
	}
	verb := "已关注"
	if !follow {
		verb = "已取消关注"
	}
	fmt.Printf("%s %s（%s）· 关注 %d · 备注 %d\n%s\n",
		verb, updated.project(), actor, len(updated.Followers), updated.NotesCount, updated.links())
	return nil
}

type pinResponse struct {
	Item serve.DirBranch `json:"item"`
}

func runWatchPin(args []string) error {
	args = reorderWatchArgs(args, map[string]bool{"addr": true, "timeout": true})
	var global watchGlobal
	fs := newWatchFlagSet("intentflow watch pin", &global)
	off := fs.Bool("off", false, "取消置顶")
	if err := fs.Parse(args); err != nil {
		return watchFail(watchExitUsage, "%v", err)
	}
	if fs.NArg() != 1 {
		return watchFail(watchExitUsage, "用法：intentflow watch pin <项目> [--off]")
	}
	client, err := global.client()
	if err != nil {
		return err
	}
	ctx := context.Background()
	item, err := resolveProject(ctx, client, fs.Arg(0))
	if err != nil {
		return err
	}
	var result pinResponse
	if err := client.do(ctx, http.MethodPost, "/api/monitor/pin", nil,
		map[string]any{"id": item.ID, "pinned": !*off}, &result); err != nil {
		return watchExitFor(err)
	}
	updated := toWatchItem(client.base, result.Item)
	if global.json {
		return writeWatchJSON(updated)
	}
	if *off {
		fmt.Printf("已取消置顶 %s\n%s\n", updated.project(), updated.links())
	} else {
		fmt.Printf("已置顶 %s\n%s\n", updated.project(), updated.links())
	}
	return nil
}

func runWatchNote(args []string) error {
	args = reorderWatchArgs(args, map[string]bool{"addr": true, "timeout": true, "by": true, "body": true, "body-file": true})
	var global watchGlobal
	fs := newWatchFlagSet("intentflow watch note", &global)
	body := fs.String("body", "", "备注内容；- 表示从 stdin 读取")
	bodyFile := fs.String("body-file", "", "从文件读取备注内容")
	if err := fs.Parse(args); err != nil {
		return watchFail(watchExitUsage, "%v", err)
	}
	if fs.NArg() != 1 {
		return watchFail(watchExitUsage, "用法：intentflow watch note <项目> --body \"...\" [--by 名字]")
	}
	text := strings.TrimSpace(*body)
	if *bodyFile != "" {
		raw, err := os.ReadFile(*bodyFile)
		if err != nil {
			return watchFail(watchExitUsage, "读取 --body-file: %v", err)
		}
		text = strings.TrimSpace(string(raw))
	}
	if text == "-" {
		raw, err := io.ReadAll(io.LimitReader(os.Stdin, monitor.MaxNoteBody*4+1))
		if err != nil {
			return watchFail(watchExitUsage, "读取 stdin: %v", err)
		}
		text = strings.TrimSpace(string(raw))
	}
	if text == "" {
		return watchFail(watchExitUsage, "备注不能为空；用 --body 或 --body-file 传入")
	}
	client, err := global.client()
	if err != nil {
		return err
	}
	ctx := context.Background()
	item, err := resolveProject(ctx, client, fs.Arg(0))
	if err != nil {
		return err
	}
	var result struct {
		Item serve.DirBranch `json:"item"`
		Note monitor.Note    `json:"note"`
	}
	if err := client.do(ctx, http.MethodPost, "/api/monitor/notes", nil,
		map[string]any{"id": item.ID, "author": global.actorName(), "body": text}, &result); err != nil {
		return watchExitFor(err)
	}
	updated := toWatchItem(client.base, result.Item)
	if global.json {
		return writeWatchJSON(map[string]any{"item": updated, "note": result.Note})
	}
	fmt.Printf("已记录备注 %s → %s（备注 %d）\n%s\n", result.Note.ID, updated.project(), updated.NotesCount, updated.links())
	return nil
}

type detailResponse struct {
	Item  serve.DirBranch `json:"item"`
	Notes []monitor.Note  `json:"notes"`
}

func runWatchNotes(args []string) error {
	args = reorderWatchArgs(args, map[string]bool{"addr": true, "timeout": true})
	var global watchGlobal
	fs := newWatchFlagSet("intentflow watch notes", &global)
	if err := fs.Parse(args); err != nil {
		return watchFail(watchExitUsage, "%v", err)
	}
	if fs.NArg() != 1 {
		return watchFail(watchExitUsage, "用法：intentflow watch notes <项目>")
	}
	client, err := global.client()
	if err != nil {
		return err
	}
	ctx := context.Background()
	item, err := resolveProject(ctx, client, fs.Arg(0))
	if err != nil {
		return err
	}
	var detail detailResponse
	if err := client.do(ctx, http.MethodGet, "/api/monitor/project/"+url.PathEscape(item.ID), nil, nil, &detail); err != nil {
		return watchExitFor(err)
	}
	updated := toWatchItem(client.base, detail.Item)
	if global.json {
		return writeWatchJSON(map[string]any{"item": updated, "notes": detail.Notes})
	}
	fmt.Printf("%s · 关注 %d · 备注 %d\n%s\n", updated.project(), len(updated.Followers), len(detail.Notes), updated.links())
	if len(detail.Notes) == 0 {
		fmt.Println("还没有备注。")
		return nil
	}
	for _, note := range detail.Notes {
		fmt.Printf("\n[%s] %s · %s\n%s\n", note.ID, note.Author, clockLabel(note.CreatedAt), indent(note.Body, "  "))
	}
	return nil
}

type watchStatusResponse struct {
	serve.MonitorStatus
	Stale         bool   `json:"stale"`
	StaleReason   string `json:"stale_reason,omitempty"`
	BaseURL       string `json:"base_url"`
	IntentflowURL string `json:"intentflow_url"`
}

func checkStale(status serve.MonitorStatus, maxStale time.Duration, now time.Time) (bool, string) {
	if status.Error != "" {
		return true, "扫描错误: " + status.Error
	}
	if status.ScannedAt.IsZero() {
		return true, "还没有完成第一次扫描"
	}
	if maxStale > 0 {
		age := now.Sub(status.ScannedAt)
		if age > maxStale {
			return true, fmt.Sprintf("扫描结果已超过 %s（%s）", maxStale, ageLabel(status.ScannedAt))
		}
	}
	return false, ""
}

func runWatchStatus(args []string) error {
	args = reorderWatchArgs(args, map[string]bool{"addr": true, "timeout": true, "max-stale": true})
	var global watchGlobal
	fs := newWatchFlagSet("intentflow watch status", &global)
	maxStale := fs.Duration("max-stale", 5*time.Minute, "陈旧阈值；0 关闭")
	if err := fs.Parse(args); err != nil {
		return watchFail(watchExitUsage, "%v", err)
	}
	client, err := global.client()
	if err != nil {
		return err
	}
	var status serve.MonitorStatus
	if err := client.do(context.Background(), http.MethodGet, "/api/monitor/status", nil, nil, &status); err != nil {
		return watchExitFor(err)
	}
	stale, reason := checkStale(status, *maxStale, time.Now())
	response := watchStatusResponse{
		MonitorStatus: status, Stale: stale, StaleReason: reason,
		BaseURL: client.base, IntentflowURL: client.base + "/",
	}
	if global.json {
		if err := writeWatchJSON(response); err != nil {
			return err
		}
	} else {
		fmt.Printf("服务 %s · 根目录 %s\n", client.base, status.Root)
		fmt.Printf("扫描 %s（%s）· 待 review %d · 置顶 %d · 已合并 %d · 共 %d\n",
			clockLabel(status.ScannedAt), ageLabel(status.ScannedAt), status.Counts.Pending,
			status.Counts.Pinned, status.Counts.Merged, status.Counts.Total)
		fmt.Printf("备注 %d 条 · 关注 %d 个 · 状态文件 %s\n", status.Notes, status.Followers, orDash(status.StatePath))
		if stale {
			fmt.Printf("状态：陈旧（%s）\n", reason)
		} else {
			fmt.Println("状态：新鲜")
		}
	}
	if stale {
		return watchFail(watchExitNotFound, "数据陈旧，不可用：%s", reason)
	}
	return nil
}

type reportOptions struct {
	out       string
	webhook   string
	publicURL string
	limit     int
	maxStale  time.Duration
	all       bool
	title     string
}

func runWatchReport(args []string) error {
	args = reorderWatchArgs(args, map[string]bool{"addr": true, "timeout": true, "out": true, "webhook-url": true, "public-url": true, "limit": true, "max-stale": true, "title": true})
	var global watchGlobal
	fs := newWatchFlagSet("intentflow watch report", &global)
	var options reportOptions
	fs.StringVar(&options.out, "out", "", "写入 Markdown 文件；不填则打印到 stdout")
	fs.StringVar(&options.webhook, "webhook-url", "", "POST {\"text\":...} 到 IM webhook")
	fs.StringVar(&options.publicURL, "public-url", "", "报告里的服务地址；默认 --addr")
	fs.IntVar(&options.limit, "limit", 100, "最多列出多少个项目")
	fs.DurationVar(&options.maxStale, "max-stale", 5*time.Minute, "陈旧阈值；0 关闭")
	fs.BoolVar(&options.all, "all", false, "包含已合并与读取失败的项目")
	fs.StringVar(&options.title, "title", "", "报告标题")
	if err := fs.Parse(args); err != nil {
		return watchFail(watchExitUsage, "%v", err)
	}
	if options.limit < 1 {
		return watchFail(watchExitUsage, "--limit 必须是正整数")
	}
	client, err := global.client()
	if err != nil {
		return err
	}
	ctx := context.Background()
	var status serve.MonitorStatus
	if err := client.do(ctx, http.MethodGet, "/api/monitor/status", nil, nil, &status); err != nil {
		return watchExitFor(err)
	}
	stale, reason := checkStale(status, options.maxStale, time.Now())
	publicURL := strings.TrimRight(strings.TrimSpace(options.publicURL), "/")
	if publicURL == "" {
		publicURL = client.base
	}
	items, counts, err := fetchReportItems(ctx, client, publicURL, options)
	if err != nil {
		return err
	}
	notes := fetchReportNotes(ctx, client, items)
	markdown := buildReportMarkdown(status, counts, items, notes, publicURL, stale, reason, options)
	if options.out != "" {
		if err := os.WriteFile(options.out, []byte(markdown), 0o644); err != nil {
			return watchFail(watchExitUnreachable, "写入 %s: %v", options.out, err)
		}
		fmt.Fprintf(os.Stderr, "已写入 %s\n", options.out)
	}
	if options.webhook != "" {
		if err := postWebhook(ctx, options.webhook, markdown); err != nil {
			return err
		}
		fmt.Fprintln(os.Stderr, "已发送到 IM webhook")
	}
	if options.out == "" {
		fmt.Print(markdown)
	}
	if stale {
		return watchFail(watchExitNotFound, "报告已生成，但数据陈旧：%s", reason)
	}
	return nil
}

func fetchReportItems(ctx context.Context, client *watchClient, publicURL string, options reportOptions) ([]watchItem, serve.MonitorCounts, error) {
	const pageSize = 200
	var items []watchItem
	counts := serve.MonitorCounts{}
	for page := 1; page <= 10 && len(items) < options.limit; page++ {
		query := url.Values{}
		query.Set("page", fmt.Sprint(page))
		query.Set("page_size", fmt.Sprint(pageSize))
		query.Set("sort", "attention")
		if !options.all {
			query.Set("pending", "1")
		}
		var result serve.MonitorPage
		if err := client.do(ctx, http.MethodGet, "/api/monitor", query, nil, &result); err != nil {
			return nil, counts, watchExitFor(err)
		}
		if page == 1 {
			counts = result.Counts
		}
		for _, row := range result.Items {
			items = append(items, toWatchItem(publicURL, row))
			if len(items) >= options.limit {
				break
			}
		}
		if len(result.Items) == 0 || len(items) >= result.Total {
			break
		}
	}
	return items, counts, nil
}

func fetchReportNotes(ctx context.Context, client *watchClient, items []watchItem) map[string][]monitor.Note {
	out := map[string][]monitor.Note{}
	// Notes are the "why" behind a pin. Fetch them only for pinned or annotated
	// rows, and cap the calls so a 300-project report stays one round trip each.
	budget := 20
	for _, item := range items {
		if budget <= 0 {
			break
		}
		if !item.Pinned && item.NotesCount == 0 {
			continue
		}
		budget--
		var detail detailResponse
		if err := client.do(ctx, http.MethodGet, "/api/monitor/project/"+url.PathEscape(item.ID), nil, nil, &detail); err != nil {
			continue
		}
		out[item.ID] = detail.Notes
	}
	return out
}

func buildReportMarkdown(
	status serve.MonitorStatus, counts serve.MonitorCounts, items []watchItem,
	notes map[string][]monitor.Note, publicURL string, stale bool, reason string, options reportOptions,
) string {
	title := options.title
	if title == "" {
		title = "intentflow 待 review 汇总"
	}
	var out strings.Builder
	fmt.Fprintf(&out, "# %s · %s\n\n", title, time.Now().Format("2006-01-02 15:04"))
	fmt.Fprintf(&out, "- 服务：[%s](%s/)\n", publicURL, publicURL)
	fmt.Fprintf(&out, "- 扫描：%s（%s）\n", clockLabel(status.ScannedAt), ageLabel(status.ScannedAt))
	fmt.Fprintf(&out, "- 范围：%d 个项目 · 待 review %d · 置顶 %d · 已合并剔除 %d\n", counts.Total, counts.Pending, counts.Pinned, counts.Merged)
	if stale {
		fmt.Fprintf(&out, "- **数据状态：陈旧**（%s），以下内容不代表当前状态。\n", reason)
	} else {
		fmt.Fprintf(&out, "- 数据状态：新鲜\n")
	}
	out.WriteString("\n")

	if len(items) == 0 {
		out.WriteString("没有待 review 的项目。\n")
	} else {
		out.WriteString("## 待 review 项目\n\n")
		out.WriteString("| # | 项目 | intentflow | GitHub | 关注 | 备注 | 最近活动 |\n")
		out.WriteString("| --- | --- | --- | --- | --- | --- | --- |\n")
		for index, item := range items {
			pin := ""
			if item.Pinned {
				pin = "★ "
			}
			github := orDash(item.GitHubURL)
			if item.GitHubURL != "" {
				github = fmt.Sprintf("[PR #%d](%s)", item.PRNumber, item.GitHubURL)
				if item.PRNumber == 0 {
					github = fmt.Sprintf("[分支](%s)", item.GitHubURL)
				}
			}
			fmt.Fprintf(&out, "| %d | %s%s | [打开](%s) | %s | %d | %d | %s |\n",
				index+1, pin, escapeCell(item.project()), item.IntentflowURL, github,
				len(item.Followers), item.NotesCount, ageLabel(rowActivity(item.DirBranch)))
		}
	}

	var annotated []watchItem
	for _, item := range items {
		if item.Pinned || len(notes[item.ID]) > 0 {
			annotated = append(annotated, item)
		}
	}
	if len(annotated) > 0 {
		out.WriteString("\n## 置顶与备注\n\n")
		for _, item := range annotated {
			label := item.project()
			if item.Pinned {
				label = "★ " + label
			}
			fmt.Fprintf(&out, "### %s\n\n", label)
			fmt.Fprintf(&out, "- 工作台：[%s](%s)\n", item.IntentflowURL, item.IntentflowURL)
			if item.GitHubURL != "" {
				fmt.Fprintf(&out, "- GitHub：[%s](%s)\n", orDash(item.GitHubURL), item.GitHubURL)
			}
			fmt.Fprintf(&out, "- 关注 %d · 备注 %d · 最近活动 %s\n", len(item.Followers), item.NotesCount, ageLabel(rowActivity(item.DirBranch)))
			for _, note := range notes[item.ID] {
				fmt.Fprintf(&out, "  - **%s** %s：%s\n", note.Author, clockLabel(note.CreatedAt), escapeCell(oneLine(note.Body)))
			}
			out.WriteString("\n")
		}
	}

	out.WriteString("## 数据状态\n\n")
	out.WriteString(fmt.Sprintf("- 已合并剔除：%d\n", counts.Merged))
	var failed []watchItem
	for _, item := range items {
		if item.Error != "" {
			failed = append(failed, item)
		}
	}
	if len(failed) == 0 {
		out.WriteString("- 读取失败：0\n")
	} else {
		fmt.Fprintf(&out, "- 读取失败：%d\n", len(failed))
		for _, item := range failed {
			fmt.Fprintf(&out, "  - %s：%s（[工作台](%s)）\n", escapeCell(item.project()), escapeCell(item.Error), item.IntentflowURL)
		}
	}
	if status.Error != "" {
		fmt.Fprintf(&out, "- 服务错误：%s\n", escapeCell(status.Error))
	}
	return out.String()
}

func postWebhook(ctx context.Context, target, markdown string) error {
	body, err := json.Marshal(map[string]any{
		"text":         markdown,
		"markdown":     markdown,
		"generated_at": time.Now().Format(time.RFC3339),
	})
	if err != nil {
		return watchFail(watchExitUsage, "编码 webhook: %v", err)
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, target, bytes.NewReader(body))
	if err != nil {
		return watchFail(watchExitUsage, "构造 webhook 请求: %v", err)
	}
	request.Header.Set("Content-Type", "application/json")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		return watchFail(watchExitUnreachable, "发送 webhook: %v", err)
	}
	defer response.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(response.Body, 4096))
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return watchFail(watchExitUnreachable, "webhook 返回 HTTP %d: %s", response.StatusCode, strings.TrimSpace(string(raw)))
	}
	return nil
}

func writeWatchJSON(value any) error {
	raw, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return watchFail(watchExitUnreachable, "编码 JSON: %v", err)
	}
	_, err = fmt.Fprintln(os.Stdout, string(raw))
	return err
}

// reorderWatchArgs lets flags appear after the positional project, which is
// how people write "watch note <project> --body ...". Go's flag package stops
// at the first positional, so split and rebuild the argument list.
func reorderWatchArgs(args []string, valueFlags map[string]bool) []string {
	var flags, positional []string
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if !strings.HasPrefix(arg, "-") || arg == "-" {
			positional = append(positional, arg)
			continue
		}
		flags = append(flags, arg)
		name := strings.TrimLeft(arg, "-")
		if strings.Contains(name, "=") {
			continue
		}
		if valueFlags[name] && i+1 < len(args) {
			i++
			flags = append(flags, args[i])
		}
	}
	return append(flags, positional...)
}

func orDash(value string) string {
	if strings.TrimSpace(value) == "" {
		return "—"
	}
	return value
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func indent(text, prefix string) string {
	lines := strings.Split(strings.TrimRight(text, "\n"), "\n")
	for i := range lines {
		lines[i] = prefix + lines[i]
	}
	return strings.Join(lines, "\n")
}

func oneLine(text string) string {
	text = strings.ReplaceAll(text, "\r", " ")
	text = strings.ReplaceAll(text, "\n", " ")
	text = strings.Join(strings.Fields(text), " ")
	runes := []rune(text)
	if len(runes) > 300 {
		return string(runes[:300]) + "…"
	}
	return text
}

func escapeCell(text string) string {
	return strings.ReplaceAll(text, "|", "\\|")
}
