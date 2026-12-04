package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/wlingze/intentflow/frontend"
	"github.com/wlingze/intentflow/internal/monitor"
	"github.com/wlingze/intentflow/internal/serve"
)

const (
	dirIndexDefaultHost = "0.0.0.0"
	dirIndexDefaultPort = 18123
)

type dirIndexFlags struct {
	dir          string
	host         string
	port         int
	dist         string
	state        string
	noOpen       bool
	watch        bool
	pollInterval time.Duration
}

func dirIndexUsageTo(w io.Writer) {
	fmt.Fprint(w, `intentflow dirindex — 目录里的分支与项目监控

  在一个端口浏览目录下所有 Git 仓库与 worktree 的分支。

  intentflow dirindex --dir ~/Developer/yaklang-workspace
  intentflow dirindex --dir . --host 127.0.0.1 --port 18123

  --dir <目录>    Git 仓库根目录；必填
  --host <地址>   监听地址；默认 0.0.0.0
  --port <端口>   监听端口；默认 18123；0 表示由系统分配
  --no-open       不自动打开浏览器
  --dist <目录>   覆盖内嵌前端，仅调试用
  --state <文件>  置顶/备注的持久化文件；默认放在用户配置目录
  --watch         监听 Git 元数据并即时刷新；默认开启
  --poll-interval 轮询兜底间隔；默认 10s；--watch=false 时只轮询

  --log-level     显式开启诊断并设置 debug|info|warn；默认关闭
  --debug         显式开启 debug 级诊断
  --log-file      显式开启诊断并写文件；off 关闭文件
  --no-log        诊断只写 stderr，不写文件
  --stuck-after   无进度告警阈值，默认 45s；需先开启诊断
  --slow-file     单文件慢告警阈值，默认 2s；需先开启诊断

  主页：http://<host>:<port>/
  分支：http://<host>:<port>/wt/<id>/
  JSON：http://<host>:<port>/api/repos.json
`)
}

// parseDirIndex 只做参数解析，便于测试默认值与必填校验。
func parseDirIndex(args []string) (dirIndexFlags, error) {
	var cfg dirIndexFlags
	fs := flag.NewFlagSet("intentflow dirindex", flag.ContinueOnError)
	// --help 由 runDirIndex 统一打印，避免默认用法与自定义用法各写一份。
	fs.SetOutput(io.Discard)
	fs.StringVar(&cfg.dir, "dir", "", "Git 仓库根目录；必填")
	fs.StringVar(&cfg.host, "host", dirIndexDefaultHost, "HTTP 监听地址")
	fs.IntVar(&cfg.port, "port", dirIndexDefaultPort, "HTTP 端口；0 自动分配")
	fs.StringVar(&cfg.dist, "dist", "", "覆盖内嵌前端，仅调试用")
	fs.StringVar(&cfg.state, "state", os.Getenv("INTENTFLOW_MONITOR_STATE"), "置顶/备注状态文件；默认用户配置目录")
	fs.BoolVar(&cfg.noOpen, "no-open", false, "不自动打开浏览器")
	fs.BoolVar(&cfg.watch, "watch", true, "监听 Git 元数据并即时刷新")
	fs.DurationVar(&cfg.pollInterval, "poll-interval", dirScanInterval, "轮询兜底间隔")
	registerLogging(fs)
	if err := fs.Parse(args); err != nil {
		return dirIndexFlags{}, err
	}
	if fs.NArg() > 0 {
		return dirIndexFlags{}, fmt.Errorf("dirindex 不接受位置参数：%s", strings.Join(fs.Args(), " "))
	}
	if strings.TrimSpace(cfg.dir) == "" {
		return dirIndexFlags{}, errors.New("dirindex 需要 --dir <目录>；例如：intentflow dirindex --dir ~/Developer/yaklang-workspace")
	}
	if cfg.pollInterval < time.Second {
		return dirIndexFlags{}, errors.New("--poll-interval 不能小于 1s")
	}
	return cfg, nil
}

func runDirIndex(args []string) error {
	cfg, err := parseDirIndex(args)
	if errors.Is(err, flag.ErrHelp) {
		dirIndexUsageTo(os.Stdout)
		return nil
	}
	if err != nil {
		return err
	}
	source, err := newDirIndexSource(cfg.dir)
	if err != nil {
		return err
	}
	source.pollInterval = cfg.pollInterval
	source.watchEnabled = cfg.watch
	shutdown := serve.NewShutdown()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		select {
		case <-shutdown.Done():
			cancel()
		case <-ctx.Done():
		}
	}()
	statePath := strings.TrimSpace(cfg.state)
	if statePath == "" {
		statePath = defaultMonitorStatePath(source.Root())
	}
	store, err := monitor.Open(statePath)
	if err != nil {
		return fmt.Errorf("监控状态不可用: %w", err)
	}
	// 先监听再后台扫描：首屏立刻返回骨架，扫描完成后 SSE 推增量。
	go func() {
		source.Warm(ctx)
		source.Start(ctx)
	}()
	return serve.ListenDir(serve.DirConfig{
		Host: cfg.host, Port: cfg.port, DistDir: cfg.dist, DistFS: frontend.Dist(),
		Source: source, OpenBrowser: !cfg.noOpen && isTerminal(os.Stdout),
		Shutdown: shutdown, Update: newUpdateChecker().Status, Monitor: store,
	})
}

// defaultMonitorStatePath keeps one state file per directory root. The root
// hash makes two servers on different roots independent, and the file name
// stays stable when branches come and go.
func defaultMonitorStatePath(root string) string {
	base, err := os.UserConfigDir()
	if err != nil || base == "" {
		base = os.TempDir()
	}
	sum := sha256.Sum256([]byte(filepath.Clean(root)))
	name := hex.EncodeToString(sum[:])[:12]
	return filepath.Join(base, "intentflow", "monitor", name+".json")
}

// resolveServeDirRoot 保留 serve --dir 的兼容入口，并集中校验互斥参数。
func resolveServeDirRoot(dirFlag, rootFlag, prDir, patch string) (string, error) {
	dirRoot := strings.TrimSpace(dirFlag)
	if conflict := strings.TrimSpace(rootFlag); conflict != "" {
		if dirRoot != "" && dirRoot != conflict {
			return "", fmt.Errorf("--dir 与 --root 指向不同目录：%q / %q", dirRoot, conflict)
		}
		dirRoot = conflict
	}
	if dirRoot != "" && prDir != "" {
		return "", errors.New("--dir 与 --pr-dir 不能同时使用")
	}
	if dirRoot != "" && patch != "" {
		return "", errors.New("--dir 与 --patch 不能同时使用")
	}
	if prDir != "" && patch != "" {
		return "", errors.New("--pr-dir 与 --patch 不能同时使用")
	}
	return dirRoot, nil
}
