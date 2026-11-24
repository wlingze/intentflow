package serve

import (
	"encoding/json"
	"io"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/wlingze/intentflow/internal/contract"
)

// fileSummary is the /api/v1/files entry. It intentionally carries only
// metadata; contents are fetched with /api/v1/file.
type fileSummary struct {
	Path        string `json:"path"`
	OldPath     string `json:"old_path,omitempty"`
	Status      string `json:"status"`
	Language    string `json:"language,omitempty"`
	BeforeLines int    `json:"before_lines"`
	AfterLines  int    `json:"after_lines"`
}

type fileContent struct {
	Path     string `json:"path"`
	OldPath  string `json:"old_path,omitempty"`
	Side     string `json:"side"`
	Status   string `json:"status"`
	Language string `json:"language,omitempty"`
	Content  string `json:"content"`
}

func fileWriteHandler(cfg Config) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if cfg.WriteFile == nil {
			writeError(w, http.StatusMethodNotAllowed, "editing is disabled")
			return
		}
		var body struct {
			Path    string `json:"path"`
			Content string `json:"content"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 8<<20)).Decode(&body); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		cleanPath := path.Clean(strings.TrimSpace(body.Path))
		if cleanPath == "" || cleanPath == "." || strings.HasPrefix(cleanPath, "../") || strings.HasPrefix(cleanPath, "/") {
			writeError(w, http.StatusBadRequest, "path must stay inside the worktree")
			return
		}
		if err := cfg.WriteFile(cleanPath, []byte(body.Content)); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, fileContent{Path: body.Path, Side: "after", Content: body.Content})
	}
}

func newAPIHandler(cfg Config) (http.Handler, error) {
	mux := http.NewServeMux()

	payloadFor := func(r *http.Request) (contract.Payload, error) {
		p := cfg.Payload()
		if id := r.URL.Query().Get("revision"); id != "" && cfg.Load != nil {
			next, err := cfg.Load(id)
			if err != nil {
				return contract.Payload{}, err
			}
			p = next
		}
		return p, nil
	}

	mux.HandleFunc("GET /api/v1/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"kind":    "intentflow",
			"version": cfg.APIVersion,
			"time":    time.Now(),
		})
	})

	mux.HandleFunc("GET /api/v1/diff", func(w http.ResponseWriter, r *http.Request) {
		p, err := payloadFor(r)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, p)
	})

	mux.HandleFunc("GET /api/v1/files", func(w http.ResponseWriter, r *http.Request) {
		p, err := payloadFor(r)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		files := make([]fileSummary, 0, len(p.Code.Files))
		for _, f := range p.Code.Files {
			files = append(files, summarizeFile(f))
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"revision": p.Session.Context.Revision,
			"root":     p.Code.Root,
			"files":    files,
		})
	})

	mux.HandleFunc("GET /api/v1/file", func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimSpace(r.URL.Query().Get("path"))
		if path == "" {
			writeError(w, http.StatusBadRequest, "path is required")
			return
		}
		side := r.URL.Query().Get("side")
		if side != "before" {
			side = "after"
		}
		p, err := payloadFor(r)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		for _, f := range p.Code.Files {
			if f.Path != path && (f.OldPath == nil || *f.OldPath != path) {
				continue
			}
			content := f.After
			if side == "before" {
				content = f.Before
			}
			writeJSON(w, http.StatusOK, fileContent{
				Path: f.Path, OldPath: deref(f.OldPath), Side: side, Status: string(f.Status),
				Language: f.Language, Content: content,
			})
			return
		}
		writeError(w, http.StatusNotFound, "file not found in this revision")
	})

	mux.HandleFunc("PUT /api/v1/file", fileWriteHandler(cfg))

	mux.HandleFunc("GET /api/v1/sync", func(w http.ResponseWriter, r *http.Request) {
		if cfg.Sync == nil {
			writeJSON(w, http.StatusOK, map[string]any{"state": "synced"})
			return
		}
		writeJSON(w, http.StatusOK, cfg.Sync())
	})
	mux.HandleFunc("GET /api/v1/revisions", func(w http.ResponseWriter, r *http.Request) {
		if cfg.Revisions == nil {
			writeJSON(w, http.StatusOK, contract.RevisionList{Revisions: []contract.Revision{}})
			return
		}
		list, err := cfg.Revisions()
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, list)
	})

	return gzipMiddleware(mux), nil
}

func summarizeFile(f contract.CodeFile) fileSummary {
	return fileSummary{
		Path: f.Path, OldPath: deref(f.OldPath), Status: string(f.Status), Language: f.Language,
		BeforeLines: countLines(f.Before), AfterLines: countLines(f.After),
	}
}

func countLines(text string) int {
	if text == "" {
		return 0
	}
	n := strings.Count(text, "\n")
	if !strings.HasSuffix(text, "\n") {
		n++
	}
	return n
}

func deref(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}
