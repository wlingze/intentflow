package serve

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/wlingze/intentflow/internal/version"
)

// Build 描述一次可执行文件构建。开发构建的 version 都是 `dev`，光看版本
// 字符串无法区分两次 go build；把文件大小与 mtime 一起算进 ID，页面才能
// 在服务重启后判断前端产物是否换了。
type Build struct {
	ID      string `json:"id"`
	Version string `json:"version,omitempty"`
	Commit  string `json:"commit,omitempty"`
	Date    string `json:"date,omitempty"`
	BuiltAt string `json:"built_at,omitempty"`
	Size    int64  `json:"size,omitempty"`
}

// ReadBuild 读取 path 指向的二进制。文件不存在（例如构建中途被 rename）
// 时返回错误，调用方跳过这一轮轮询。
func ReadBuild(path string) (Build, error) {
	info, err := os.Stat(path)
	if err != nil {
		return Build{}, err
	}
	b := Build{
		Version: version.Version,
		Commit:  version.Commit,
		Date:    version.Date,
		BuiltAt: info.ModTime().UTC().Format(time.RFC3339Nano),
		Size:    info.Size(),
	}
	sum := sha256.Sum256([]byte(strings.Join([]string{
		b.Version, b.Commit, b.Date, b.BuiltAt, strconv.FormatInt(b.Size, 10),
	}, "\x00")))
	b.ID = hex.EncodeToString(sum[:])[:16]
	return b, nil
}

// CurrentBuild 读取正在运行的可执行文件。
func CurrentBuild() Build {
	path, err := os.Executable()
	if err != nil {
		return buildFromVersion()
	}
	b, err := ReadBuild(path)
	if err != nil {
		return buildFromVersion()
	}
	return b
}

// buildFromVersion 在拿不到可执行文件信息时仍给出稳定的 ID，避免页面把
// 空字符串当成「没有构建信息」。
func buildFromVersion() Build {
	b := Build{Version: version.Version, Commit: version.Commit, Date: version.Date}
	sum := sha256.Sum256([]byte(strings.Join([]string{b.Version, b.Commit, b.Date}, "\x00")))
	b.ID = hex.EncodeToString(sum[:])[:16]
	return b
}
