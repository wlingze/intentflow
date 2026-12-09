package serve

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"path"
	"strings"
)

// ErrFileNotFound 表示该路径在指定的一侧没有文件。图片预览用它区分
// 「文件确实不存在」与「抓取失败」。
var ErrFileNotFound = errors.New("文件不存在")

// FileLoader 返回仓库文件在 before/after 一侧的原始字节。
type FileLoader func(ctx context.Context, path, side string) ([]byte, error)

// mediaTypes 是图片预览支持的扩展名。SVG 按 XML 文本存储，浏览器用
// image/svg+xml 才会渲染而不是当下载文件。
var mediaTypes = map[string]string{
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".gif":  "image/gif",
	".webp": "image/webp",
	".bmp":  "image/bmp",
	".svg":  "image/svg+xml",
}

// MediaType 按扩展名返回预览用的 Content-Type；其它文件按纯文本返回。
func MediaType(p string) string {
	if value, ok := mediaTypes[strings.ToLower(path.Ext(p))]; ok {
		return value
	}
	return "text/plain; charset=utf-8"
}

// CleanFilePath 只接受仓库内的相对路径：拒绝空值、反斜杠、绝对路径
// 和逃出根目录的 ..。GitHub 与本地文件读取共用这一条规则。
func CleanFilePath(raw string) (string, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" || strings.ContainsRune(raw, 0) || strings.Contains(raw, "\\") {
		return "", false
	}
	clean := path.Clean(raw)
	if clean == "." || clean == ".." || strings.HasPrefix(clean, "../") || strings.HasPrefix(clean, "/") {
		return "", false
	}
	return clean, true
}

// fileHandler 把原始文件字节交给页面。没有 FileLoader 的模式（例如只读
// 补丁）返回 404，页面回退到文本视图。
func fileHandler(load FileLoader) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if load == nil {
			http.NotFound(w, r)
			return
		}
		repoPath, ok := CleanFilePath(r.URL.Query().Get("path"))
		if !ok {
			http.Error(w, "文件路径无效", http.StatusBadRequest)
			return
		}
		side := r.URL.Query().Get("side")
		switch side {
		case "", "after":
			side = "after"
		case "before":
		default:
			http.Error(w, "side 只能是 before 或 after", http.StatusBadRequest)
			return
		}
		raw, err := load(r.Context(), repoPath, side)
		if err != nil {
			if errors.Is(err, ErrFileNotFound) {
				http.Error(w, "文件不存在", http.StatusNotFound)
				return
			}
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		sum := sha256.Sum256(raw)
		etag := `"` + hex.EncodeToString(sum[:8]) + `"`
		header := w.Header()
		header.Set("Content-Type", MediaType(repoPath))
		header.Set("Cache-Control", "private, max-age=60")
		// SVG 里的脚本在直接打开响应时会被 CSP 拦住；<img> 本身不执行脚本。
		header.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
		header.Set("X-Content-Type-Options", "nosniff")
		header.Set("ETag", etag)
		if etagMatch(r.Header.Get("If-None-Match"), etag) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(raw)
	}
}
