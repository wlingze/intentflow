//go:build !windows

package serve

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/wlingze/intentflow/internal/diag"
)

// Restart 用磁盘上的新二进制替换当前进程。
//
// 先跑一次 `version` 验证新文件能执行：构建失败时旧服务继续可用，不会
// 因为一次坏构建把正在看的工作台停掉。exec 保留 pid 与终端，端口通过
// 环境变量传给新进程：`--port 0` 时内核选的端口只有旧进程知道，页面要
// 保持同一个 URL 才能自动重连。
func Restart(exe string, port int) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if out, err := exec.CommandContext(ctx, exe, "version").CombinedOutput(); err != nil {
		return fmt.Errorf("新二进制无法运行: %v: %s", err, strings.TrimSpace(string(out)))
	}
	env := append(os.Environ(),
		"INTENTFLOW_RESTARTED=1",
		"INTENTFLOW_RESTART_PORT="+strconv.Itoa(port),
	)
	diag.Infof("可执行文件已更新，重启进程 exe=%q port=%d", exe, port)
	return syscall.Exec(exe, os.Args, env)
}
