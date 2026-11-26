// Package gitcompare 把「Git 提交选择」物化成两份源码目录。
//
// 语义刻意保持朴素：before 是 base 提交的子树，after 是 base 叠加
// 所选提交的文件版本。未选中的提交不会以任何形式进入比较结果，
// 即使它们改过同一个文件。代价是同一文件里未选中提交的改动会被
// 当成所选提交的改动；这一点写进 Comparison.Note，不隐藏。
package gitcompare

import (
	"archive/tar"
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/wlingze/intentflow/internal/contract"
	"github.com/wlingze/intentflow/internal/diag"
)

// Repo 绑定一个可执行的 Git 仓库（普通仓库或 worktree 均可）。
type Repo struct {
	Root   string // git rev-parse --show-toplevel 的结果
	Subdir string // 只比较这个子树；空表示整个仓库
}

// Open 打开仓库并校验 Git 可用。
func Open(dir, subdir string) (*Repo, error) {
	if dir == "" {
		return nil, fmt.Errorf("尚未指定 Git 仓库目录")
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	out, err := git(abs, "rev-parse", "--show-toplevel")
	if err != nil {
		return nil, fmt.Errorf("%s 不是 Git 仓库: %w", dir, err)
	}
	root := strings.TrimSpace(out)
	if root == "" {
		root = abs
	}
	sub := strings.TrimSpace(subdir)
	// Windows 用户常传 pkg\sub；git 的 treeish 只用 /，这里统一分隔符。
	sub = strings.Trim(strings.ReplaceAll(sub, `\`, "/"), "/")
	if sub == "." {
		sub = ""
	}
	return &Repo{Root: root, Subdir: sub}, nil
}

// Branch returns an explicit identity even in detached-HEAD checkouts.
func (r *Repo) Branch() (string, error) {
	out, err := git(r.Root, "symbolic-ref", "--quiet", "--short", "HEAD")
	if err == nil && strings.TrimSpace(out) != "" {
		return strings.TrimSpace(out), nil
	}
	sha, err := r.Resolve("HEAD")
	if err != nil {
		return "", err
	}
	return "detached:" + sha, nil
}

// Resolve 把一个 ref 解析成完整 commit SHA。
func (r *Repo) Resolve(ref string) (string, error) {
	if strings.TrimSpace(ref) == "" {
		ref = "HEAD"
	}
	out, err := git(r.Root, "rev-parse", "--verify", ref+"^{commit}")
	if err != nil {
		return "", fmt.Errorf("无法解析 %q: %w", ref, err)
	}
	return strings.TrimSpace(out), nil
}

// IsAncestor 判断 ancestor 是否在 descendant 的历史里。
func (r *Repo) IsAncestor(ancestor, descendant string) bool {
	if ancestor == "" || descendant == "" {
		return false
	}
	_, err := git(r.Root, "merge-base", "--is-ancestor", ancestor, descendant)
	return err == nil
}

// MergeBase 返回两个提交的最近公共祖先。没有共同历史时返回错误。
func (r *Repo) MergeBase(a, b string) (string, error) {
	out, err := git(r.Root, "merge-base", a, b)
	if err != nil {
		return "", err
	}
	sha := strings.TrimSpace(out)
	if sha == "" {
		return "", fmt.Errorf("%s 与 %s 没有共同祖先", a, b)
	}
	return sha, nil
}

// Upstream 返回当前分支的上游 ref，例如 origin/main。没有上游时返回空串。
func (r *Repo) Upstream() string {
	out, err := git(r.Root, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(out)
}

// RebaseResult 描述一次显式 rebase 的结果。
type RebaseResult struct {
	Rebased  bool   // true 表示 rebase 成功，HEAD 已移动
	Conflict bool   // true 表示发生冲突并已自动 abort
	Detail   string // 冲突或失败时的简短原因
}

// Rebase 把当前分支 rebase 到 ref。发生冲突时立即 git rebase --abort。
// 只有 abort 自身失败才返回 error；其它失败通过 RebaseResult 返回，调用方
// 可以安全地退回 merge-base 模式。
func (r *Repo) Rebase(ref string) (RebaseResult, error) {
	if _, err := git(r.Root, "rebase", ref); err != nil {
		if !r.rebaseInProgress() {
			return RebaseResult{Detail: strings.TrimSpace(err.Error())}, nil
		}
		if _, abortErr := git(r.Root, "rebase", "--abort"); abortErr != nil {
			return RebaseResult{}, fmt.Errorf("rebase 到 %s 冲突，自动 abort 失败: %w", ref, abortErr)
		}
		return RebaseResult{Conflict: true, Detail: strings.TrimSpace(err.Error())}, nil
	}
	return RebaseResult{Rebased: true}, nil
}

func (r *Repo) rebaseInProgress() bool {
	for _, name := range []string{"rebase-merge", "rebase-apply"} {
		out, err := git(r.Root, "rev-parse", "--git-path", name)
		if err != nil {
			continue
		}
		path := strings.TrimSpace(out)
		if !filepath.IsAbs(path) {
			path = filepath.Join(r.Root, path)
		}
		if _, err := os.Stat(path); err == nil {
			return true
		}
	}
	return false
}

// Distance 返回 descendant 比 ancestor 多出的提交数。anchors 必须是祖先。
func (r *Repo) Distance(ancestor, descendant string) (int, error) {
	out, err := git(r.Root, "rev-list", "--count", ancestor+".."+descendant)
	if err != nil {
		return 0, err
	}
	n, err := strconv.Atoi(strings.TrimSpace(out))
	if err != nil {
		return 0, fmt.Errorf("解析提交距离失败: %w", err)
	}
	return n, nil
}

// Commits 列出 base..head 范围内、触及 Subdir 的提交，按时间正序。
func (r *Repo) Commits(base, head string) ([]contract.Commit, error) {
	args := []string{
		"log", "--reverse", "--no-color",
		"--format=%H%x1f%h%x1f%an%x1f%aI%x1f%P%x1f%s",
	}
	// An empty base means "from the root": git reads "..HEAD" as an empty range.
	if base == "" {
		args = append(args, head)
	} else {
		args = append(args, base+".."+head)
	}
	if r.Subdir != "" {
		args = append(args, "--", r.Subdir)
	}
	out, err := git(r.Root, args...)
	if err != nil {
		return nil, err
	}
	commits := []contract.Commit{}
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		parts := strings.SplitN(line, "\x1f", 6)
		if len(parts) < 6 {
			continue
		}
		parents := []string{}
		if fields := strings.Fields(parts[4]); len(fields) > 0 {
			parents = fields
		}
		commits = append(commits, contract.Commit{
			Sha:     parts[0],
			Short:   parts[1],
			Author:  parts[2],
			Date:    parts[3],
			Parents: parents,
			Subject: parts[5],
		})
	}
	return commits, nil
}

// Show 读取单个提交的元数据，用于提交选择器。
func (r *Repo) Show(sha string) (contract.Commit, error) {
	out, err := git(r.Root, "show", "-s", "--no-color", "--format=%H%x1f%h%x1f%an%x1f%aI%x1f%P%x1f%s", sha)
	if err != nil {
		return contract.Commit{}, err
	}
	parts := strings.SplitN(strings.TrimSpace(out), "\x1f", 6)
	if len(parts) < 6 {
		return contract.Commit{}, fmt.Errorf("无法解析提交 %s", sha)
	}
	parents := []string{}
	if fields := strings.Fields(parts[4]); len(fields) > 0 {
		parents = fields
	}
	return contract.Commit{
		Sha:     parts[0],
		Short:   parts[1],
		Author:  parts[2],
		Date:    parts[3],
		Parents: parents,
		Subject: parts[5],
	}, nil
}

// Renames 返回 base..head 之间的重命名对，键为旧路径，值为新路径。
// 路径相对 Subdir，子树外的改动被丢弃。head 为空表示工作区。
// 使用 -z：非 ASCII 路径不会被 git 加引号转义（Windows 中文文件名常见）。
func (r *Repo) Renames(base, head string) (map[string]string, error) {
	if strings.TrimSpace(base) == "" {
		return nil, nil
	}
	args := []string{"diff", "-M", "--name-status", "--no-color", "-z", base}
	if head != "" && !strings.EqualFold(head, "WORKTREE") {
		args = append(args, head)
	}
	if r.Subdir != "" {
		args = append(args, "--", r.Subdir)
	}
	out, err := git(r.Root, args...)
	if err != nil {
		return nil, err
	}
	renames := map[string]string{}
	for _, record := range parseNameStatus(out) {
		if !strings.HasPrefix(record.status, "R") {
			continue
		}
		oldRel, oldOK := r.rel(record.oldPath)
		newRel, newOK := r.rel(record.newPath)
		if oldOK && newOK {
			renames[oldRel] = newRel
		}
	}
	diag.Debugf("renames base=%s head=%s count=%d", shortSHA(base), shortSHA(head), len(renames))
	return renames, nil
}

// ChangedFiles 列出 base..head 之间改动过的文件，路径相对 Subdir。
// 用 --name-only：重命名只算新路径一次。head 为空表示工作区。
func (r *Repo) ChangedFiles(base, head string) ([]string, error) {
	if strings.TrimSpace(base) == "" {
		return nil, nil
	}
	args := []string{"diff", "--name-only", "--no-color", "-z", base}
	if head != "" && !strings.EqualFold(head, "WORKTREE") {
		args = append(args, head)
	}
	if r.Subdir != "" {
		args = append(args, "--", r.Subdir)
	}
	out, err := git(r.Root, args...)
	if err != nil {
		return nil, err
	}
	paths := []string{}
	for _, field := range strings.Split(out, "\x00") {
		if field == "" {
			continue
		}
		if p, ok := r.rel(field); ok && p != "" {
			paths = append(paths, p)
		}
	}
	return paths, nil
}

// nameStatus 是一条 --name-status -z 记录。rename/copy 有两个路径。
type nameStatus struct {
	status  string
	oldPath string
	newPath string
}

// parseNameStatus 解析 git --name-status -z 输出：
// "M\0path\0" 或 "R100\0old\0new\0"。
func parseNameStatus(out string) []nameStatus {
	fields := strings.Split(out, "\x00")
	records := make([]nameStatus, 0, len(fields)/2)
	for i := 0; i < len(fields); i++ {
		status := fields[i]
		if status == "" || len(status) < 1 {
			continue
		}
		switch status[0] {
		case 'R', 'C':
			if i+2 >= len(fields) {
				return records
			}
			records = append(records, nameStatus{status: status, oldPath: fields[i+1], newPath: fields[i+2]})
			i += 2
		default:
			if i+1 >= len(fields) {
				return records
			}
			records = append(records, nameStatus{status: status, oldPath: fields[i+1]})
			i++
		}
	}
	return records
}

// StatusFiles 返回工作区里未提交的文件，路径相对 Subdir。
func (r *Repo) StatusFiles() ([]string, error) {
	entries, err := r.statusEntries()
	if err != nil {
		return nil, err
	}
	files := make([]string, 0, len(entries))
	for _, entry := range entries {
		files = append(files, entry.path)
	}
	return files, nil
}

type statusEntry struct {
	code    string
	path    string
	oldPath string
}

// statusEntries 保留 XY 状态码；暂存与未暂存对同一路径是不同状态。
// 所有 Git 报出的路径都保留，范围只由 Subdir 限制；不额外过滤路径。
//
// -z 输出不做路径转义，所以这里不能 TrimSpace / 去掉引号：Windows 上
// 文件名允许前后空格，去掉后路径就对不上磁盘。
func (r *Repo) statusEntries() ([]statusEntry, error) {
	started := time.Now()
	out, err := git(r.Root, "status", "--porcelain=v1", "-z", "-uall")
	if err != nil {
		return nil, err
	}
	fields := strings.Split(out, "\x00")
	entries := make([]statusEntry, 0, len(fields))
	for i := 0; i < len(fields); i++ {
		field := fields[i]
		if len(field) < 4 {
			continue
		}
		code := field[:2]
		oldPath := ""
		if code[0] == 'R' || code[0] == 'C' {
			// -z 格式：新路径在前，原路径是下一条 NUL 分隔的记录。
			if i+1 < len(fields) {
				i++
				if oldRel, ok := r.relative(fields[i]); ok {
					oldPath = oldRel
				}
			}
		}
		p, ok := r.relative(field[3:])
		if !ok || p == "" {
			continue
		}
		entries = append(entries, statusEntry{code: code, path: p, oldPath: oldPath})
	}
	diag.ObserveOp("status", "git status -uall", time.Since(started))
	diag.Debugf("status 完成 entries=%d elapsed=%s", len(entries), time.Since(started).Round(time.Millisecond))
	return entries, nil
}

// WorktreeChange 是一个未提交改动；Code 保留 porcelain 的 XY 状态码。
type WorktreeChange struct {
	Code    string
	Path    string
	OldPath string
}

// WorktreeChanges 列出参与比较的未提交改动。
func (r *Repo) WorktreeChanges() ([]WorktreeChange, error) {
	state, err := r.WorktreeState()
	if err != nil {
		return nil, err
	}
	return state.Changes, nil
}

// WorktreeState 是一次状态读取的结果：HEAD、指纹与改动列表。
// 刷新 diff 和页面轮询共用这一次 git status。
type WorktreeState struct {
	HEAD        string
	Fingerprint string
	Changes     []WorktreeChange
}

// WorktreeState 读取 HEAD、porcelain 状态和每个改动路径的 stat。
// 不读文件正文；同一路径再次保存也会改变 mtime，因此能发现内容编辑。
func (r *Repo) WorktreeState() (WorktreeState, error) {
	started := time.Now()
	entries, err := r.statusEntries()
	if err != nil {
		return WorktreeState{}, err
	}
	head, _ := git(r.Root, "rev-parse", "HEAD")
	head = strings.TrimSpace(head)
	sum := sha256.New()
	fmt.Fprintf(sum, "v1\nhead:%s\n", head)
	changes := make([]WorktreeChange, 0, len(entries))
	for _, entry := range entries {
		changes = append(changes, WorktreeChange{Code: entry.code, Path: entry.path, OldPath: entry.oldPath})
		fmt.Fprintf(sum, "%s path:%s\n", entry.code, entry.path)
		info, err := os.Lstat(filepath.Join(r.Worktree(), filepath.FromSlash(entry.path)))
		if err != nil {
			fmt.Fprint(sum, "missing\n")
			continue
		}
		fmt.Fprintf(sum, "%s %d %d\n", info.Mode(), info.Size(), info.ModTime().UnixNano())
	}
	diag.ObserveOp("fingerprint", "worktree", time.Since(started))
	return WorktreeState{HEAD: head, Fingerprint: hex.EncodeToString(sum.Sum(nil)), Changes: changes}, nil
}

// ReadWorktreeFile 读取工作区里的任意普通文件（包括二进制）。
func (r *Repo) ReadWorktreeFile(p string, limit int64) ([]byte, bool) {
	rel, ok := r.relative(p)
	if !ok {
		return nil, false
	}
	full := filepath.Join(r.Worktree(), filepath.FromSlash(rel))
	info, err := os.Lstat(full)
	if err != nil || !info.Mode().IsRegular() || info.Size() > limit {
		return nil, false
	}
	raw, err := os.ReadFile(full)
	if err != nil {
		return nil, false
	}
	return raw, true
}

// ReadWorktreeText 读取工作区里的文本文件。非普通文件、二进制或
// 超过 limit 的文件返回 ok=false。
func (r *Repo) ReadWorktreeText(p string, limit int64) (string, bool) {
	full := filepath.Join(r.Worktree(), filepath.FromSlash(p))
	info, err := os.Lstat(full)
	if err != nil || !info.Mode().IsRegular() || info.Size() > limit {
		return "", false
	}
	raw, err := os.ReadFile(full)
	if err != nil || bytes.IndexByte(raw, 0) >= 0 {
		return "", false
	}
	return string(raw), true
}

// ReadRefText 读取提交里的文本文件；语义与 ReadWorktreeText 相同。
func (r *Repo) ReadRefText(ref, p string, limit int64) (string, bool) {
	text, ok := r.ReadRefTexts(ref, []string{p}, limit)[p]
	return text, ok
}

// ReadRefFile 读取提交里的任意普通文件（包括二进制）。
func (r *Repo) ReadRefFile(ref, p string, limit int64) ([]byte, bool) {
	rel, ok := r.relative(p)
	if !ok {
		return nil, false
	}
	full := rel
	if r.Subdir != "" {
		full = r.Subdir + "/" + rel
	}
	treeish := ref + ":" + full
	sizeText, err := git(r.Root, "cat-file", "-s", treeish)
	if err != nil {
		return nil, false
	}
	size, err := strconv.ParseInt(strings.TrimSpace(sizeText), 10, 64)
	if err != nil || size < 0 || size > limit {
		return nil, false
	}
	raw, err := git(r.Root, "cat-file", "-p", treeish)
	if err != nil {
		return nil, false
	}
	return []byte(raw), true
}

// ReadRefTexts 用一个 git cat-file --batch 读取多个提交文件。
// 缺失、二进制与超过 limit 的文件不出现在结果里；输出顺序与输入一致。
func (r *Repo) ReadRefTexts(ref string, paths []string, limit int64) map[string]string {
	out := make(map[string]string, len(paths))
	type query struct{ rel, full string }
	queries := make([]query, 0, len(paths))
	for _, p := range paths {
		if strings.ContainsAny(p, "\n\r") {
			continue
		}
		full := p
		if r.Subdir != "" {
			full = r.Subdir + "/" + p
		}
		queries = append(queries, query{rel: p, full: ref + ":" + full})
	}
	if len(queries) == 0 {
		return out
	}
	cmd := exec.Command("git", "-C", r.Root, "cat-file", "--batch")
	cmd.Env = gitEnv()
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return out
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return out
	}
	if err := cmd.Start(); err != nil {
		return out
	}
	go func() {
		writer := bufio.NewWriter(stdin)
		for _, q := range queries {
			_, _ = writer.WriteString(q.full + "\n")
		}
		_ = writer.Flush()
		_ = stdin.Close()
	}()
	reader := bufio.NewReader(stdout)
	for _, q := range queries {
		header, err := reader.ReadString('\n')
		if err != nil {
			_ = cmd.Process.Kill()
			break
		}
		fields := strings.Fields(header)
		if len(fields) < 3 || fields[len(fields)-1] == "missing" {
			continue
		}
		size, err := strconv.ParseInt(fields[len(fields)-1], 10, 64)
		if err != nil || fields[len(fields)-2] != "blob" {
			// 非 blob 或坏头：仍要消费后面可能存在的正文。
			if err == nil {
				_, _ = io.CopyN(io.Discard, reader, size+1)
			}
			continue
		}
		if size > limit {
			_, _ = io.CopyN(io.Discard, reader, size+1)
			continue
		}
		raw := make([]byte, size)
		if _, err := io.ReadFull(reader, raw); err != nil {
			_ = cmd.Process.Kill()
			break
		}
		if _, err := reader.Discard(1); err != nil { // 条目末尾的换行
			_ = cmd.Process.Kill()
			break
		}
		if bytes.IndexByte(raw, 0) < 0 {
			out[q.rel] = string(raw)
		}
	}
	_ = cmd.Wait()
	return out
}

// relative 把仓库根下的路径映射到 Subdir；返回 false 表示在子树之外。
func (r *Repo) relative(p string) (string, bool) {
	if r.Subdir != "" {
		prefix := r.Subdir + "/"
		switch {
		case p == r.Subdir:
			return "", false
		case strings.HasPrefix(p, prefix):
			p = strings.TrimPrefix(p, prefix)
		default:
			return "", false
		}
	}
	if p == "" {
		return "", false
	}
	return p, true
}

// WorktreeFingerprint 给出工作区当前状态的短指纹，供页面轮询本地改动。
//
// 指纹只包含 HEAD、porcelain 状态和每个改动路径的 stat（模式、大小、
// mtime），不读文件正文；对同一路径再次保存也会改变 mtime，所以能发现
// 「状态码不变、内容已改」的编辑。
func (r *Repo) WorktreeFingerprint() (string, error) {
	state, err := r.WorktreeState()
	if err != nil {
		return "", err
	}
	return state.Fingerprint, nil
}

// HasParent 判断提交是否有第一父提交。
func (r *Repo) HasParent(sha string) bool {
	_, err := r.Resolve(sha + "^1")
	return err == nil
}

// ArchiveRef 把 ref 下的子树导出到 dst。用于「基线提交 → 当前工作区」比较。
func (r *Repo) ArchiveRef(ref, dst string) error {
	if err := os.MkdirAll(dst, 0o755); err != nil {
		return err
	}
	return r.archive(ref, dst)
}

// SnapshotRef materializes ref as a directory of hardlinks to the live
// worktree, then replaces files that differ from ref with the ref blob.
// Only changed and deleted files cost data IO; a large clean tree is linked
// in place. Callers treat the result as read-only.
func (r *Repo) SnapshotRef(ref, dst string) error {
	if err := os.MkdirAll(dst, 0o755); err != nil {
		return err
	}
	tree, err := git(r.Root, "ls-tree", "-r", "-z", ref)
	if err != nil {
		return err
	}
	modes := map[string]string{}
	for _, entry := range strings.Split(tree, "\x00") {
		if entry == "" {
			continue
		}
		meta, repoPath, ok := strings.Cut(entry, "\t")
		if !ok {
			continue
		}
		fields := strings.Fields(meta)
		if len(fields) < 3 || fields[1] != "blob" {
			continue
		}
		rel, ok := r.rel(repoPath)
		if !ok || rel == "" {
			continue
		}
		modes[rel] = fields[0]
		target := filepath.Join(dst, rel)
		source := filepath.Join(r.Worktree(), rel)
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		if _, statErr := os.Lstat(source); statErr == nil {
			if linkErr := os.Link(source, target); linkErr == nil {
				continue
			}
			if copyErr := copyFile(source, target); copyErr == nil {
				continue
			}
		}
		if err := r.writeRefFile(ref, repoPath, target, fields[0]); err != nil {
			return err
		}
	}
	diff, err := git(r.Root, "diff", "--name-status", "-z", ref, "--")
	if err != nil {
		return err
	}
	parts := strings.Split(diff, "\x00")
	for i := 0; i < len(parts); {
		status := parts[i]
		if status == "" {
			i++
			continue
		}
		i++
		if i >= len(parts) {
			break
		}
		repoPath := parts[i]
		i++
		if strings.HasPrefix(status, "R") || strings.HasPrefix(status, "C") {
			if i < len(parts) {
				i++ // new path is not part of ref
			}
			continue
		}
		if status == "A" || status == "D" {
			continue
		}
		rel, ok := r.rel(repoPath)
		if !ok || rel == "" {
			continue
		}
		mode := modes[rel]
		if mode == "" {
			mode = "100644"
		}
		if err := r.writeRefFile(ref, repoPath, filepath.Join(dst, rel), mode); err != nil {
			return err
		}
	}
	return nil
}

func (r *Repo) writeRefFile(ref, repoPath, target, mode string) error {
	out, err := git(r.Root, "show", ref+":"+repoPath)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return err
	}
	perm := os.FileMode(0o644)
	if mode == "100755" {
		perm = 0o755
	}
	tmp, err := os.CreateTemp(filepath.Dir(target), ".intentflow-snapshot-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	if _, err := tmp.WriteString(out); err != nil {
		tmp.Close()
		_ = os.Remove(tmpName)
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	if err := os.Chmod(tmpName, perm); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	if err := os.Rename(tmpName, target); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	return nil
}

func copyFile(src, dst string) error {
	data, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	return os.WriteFile(dst, data, 0o644)
}

// Worktree 返回工作区中参与比较的目录。
func (r *Repo) Worktree() string {
	if r.Subdir == "" {
		return r.Root
	}
	return filepath.Join(r.Root, filepath.FromSlash(r.Subdir))
}

// Materialize 生成两份目录，返回 before、after 路径。调用方负责删除 tempRoot。
func (r *Repo) Materialize(base string, shas []string, tempRoot string) (string, string, error) {
	beforeDir := filepath.Join(tempRoot, "before")
	afterDir := filepath.Join(tempRoot, "after")
	if err := os.MkdirAll(beforeDir, 0o755); err != nil {
		return "", "", err
	}
	// base 为空表示根提交之前的空树：before 侧保持空目录。
	if base != "" {
		if err := r.archive(base, beforeDir); err != nil {
			return "", "", fmt.Errorf("导出 %s 失败: %w", base, err)
		}
	}
	if err := copyTree(beforeDir, afterDir); err != nil {
		return "", "", fmt.Errorf("复制基线失败: %w", err)
	}
	for _, sha := range shas {
		if err := r.applyCommit(sha, afterDir); err != nil {
			return "", "", fmt.Errorf("应用提交 %s 失败: %w", sha, err)
		}
	}
	return beforeDir, afterDir, nil
}

// archive 用 git archive 导出 ref 下的子树，直接解包到 dst。
//
// 注意：tar.Reader 读到两个零块就返回 EOF，但 git 还会写 tar 记录填充
// （通常补齐到 10 KiB）。必须把 stdout 剩下的字节读完，否则子进程会阻塞
// 在写满的管道上，cmd.Wait 永远不返回。Windows 匿名管道默认只有 4 KiB，
// 这个死锁在 Windows 上几乎必现；Linux 是 64 KiB，小仓库碰巧不触发。
func (r *Repo) archive(ref, dst string) error {
	treeish := ref
	if r.Subdir != "" {
		treeish = ref + ":" + r.Subdir
	}
	started := time.Now()
	diag.Debugf("archive 开始 ref=%q treeish=%q root=%q dst=%q", ref, treeish, r.Root, dst)
	cmd := exec.Command("git", "-C", r.Root, "archive", "--format=tar", treeish)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return fmt.Errorf("git archive %s: 获取 stdout 失败: %w", treeish, err)
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("启动 git archive %s 失败: %w", treeish, err)
	}

	stats, extractErr := extractTar(stdout, dst)
	if extractErr != nil {
		// tar 流不可用；先结束 git，避免它继续往管道里写整个归档。
		_ = cmd.Process.Kill()
	}
	// 无论解包成功还是失败都要排空剩余输出：成功时是 tar 记录填充，
	// 失败时是未读完的归档。排空后 cmd.Wait 才会返回。
	drained, drainErr := io.Copy(io.Discard, stdout)
	waitErr := cmd.Wait()

	elapsed := time.Since(started)
	message := strings.TrimSpace(stderr.String())
	if extractErr != nil {
		diag.Warnf("archive 解包失败 treeish=%q entries=%d skipped=%d elapsed=%s err=%v stderr=%q",
			treeish, stats.Entries, stats.Skipped, elapsed.Round(time.Millisecond), extractErr, clip(message, 2048))
		if message != "" {
			return fmt.Errorf("解包 git archive %s 失败: %w；git: %s", treeish, extractErr, clip(message, 2048))
		}
		return fmt.Errorf("解包 git archive %s 失败: %w", treeish, extractErr)
	}
	if waitErr != nil {
		diag.Warnf("git archive 退出失败 treeish=%q drained=%d elapsed=%s stderr=%q", treeish, drained, elapsed.Round(time.Millisecond), clip(message, 2048))
		if message != "" {
			return fmt.Errorf("git archive %s 失败: %w；git: %s", treeish, waitErr, clip(message, 2048))
		}
		return fmt.Errorf("git archive %s 失败: %w", treeish, waitErr)
	}
	if drainErr != nil {
		diag.Debugf("archive 排空 stdout 失败 treeish=%q err=%v", treeish, drainErr)
	}
	diag.Infof("archive 完成 treeish=%q entries=%d files=%d dirs=%d bytes=%d skipped=%d drained=%d elapsed=%s",
		treeish, stats.Entries, stats.Files, stats.Dirs, stats.Bytes, stats.Skipped, drained, elapsed.Round(time.Millisecond))
	return nil
}

// tarStats 记录一次归档解包的规模，供日志与测试使用。
type tarStats struct {
	Entries int
	Files   int
	Dirs    int
	Skipped int
	Bytes   int64
}

func clip(text string, limit int) string {
	if len(text) <= limit {
		return text
	}
	return text[:limit] + "…"
}

func extractTar(reader io.Reader, dst string) (tarStats, error) {
	var stats tarStats
	tr := tar.NewReader(reader)
	last := ""
	// Windows 文件系统大小写不敏感；记录已见路径，遇到只差大小写的
	// 两条归档路径时告警，避免静默覆盖。
	seen := map[string]string{}
	for {
		header, err := tr.Next()
		if err == io.EOF {
			return stats, nil
		}
		if err != nil {
			return stats, fmt.Errorf("读取第 %d 个 tar 条目失败（上一条 %q）: %w", stats.Entries+1, last, err)
		}
		stats.Entries++
		last = header.Name
		entryStart := time.Now()
		diag.Progress("extract", header.Name, stats.Entries, 0)

		name := filepath.Clean(header.Name)
		if name == "." || filepath.IsAbs(name) || name == ".." || strings.HasPrefix(name, ".."+string(filepath.Separator)) {
			stats.Skipped++
			diag.Warnf("跳过越界归档路径 name=%q", header.Name)
			continue
		}
		target := filepath.Join(dst, name)
		rel, err := filepath.Rel(dst, target)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			stats.Skipped++
			diag.Warnf("跳过越界归档路径 name=%q target=%q err=%v", header.Name, target, err)
			continue
		}

		if runtime.GOOS == "windows" {
			if strings.Contains(header.Name, `\`) {
				diag.Warnf("归档路径含反斜杠，Windows 当成目录分隔符 name=%q", header.Name)
			}
			key := strings.ToLower(filepath.ToSlash(name))
			if previous, ok := seen[key]; ok && previous != name {
				diag.Warnf("Windows 大小写冲突，后者会覆盖前者 first=%q second=%q", previous, name)
			}
			seen[key] = name
		}

		switch header.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(target, 0o755); err != nil {
				stats.Skipped++
				diag.Warnf("跳过目录 name=%q target=%q err=%v", header.Name, target, err)
				continue
			}
			stats.Dirs++
		case tar.TypeReg, tar.TypeRegA:
			if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
				stats.Skipped++
				diag.Warnf("创建父目录失败 name=%q target=%q err=%v", header.Name, target, err)
				continue
			}
			file, err := os.OpenFile(target, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o644)
			if err != nil {
				stats.Skipped++
				diag.Warnf("创建文件失败 name=%q target=%q err=%v", header.Name, target, err)
				continue
			}
			written, copyErr := io.Copy(file, tr)
			closeErr := file.Close()
			stats.Bytes += written
			if copyErr != nil || closeErr != nil {
				stats.Skipped++
				_ = os.Remove(target)
				diag.Warnf("写入文件失败 name=%q target=%q written=%d err=%v close_err=%v", header.Name, target, written, copyErr, closeErr)
				continue
			}
			stats.Files++
		default:
			// 符号链接、硬链接、pax 头等不进入 payload，跳过是预期行为。
			diag.Debugf("跳过非普通归档条目 name=%q type=%d", header.Name, header.Typeflag)
		}
		diag.ObserveFile("extract", target, int(header.Size), time.Since(entryStart))
	}
}

// applyCommit 把单个提交在子树内的文件版本覆盖到工作目录。
//
// 只看文件级结果：新增/修改写入选后提交的 blob，删除则移除文件。
// 合并提交取第一父提交作为 diff 基线；没有父提交的根提交按空树处理。
func (r *Repo) applyCommit(sha, workDir string) error {
	started := time.Now()
	base := sha + "^1"
	if _, err := git(r.Root, "rev-parse", "--verify", base+"^{commit}"); err != nil {
		base = "4b825dc642cb6eb9a060e54bf8d69288fbee4904" // empty tree
	}
	out, err := git(r.Root, "diff-tree", "-r", "--no-commit-id", "--name-status", "-z", base, sha)
	if err != nil {
		return err
	}
	count := 0
	for _, record := range parseNameStatus(out) {
		diag.Progress("apply", record.oldPath, count+1, 0)
		status := record.status
		switch {
		case strings.HasPrefix(status, "R"), strings.HasPrefix(status, "C"):
			if record.newPath == "" {
				continue
			}
			r.removePath(workDir, record.oldPath)
			if err := r.writeBlob(sha, record.newPath, workDir); err != nil {
				return err
			}
		case status == "D":
			r.removePath(workDir, record.oldPath)
		default:
			if err := r.writeBlob(sha, record.oldPath, workDir); err != nil {
				return err
			}
		}
		count++
	}
	diag.Debugf("applyCommit sha=%s files=%d elapsed=%s", shortSHA(sha), count, time.Since(started).Round(time.Millisecond))
	return nil
}

func (r *Repo) removePath(workDir, repoPath string) {
	rel, ok := r.rel(repoPath)
	if !ok {
		return
	}
	_ = os.Remove(filepath.Join(workDir, rel))
}

func (r *Repo) writeBlob(sha, repoPath, workDir string) error {
	rel, ok := r.rel(repoPath)
	if !ok {
		return nil
	}
	out, err := git(r.Root, "show", sha+":"+repoPath)
	if err != nil {
		return err
	}
	target := filepath.Join(workDir, rel)
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(target), ".intentflow-write-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	if _, err := tmp.WriteString(out); err != nil {
		tmp.Close()
		_ = os.Remove(tmpName)
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	if err := os.Chmod(tmpName, 0o644); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	if err := os.Rename(tmpName, target); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	return nil
}

// rel 只接受 Subdir 以内的路径；子树外的改动不影响比较结果。
func (r *Repo) rel(repoPath string) (string, bool) {
	clean := filepath.ToSlash(repoPath)
	if r.Subdir == "" {
		return clean, true
	}
	prefix := r.Subdir + "/"
	if clean == r.Subdir {
		return "", false
	}
	if !strings.HasPrefix(clean, prefix) {
		return "", false
	}
	return strings.TrimPrefix(clean, prefix), true
}

func copyTree(src, dst string) error {
	return filepath.WalkDir(src, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		if entry.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		if !entry.Type().IsRegular() {
			diag.Debugf("copyTree 跳过非普通文件 path=%q type=%s", path, entry.Type())
			return nil
		}
		// Hardlink the baseline into the working copy. applyCommit rewrites
		// changed blobs atomically, so the before tree stays intact while the
		// copy costs no data IO.
		if err := os.Link(path, target); err == nil {
			return nil
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		return os.WriteFile(target, data, 0o644)
	})
}

func git(dir string, args ...string) (string, error) {
	started := time.Now()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		diag.Debugf("git 失败 args=%q elapsed=%s err=%q", args, time.Since(started).Round(time.Millisecond), clip(msg, 1024))
		return "", fmt.Errorf("%s", msg)
	}
	diag.Debugf("git 完成 args=%q bytes=%d elapsed=%s", args, len(out), time.Since(started).Round(time.Millisecond))
	return string(out), nil
}

func gitEnv() []string {
	return append(os.Environ(), "GIT_OPTIONAL_LOCKS=0")
}

func shortSHA(sha string) string {
	if len(sha) > 8 {
		return sha[:8]
	}
	return sha
}

// Depth 返回子目录的层数，供调用方拼显示标签。
func Depth(subdir string) int {
	subdir = strings.Trim(subdir, "/")
	if subdir == "" {
		return 0
	}
	return len(strings.Split(subdir, "/"))
}
