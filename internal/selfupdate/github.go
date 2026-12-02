package selfupdate

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// Releases 把版本发现与安装元数据分开。
type Releases interface {
	Lookup(ctx context.Context, tag string) (Release, error)  // tag 为空表示查最新发布
	Release(ctx context.Context, tag string) (Release, error) // 指定 tag 的资产列表
}

// Asset 是 release 里的一个可下载文件。
type Asset struct {
	Name string `json:"name"`
	URL  string `json:"browser_download_url"`
}

// Release 只保留本命令需要的字段。
type Release struct {
	Tag     string  `json:"tag_name"`
	HTMLURL string  `json:"html_url"`
	Assets  []Asset `json:"assets"`
	Warning error   `json:"-"`
	// 仅在限流且没有缓存清单时设置。下载仍需资产存在并通过校验和验证。
	downloadBase string
}

// Asset 按名字找资产。
func (r Release) Asset(name string) (Asset, bool) {
	if r.downloadBase != "" {
		return Asset{Name: name, URL: r.downloadBase + url.PathEscape(name)}, true
	}
	for _, a := range r.Assets {
		if a.Name == name {
			return a, true
		}
	}
	return Asset{}, false
}

// GitHub 只用公开 release 页面发现版本，REST 只服务安装元数据。
// Token 只发给 API；资产下载走公开地址，不带凭据。
type GitHub struct {
	HTTP      *http.Client
	Web       string // 默认 https://github.com
	API       string // 默认 https://api.github.com
	Repo      string // owner/name
	Token     string
	UserAgent string
	cacheDir  string // 测试用；否则按 Repo 隔离
}

// NewReleases 返回带环境凭据的 GitHub release 客户端。
func NewReleases(repo, current string) Releases {
	return &GitHub{Repo: repo, Token: tokenFromEnv(), UserAgent: "intentflow/" + current}
}

type assetMetadata struct {
	ETag    string  `json:"etag"`
	Release Release `json:"release"`
}

// Release 读取一个不变 tag 的安装清单。
func (g *GitHub) Release(ctx context.Context, tag string) (Release, error) {
	if err := validateRepo(g.Repo); err != nil {
		return Release{}, err
	}
	base := strings.TrimRight(g.API, "/")
	if base == "" {
		base = "https://api.github.com"
	}
	if err := checkReleaseTag(tag); err != nil {
		return Release{}, err
	}
	dir := g.cacheDir
	if dir == "" {
		dir = repoCacheDir(g.Repo)
	}
	var path string
	if dir != "" {
		path = filepath.Join(dir, "assets", url.PathEscape(tag)+".json")
	}
	var cached assetMetadata
	haveBody := readCache(path, &cached) && cached.Release.Tag == tag
	endpoint := base + "/repos/" + g.Repo + "/releases/tags/" + url.PathEscape(tag)

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return Release{}, fmt.Errorf("构造 releases 请求失败：%w", err)
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	if haveBody && cached.ETag != "" {
		req.Header.Set("If-None-Match", cached.ETag)
	}
	req.Header.Set("User-Agent", g.userAgent())
	if g.Token != "" {
		req.Header.Set("Authorization", "Bearer "+g.Token)
	}

	resp, err := g.httpClient().Do(req)
	if err != nil {
		return Release{}, fmt.Errorf("请求 GitHub API 失败：%w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotModified {
		if !haveBody || cached.ETag == "" {
			return Release{}, fmt.Errorf("GitHub 返回 HTTP 304，但没有可复用的资产清单")
		}
		return cached.Release, nil
	}
	if resp.StatusCode != http.StatusOK {
		err := apiError(resp, g.Repo, tag)
		var limit *rateLimitError
		if !errors.As(err, &limit) {
			return Release{}, err
		}
		if haveBody {
			cached.Release.Warning = fmt.Errorf("%w；使用缓存的资产清单", err)
			return cached.Release, nil
		}
		return Release{Tag: tag, downloadBase: g.releaseRoot() + "download/" + url.PathEscape(tag) + "/", Warning: fmt.Errorf("%w；从指定 tag 的公开地址下载并校验", err)}, nil
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxAPIBytes+1))
	if err != nil {
		return Release{}, fmt.Errorf("读取 GitHub API 响应失败：%w", err)
	}
	if len(body) > maxAPIBytes {
		return Release{}, fmt.Errorf("GitHub API 响应超过 %d MiB", maxAPIBytes>>20)
	}
	var rel Release
	if err := json.Unmarshal(body, &rel); err != nil {
		return Release{}, fmt.Errorf("解析 GitHub API 响应失败：%w", err)
	}
	if rel.Tag != tag {
		return Release{}, fmt.Errorf("GitHub API 返回的 tag %q 与请求的 %q 不符", rel.Tag, tag)
	}
	writeCache(path, assetMetadata{ETag: resp.Header.Get("ETag"), Release: rel})
	return rel, nil
}

func (g *GitHub) httpClient() *http.Client {
	if g.HTTP != nil {
		return g.HTTP
	}
	return defaultHTTPClient()
}

func (g *GitHub) userAgent() string {
	if g.UserAgent != "" {
		return g.UserAgent
	}
	return "intentflow"
}

type rateLimitError struct {
	Code  int       `json:"code"`
	Reset time.Time `json:"reset,omitzero"`
}

func (e *rateLimitError) Error() string {
	msg := fmt.Sprintf("GitHub 限流（HTTP %d）", e.Code)
	if !e.Reset.IsZero() {
		msg += "；配额重置时间 " + e.Reset.UTC().Format(time.RFC3339)
	}
	return msg
}

// apiError 把状态码翻译成可执行的提示，避免把整段 JSON 抛给用户。
func apiError(resp *http.Response, repo, tag string) error {
	switch resp.StatusCode {
	case http.StatusNotFound:
		if tag != "" {
			return fmt.Errorf("仓库 %s 没有 release %s", repo, tag)
		}
		return fmt.Errorf("仓库 %s 还没有任何 release", repo)
	case http.StatusUnauthorized:
		return fmt.Errorf("GitHub 拒绝了凭据：检查 GITHUB_TOKEN 是否有效")
	case http.StatusForbidden, http.StatusTooManyRequests:
		var reset time.Time
		if sec, err := strconv.ParseInt(resp.Header.Get("X-RateLimit-Reset"), 10, 64); err == nil && sec > 0 {
			reset = time.Unix(sec, 0).UTC()
		}
		remaining := resp.Header.Get("X-RateLimit-Remaining")
		if resp.StatusCode == http.StatusTooManyRequests || remaining == "0" || resp.Header.Get("Retry-After") != "" || (remaining == "" && !reset.IsZero()) {
			return &rateLimitError{Code: resp.StatusCode, Reset: reset}
		}
		if !reset.IsZero() {
			return fmt.Errorf("GitHub 拒绝请求（HTTP %d）；配额重置时间 %s", resp.StatusCode, reset.Format(time.RFC3339))
		}
		return fmt.Errorf("GitHub 拒绝请求（HTTP %d）", resp.StatusCode)
	default:
		return fmt.Errorf("GitHub API 返回 HTTP %d", resp.StatusCode)
	}
}

// defaultHTTPClient 走环境变量里的 HTTPS 代理，并给大资产留足时间。
// http.ProxyFromEnvironment 会读取 HTTPS_PROXY / HTTP_PROXY / NO_PROXY。
func defaultHTTPClient() *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = http.ProxyFromEnvironment
	return &http.Client{Timeout: 15 * time.Minute, Transport: transport}
}

// validateRepo 只接受 owner/name，防止把任意字符串拼进 API 路径。
func validateRepo(repo string) error {
	parts := strings.Split(repo, "/")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return fmt.Errorf("仓库 %q 需要 owner/name 形式", repo)
	}
	for _, part := range parts {
		if part == "." || part == ".." {
			return fmt.Errorf("仓库 %q 需要 owner/name 形式", repo)
		}
		for _, r := range part {
			if r == '-' || r == '_' || r == '.' || unicode.IsLetter(r) || unicode.IsDigit(r) {
				continue
			}
			return fmt.Errorf("仓库 %q 含有不支持的字符 %q", repo, r)
		}
	}
	return nil
}
