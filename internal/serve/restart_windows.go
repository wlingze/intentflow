//go:build windows

package serve

import "errors"

// Restart 在 Windows 上不可用：正在运行的 exe 不能被覆盖，也没有等价的
// exec。页面照常收到 server-updated，重启留给用户。
func Restart(exe string, port int) error {
	return errors.New("Windows 不支持自动重启，请手动重新启动 intentflow")
}
