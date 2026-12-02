package selfupdate

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

func (g *GitHub) releaseRoot() string {
	base := strings.TrimRight(g.Web, "/")
	if base == "" {
		base = "https://github.com"
	}
	return base + "/" + g.Repo + "/releases/"
}

// Lookup 只发公开页面请求，不带凭据，也不跟随到 release 页面的重定向。
// 两个 latest 地址都由 GitHub 选中发布版本（不是最新预发布）。
func (g *GitHub) Lookup(ctx context.Context, tag string) (Release, error) {
	if err := validateRepo(g.Repo); err != nil {
		return Release{}, err
	}
	root := g.releaseRoot()
	client := *g.httpClient()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	getHeaders := func(endpoint string) (*http.Response, error) {
		req, err := http.NewRequestWithContext(ctx, http.MethodHead, root+endpoint, nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("User-Agent", g.userAgent())
		resp, err := client.Do(req)
		if err != nil {
			return nil, fmt.Errorf("检查 GitHub release 失败：%w", err)
		}
		resp.Body.Close() // HEAD 没有响应体。
		return resp, nil
	}
	if tag != "" {
		if err := checkReleaseTag(tag); err != nil {
			return Release{}, err
		}
		endpoint := "tag/" + url.PathEscape(tag)
		resp, err := getHeaders(endpoint)
		if err != nil {
			return Release{}, err
		}
		if resp.StatusCode != http.StatusOK {
			return Release{}, apiError(resp, g.Repo, tag)
		}
		return Release{Tag: tag, HTMLURL: root + endpoint}, nil
	}
	// 少数 HTTP 中间层不暴露常规的 /latest 重定向。
	// 发布流程同时会给每个版本上传 checksums.txt，可用它兜底。
	for _, endpoint := range []string{"latest", "latest/download/" + checksumsName} {
		resp, err := getHeaders(endpoint)
		if err != nil {
			return Release{}, err
		}
		if resp.StatusCode >= 300 && resp.StatusCode < 400 {
			loc, err := resp.Location()
			if err == nil && loc.Scheme == resp.Request.URL.Scheme && loc.Host == resp.Request.URL.Host && loc.User == nil {
				prefix := "/" + g.Repo + "/releases/"
				var tag string
				var ok bool
				if endpoint == "latest" {
					tag, ok = strings.CutPrefix(loc.Path, prefix+"tag/")
				} else if tag, ok = strings.CutPrefix(loc.Path, prefix+"download/"); ok {
					tag, ok = strings.CutSuffix(tag, "/"+checksumsName)
				}
				if ok {
					if err := checkReleaseTag(tag); err != nil {
						return Release{}, err
					}
					return Release{Tag: tag, HTMLURL: root + "tag/" + url.PathEscape(tag)}, nil
				}
			}
		} else if resp.StatusCode != http.StatusOK && (endpoint != "latest" || resp.StatusCode != http.StatusNotFound) {
			// 403/429 可能是共享出口的限流；带上 Retry-After 或重置时间。
			if resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusTooManyRequests {
				return Release{}, apiError(resp, g.Repo, "")
			}
			return Release{}, fmt.Errorf("读取 %s 的 release 页面失败（HTTP %d）", g.Repo, resp.StatusCode)
		}
	}
	return Release{}, fmt.Errorf("无法从 %s 的 latest 重定向确定发布版本", g.Repo)
}

// checkReleaseTag 限制 tag 字符集，并要求能推导资产名的 X.Y.Z 形式。
func checkReleaseTag(tag string) error {
	if tag == "" || len(tag) > 100 {
		return fmt.Errorf("发布 tag %q 不合法", tag)
	}
	for _, r := range tag {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || strings.ContainsRune(".+-", r)) {
			return fmt.Errorf("发布 tag %q 不合法", tag)
		}
	}
	if _, err := parseVersion(tag); err != nil {
		return fmt.Errorf("发布 tag %s", err)
	}
	return nil
}
