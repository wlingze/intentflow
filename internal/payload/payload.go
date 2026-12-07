// Package payload 组装前端工作台需要的 JSON：三层 diff 结果 + 两侧源码。
//
// 分析结果由 scan 层产出，这里只负责把「人要看/要跳转」的代码一起带上。
// 前端不重新计算 diff，也不读磁盘，所有数据都来自同一个 payload。
package payload

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/wlingze/intentflow/internal/contract"
	"github.com/wlingze/intentflow/internal/diag"
	"github.com/wlingze/intentflow/internal/ignore"
)

// 单文件与整包上限。超过上限的文件只保留状态，不带正文，
// 避免一次 review 把几十 MB 的 vendor 目录塞进浏览器。
const (
	MaxFileBytes  = 2 * 1024 * 1024
	MaxTotalBytes = 24 * 1024 * 1024
)

// Build 读取 before/after 两个目录，返回按路径排序的合并源码包。
// renames 是 Git 给出的旧路径 → 新路径；没有 Git 信息时（目录比较、
// 未跟踪文件）仍按内容完全一致配对，把「删除 + 新增」合成一张卡片。
func Build(beforeRoot, afterRoot, label string, renames map[string]string) (contract.CodeBundle, error) {
	before, err := readTree(beforeRoot, "before")
	if err != nil {
		return contract.CodeBundle{}, err
	}
	after, err := readTree(afterRoot, "after")
	if err != nil {
		return contract.CodeBundle{}, err
	}
	return BuildChanges(label, before, after, renames), nil
}

// BuildChanges 用已经读出的改动内容组装 payload。调用方只提供改动路径，
// 未改文件不参与，刷新成本只与改动数相关。
func BuildChanges(label string, before, after, renames map[string]string) contract.CodeBundle {
	started := time.Now()
	merged := mergeEntries(before, after, renames)
	entries := make([]deltaEntry, 0, len(merged))
	for _, entry := range merged {
		// 工作台只读改动文件；内容未变（例如只改了 mtime）不进入 payload。
		if entry.oldPath == "" && entry.hasBefore && entry.hasAfter && entry.before == entry.after {
			continue
		}
		entries = append(entries, entry)
	}
	sizes := make([]int, len(entries))
	for i := range entries {
		sizes[i] = len(entries[i].before) + len(entries[i].after)
	}
	keep := allocate(sizes, MaxTotalBytes)

	bundle := contract.CodeBundle{Root: label, Files: make([]contract.CodeFile, 0, len(entries)), Skipped: []string{}}
	for i, e := range entries {
		diag.Progress("bundle", e.path, i+1, len(entries))
		status := statusOf(e.before, e.hasBefore, e.after, e.hasAfter)
		if e.oldPath != "" {
			status = contract.CodeStatusRenamed
		}
		file := contract.CodeFile{
			Path:     e.path,
			Status:   status,
			Language: languageOf(e.path),
		}
		if e.oldPath != "" {
			old := e.oldPath
			file.OldPath = &old
		}
		if !keep[i] {
			bundle.Truncated = true
			bundle.Skipped = append(bundle.Skipped, e.path)
		} else {
			if e.hasBefore {
				file.Before = e.before
			}
			if e.hasAfter {
				file.After = e.after
			}
		}
		bundle.Files = append(bundle.Files, file)
	}
	diag.Infof("payload 完成 files=%d skipped=%d truncated=%v elapsed=%s",
		len(bundle.Files), len(bundle.Skipped), bundle.Truncated, time.Since(started).Round(time.Millisecond))
	return bundle
}

// Fit turns already-classified files into a payload bundle: sort by path,
// apply the same size budget as Build, and keep truncated paths visible.
// Patch input uses it because the diff itself already carries the status.
func Fit(root string, files []contract.CodeFile) contract.CodeBundle {
	sort.SliceStable(files, func(i, j int) bool { return files[i].Path < files[j].Path })
	sizes := make([]int, len(files))
	for i, file := range files {
		sizes[i] = len(file.Before) + len(file.After)
		if file.Language == "" {
			files[i].Language = languageOf(file.Path)
		}
	}
	keep := allocate(sizes, MaxTotalBytes)
	bundle := contract.CodeBundle{Root: root, Files: make([]contract.CodeFile, 0, len(files)), Skipped: []string{}}
	// Fit 只服务 patch 输入：hunk 外是空占位行。
	partial := true
	for i, file := range files {
		if !keep[i] || sizes[i] > MaxFileBytes {
			bundle.Truncated = true
			bundle.Skipped = append(bundle.Skipped, file.Path)
			file.Before, file.After = "", ""
		}
		file.Partial = &partial
		bundle.Files = append(bundle.Files, file)
	}
	return bundle
}

// LanguageOf exposes the payload language table to other diff sources.
func LanguageOf(path string) string { return languageOf(path) }

type deltaEntry struct {
	path                string
	oldPath             string
	before, after       string
	hasBefore, hasAfter bool
}

// mergeEntries 先合并 Git 重命名，再按内容完全一致兜底配对，
// 剩下的路径按普通新增/删除/修改输出。结果按新路径排序。
func mergeEntries(before, after map[string]string, renames map[string]string) []deltaEntry {
	started := time.Now()
	usedBefore := map[string]bool{}
	usedAfter := map[string]bool{}
	entries := make([]deltaEntry, 0, len(before)+len(after))

	// 1. Git 明确给出的重命名对。
	oldPaths := make([]string, 0, len(renames))
	for old := range renames {
		oldPaths = append(oldPaths, old)
	}
	sort.Strings(oldPaths)
	for _, old := range oldPaths {
		newPath := renames[old]
		b, bOK := before[old]
		a, aOK := after[newPath]
		if !bOK || !aOK || usedBefore[old] || usedAfter[newPath] {
			continue
		}
		entries = append(entries, deltaEntry{path: newPath, oldPath: old, before: b, after: a, hasBefore: true, hasAfter: true})
		usedBefore[old] = true
		usedAfter[newPath] = true
	}

	// 2. 内容完全一致时自己配对，覆盖目录比较与未跟踪文件。
	// 用 sha256 摘要做索引：直接拿整段正文当 map key 会为每次查找
	// 重新哈希整份文件，大仓库里这部分耗时很明显。
	added := make([]string, 0)
	for path := range after {
		if _, ok := before[path]; !ok && !usedAfter[path] {
			added = append(added, path)
		}
	}
	sort.Strings(added)
	hashDone := diag.Timed("hash")
	byContent := make(map[[sha256.Size]byte][]string, len(added))
	for i, path := range added {
		content := after[path]
		if content == "" {
			continue
		}
		diag.Progress("hash", path, i+1, len(added))
		digest := sha256.Sum256([]byte(content))
		byContent[digest] = append(byContent[digest], path)
	}
	removed := make([]string, 0)
	for path := range before {
		if _, ok := after[path]; !ok && !usedBefore[path] {
			removed = append(removed, path)
		}
	}
	sort.Strings(removed)
	hashed, contentPairs := 0, 0
	for i, old := range removed {
		content := before[old]
		if content == "" {
			continue
		}
		diag.Progress("hash", old, i+1, len(removed))
		hashed++
		digest := sha256.Sum256([]byte(content))
		list := byContent[digest]
		chosen := -1
		for i, candidate := range list {
			// 摘要碰撞概率极低，但配对必须逐字节相等，避免误报。
			if after[candidate] == content {
				chosen = i
				break
			}
		}
		if chosen < 0 {
			continue
		}
		newPath := list[chosen]
		byContent[digest] = append(list[:chosen], list[chosen+1:]...)
		entries = append(entries, deltaEntry{path: newPath, oldPath: old, before: content, after: after[newPath], hasBefore: true, hasAfter: true})
		usedBefore[old] = true
		usedAfter[newPath] = true
		contentPairs++
	}
	hashDone("added", len(added), "removed", len(removed), "hashed", hashed, "pairs", contentPairs)

	// 3. 其余路径按普通增删改输出。
	paths := make([]string, 0, len(before)+len(after))
	for path := range before {
		paths = append(paths, path)
	}
	for path := range after {
		if _, ok := before[path]; !ok {
			paths = append(paths, path)
		}
	}
	sort.Strings(paths)
	for _, path := range paths {
		if usedBefore[path] || usedAfter[path] {
			continue
		}
		b, bOK := before[path]
		a, aOK := after[path]
		entries = append(entries, deltaEntry{path: path, before: b, after: a, hasBefore: bOK, hasAfter: aOK})
	}

	sort.Slice(entries, func(i, j int) bool { return entries[i].path < entries[j].path })
	diag.Infof("diff 完成 renames=%d content_pairs=%d entries=%d elapsed=%s",
		len(renames), contentPairs, len(entries), time.Since(started).Round(time.Millisecond))
	return entries
}

// allocate 按体积从小到大分配正文预算。目录顺序下，大文件在前会吃掉
// 预算，让后面所有小文件都变成空卡片。
func allocate(sizes []int, max int) []bool {
	order := make([]int, len(sizes))
	for i := range sizes {
		order[i] = i
	}
	sort.SliceStable(order, func(left, right int) bool {
		return sizes[order[left]] < sizes[order[right]]
	})
	keep := make([]bool, len(sizes))
	total := 0
	for _, i := range order {
		if total+sizes[i] > max {
			continue
		}
		keep[i] = true
		total += sizes[i]
	}
	return keep
}

func statusOf(before string, hasBefore bool, after string, hasAfter bool) contract.CodeStatus {
	switch {
	case !hasBefore && hasAfter:
		return contract.CodeStatusAdded
	case hasBefore && !hasAfter:
		return contract.CodeStatusRemoved
	case before == after:
		return contract.CodeStatusUnchanged
	default:
		return contract.CodeStatusModified
	}
}

// readTree 读取目录下的文本文件。二进制、非普通文件与超限文件直接跳过。
//
// 非普通文件（FIFO、设备、符号链接、Windows junction）在 Info 之前就排除：
// 对 FIFO 调用 os.ReadFile 会永久阻塞，这正是「解析卡住」的一种可能。
func readTree(root, side string) (map[string]string, error) {
	started := time.Now()
	out := map[string]string{}
	stats := struct {
		Seen, Text, Binary, Large, NonRegular, ReadErrors int
		Bytes                                             int64
	}{}
	loggedReadErrors := 0
	err := filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			// 遍历错误带上路径；不中断整次比较，否则一个权限问题就全盘失败。
			diag.Warnf("遍历失败 tree=%s path=%q err=%v", side, p, err)
			return nil
		}
		if d.IsDir() {
			if p != root && ignore.Dir(d.Name()) {
				return filepath.SkipDir
			}
			return nil
		}
		stats.Seen++
		diag.Progress("walk", p, stats.Seen, 0)
		if !d.Type().IsRegular() {
			stats.NonRegular++
			diag.Debugf("跳过非普通文件 tree=%s path=%q type=%s", side, p, d.Type())
			return nil
		}
		info, err := d.Info()
		if err != nil {
			stats.ReadErrors++
			if loggedReadErrors < 10 {
				loggedReadErrors++
				diag.Warnf("读取文件信息失败 tree=%s path=%q err=%v", side, p, err)
			}
			return nil
		}
		if info.Size() > MaxFileBytes {
			stats.Large++
			diag.Debugf("跳过大文件 tree=%s path=%q size=%d", side, p, info.Size())
			return nil
		}
		rel, err := filepath.Rel(root, p)
		if err != nil {
			stats.ReadErrors++
			diag.Warnf("计算相对路径失败 tree=%s path=%q err=%v", side, p, err)
			return nil
		}
		rel = filepath.ToSlash(rel)
		diag.Progress("parse", rel, stats.Seen, 0)
		readStart := time.Now()
		raw, err := os.ReadFile(p)
		elapsed := time.Since(readStart)
		if err != nil {
			stats.ReadErrors++
			if loggedReadErrors < 10 {
				loggedReadErrors++
				diag.Warnf("读取文件失败 tree=%s path=%q err=%v", side, rel, err)
			}
			return nil
		}
		if bytes.IndexByte(raw, 0) >= 0 {
			stats.Binary++
			diag.Debugf("跳过二进制文件 tree=%s path=%q size=%d", side, rel, len(raw))
			return nil
		}
		if !utf8.Valid(raw) {
			diag.Debugf("文件不是合法 UTF-8，JSON 会用替换字符 tree=%s path=%q size=%d", side, rel, len(raw))
		}
		stats.Text++
		stats.Bytes += int64(len(raw))
		diag.ObserveFile("parse", rel, len(raw), elapsed)
		out[rel] = string(raw)
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("读取目录 %s 失败: %w", root, err)
	}
	diag.Infof("目录读取完成 tree=%s seen=%d text=%d binary=%d large=%d nonregular=%d read_errors=%d bytes=%d elapsed=%s",
		side, stats.Seen, stats.Text, stats.Binary, stats.Large, stats.NonRegular, stats.ReadErrors, stats.Bytes, time.Since(started).Round(time.Millisecond))
	return out, nil
}

// skipDir 已移到 internal/ignore，比较与轮询共用同一份规则。

var languages = map[string]string{
	".go":     "go",
	".mod":    "go",
	".sum":    "text",
	".ts":     "typescript",
	".tsx":    "tsx",
	".js":     "javascript",
	".jsx":    "jsx",
	".mjs":    "javascript",
	".cjs":    "javascript",
	".json":   "json",
	".yaml":   "yaml",
	".yml":    "yaml",
	".toml":   "toml",
	".md":     "markdown",
	".css":    "css",
	".scss":   "scss",
	".html":   "html",
	".py":     "python",
	".rs":     "rust",
	".java":   "java",
	".kt":     "kotlin",
	".c":      "c",
	".h":      "c",
	".cc":     "cpp",
	".cpp":    "cpp",
	".cxx":    "cpp",
	".hpp":    "cpp",
	".cs":     "csharp",
	".sh":     "shell",
	".bash":   "shell",
	".zsh":    "shell",
	".sql":    "sql",
	".swift":  "swift",
	".rb":     "ruby",
	".php":    "php",
	".scala":  "scala",
	".lua":    "lua",
	".cmake":  "cmake",
	".gradle": "groovy",
	".kts":    "kotlin",
	".tf":     "hcl",
	".tfvars": "hcl",
	".mk":     "makefile",
	".proto":  "protobuf",
	".txt":    "text",
	".xml":    "xml",
	".docker": "docker",
}

func languageOf(p string) string {
	base := strings.ToLower(filepath.Base(p))
	switch base {
	case "dockerfile":
		return "docker"
	case "makefile":
		return "makefile"
	case "cmakelists.txt":
		return "cmake"
	}
	ext := strings.ToLower(filepath.Ext(p))
	if lang, ok := languages[ext]; ok {
		return lang
	}
	if ext == "" {
		return "text"
	}
	return strings.TrimPrefix(ext, ".")
}
