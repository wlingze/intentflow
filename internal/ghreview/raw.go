package ghreview

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strings"
)

// RawFile reads one repository file at a commit or branch ref. GitHub returns
// the raw bytes for the contents API when Accept is application/vnd.github.raw.
// Files above the API's 1 MiB contents limit fail with the API error.
func (c *Client) RawFile(ctx context.Context, owner, repo, ref, file string) ([]byte, error) {
	if !validOwner(owner) || !validOwner(repo) {
		return nil, fmt.Errorf("仓库名无效")
	}
	if strings.TrimSpace(ref) == "" {
		return nil, fmt.Errorf("缺少引用")
	}
	if strings.TrimSpace(file) == "" || strings.Contains(file, "\x00") {
		return nil, fmt.Errorf("文件路径无效")
	}
	segments := strings.Split(file, "/")
	for index, segment := range segments {
		if segment == "" || segment == "." || segment == ".." {
			return nil, fmt.Errorf("文件路径无效")
		}
		segments[index] = url.PathEscape(segment)
	}
	target := fmt.Sprintf("/repos/%s/%s/contents/%s?ref=%s",
		url.PathEscape(owner), url.PathEscape(repo), strings.Join(segments, "/"), url.QueryEscape(ref))
	return c.doRaw(ctx, http.MethodGet, target, "application/vnd.github.raw", nil)
}

func validOwner(value string) bool {
	return ghOwnerPattern.MatchString(value) && value != "." && value != ".."
}
