// Package fsutil 提供跨平台的文件替换。
package fsutil

import (
	"errors"
	"io/fs"
	"os"
	"runtime"
)

// ReplaceFile 把 tmp 改名成 target，已存在的 target 会被替换。
//
// Unix 的 rename 直接覆盖目标，是原子的。Windows 的 MoveFileEx 在没有
// REPLACE_EXISTING 时遇到已存在的目标会失败，所以先把旧文件移到备份名，
// 再改名；失败时回滚。返回值不掩盖第一次 rename 的错误。
func ReplaceFile(tmp, target string) error {
	err := os.Rename(tmp, target)
	if err == nil {
		return nil
	}
	if runtime.GOOS != "windows" {
		return err
	}
	backup := target + ".intentflow-old"
	_ = os.Remove(backup)
	if moveErr := os.Rename(target, backup); moveErr != nil {
		if errors.Is(moveErr, fs.ErrNotExist) {
			// 目标不存在，最初那次 rename 失败另有原因。
			return err
		}
		return moveErr
	}
	if moveErr := os.Rename(tmp, target); moveErr != nil {
		_ = os.Rename(backup, target)
		return moveErr
	}
	_ = os.Remove(backup)
	return nil
}
