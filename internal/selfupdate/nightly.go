package selfupdate

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

// NightlyReleases 是支持 nightly 渠道的发布源。nightly 与 stable 的发布
// 版本集合不同，不能只靠 tag 字符串猜：stable 的 /releases/latest 永远
// 看不到 prerelease。
type NightlyReleases interface {
	Nightly(ctx context.Context) (Release, error)
}

type nightlyRelease struct {
	TagName    string    `json:"tag_name"`
	HTMLURL    string    `json:"html_url"`
	Prerelease bool      `json:"prerelease"`
	Draft      bool      `json:"draft"`
	CreatedAt  time.Time `json:"created_at"`
}

// Nightly 返回最新的 nightly 预发布。先读 REST 的发布列表（能区分
// prerelease 与 draft），限流时退回公开的 /releases 页面。
func (g *GitHub) Nightly(ctx context.Context) (Release, error) {
	if err := validateRepo(g.Repo); err != nil {
		return Release{}, err
	}
	rel, err := g.nightlyAPI(ctx)
	if err == nil {
		return rel, nil
	}
	var limit *rateLimitError
	if !errors.As(err, &limit) {
		return Release{}, err
	}
	tag, htmlErr := g.nightlyHTML(ctx)
	if htmlErr != nil {
		// 报限流原因：它比页面解析失败更能指导用户。
		return Release{}, err
	}
	return Release{Tag: tag, HTMLURL: g.releaseRoot() + "tag/" + url.PathEscape(tag)}, nil
}

func (g *GitHub) nightlyAPI(ctx context.Context) (Release, error) {
	base := strings.TrimRight(g.API, "/")
	if base == "" {
		base = "https://api.github.com"
	}
	endpoint := base + "/repos/" + g.Repo + "/releases?per_page=100"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return Release{}, fmt.Errorf("构造 releases 请求失败：%w", err)
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	req.Header.Set("User-Agent", g.userAgent())
	if g.Token != "" {
		req.Header.Set("Authorization", "Bearer "+g.Token)
	}
	resp, err := g.httpClient().Do(req)
	if err != nil {
		return Release{}, fmt.Errorf("请求 GitHub API 失败：%w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return Release{}, apiError(resp, g.Repo, "")
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxAPIBytes+1))
	if err != nil {
		return Release{}, fmt.Errorf("读取 GitHub API 响应失败：%w", err)
	}
	if len(body) > maxAPIBytes {
		return Release{}, fmt.Errorf("GitHub API 响应超过 %d MiB", maxAPIBytes>>20)
	}
	var list []nightlyRelease
	if err := json.Unmarshal(body, &list); err != nil {
		return Release{}, fmt.Errorf("解析 GitHub API 响应失败：%w", err)
	}
	best := ""
	for _, r := range list {
		if r.Draft || !r.Prerelease || !isNightlyTag(r.TagName) {
			continue
		}
		if best == "" || newerTag(r.TagName, best) {
			best = r.TagName
		}
	}
	if best == "" {
		return Release{}, fmt.Errorf("仓库 %s 还没有 nightly 发布", g.Repo)
	}
	return Release{Tag: best, HTMLURL: g.releaseRoot() + "tag/" + url.PathEscape(best)}, nil
}

var releaseTagPattern = regexp.MustCompile(`releases/tag/([^"'?#]+)`)

func (g *GitHub) nightlyHTML(ctx context.Context) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, g.releaseRoot(), nil)
	if err != nil {
		return "", fmt.Errorf("构造 releases 页面请求失败：%w", err)
	}
	req.Header.Set("User-Agent", g.userAgent())
	req.Header.Set("Accept", "text/html")
	resp, err := g.httpClient().Do(req)
	if err != nil {
		return "", fmt.Errorf("读取 %s 的 releases 页面失败：%w", g.Repo, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("读取 %s 的 releases 页面失败（HTTP %d）", g.Repo, resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxAPIBytes+1))
	if err != nil {
		return "", fmt.Errorf("读取 %s 的 releases 页面失败：%w", g.Repo, err)
	}
	best := ""
	for _, match := range releaseTagPattern.FindAllStringSubmatch(string(body), -1) {
		tag, err := url.PathUnescape(match[1])
		if err != nil || !isNightlyTag(tag) {
			continue
		}
		if best == "" || newerTag(tag, best) {
			best = tag
		}
	}
	if best == "" {
		return "", fmt.Errorf("%s 的 releases 页面没有 nightly 发布", g.Repo)
	}
	return best, nil
}
