package serve

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/wlingze/intentflow/internal/monitor"
)

const (
	monitorDefaultPageSize = 50
	monitorMaxPageSize     = 200
	monitorMaxBodyBytes    = 1 << 20
)

// MonitorCounts summarizes the whole directory, before page filters.
type MonitorCounts struct {
	Total   int `json:"total"`
	Pinned  int `json:"pinned"`
	Pending int `json:"pending"`
	Merged  int `json:"merged"`
}

// MonitorPage is the paginated project-monitor response.
type MonitorPage struct {
	Root       string        `json:"root"`
	Title      string        `json:"title,omitempty"`
	Sort       string        `json:"sort"`
	Page       int           `json:"page"`
	PageSize   int           `json:"page_size"`
	Total      int           `json:"total"`
	TotalPages int           `json:"total_pages"`
	Counts     MonitorCounts `json:"counts"`
	Items      []DirBranch   `json:"items"`
	UpdatedAt  time.Time     `json:"updated_at,omitempty"`
	// 构建身份：用于确认页面确实由新二进制提供。
	Version string `json:"version,omitempty"`
	Commit  string `json:"commit,omitempty"`
	BuiltAt string `json:"built_at,omitempty"`
	DirState
}

// MonitorDetail returns one project and its notes.
type MonitorDetail struct {
	Item  DirBranch      `json:"item"`
	Notes []monitor.Note `json:"notes"`
}

// MonitorStatus answers "is the data fresh enough to act on?".
type MonitorStatus struct {
	OK           bool          `json:"ok"`
	Root         string        `json:"root"`
	StatePath    string        `json:"state_path,omitempty"`
	Scanning     bool          `json:"scanning"`
	ScannedAt    time.Time     `json:"scanned_at"`
	AgeSeconds   int64         `json:"age_seconds"`
	Error        string        `json:"error,omitempty"`
	Counts       MonitorCounts `json:"counts"`
	Notes        int           `json:"notes"`
	Followers    int           `json:"followers"`
	MonitorSince time.Time     `json:"monitor_updated_at,omitempty"`
}

type monitorMutation struct {
	ID       string `json:"id"`
	Pinned   *bool  `json:"pinned,omitempty"`
	Follower string `json:"follower,omitempty"`
	Follow   *bool  `json:"follow,omitempty"`
	Author   string `json:"author,omitempty"`
	Body     string `json:"body,omitempty"`
}

type itemResponse struct {
	Item DirBranch `json:"item"`
}

type noteResponse struct {
	Item DirBranch    `json:"item"`
	Note monitor.Note `json:"note"`
}

func (h *dirHandler) enrich(row DirBranch) DirBranch {
	if h.cfg.Monitor != nil {
		if project, ok := h.cfg.Monitor.Project(row.ID); ok {
			row.Pinned = project.Pinned
			row.PinnedAt = project.PinnedAt
			row.Followers = project.Followers
			row.NotesCount = len(project.Notes)
		}
	}
	row.Attention = len(row.Followers) + row.NotesCount
	if row.Followers == nil {
		row.Followers = []string{}
	}
	return row
}

func (h *dirHandler) enrichRows(rows []DirBranch) []DirBranch {
	for i := range rows {
		rows[i] = h.enrich(rows[i])
	}
	return rows
}

// serveMonitor returns a sorted, filtered, paginated page. Sorting happens on
// the server so the browser never needs every project to show one page.
func (h *dirHandler) serveMonitor(w http.ResponseWriter, r *http.Request) {
	if h.cfg.Monitor == nil {
		writeMonitorError(w, http.StatusServiceUnavailable, "monitor_disabled", "这个服务没有启用监控存储")
		return
	}
	query := r.URL.Query()
	sortMode := strings.TrimSpace(query.Get("sort"))
	if sortMode == "" {
		sortMode = "activity"
	}
	switch sortMode {
	case "activity", "name", "attention":
	default:
		writeMonitorError(w, http.StatusBadRequest, "bad_sort", "sort 只支持 activity、name、attention")
		return
	}
	page, err := positiveInt(query.Get("page"), 1)
	if err != nil {
		writeMonitorError(w, http.StatusBadRequest, "bad_page", "page 必须是正整数")
		return
	}
	pageSize, err := positiveInt(query.Get("page_size"), monitorDefaultPageSize)
	if err != nil || pageSize > monitorMaxPageSize {
		writeMonitorError(w, http.StatusBadRequest, "bad_page_size", "page_size 必须是 1-200 的整数")
		return
	}
	var since time.Time
	if raw := strings.TrimSpace(query.Get("since")); raw != "" {
		since, err = time.Parse(time.RFC3339, raw)
		if err != nil {
			writeMonitorError(w, http.StatusBadRequest, "bad_since", "since 需要 RFC3339 时间")
			return
		}
	}

	snapshot := h.snapshot(r.Context(), query.Get("refresh") != "")
	all := snapshot.Branches
	counts := MonitorCounts{Total: len(all)}
	for _, row := range all {
		if row.Pinned {
			counts.Pinned++
		}
		if row.Merged {
			counts.Merged++
		}
		if isPending(row) {
			counts.Pending++
		}
	}

	onlyPinned := truthy(query.Get("pinned"))
	pendingOnly := truthy(query.Get("pending"))
	needle := strings.ToLower(strings.TrimSpace(query.Get("q")))
	filtered := make([]DirBranch, 0, len(all))
	for _, row := range all {
		if onlyPinned && !row.Pinned {
			continue
		}
		if pendingOnly && !isPending(row) {
			continue
		}
		if !since.IsZero() && (row.LastActivity.IsZero() || !row.LastActivity.After(since)) {
			continue
		}
		if needle != "" && !monitorMatch(row, needle) {
			continue
		}
		filtered = append(filtered, row)
	}
	sortMonitor(filtered, sortMode)

	total := len(filtered)
	totalPages := (total + pageSize - 1) / pageSize
	if page > totalPages && totalPages > 0 {
		page = totalPages
	}
	start := (page - 1) * pageSize
	if start > total {
		start = total
	}
	end := start + pageSize
	if end > total {
		end = total
	}
	items := filtered[start:end]
	if items == nil {
		items = []DirBranch{}
	}
	writeJSON(w, http.StatusOK, MonitorPage{
		Root: snapshot.Root, Title: snapshot.Title, Sort: sortMode,
		Page: page, PageSize: pageSize, Total: total, TotalPages: totalPages,
		Counts: counts, Items: items, DirState: snapshot.DirState,
		UpdatedAt: h.cfg.Monitor.Snapshot().UpdatedAt,
		Version:   snapshot.Version, Commit: snapshot.Commit, BuiltAt: snapshot.BuiltAt,
	})
}

// serveMonitorStatus reports scan age plus persisted annotation counts. Bots
// use it before reporting: a stale scan must not be presented as live.
func (h *dirHandler) serveMonitorStatus(w http.ResponseWriter, r *http.Request) {
	snapshot := h.snapshot(r.Context(), false)
	counts := MonitorCounts{Total: len(snapshot.Branches)}
	for _, row := range snapshot.Branches {
		if row.Pinned {
			counts.Pinned++
		}
		if row.Merged {
			counts.Merged++
		}
		if isPending(row) {
			counts.Pending++
		}
	}
	status := MonitorStatus{
		OK: snapshot.Error == "", Root: snapshot.Root, Scanning: snapshot.Scanning,
		ScannedAt: snapshot.ScannedAt, Error: snapshot.Error, Counts: counts,
	}
	if !snapshot.ScannedAt.IsZero() {
		status.AgeSeconds = int64(time.Since(snapshot.ScannedAt).Seconds())
	}
	if h.cfg.Monitor != nil {
		state := h.cfg.Monitor.Snapshot()
		status.StatePath = h.cfg.Monitor.Path()
		status.MonitorSince = state.UpdatedAt
		for _, project := range state.Projects {
			status.Notes += len(project.Notes)
			status.Followers += len(project.Followers)
		}
	}
	writeJSON(w, http.StatusOK, status)
}

func (h *dirHandler) serveMonitorProject(w http.ResponseWriter, r *http.Request, id string) {
	if h.cfg.Monitor == nil {
		writeMonitorError(w, http.StatusServiceUnavailable, "monitor_disabled", "这个服务没有启用监控存储")
		return
	}
	row, ok := h.findRow(r.Context(), id)
	if !ok {
		writeMonitorError(w, http.StatusNotFound, "not_found", "项目不存在: "+id)
		return
	}
	notes := h.cfg.Monitor.Notes(id)
	if notes == nil {
		notes = []monitor.Note{}
	}
	writeJSON(w, http.StatusOK, MonitorDetail{Item: h.enrich(row), Notes: notes})
}

func (h *dirHandler) serveMonitorPin(w http.ResponseWriter, r *http.Request) {
	if h.cfg.Monitor == nil {
		writeMonitorError(w, http.StatusServiceUnavailable, "monitor_disabled", "这个服务没有启用监控存储")
		return
	}
	var body monitorMutation
	if !decodeMonitorBody(w, r, &body) {
		return
	}
	if body.ID == "" || body.Pinned == nil {
		writeMonitorError(w, http.StatusBadRequest, "bad_request", "需要 id 与 pinned")
		return
	}
	row, ok := h.findRow(r.Context(), body.ID)
	if !ok {
		writeMonitorError(w, http.StatusNotFound, "not_found", "项目不存在: "+body.ID)
		return
	}
	if _, err := h.cfg.Monitor.Pin(row.ID, *body.Pinned, identityOf(row)); err != nil {
		monitorStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, itemResponse{Item: h.enrich(row)})
}

func (h *dirHandler) serveMonitorFollow(w http.ResponseWriter, r *http.Request) {
	if h.cfg.Monitor == nil {
		writeMonitorError(w, http.StatusServiceUnavailable, "monitor_disabled", "这个服务没有启用监控存储")
		return
	}
	var body monitorMutation
	if !decodeMonitorBody(w, r, &body) {
		return
	}
	if body.ID == "" || body.Follow == nil || strings.TrimSpace(body.Follower) == "" {
		writeMonitorError(w, http.StatusBadRequest, "bad_request", "需要 id、follower 与 follow")
		return
	}
	row, ok := h.findRow(r.Context(), body.ID)
	if !ok {
		writeMonitorError(w, http.StatusNotFound, "not_found", "项目不存在: "+body.ID)
		return
	}
	if _, err := h.cfg.Monitor.Follow(row.ID, body.Follower, *body.Follow, identityOf(row)); err != nil {
		monitorStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, itemResponse{Item: h.enrich(row)})
}

func (h *dirHandler) serveMonitorNoteCreate(w http.ResponseWriter, r *http.Request) {
	if h.cfg.Monitor == nil {
		writeMonitorError(w, http.StatusServiceUnavailable, "monitor_disabled", "这个服务没有启用监控存储")
		return
	}
	var body monitorMutation
	if !decodeMonitorBody(w, r, &body) {
		return
	}
	if body.ID == "" {
		writeMonitorError(w, http.StatusBadRequest, "bad_request", "需要 id")
		return
	}
	row, ok := h.findRow(r.Context(), body.ID)
	if !ok {
		writeMonitorError(w, http.StatusNotFound, "not_found", "项目不存在: "+body.ID)
		return
	}
	note, _, err := h.cfg.Monitor.AddNote(row.ID, body.Author, body.Body, identityOf(row))
	if err != nil {
		monitorStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, noteResponse{Item: h.enrich(row), Note: note})
}

func (h *dirHandler) serveMonitorNoteDelete(w http.ResponseWriter, r *http.Request, id, noteID string) {
	if h.cfg.Monitor == nil {
		writeMonitorError(w, http.StatusServiceUnavailable, "monitor_disabled", "这个服务没有启用监控存储")
		return
	}
	if _, ok := h.findRow(r.Context(), id); !ok {
		writeMonitorError(w, http.StatusNotFound, "not_found", "项目不存在: "+id)
		return
	}
	if _, err := h.cfg.Monitor.DeleteNote(id, noteID); err != nil {
		// A project with no annotations has no note either; keep the reply
		// specific so a bot can tell "wrong note" from "wrong project".
		if errors.Is(err, monitor.ErrNotFound) {
			writeMonitorError(w, http.StatusNotFound, "note_not_found", monitor.ErrNoteNotFound.Error())
			return
		}
		monitorStoreError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *dirHandler) findRow(ctx context.Context, id string) (DirBranch, bool) {
	items, err := h.cfg.Source.List(ctx, false)
	if err != nil {
		return DirBranch{}, false
	}
	for _, row := range items {
		if row.ID == id {
			return h.enrich(row), true
		}
	}
	return DirBranch{}, false
}

func isPending(row DirBranch) bool {
	if row.Merged || row.Error != "" {
		return false
	}
	return row.Ahead > 0 || row.Dirty > 0 || row.Changed > 0 || row.PRNumber > 0
}

func monitorMatch(row DirBranch, needle string) bool {
	haystack := strings.ToLower(strings.Join([]string{
		row.Repo, row.Branch, row.Path, row.Subject, row.Commit, row.Remote,
	}, " "))
	return strings.Contains(haystack, needle)
}

func sortMonitor(items []DirBranch, mode string) {
	lastActivity := func(row DirBranch) time.Time {
		if !row.LastActivity.IsZero() {
			return row.LastActivity
		}
		return row.CommittedAt
	}
	sort.SliceStable(items, func(i, j int) bool {
		a, b := items[i], items[j]
		if a.Pinned != b.Pinned {
			return a.Pinned
		}
		switch mode {
		case "name":
			if aa, bb := strings.ToLower(a.Repo), strings.ToLower(b.Repo); aa != bb {
				return aa < bb
			}
			if aa, bb := strings.ToLower(a.Branch), strings.ToLower(b.Branch); aa != bb {
				return aa < bb
			}
		case "attention":
			if a.Attention != b.Attention {
				return a.Attention > b.Attention
			}
			if a.NotesCount != b.NotesCount {
				return a.NotesCount > b.NotesCount
			}
			if !lastActivity(a).Equal(lastActivity(b)) {
				return lastActivity(a).After(lastActivity(b))
			}
		default: // activity
			if !lastActivity(a).Equal(lastActivity(b)) {
				return lastActivity(a).After(lastActivity(b))
			}
		}
		if a.Repo != b.Repo {
			return a.Repo < b.Repo
		}
		return a.Branch < b.Branch
	})
}

func identityOf(row DirBranch) monitor.Identity {
	return monitor.Identity{Repo: row.Repo, Branch: row.Branch, Path: row.Path}
}

func positiveInt(raw string, fallback int) (int, error) {
	if strings.TrimSpace(raw) == "" {
		return fallback, nil
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value < 1 {
		return 0, errors.New("not a positive integer")
	}
	return value, nil
}

func truthy(raw string) bool {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "1", "true", "yes", "on":
		return true
	}
	return false
}

func decodeMonitorBody(w http.ResponseWriter, r *http.Request, dst any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, monitorMaxBodyBytes)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dst); err != nil {
		writeMonitorError(w, http.StatusBadRequest, "invalid_json", "请求体不是合法 JSON: "+err.Error())
		return false
	}
	if err := decoder.Decode(&struct{}{}); err != io.EOF {
		writeMonitorError(w, http.StatusBadRequest, "invalid_json", "请求体只能包含一个 JSON 对象")
		return false
	}
	return true
}

func monitorStoreError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, monitor.ErrNotFound):
		writeMonitorError(w, http.StatusNotFound, "not_found", err.Error())
	case errors.Is(err, monitor.ErrNoteNotFound):
		writeMonitorError(w, http.StatusNotFound, "note_not_found", err.Error())
	case errors.Is(err, monitor.ErrEmptyNote), errors.Is(err, monitor.ErrNoteTooLong):
		writeMonitorError(w, http.StatusBadRequest, "invalid_note", err.Error())
	case errors.Is(err, monitor.ErrInvalidAuthor):
		writeMonitorError(w, http.StatusBadRequest, "invalid_author", err.Error())
	case errors.Is(err, monitor.ErrNoteLimit), errors.Is(err, monitor.ErrFollowerLimit):
		writeMonitorError(w, http.StatusConflict, "limit_reached", err.Error())
	default:
		writeMonitorError(w, http.StatusInternalServerError, "internal", err.Error())
	}
}

func writeMonitorError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{
		"error": map[string]string{"code": code, "message": message},
	})
}

// serveMonitorRoute dispatches the monitor API. Mutations are POST (or DELETE
// for one note) so a retry and a cached GET can never change state.
func (h *dirHandler) serveMonitorRoute(w http.ResponseWriter, r *http.Request, clean string) {
	switch {
	case clean == "/api/monitor" || clean == "/api/monitor.json":
		if !monitorMethod(w, r, http.MethodGet, http.MethodHead) {
			return
		}
		h.serveMonitor(w, r)
	case clean == "/api/monitor/status":
		if !monitorMethod(w, r, http.MethodGet, http.MethodHead) {
			return
		}
		h.serveMonitorStatus(w, r)
	case clean == "/api/monitor/pin":
		if !monitorMethod(w, r, http.MethodPost) {
			return
		}
		h.serveMonitorPin(w, r)
	case clean == "/api/monitor/follow":
		if !monitorMethod(w, r, http.MethodPost) {
			return
		}
		h.serveMonitorFollow(w, r)
	case clean == "/api/monitor/notes":
		if !monitorMethod(w, r, http.MethodPost) {
			return
		}
		h.serveMonitorNoteCreate(w, r)
	case strings.HasPrefix(clean, "/api/monitor/project/"):
		if !monitorMethod(w, r, http.MethodGet, http.MethodHead) {
			return
		}
		id := strings.TrimPrefix(clean, "/api/monitor/project/")
		if !validMonitorID(id) {
			writeMonitorError(w, http.StatusNotFound, "not_found", "项目不存在")
			return
		}
		h.serveMonitorProject(w, r, id)
	case strings.HasPrefix(clean, "/api/monitor/notes/"):
		if !monitorMethod(w, r, http.MethodDelete) {
			return
		}
		parts := strings.Split(strings.TrimPrefix(clean, "/api/monitor/notes/"), "/")
		if len(parts) != 2 || !validMonitorID(parts[0]) || !validMonitorID(parts[1]) {
			writeMonitorError(w, http.StatusNotFound, "not_found", "备注不存在")
			return
		}
		h.serveMonitorNoteDelete(w, r, parts[0], parts[1])
	default:
		writeMonitorError(w, http.StatusNotFound, "not_found", "没有这个监控接口")
	}
}

func monitorMethod(w http.ResponseWriter, r *http.Request, allowed ...string) bool {
	for _, method := range allowed {
		if r.Method == method {
			return true
		}
	}
	w.Header().Set("Allow", strings.Join(allowed, ", "))
	writeMonitorError(w, http.StatusMethodNotAllowed, "method_not_allowed", "该接口只接受 "+strings.Join(allowed, " / "))
	return false
}

func validMonitorID(id string) bool {
	if id == "" || len(id) > 64 {
		return false
	}
	for _, r := range id {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '-', r == '_':
		default:
			return false
		}
	}
	return true
}
