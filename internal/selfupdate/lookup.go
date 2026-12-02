package selfupdate

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Lookup never sends API credentials or follows a redirect to a release page.
// Both latest URLs resolve GitHub's chosen release (not the newest prerelease).
func (g *GitHub) Lookup(ctx context.Context, tag string) (Release, error) {
	if err := validateRepo(g.Repo); err != nil {
		return Release{}, err
	}
	base := strings.TrimRight(g.Web, "/")
	if base == "" {
		base = "https://github.com"
	}
	root := base + "/" + g.Repo + "/releases/"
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
		resp.Body.Close() // HEAD has no body.
		return resp, nil
	}
	if tag != "" {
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
	// Some HTTP intermediaries do not expose the normal /latest redirect.
	// Our release workflow also publishes a checksums.txt asset on every release.
	for _, endpoint := range []string{"latest", "latest/download/" + checksumsName} {
		resp, err := getHeaders(endpoint)
		if err != nil {
			return Release{}, err
		}
		if resp.StatusCode >= 300 && resp.StatusCode < 400 {
			loc, err := resp.Location()
			if err == nil && loc.Scheme == resp.Request.URL.Scheme && loc.Host == resp.Request.URL.Host && loc.User == nil {
				prefix := "/" + g.Repo + "/releases/"
				var ok bool
				if endpoint == "latest" {
					tag, ok = strings.CutPrefix(loc.Path, prefix+"tag/")
				} else if tag, ok = strings.CutPrefix(loc.Path, prefix+"download/"); ok {
					tag, ok = strings.CutSuffix(tag, "/"+checksumsName)
				}
				if ok && validReleaseTag(tag) {
					return Release{Tag: tag, HTMLURL: root + "tag/" + url.PathEscape(tag)}, nil
				}
			}
		} else if resp.StatusCode != http.StatusOK && (endpoint != "latest" || resp.StatusCode != http.StatusNotFound) {
			return Release{}, apiError(resp, g.Repo, "")
		}
	}
	return Release{}, fmt.Errorf("无法从 %s 的 latest 重定向确定发布版本", g.Repo)
}

func validReleaseTag(tag string) bool {
	for _, r := range tag {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || strings.ContainsRune(".+-", r)) {
			return false
		}
	}
	_, err := parseVersion(tag)
	return err == nil
}
