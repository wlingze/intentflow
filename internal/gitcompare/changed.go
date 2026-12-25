package gitcompare

import (
	"bufio"
	"bytes"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

// rawChange 是 git diff --raw -z 的一条记录。
type rawChange struct {
	oldMode, newMode string
	oldSHA, newSHA   string
	status           string
	oldPath, newPath string
}

// ChangedTexts 只读取 base..head 之间改动文件的文本正文，不导出整棵树。
// 返回的 before/after 路径相对 Subdir；缺失、二进制、非普通文件与超过
// limit 的文件不进入结果，和目录读取（readTree + BuildChanges）的语义一致。
func (r *Repo) ChangedTexts(base, head string, limit int64) (before, after map[string]string, renames map[string]string, err error) {
	if strings.TrimSpace(head) == "" {
		return nil, nil, nil, fmt.Errorf("缺少终点提交")
	}
	var out string
	var records []rawChange
	if base == "" {
		args := []string{"ls-tree", "-r", "-z", "--full-tree", head}
		if r.Subdir != "" {
			args = append(args, r.Subdir)
		}
		out, err = git(r.Root, args...)
		if err != nil {
			return nil, nil, nil, err
		}
		records = parseLSTree(out)
	} else {
		args := []string{"diff", "--raw", "--no-abbrev", "-M", "-z", "--no-color", base, head}
		if r.Subdir != "" {
			args = append(args, "--", r.Subdir)
		}
		out, err = git(r.Root, args...)
		if err != nil {
			return nil, nil, nil, err
		}
		records = parseRawDiff(out)
	}

	type blobJob struct{ path, sha string }
	var beforeJobs, afterJobs []blobJob
	before = map[string]string{}
	after = map[string]string{}
	renames = map[string]string{}
	shas := map[string]bool{}
	shaList := make([]string, 0)

	for _, rec := range records {
		status := rec.status
		if status == "" {
			continue
		}
		kind := status[0]
		oldPath, newPath := rec.oldPath, rec.newPath
		oldRel, oldOK := r.rel(oldPath)
		newRel, newOK := r.rel(newPath)
		if oldPath == "" {
			oldOK = false
		}
		if newPath == "" {
			newOK = false
		}
		if kind == 'R' && oldOK && newOK {
			renames[oldRel] = newRel
		}
		addOld := oldOK && regularFileMode(rec.oldMode)
		addNew := newOK && regularFileMode(rec.newMode)
		switch kind {
		case 'A':
			addOld = false
		case 'D':
			addNew = false
		case 'C':
			addOld = false
		}
		// 纯模式变更（内容 blob 相同、路径不变）在 BuildChanges 里会被跳过，
		// 不必读取正文。
		if addOld && addNew && oldRel == newRel && rec.oldSHA != "" && rec.oldSHA == rec.newSHA {
			continue
		}
		if addOld && rec.oldSHA != "" && !isZeroSHA(rec.oldSHA) {
			beforeJobs = append(beforeJobs, blobJob{oldRel, rec.oldSHA})
			if !shas[rec.oldSHA] {
				shas[rec.oldSHA] = true
				shaList = append(shaList, rec.oldSHA)
			}
		}
		if addNew && rec.newSHA != "" && !isZeroSHA(rec.newSHA) {
			afterJobs = append(afterJobs, blobJob{newRel, rec.newSHA})
			if !shas[rec.newSHA] {
				shas[rec.newSHA] = true
				shaList = append(shaList, rec.newSHA)
			}
		}
	}

	blobs, err := r.readBlobTexts(shaList, limit)
	if err != nil {
		return nil, nil, nil, err
	}
	for _, job := range beforeJobs {
		if text, ok := blobs[job.sha]; ok {
			before[job.path] = text
		}
	}
	for _, job := range afterJobs {
		if text, ok := blobs[job.sha]; ok {
			after[job.path] = text
		}
	}
	return before, after, renames, nil
}

// parseLSTree 解析 git ls-tree -r -z 的输出，表示空树到 head 全是新增。
func parseLSTree(out string) []rawChange {
	fields := strings.Split(out, "\x00")
	records := make([]rawChange, 0, len(fields))
	for _, entry := range fields {
		if entry == "" {
			continue
		}
		meta, path, ok := strings.Cut(entry, "\t")
		if !ok {
			continue
		}
		parts := strings.Fields(meta)
		if len(parts) < 3 || parts[1] != "blob" {
			continue
		}
		records = append(records, rawChange{
			oldMode: "000000", newMode: parts[0], oldSHA: "", newSHA: parts[2],
			status: "A", oldPath: path, newPath: path,
		})
	}
	return records
}

// parseRawDiff 解析 git diff --raw --no-abbrev -z 的输出：
// ":100644 100644 <oldsha> <newsha> M\0path\0"；R/C 记录后跟两个路径。
func parseRawDiff(out string) []rawChange {
	fields := strings.Split(out, "\x00")
	records := make([]rawChange, 0, len(fields)/2)
	for i := 0; i < len(fields); {
		header := fields[i]
		i++
		if !strings.HasPrefix(header, ":") {
			continue
		}
		parts := strings.Fields(header[1:])
		if len(parts) < 5 {
			continue
		}
		rec := rawChange{
			oldMode: parts[0], newMode: parts[1],
			oldSHA: parts[2], newSHA: parts[3],
			status: parts[4],
		}
		switch rec.status[0] {
		case 'R', 'C':
			if i+1 >= len(fields) {
				return records
			}
			rec.oldPath, rec.newPath = fields[i], fields[i+1]
			i += 2
		default:
			if i >= len(fields) {
				return records
			}
			rec.oldPath, rec.newPath = fields[i], fields[i]
			i++
		}
		records = append(records, rec)
	}
	return records
}

func regularFileMode(mode string) bool {
	return mode == "100644" || mode == "100755"
}

func isZeroSHA(sha string) bool {
	if len(sha) == 0 {
		return true
	}
	return strings.Trim(sha, "0") == ""
}

// readBlobTexts 用一个 git cat-file --batch 按对象 SHA 读取正文。
// 非 blob、缺失、超过 limit 与含 NUL 的二进制不出现在结果里。
func (r *Repo) readBlobTexts(shas []string, limit int64) (map[string]string, error) {
	out := make(map[string]string, len(shas))
	if len(shas) == 0 {
		return out, nil
	}
	cmd := exec.Command("git", "-C", r.Root, "cat-file", "--batch")
	cmd.Env = gitEnv()
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	go func() {
		w := bufio.NewWriter(stdin)
		for _, sha := range shas {
			_, _ = w.WriteString(sha + "\n")
		}
		_ = w.Flush()
		_ = stdin.Close()
	}()
	reader := bufio.NewReader(stdout)
	for _, sha := range shas {
		header, err := reader.ReadString('\n')
		if err != nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
			return nil, fmt.Errorf("读取 git 对象 %s 失败: %w", sha, err)
		}
		fields := strings.Fields(header)
		if len(fields) >= 2 && fields[len(fields)-1] == "missing" {
			continue
		}
		if len(fields) < 3 {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
			return nil, fmt.Errorf("无法解析 git cat-file 头: %q", strings.TrimSpace(header))
		}
		typ := fields[len(fields)-2]
		size, err := strconv.ParseInt(fields[len(fields)-1], 10, 64)
		if err != nil || size < 0 {
			_, _ = io.CopyN(io.Discard, reader, 1)
			continue
		}
		if typ != "blob" || size > limit {
			if _, err := io.CopyN(io.Discard, reader, size+1); err != nil {
				_ = cmd.Process.Kill()
				_ = cmd.Wait()
				return nil, err
			}
			continue
		}
		raw := make([]byte, size)
		if _, err := io.ReadFull(reader, raw); err != nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
			return nil, err
		}
		if _, err := reader.Discard(1); err != nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
			return nil, err
		}
		if bytes.IndexByte(raw, 0) < 0 {
			key := fields[0]
			if key == "" {
				key = sha
			}
			out[key] = string(raw)
		}
	}
	if err := cmd.Wait(); err != nil {
		return nil, fmt.Errorf("git cat-file 失败: %w: %s", err, strings.TrimSpace(stderr.String()))
	}
	return out, nil
}

// GitDirs 从 .git 文件/目录与 commondir 解析 worktree 的 git 目录和公共目录。
// 只读元数据，不启动 git 进程；格式异常时返回空串，调用方退回普通读取。
func (r *Repo) GitDirs() (gitDir, commonDir string) {
	dot := filepath.Join(r.Root, ".git")
	info, err := os.Stat(dot)
	if err != nil {
		return "", ""
	}
	if info.IsDir() {
		return dot, dot
	}
	raw, err := os.ReadFile(dot)
	if err != nil {
		return "", ""
	}
	line := strings.TrimSpace(string(raw))
	if !strings.HasPrefix(line, "gitdir:") {
		return "", ""
	}
	target := strings.TrimSpace(strings.TrimPrefix(line, "gitdir:"))
	if target == "" {
		return "", ""
	}
	if !filepath.IsAbs(target) {
		target = filepath.Join(r.Root, target)
	}
	gitDir = filepath.Clean(target)
	commonDir = gitDir
	if raw, err := os.ReadFile(filepath.Join(gitDir, "commondir")); err == nil {
		value := strings.TrimSpace(string(raw))
		if value != "" {
			if !filepath.IsAbs(value) {
				value = filepath.Join(gitDir, value)
			}
			commonDir = filepath.Clean(value)
		}
	}
	return gitDir, commonDir
}

// RefSnapshot 是一次 for-each-ref 读到的分支、远端与标签信息。
type RefSnapshot struct {
	Tips       map[string]string
	Symrefs    map[string]string
	Upstreams  map[string]string
	HeadBranch string
}

// Refs 一次列出 heads/remotes/tags 的 tip、符号引用与上游关系。
func (r *Repo) Refs() (*RefSnapshot, error) {
	out, err := git(r.Root, "for-each-ref",
		"--format=%(refname)\t%(objectname)\t%(symref)\t%(upstream)",
		"refs/heads", "refs/remotes", "refs/tags")
	if err != nil {
		return nil, err
	}
	snap := &RefSnapshot{Tips: map[string]string{}, Symrefs: map[string]string{}, Upstreams: map[string]string{}}
	for _, line := range strings.Split(out, "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		parts := strings.Split(line, "\t")
		if len(parts) < 2 {
			continue
		}
		ref, sha := strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1])
		if ref == "" {
			continue
		}
		if sha != "" {
			snap.Tips[ref] = sha
		}
		if len(parts) >= 3 && strings.TrimSpace(parts[2]) != "" {
			snap.Symrefs[ref] = strings.TrimSpace(parts[2])
		}
		if len(parts) >= 4 && strings.TrimSpace(parts[3]) != "" {
			snap.Upstreams[ref] = strings.TrimSpace(parts[3])
		}
	}
	for ref, target := range snap.Symrefs {
		seen := map[string]bool{ref: true}
		for i := 0; i < 8 && target != "" && !seen[target]; i++ {
			seen[target] = true
			if sha := snap.Tips[target]; sha != "" {
				snap.Tips[ref] = sha
				break
			}
			target = snap.Symrefs[target]
		}
	}
	if gitDir, _ := r.GitDirs(); gitDir != "" {
		if raw, err := os.ReadFile(filepath.Join(gitDir, "HEAD")); err == nil {
			value := strings.TrimSpace(string(raw))
			if strings.HasPrefix(value, "ref: refs/heads/") {
				snap.HeadBranch = strings.TrimPrefix(value, "ref: refs/heads/")
			}
		}
	}
	return snap, nil
}

// Resolve 用别名或完整 ref 查一个提交 SHA；只覆盖 refs，不解引用表达式。
func (s *RefSnapshot) Resolve(candidate string) string {
	if s == nil || candidate == "" {
		return ""
	}
	if strings.HasPrefix(candidate, "refs/") {
		return strings.TrimSpace(s.Tips[candidate])
	}
	refs := []string{
		"refs/heads/" + candidate,
		"refs/tags/" + candidate,
		"refs/remotes/" + candidate,
		"refs/" + candidate,
	}
	for _, ref := range refs {
		if sha := strings.TrimSpace(s.Tips[ref]); sha != "" {
			return sha
		}
	}
	return ""
}

// UpstreamShort 返回当前分支上游的展示名（例如 origin/main）。
func (s *RefSnapshot) UpstreamShort() string {
	if s == nil || s.HeadBranch == "" {
		return ""
	}
	up := s.Upstreams["refs/heads/"+s.HeadBranch]
	switch {
	case strings.HasPrefix(up, "refs/remotes/"):
		return strings.TrimPrefix(up, "refs/remotes/")
	case strings.HasPrefix(up, "refs/heads/"):
		return strings.TrimPrefix(up, "refs/heads/")
	}
	return up
}

// AheadBehind 用 rev-list --left-right --count 一次算出两侧独有提交数。
func (r *Repo) AheadBehind(left, right string) (leftOnly, rightOnly int, err error) {
	out, err := git(r.Root, "rev-list", "--left-right", "--count", left+"..."+right)
	if err != nil {
		return 0, 0, err
	}
	fields := strings.Fields(out)
	if len(fields) < 2 {
		return 0, 0, fmt.Errorf("无法解析 rev-list --left-right 输出: %q", strings.TrimSpace(out))
	}
	leftOnly, err = strconv.Atoi(fields[0])
	if err != nil {
		return 0, 0, err
	}
	rightOnly, err = strconv.Atoi(fields[1])
	if err != nil {
		return 0, 0, err
	}
	return leftOnly, rightOnly, nil
}
