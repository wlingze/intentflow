package workbench

import (
	"path"
	"strconv"
	"strings"

	"github.com/wlingze/intentflow/internal/contract"
	"github.com/wlingze/intentflow/internal/reviewctx"
)

// RemoteConfig describes a GitHub PR patch shown in the diff-only workbench.
// The patch is a standard `git diff` body; NewRemote never touches the target
// repository and never enables full-file editing.
type RemoteConfig struct {
	Repository string
	Branch     string
	Base       string
	Head       string
	Patch      string
}

// NewRemote builds a read-only workbench from a GitHub PR patch.
func NewRemote(cfg RemoteConfig) (*Workbench, error) {
	files, err := parsePatch(cfg.Patch)
	if err != nil {
		return nil, err
	}
	payload := remotePayload(cfg, files)
	app := &app{
		folder:  true,
		current: &revision{id: "remote", data: payload},
		cache:   map[string]*revision{"remote": {id: "remote", data: payload}},
		sync:    SyncStatus{State: "synced"},
	}
	return &Workbench{app: app}, nil
}

func remotePayload(cfg RemoteConfig, files []contract.CodeFile) contract.Payload {
	repo := strings.TrimSpace(cfg.Repository)
	base := strings.TrimSpace(cfg.Base)
	head := strings.TrimSpace(cfg.Head)
	branch := strings.TrimSpace(cfg.Branch)
	if branch == "" {
		branch = head
	}
	before, after := base, head
	if before == "" {
		before = "base"
	}
	if after == "" {
		after = "head"
	}
	code := contract.CodeBundle{Files: files, Root: repo, Skipped: []string{}}
	ctx := reviewctx.NewContext(repo, branch, base, head, "remote", "", code)
	comparison := contract.Comparison{
		BeforeLabel: before, AfterLabel: after,
		Mode: contract.Git, Repo: &repo, BaseRef: &base, HeadRef: &head,
		Note: "GitHub PR diff", Commits: []contract.Commit{}, Selected: []string{},
	}
	return contract.Payload{
		Code:    code,
		Session: reviewctx.Empty(ctx),
		Review: contract.Review{
			Before: before, After: after, Comparison: comparison,
			BaseLabel: before,
			Notes:     []string{},
			Signals:   []contract.Signal{},
			Findings:  []contract.Finding{},
			Scan:      contract.ScanState{Mode: contract.ScanModeDiff, Status: contract.ScanStatusSkipped},
		},
	}
}

type patchFile struct {
	oldPath, newPath string
	status           contract.CodeStatus
	before, after    map[int]string
	maxBefore        int
	maxAfter         int
}

func parsePatch(patch string) ([]contract.CodeFile, error) {
	lines := strings.Split(strings.ReplaceAll(patch, "\r\n", "\n"), "\n")
	var files []contract.CodeFile
	var current *patchFile
	flush := func() error {
		if current == nil {
			return nil
		}
		file, ok := current.finish()
		if ok {
			files = append(files, file)
		}
		current = nil
		return nil
	}
	for index := 0; index < len(lines); index++ {
		line := lines[index]
		if strings.HasPrefix(line, "diff --git ") {
			if err := flush(); err != nil {
				return nil, err
			}
			current = &patchFile{
				status: contract.CodeStatusModified,
				before: map[int]string{}, after: map[int]string{},
			}
			if left, right, ok := splitDiffGit(line); ok {
				current.oldPath, current.newPath = left, right
			}
			continue
		}
		if current == nil {
			continue
		}
		switch {
		case strings.HasPrefix(line, "new file mode "):
			current.status = contract.CodeStatusAdded
		case strings.HasPrefix(line, "deleted file mode "):
			current.status = contract.CodeStatusRemoved
		case strings.HasPrefix(line, "rename from "):
			current.oldPath = strings.TrimSpace(strings.TrimPrefix(line, "rename from "))
			current.status = contract.CodeStatusRenamed
		case strings.HasPrefix(line, "rename to "):
			current.newPath = strings.TrimSpace(strings.TrimPrefix(line, "rename to "))
			current.status = contract.CodeStatusRenamed
		case strings.HasPrefix(line, "--- "):
			if value := diffPath(strings.TrimSpace(strings.TrimPrefix(line, "--- ")), "a/"); value == "" {
				current.status = contract.CodeStatusAdded
			} else {
				current.oldPath = value
			}
		case strings.HasPrefix(line, "+++ "):
			if value := diffPath(strings.TrimSpace(strings.TrimPrefix(line, "+++ ")), "b/"); value == "" {
				current.status = contract.CodeStatusRemoved
			} else {
				current.newPath = value
			}
		case strings.HasPrefix(line, "@@ "):
			oldLine, newLine, ok := parseHunkHeader(line)
			if !ok {
				continue
			}
			for index+1 < len(lines) {
				next := lines[index+1]
				if strings.HasPrefix(next, "diff --git ") || strings.HasPrefix(next, "@@ ") {
					break
				}
				index++
				if strings.HasPrefix(next, "\\") || next == "" {
					continue
				}
				switch next[0] {
				case ' ':
					current.put(true, oldLine, next[1:])
					current.put(false, newLine, next[1:])
					oldLine++
					newLine++
				case '-':
					current.put(true, oldLine, next[1:])
					oldLine++
				case '+':
					current.put(false, newLine, next[1:])
					newLine++
				}
			}
		}
	}
	if err := flush(); err != nil {
		return nil, err
	}
	return files, nil
}

func (f *patchFile) put(before bool, line int, text string) {
	if line <= 0 {
		return
	}
	if before {
		f.before[line] = text
		if line > f.maxBefore {
			f.maxBefore = line
		}
	} else {
		f.after[line] = text
		if line > f.maxAfter {
			f.maxAfter = line
		}
	}
}

func (f *patchFile) finish() (contract.CodeFile, bool) {
	filePath := strings.TrimSpace(f.newPath)
	if filePath == "" {
		filePath = strings.TrimSpace(f.oldPath)
	}
	if filePath == "" {
		return contract.CodeFile{}, false
	}
	before := joinPatchLines(f.before, f.maxBefore)
	after := joinPatchLines(f.after, f.maxAfter)
	status := f.status
	if f.oldPath == "" && f.newPath != "" {
		status = contract.CodeStatusAdded
	}
	if f.newPath == "" && f.oldPath != "" {
		status = contract.CodeStatusRemoved
	}
	if f.oldPath != "" && f.newPath != "" && f.oldPath != f.newPath && status != contract.CodeStatusRemoved {
		status = contract.CodeStatusRenamed
	}
	result := contract.CodeFile{
		Path: filePath, Before: before, After: after,
		Status: status, Language: patchLanguage(filePath),
	}
	if f.oldPath != "" && f.oldPath != filePath {
		old := f.oldPath
		result.OldPath = &old
	}
	return result, true
}

func joinPatchLines(lines map[int]string, max int) string {
	if max <= 0 {
		return ""
	}
	out := make([]string, max)
	for index := 1; index <= max; index++ {
		out[index-1] = lines[index]
	}
	return strings.Join(out, "\n")
}

func splitDiffGit(line string) (string, string, bool) {
	body := strings.TrimPrefix(line, "diff --git ")
	marker := strings.Index(body, " b/")
	if marker < 0 || !strings.HasPrefix(body, "a/") {
		return "", "", false
	}
	return body[2:marker], body[marker+3:], true
}

func diffPath(value, prefix string) string {
	if value == "" || value == "/dev/null" {
		return ""
	}
	value = strings.Fields(value)[0]
	return strings.TrimPrefix(value, prefix)
}

func parseHunkHeader(line string) (int, int, bool) {
	fields := strings.Fields(line)
	if len(fields) < 3 || !strings.HasPrefix(fields[1], "-") || !strings.HasPrefix(fields[2], "+") {
		return 0, 0, false
	}
	old := strings.TrimPrefix(fields[1], "-")
	newLine := strings.TrimPrefix(fields[2], "+")
	if comma := strings.IndexByte(old, ','); comma >= 0 {
		old = old[:comma]
	}
	if comma := strings.IndexByte(newLine, ','); comma >= 0 {
		newLine = newLine[:comma]
	}
	oldLine, err := strconv.Atoi(old)
	if err != nil {
		return 0, 0, false
	}
	newLineNumber, err := strconv.Atoi(newLine)
	if err != nil {
		return 0, 0, false
	}
	return oldLine, newLineNumber, true
}

func patchLanguage(filePath string) string {
	ext := strings.ToLower(strings.TrimPrefix(path.Ext(filePath), "."))
	switch ext {
	case "js", "mjs", "cjs", "jsx":
		return "js"
	case "ts", "tsx":
		return "ts"
	case "yml":
		return "yaml"
	case "md", "markdown":
		return "markdown"
	case "svg", "html", "htm", "xml":
		return "xml"
	case "sh", "bash", "zsh":
		return "shell"
	case "py":
		return "python"
	case "c++", "cc", "cpp", "hpp":
		return "cpp"
	case "rs":
		return "rust"
	case "cs":
		return "csharp"
	case "kt", "kts":
		return "kotlin"
	case "rb":
		return "ruby"
	case "dockerfile":
		return "docker"
	}
	if ext == "" {
		return "text"
	}
	return ext
}
