// Command intentflow is a local Git diff and PR review workbench.
// It never compiles or executes the reviewed source code.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wlingze/intentflow/frontend"
	"github.com/wlingze/intentflow/internal/contract"
	"github.com/wlingze/intentflow/internal/diag"
	"github.com/wlingze/intentflow/internal/emit"
	"github.com/wlingze/intentflow/internal/export"
	"github.com/wlingze/intentflow/internal/gitcompare"
	"github.com/wlingze/intentflow/internal/model"
	"github.com/wlingze/intentflow/internal/payload"
	"github.com/wlingze/intentflow/internal/prdiff"
	"github.com/wlingze/intentflow/internal/reviewctx"
	"github.com/wlingze/intentflow/internal/serve"
	"github.com/wlingze/intentflow/internal/updatecheck"
	"github.com/wlingze/intentflow/internal/version"
)

func main() {
	logger := diag.Setup(os.Args[1:])
	defer logger.Close()
	wd, _ := os.Getwd()
	diag.Infof("intentflow 启动 version=%s cwd=%q args=%q", version.String(), wd, os.Args[1:])
	if err := run(os.Args[1:]); err != nil {
		var status *exitStatus
		if errors.As(err, &status) {
			if !status.silent {
				fmt.Fprintln(os.Stderr, "intentflow:", err)
			}
			os.Exit(status.code)
		}
		fmt.Fprintln(os.Stderr, "intentflow:", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) > 0 {
		switch args[0] {
		case "-h", "--help", "-help", "help":
			usage()
			return nil
		case "version", "--version", "-version":
			fmt.Println(version.String())
			return nil
		}
	}
	command := "serve"
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		command, args = args[0], args[1:]
	}
	switch command {
	case "serve":
		return runServe(args)
	case "dirindex":
		return runDirIndex(args)
	case "diff":
		return runDiff(args)
	case "export":
		return runExport(args)
	case "github":
		return runGithub(args)
	case "review":
		return runReview(args)
	case "update":
		return runUpdate(args)
	case "watch":
		err := runWatch(args)
		var failure *watchFailure
		if errors.As(err, &failure) {
			fmt.Fprintln(os.Stderr, "intentflow watch:", failure.message)
			return &exitStatus{code: failure.code, silent: true}
		}
		return err
	default:
		return fmt.Errorf("未知命令 %q", command)
	}
}

func usage() {
	usageTo(os.Stderr)
}

func usageTo(w io.Writer) {
	fmt.Fprint(w, `intentflow — 本地 diff + PR review

  intentflow -t . --base main
  intentflow -t . --head WORKTREE
  intentflow diff -t . --base main
  intentflow diff <patch|->         从补丁启动工作台，不需要 Git 仓库
  intentflow export --diff <patch> --out <dir> [--repo owner/repo] [--branch ref]
  intentflow serve --pr-dir <dir> [--no-github]
  intentflow dirindex --dir <dir> [--host 0.0.0.0] [--port 18123]
  intentflow watch list|add|remove|pin|note|notes|status|report
  intentflow serve --dir <dir> [--host 0.0.0.0] [--port 8080]  # 已废弃
  intentflow github [open] --repo owner/name --pr N
  intentflow review --wait --json --base main
  intentflow update [--check] [--version v0.2.0] [--force] [--repo owner/name]
  intentflow version

  review         阻塞式审阅：页面提交后 stdout 输出一份 JSON
  dirindex       目录索引：一个端口浏览目录里的多个分支
  watch          读取/标注目录索引里的项目；生成带链接的日报
  --mode diff    默认且唯一模式；不运行 SSA、扫描或 AI
  --api          纯 JSON 模式：/api/v1/diff、/files、/file、/revisions
  --api          纯 JSON 模式：/api/v1/diff、/files、/file、/revisions
  --no-open      不自动打开浏览器
  --base         基线；默认对 main/master/origin/main/origin/master 取最近 merge-base
  --rebase       先 rebase 到基线；冲突自动 abort，改用 merge-base 继续
  --head         终点，默认 HEAD；WORKTREE 包含未提交改动
  --host         监听地址，默认 0.0.0.0
  --port         默认由系统分配空闲端口
  --before/after 目录比较
  --dist         覆盖内嵌前端，仅调试用
  --patch        补丁文件；- 表示 stdin
  --pr-dir       PR 目录；按 /pr/<owner>/<repo>/<number> 路由
  --dir          已废弃；请改用 intentflow dirindex --dir <目录>
  --root         同 --dir
  --no-github    只读本地 PR 目录，不回退抓取 GitHub
  --no-restart   二进制被重新构建时不自动重启（页面仍会提示）
  --repo         GitHub 仓库，owner/name
  --pr           GitHub PR 编号
  --log-level    显式开启诊断并设置 debug|info|warn；默认关闭
  --debug        显式开启 debug 诊断
  --log-file     显式开启诊断并写文件；off 关闭文件
  --no-log       诊断只写 stderr，不写文件
  --stuck-after  无进度告警阈值，默认 45s；需先开启诊断
  --slow-file    单文件慢告警阈值，默认 2s；需先开启诊断

  update --check     只打印当前与最新版本；有新版本时退出码 2
  update --version   安装指定版本；--force 同版本也重装
  update --repo      release 仓库，默认 wlingze/intentflow
`)
}

type options struct {
	log                                io.Writer
	target, language, base, head, mode string
	before, after                      string
	beforeLabel, afterLabel            string
	out                                string
	patch                              string
	verbose                            bool
	rebase                             bool
}

func (o *options) register(fs *flag.FlagSet) {
	fs.StringVar(&o.target, "t", ".", "Git 代码目录")
	fs.StringVar(&o.target, "target", ".", "Git 代码目录")
	fs.StringVar(&o.language, "l", "go", "兼容参数；diff 支持所有文本语言")
	fs.StringVar(&o.language, "language", "go", "兼容参数；不编译源码")
	fs.StringVar(&o.base, "base", "", "Git 基线；默认取最近 merge-base")
	fs.BoolVar(&o.rebase, "rebase", false, "先 rebase 到基线；冲突自动 abort 并继续")
	fs.StringVar(&o.head, "head", "HEAD", "Git 终点；WORKTREE 表示工作区")
	fs.StringVar(&o.mode, "mode", "diff", "仅支持 diff")
	fs.StringVar(&o.before, "before", "", "改动前目录")
	fs.StringVar(&o.after, "after", "", "改动后目录")
	fs.StringVar(&o.beforeLabel, "before-label", "", "改动前标签")
	fs.StringVar(&o.afterLabel, "after-label", "", "改动后标签")
	fs.StringVar(&o.out, "out", "./intentflow-out", "Markdown 导出目录")
	fs.StringVar(&o.patch, "patch", "", "补丁文件；- 表示 stdin")
	fs.BoolVar(&o.verbose, "v", false, "打印进度")
	registerLogging(fs)
}

// registerLogging 注册日志与看门狗参数。真正生效的值在 main 里由
// diag.Setup 统一扫描，这里只负责让各个子命令接受这些参数并出现在 --help。
func registerLogging(fs *flag.FlagSet) {
	fs.String("log-level", "", "显式开启诊断并设置 debug|info|warn；默认关闭（也可用 INTENTFLOW_DIAG）")
	fs.String("log-file", "", "显式开启诊断并写文件；off 关闭文件；默认用户缓存目录")
	fs.Bool("debug", false, "显式开启 debug 级诊断")
	fs.Bool("no-log", false, "诊断只写 stderr，不写文件；需配合 --log-level")
	fs.Duration("stuck-after", 0, "超过该时长无进度就看门狗告警（默认 45s）；需先开启诊断")
	fs.Duration("slow-file", 0, "单文件慢告警阈值（默认 2s）；需先开启诊断")
}

// isTerminal 判断标准输出是否接到终端，避免后台启动时弹出浏览器。
func isTerminal(f *os.File) bool {
	info, err := f.Stat()
	if err != nil {
		return false
	}
	return info.Mode()&os.ModeCharDevice != 0
}

func runServe(args []string) error {
	var opt options
	fs := flag.NewFlagSet("intentflow", flag.ContinueOnError)
	opt.register(fs)
	host := fs.String("host", "0.0.0.0", "HTTP 监听地址")
	port := fs.Int("port", 0, "HTTP 端口；0 自动分配")
	dist := fs.String("dist", "", "覆盖内嵌前端")
	apiOnly := fs.Bool("api", false, "只提供 /api/v1 JSON，不加载前端")
	noOpen := fs.Bool("no-open", false, "不自动打开浏览器")
	prDir := fs.String("pr-dir", "", "PR 目录；按 /pr/<owner>/<repo>/<number> 路由")
	dirFlag := fs.String("dir", "", "已废弃；请用 intentflow dirindex --dir")
	rootFlag := fs.String("root", "", "同 --dir（已废弃）")
	noGitHub := fs.Bool("no-github", false, "只读本地 PR 目录，不回退抓取 GitHub")
	noRestart := fs.Bool("no-restart", false, "二进制被重新构建时不自动重启")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() > 0 {
		return fmt.Errorf("serve 不接受位置参数；补丁用 --patch，PR 目录用 --pr-dir，目录索引用 intentflow dirindex --dir")
	}
	dirRoot, err := resolveServeDirRoot(*dirFlag, *rootFlag, *prDir, opt.patch)
	if err != nil {
		return err
	}
	// 重启时内核分配的端口写在环境里；不沿用的话 `--port 0` 会换 URL，
	// 已打开的页面就重连不上了。
	if *port == 0 {
		if raw := os.Getenv("INTENTFLOW_RESTART_PORT"); raw != "" {
			if value, err := strconv.Atoi(raw); err == nil && value > 0 {
				*port = value
			}
		}
	}
	// 重启后不再重复打开浏览器；自动重启不打扰已经开着的页面。
	restarted := os.Getenv("INTENTFLOW_RESTARTED") != ""
	run := serveRunOptions{host: *host, port: *port, dist: *dist, open: !*apiOnly && !*noOpen && !restarted && isTerminal(os.Stdout)}
	if dirRoot != "" {
		fmt.Fprintln(os.Stderr, "· 提示：serve --dir 已废弃；请改用 intentflow dirindex --dir <目录>")
		source, err := newDirIndexSource(dirRoot)
		if err != nil {
			return err
		}
		defer source.close()
		return serve.ListenDir(serve.DirConfig{
			Host: *host, Port: *port, DistDir: *dist, DistFS: frontend.Dist(),
			Source: source, OpenBrowser: run.open, Shutdown: serve.NewShutdown(),
			Update: newUpdateChecker().Status,
		})
	}
	if *prDir != "" {
		source, err := serve.NewPRSource(serve.PRSourceConfig{Dir: *prDir, GitHub: !*noGitHub})
		if err != nil {
			return err
		}
		return serve.ListenPR(serve.PRConfig{
			Host: *host, Port: *port, DistDir: *dist, DistFS: frontend.Dist(),
			Source: source, OpenBrowser: run.open, Shutdown: serve.NewShutdown(),
		})
	}
	if opt.patch != "" {
		return servePatch(opt.patch, patchLabels{}, run)
	}
	a, err := newApp(opt)
	if err != nil {
		return err
	}
	defer a.close()
	cfg := serve.Config{
		Host: *host, Port: *port, APIOnly: *apiOnly, APIVersion: version.String(),
		DistDir: *dist, DistFS: frontend.Dist(),
		Payload: a.payload, Revisions: a.revisions, Load: a.load, Version: a.payloadVersion,
		File:        a.fileBytes,
		OpenBrowser: run.open, Shutdown: serve.NewShutdown(),
		Update: newUpdateChecker().Status,
	}
	if !a.folder {
		cfg.Watcher = serve.NewWatcher(a.worktreeFingerprint)
		// 本地开发时 scripts/build.sh 会覆盖正在运行的二进制；页面通过
		// server-updated 提示，进程自己 exec 成新版本，URL 不变。
		if exe, err := os.Executable(); err == nil {
			builds := serve.NewBuildWatcher(exe)
			cfg.Build, cfg.BuildWatcher = builds.Current(), builds
			if !*noRestart {
				ports := make(chan int, 1)
				cfg.Ready = func(_ []string, port int) {
					select {
					case ports <- port:
					default:
					}
				}
				go autoRestart(builds, exe, ports)
			}
		}
	}
	return serve.Listen(cfg)
}

// autoRestart 等端口就绪后订阅构建变化。先让已连上的页面收到
// server-updated，再 exec 成新进程；新进程重新监听同一个端口，页面
// 重连后比较 build id 并自动刷新。
func autoRestart(builds *serve.BuildWatcher, exe string, ports <-chan int) {
	changes, unsubscribe := builds.Subscribe()
	defer unsubscribe()
	port := 0
	select {
	case port = <-ports:
	case <-time.After(30 * time.Second):
	}
	for next := range changes {
		time.Sleep(200 * time.Millisecond)
		fmt.Fprintf(os.Stdout, "· 检测到新构建 %s，正在重启\n", next.BuiltAt)
		if err := serve.Restart(exe, port); err != nil {
			fmt.Fprintf(os.Stderr, "intentflow: 自动重启失败: %v\n", err)
			continue
		}
		return
	}
}

func runDiff(args []string) error {
	var opt options
	fs := flag.NewFlagSet("intentflow diff", flag.ContinueOnError)
	opt.register(fs)
	host := fs.String("host", "0.0.0.0", "HTTP 监听地址")
	port := fs.Int("port", 0, "HTTP 端口；0 自动分配")
	dist := fs.String("dist", "", "覆盖内嵌前端")
	noOpen := fs.Bool("no-open", false, "不自动打开浏览器")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() > 1 {
		return fmt.Errorf("diff 只接受一个补丁路径")
	}
	patchPath := opt.patch
	if patchPath == "" && fs.NArg() == 1 {
		patchPath = fs.Arg(0)
	} else if patchPath != "" && fs.NArg() == 1 {
		return fmt.Errorf("补丁路径重复：位置参数 %q 与 --patch %q", fs.Arg(0), patchPath)
	}
	if patchPath != "" {
		return servePatch(patchPath, patchLabels{}, serveRunOptions{host: *host, port: *port, dist: *dist, open: !*noOpen && isTerminal(os.Stdout)})
	}
	a, err := newApp(opt)
	if err != nil {
		return err
	}
	p := a.payload()
	path, err := emit.JSON(&p.Review, opt.out)
	if err == nil {
		fmt.Println("→", path)
	}
	return err
}

type patchLabels struct {
	before, after, title string
}

type serveRunOptions struct {
	host string
	port int
	dist string
	open bool
}

func servePatch(path string, labels patchLabels, run serveRunOptions) error {
	data, err := readPatch(path)
	if err != nil {
		return err
	}
	payload, revisions, err := prdiff.Build(data, prdiff.Params{
		Repository: "patch", Branch: "patch", Before: labels.before, After: labels.after,
		Title: labels.title, Mode: contract.Folder,
		Note: "补丁模式：只含改动 hunk；展开的未改区间是空占位行。",
	})
	if err != nil {
		return err
	}
	fmt.Printf("· 补丁 %s，%d 个改动文件\n", displayPatch(path), len(payload.Code.Files))
	return serve.Listen(serve.Config{
		Host: run.host, Port: run.port, DistDir: run.dist, DistFS: frontend.Dist(),
		Payload:     func() contract.Payload { return payload },
		Revisions:   func() (contract.RevisionList, error) { return revisions, nil },
		OpenBrowser: run.open, Shutdown: serve.NewShutdown(),
		Update: newUpdateChecker().Status,
	})
}

// newUpdateChecker 启动后台版本检查；构造与缓存读取都不阻塞监听。
func newUpdateChecker() *updatecheck.Checker {
	checker := updatecheck.New(updatecheck.Options{Current: version.Version})
	checker.Start(context.Background())
	return checker
}

func runExport(args []string) error {
	fs := flag.NewFlagSet("intentflow export", flag.ContinueOnError)
	var diffPath, out, dist, beforeLabel, afterLabel, title, repo, branch string
	fs.StringVar(&diffPath, "diff", "", "补丁文件；- 表示 stdin")
	fs.StringVar(&diffPath, "patch", "", "补丁文件；- 表示 stdin")
	fs.StringVar(&out, "out", "intentflow-static", "静态站点输出目录")
	fs.StringVar(&dist, "dist", "", "覆盖内嵌前端，仅调试用")
	fs.StringVar(&beforeLabel, "before-label", "", "补丁前标签")
	fs.StringVar(&afterLabel, "after-label", "", "补丁后标签")
	fs.StringVar(&title, "title", "", "补丁标题")
	fs.StringVar(&repo, "repo", "patch", "来源仓库；例如 github.com/owner/repo")
	fs.StringVar(&branch, "branch", "patch", "来源分支或 PR 标签")
	force := fs.Bool("force", false, "输出目录非空时覆盖同名文件")
	registerLogging(fs)
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() > 1 {
		return fmt.Errorf("export 只接受一个补丁路径")
	}
	if diffPath == "" && fs.NArg() == 1 {
		diffPath = fs.Arg(0)
	} else if diffPath != "" && fs.NArg() == 1 {
		return fmt.Errorf("补丁路径重复：位置参数 %q 与 --diff %q", fs.Arg(0), diffPath)
	}
	if diffPath == "" {
		return fmt.Errorf("缺少补丁：用 --diff <patch|-> 或位置参数")
	}
	data, err := readPatch(diffPath)
	if err != nil {
		return err
	}
	payload, revisions, err := prdiff.Build(data, prdiff.Params{
		Repository: repo, Branch: branch, Before: beforeLabel, After: afterLabel,
		Title: title, Mode: contract.Folder,
		Note: "静态导出：只含改动 hunk；展开的未改区间是空占位行。",
	})
	if err != nil {
		return err
	}
	distFS := frontend.Dist()
	if dist != "" {
		info, err := os.Stat(dist)
		if err != nil || !info.IsDir() {
			return fmt.Errorf("--dist 目录不存在: %s", dist)
		}
		distFS = os.DirFS(dist)
	}
	if err := export.Write(out, distFS, payload, revisions, *force); err != nil {
		return err
	}
	abs, _ := filepath.Abs(out)
	fmt.Println("→", abs)
	fmt.Printf("  %d 个改动文件；用任意静态服务器打开，例如：\n", len(payload.Code.Files))
	fmt.Printf("  python3 -m http.server --directory %s 8000\n", abs)
	return nil
}

const maxPatchBytes = 64 << 20

func readPatch(path string) ([]byte, error) {
	if path == "-" {
		if isTerminal(os.Stdin) {
			fmt.Fprintln(os.Stderr, "粘贴补丁，Ctrl-D 结束：")
		}
		return readLimited(os.Stdin)
	}
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if info.IsDir() {
		return nil, fmt.Errorf("%s 是目录；需要补丁文件", path)
	}
	if info.Size() > maxPatchBytes {
		return nil, fmt.Errorf("补丁超过 %d 字节", maxPatchBytes)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if len(raw) == 0 {
		return nil, fmt.Errorf("补丁为空: %s", path)
	}
	return raw, nil
}

func readLimited(reader io.Reader) ([]byte, error) {
	raw, err := io.ReadAll(io.LimitReader(reader, maxPatchBytes+1))
	if err != nil {
		return nil, err
	}
	if len(raw) > maxPatchBytes {
		return nil, fmt.Errorf("补丁超过 %d 字节", maxPatchBytes)
	}
	if len(raw) == 0 {
		return nil, fmt.Errorf("补丁为空")
	}
	return raw, nil
}

func displayPatch(path string) string {
	if path == "-" {
		return "stdin"
	}
	return displayPath(path)
}

type revision struct {
	id   string
	data contract.Payload
}

type app struct {
	mu                                sync.Mutex
	log                               io.Writer
	opt                               options
	repo                              *gitcompare.Repo
	branch, baseRef, baseSHA, headSHA string
	base                              baseInfo
	headIsWorktree                    bool
	folder                            bool
	beforeRoot, afterRoot             string
	current                           *revision
	cache                             map[string]*revision
	worktreeFP                        string

	pollOnce    sync.Once
	pollMu      sync.Mutex
	pollWatcher *worktreeWatcher
	pollValue   string
	pollValid   bool
	pollAt      time.Time
}

func newApp(opt options) (a *app, err error) {
	started := time.Now()
	diag.Progress("open", opt.target, 0, 0)
	diag.Debugf("newApp 开始 target=%q before=%q after=%q base=%q head=%q", opt.target, opt.before, opt.after, opt.base, opt.head)
	defer func() {
		if err != nil {
			diag.Warnf("应用初始化失败 elapsed=%s err=%v", time.Since(started).Round(time.Millisecond), err)
			return
		}
		diag.Infof("应用初始化完成 elapsed=%s", time.Since(started).Round(time.Millisecond))
	}()
	if opt.mode != "" && opt.mode != "diff" {
		return nil, fmt.Errorf("仅支持 --mode diff；当前版本不运行 SSA、扫描或 AI")
	}
	if opt.head == "" {
		opt.head = "HEAD"
	}
	if opt.rebase && (opt.before != "" || opt.after != "") {
		return nil, fmt.Errorf("--rebase 只适用于 Git 比较；目录比较请去掉该参数")
	}
	log := opt.log
	if log == nil {
		log = os.Stdout
	}
	a = &app{opt: opt, cache: map[string]*revision{}, log: log}
	if opt.before != "" || opt.after != "" {
		if opt.before == "" || opt.after == "" {
			return nil, fmt.Errorf("--before 与 --after 需要同时提供")
		}
		before, err := ensureRoot(opt.before)
		if err != nil {
			return nil, err
		}
		after, err := ensureRoot(opt.after)
		if err != nil {
			return nil, err
		}
		a.beforeRoot, a.afterRoot = before, after
		bl, al := displayPath(before), displayPath(after)
		if opt.beforeLabel != "" {
			bl = opt.beforeLabel
		}
		if opt.afterLabel != "" {
			al = opt.afterLabel
		}
		code, err := payload.Build(before, after, bl+" → "+al, nil)
		if err != nil {
			return nil, err
		}
		comparison := model.Comparison{Mode: contract.Folder, BeforeLabel: bl, AfterLabel: al, Commits: []contract.Commit{}, Selected: []string{}, Note: "目录比较"}
		ctx := reviewctx.NewContext(before+" → "+after, "目录比较", before, after, "range", "", code)
		p, err := a.newPayload(comparison, code, ctx)
		if err != nil {
			return nil, err
		}
		a.folder = true
		a.current = &revision{id: "range", data: p}
		a.cache["range"] = a.current
		a.printCompare(p)
		return a, nil
	}
	a.repo, err = openTarget(opt.target)
	if err != nil {
		return nil, err
	}
	a.branch, err = a.repo.Branch()
	if err != nil {
		return nil, err
	}
	a.headIsWorktree = strings.EqualFold(opt.head, "WORKTREE") || opt.head == "."
	head := opt.head
	if a.headIsWorktree {
		head = "HEAD"
	}
	a.headSHA, err = a.repo.Resolve(head)
	if err != nil {
		return nil, err
	}
	a.baseRef = opt.base
	if a.baseRef != "" {
		a.base, err = resolveExplicitBase(a.repo, a.baseRef, a.headSHA)
		if err != nil {
			return nil, err
		}
		a.baseSHA = a.base.SHA
	} else {
		a.base, err = detectBase(a.repo, a.headSHA)
		if err != nil {
			return nil, err
		}
		a.baseRef, a.baseSHA = a.base.Ref, a.base.SHA
	}
	if opt.rebase {
		if err := a.tryRebase(a.base); err != nil {
			return nil, err
		}
		// rebase 成功或冲突回退后都重算，避免沿用旧 HEAD 的距离。
		if opt.base != "" {
			a.base, err = resolveExplicitBase(a.repo, a.baseRef, a.headSHA)
			if err != nil {
				return nil, err
			}
			a.baseSHA = a.base.SHA
		} else {
			var next baseInfo
			next, err = detectBase(a.repo, a.headSHA)
			if err != nil {
				return nil, err
			}
			a.base, a.baseRef, a.baseSHA = next, next.Ref, next.SHA
		}
	}
	a.printBase()
	dirty, err := a.repo.StatusFiles()
	if err != nil {
		return nil, err
	}
	diag.Debugf("工作区状态 dirty=%d head_is_worktree=%v", len(dirty), a.headIsWorktree)
	id := "range"
	// --head WORKTREE 明确要求看工作区：干净时也停在 worktree，
	// 后续新增的改动才会被自动刷新到这一版。
	if a.headIsWorktree || (len(dirty) > 0 && a.baseSHA == a.headSHA) {
		id = "worktree"
	}
	if _, err := a.load(id); err != nil {
		return nil, err
	}
	return a, nil
}

// tryRebase 只在显式 --rebase 时调用。冲突或无法执行时保持原 HEAD，
// 继续用 merge-base 基线启动；只有 git rebase --abort 失败才终止。
func (a *app) tryRebase(base baseInfo) error {
	target := base.Ref
	if target == "" {
		return nil
	}
	if !a.headIsWorktree && !strings.EqualFold(a.opt.head, "HEAD") && a.opt.head != "." {
		fmt.Fprintf(a.log, "· --rebase：--head %s 不是当前分支，跳过\n", a.opt.head)
		return nil
	}
	tip := base.UpstreamSHA
	if !base.MergeBase {
		tip = base.SHA
	}
	if tip != "" && a.repo.IsAncestor(tip, a.headSHA) {
		fmt.Fprintf(a.log, "· --rebase：HEAD 已包含 %s，跳过\n", target)
		return nil
	}
	dirty, err := a.repo.StatusFiles()
	if err != nil {
		return err
	}
	if len(dirty) > 0 {
		fmt.Fprintf(a.log, "· --rebase：工作区有 %d 个未提交改动，跳过（不会自动 stash）\n", len(dirty))
		return nil
	}
	res, err := a.repo.Rebase(target)
	if err != nil {
		return err
	}
	if !res.Rebased {
		if res.Conflict {
			fmt.Fprintln(a.log, "· --rebase 冲突，已自动 git rebase --abort；继续用 merge-base 基线")
		} else {
			fmt.Fprintf(a.log, "· --rebase 未执行：%s；继续用 merge-base 基线\n", res.Detail)
		}
	} else {
		fmt.Fprintf(a.log, "· --rebase：已 rebase 到 %s\n", target)
	}
	head, err := a.repo.Resolve("HEAD")
	if err != nil {
		return err
	}
	a.headSHA = head
	return nil
}

func (a *app) printBase() {
	b := a.base
	fmt.Fprintf(a.log, "· 分支 %s；基线 %s（%s，领先 %d 个提交）\n", a.branch, b.label(), shortSHA(b.SHA), b.Ahead)
	if b.Upstream == "" {
		return
	}
	switch {
	case b.Behind > 0 && !b.Contains:
		fmt.Fprintf(a.log, "  落后 %s %d 个提交，建议 rebase\n", b.Upstream, b.Behind)
	case b.Behind > 0:
		fmt.Fprintf(a.log, "  基线与 %s 相差 %d 个提交\n", b.Upstream, b.Behind)
	case !b.Contains:
		fmt.Fprintf(a.log, "  未包含 %s 最新提交，建议 rebase\n", b.Upstream)
	default:
		fmt.Fprintf(a.log, "  已包含 %s 最新提交\n", b.Upstream)
	}
}

func (a *app) newPayload(comparison model.Comparison, code contract.CodeBundle, ctx contract.ReviewContext) (contract.Payload, error) {
	return contract.Payload{Code: code, Session: reviewctx.Empty(ctx), Review: model.Review{
		Before: comparison.BeforeLabel, After: comparison.AfterLabel, Comparison: comparison,
		Notes: []string{}, Signals: []model.Signal{}, Findings: []contract.Finding{},
		Scan:       contract.ScanState{Mode: contract.ScanModeDiff, Status: contract.ScanStatusSkipped},
		BaseLabel:  a.base.label(),
		BaseBehind: int32(a.base.Behind), BaseUpstream: a.base.Upstream, NeedsRebase: a.base.needsRebase(),
	}}, nil
}

func (a *app) buildRevision(id string) (rev *revision, err error) {
	if id == "worktree" {
		state, err := a.repo.WorktreeState()
		if err != nil {
			return nil, err
		}
		return a.buildWorktreeRevision(state)
	}
	started := time.Now()
	diag.Infof("revision 开始 id=%s base=%s head=%s", id, shortSHA(a.baseSHA), shortSHA(a.headSHA))
	defer func() {
		if err != nil {
			diag.Warnf("revision 失败 id=%s elapsed=%s err=%v", id, time.Since(started).Round(time.Millisecond), err)
			return
		}
		if rev != nil {
			diag.Infof("revision 完成 id=%s files=%d elapsed=%s", id, len(rev.data.Code.Files), time.Since(started).Round(time.Millisecond))
		}
	}()
	base, head := a.baseSHA, a.headSHA
	bl, al, note := "", "", ""
	baseRef, headRef := a.baseRef, a.opt.head
	switch {
	case id == "range":
		bl, al = shortSHA(base), shortSHA(head)
		note = "提交范围；不含未提交改动"
	case strings.HasPrefix(id, "commit:"):
		commit, err := a.repo.Show(strings.TrimPrefix(id, "commit:"))
		if err != nil {
			return nil, err
		}
		base = ""
		if len(commit.Parents) > 0 {
			base = commit.Parents[0]
		}
		head = commit.Sha
		bl, al = shortSHA(base), commit.Short
		if base == "" {
			bl = "空树"
		}
		baseRef, headRef, note = bl, al, "单提交："+commit.Subject
	default:
		return nil, fmt.Errorf("未知 revision %q", id)
	}
	comparison := model.Comparison{Mode: contract.Git, BeforeLabel: bl, AfterLabel: al,
		Repo: ptr(a.repo.Root), Subdir: ptr(a.repo.Subdir), BaseRef: ptr(baseRef), HeadRef: ptr(headRef),
		Commits: []contract.Commit{}, Selected: []string{}, Note: note}
	// 不再整仓 archive 解包到临时目录：只按 git diff 列出改动路径，
	// 再用一个 cat-file --batch 读取这些 blob 的正文。
	diag.Progress("diff", "", 0, 0)
	before, after, renames, err := a.repo.ChangedTexts(base, head, payload.MaxFileBytes)
	if err != nil {
		return nil, err
	}
	code := payload.BuildChanges(bl+" → "+al, before, after, renames)
	ctx := reviewctx.NewContext(a.repo.Root, a.branch, base, head, id, a.repo.Subdir, code)
	p, err := a.newPayload(comparison, code, ctx)
	if err != nil {
		return nil, err
	}
	return &revision{id: id, data: p}, nil
}

// buildWorktreeRevision 复用一次 WorktreeState：状态只读一次，正文只读
// 改动路径。页面刷新与首次加载走同一个入口。
func (a *app) buildWorktreeRevision(state gitcompare.WorktreeState) (rev *revision, err error) {
	started := time.Now()
	base := state.HEAD
	bl, al, note := shortSHA(base), "工作区", "HEAD → 工作区；包含未跟踪文件"
	diag.Infof("revision 开始 id=worktree base=%s", shortSHA(base))
	defer func() {
		if err != nil {
			diag.Warnf("revision 失败 id=worktree elapsed=%s err=%v", time.Since(started).Round(time.Millisecond), err)
			return
		}
		if rev != nil {
			diag.Infof("revision 完成 id=worktree files=%d elapsed=%s", len(rev.data.Code.Files), time.Since(started).Round(time.Millisecond))
		}
	}()
	comparison := model.Comparison{Mode: contract.Git, BeforeLabel: bl, AfterLabel: al,
		Repo: ptr(a.repo.Root), Subdir: ptr(a.repo.Subdir), BaseRef: ptr(a.baseRef), HeadRef: ptr("WORKTREE"),
		Commits: []contract.Commit{}, Selected: []string{}, Note: note}
	code := a.worktreeCode(base, bl+" → "+al, state.Changes)
	ctx := reviewctx.NewContext(a.repo.Root, a.branch, base, "WORKTREE", "worktree", a.repo.Subdir, code)
	p, err := a.newPayload(comparison, code, ctx)
	if err != nil {
		return nil, err
	}
	a.worktreeFP = state.Fingerprint
	return &revision{id: "worktree", data: p}, nil
}

// worktreeCode 只读取 git status 报出的改动路径。before 侧用一个
// cat-file --batch 读取，避免每个文件启动一个 git 进程。
func (a *app) worktreeCode(head, label string, changes []gitcompare.WorktreeChange) contract.CodeBundle {
	before := map[string]string{}
	after := map[string]string{}
	renames := map[string]string{}
	beforePaths := make([]string, 0, len(changes))
	seen := map[string]bool{}
	for _, change := range changes {
		sides := statusKind(change.Code)
		if sides.before {
			old := change.Path
			if sides.rename && change.OldPath != "" {
				old = change.OldPath
			}
			if !seen[old] {
				seen[old] = true
				beforePaths = append(beforePaths, old)
			}
		}
		if sides.after {
			if text, ok := a.repo.ReadWorktreeText(change.Path, payload.MaxFileBytes); ok {
				after[change.Path] = text
			}
		}
		if sides.rename && change.OldPath != "" {
			renames[change.OldPath] = change.Path
		}
	}
	for path, text := range a.repo.ReadRefTexts(head, beforePaths, payload.MaxFileBytes) {
		before[path] = text
	}
	return payload.BuildChanges(label, before, after, renames)
}

// changeSides 表示 porcelain 状态码对应的读取需求。
type changeSides struct {
	before bool
	after  bool
	rename bool
}

// statusKind 把 porcelain 的 XY 码拆成前后两侧是否需要读取。
func statusKind(code string) changeSides {
	if code == "??" {
		return changeSides{after: true}
	}
	sides := changeSides{before: true, after: true, rename: code[0] == 'R'}
	if strings.ContainsAny(code, "AC") {
		sides.before = false
	}
	if strings.Contains(code, "D") {
		sides.after = false
	}
	return sides
}

// fileBytes serves /api/file. The side maps to the current revision's
// before/after ref; the worktree revision reads the after side from disk.
// 图片预览不受文本补丁的 2MB 限制；常见截图常超过该值。
const maxFileBytes = 32 << 20

func (a *app) fileBytes(_ context.Context, repoPath, side string) ([]byte, error) {
	limit := int64(maxFileBytes)
	a.mu.Lock()
	folder := a.folder
	beforeRoot, afterRoot := a.beforeRoot, a.afterRoot
	id := ""
	if a.current != nil {
		id = a.current.id
	}
	base, head, headIsWorktree := a.baseSHA, a.headSHA, a.headIsWorktree
	repo := a.repo
	a.mu.Unlock()
	if folder {
		root := afterRoot
		if side == "before" {
			root = beforeRoot
		}
		return readRootFile(root, repoPath, limit)
	}
	if repo == nil {
		return nil, serve.ErrFileNotFound
	}
	if id == "worktree" {
		if side == "after" {
			if raw, ok := repo.ReadWorktreeFile(repoPath, limit); ok {
				return raw, nil
			}
			return nil, serve.ErrFileNotFound
		}
		if raw, ok := repo.ReadRefFile(head, repoPath, limit); ok {
			return raw, nil
		}
		return nil, serve.ErrFileNotFound
	}
	if strings.HasPrefix(id, "commit:") {
		commit, err := repo.Show(strings.TrimPrefix(id, "commit:"))
		if err != nil {
			return nil, serve.ErrFileNotFound
		}
		ref := commit.Sha
		if side == "before" {
			if len(commit.Parents) == 0 {
				return nil, serve.ErrFileNotFound
			}
			ref = commit.Parents[0]
		}
		if raw, ok := repo.ReadRefFile(ref, repoPath, limit); ok {
			return raw, nil
		}
		return nil, serve.ErrFileNotFound
	}
	ref := head
	if side == "before" {
		ref = base
	}
	if headIsWorktree && side == "after" {
		if raw, ok := repo.ReadWorktreeFile(repoPath, limit); ok {
			return raw, nil
		}
	}
	if ref == "" {
		return nil, serve.ErrFileNotFound
	}
	if raw, ok := repo.ReadRefFile(ref, repoPath, limit); ok {
		return raw, nil
	}
	return nil, serve.ErrFileNotFound
}

func readRootFile(root, repoPath string, limit int64) ([]byte, error) {
	if root == "" {
		return nil, serve.ErrFileNotFound
	}
	full := filepath.Join(root, filepath.FromSlash(repoPath))
	rel, err := filepath.Rel(root, full)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
		return nil, serve.ErrFileNotFound
	}
	info, err := os.Lstat(full)
	if err != nil || !info.Mode().IsRegular() || info.Size() > limit {
		return nil, serve.ErrFileNotFound
	}
	raw, err := os.ReadFile(full)
	if err != nil {
		return nil, serve.ErrFileNotFound
	}
	return raw, nil
}

func (a *app) load(id string) (contract.Payload, error) {
	started := time.Now()
	defer func() { diag.Debugf("load 完成 id=%q elapsed=%s", id, time.Since(started).Round(time.Millisecond)) }()
	// 提交、rebase、checkout 都会移动 HEAD；基线必须跟着重算，
	// 否则「全部改动」会继续用旧基线，混进主分支自己的改动。
	if _, err := a.syncHead(); err != nil {
		return contract.Payload{}, err
	}
	if err := a.refreshWorktree(id); err != nil {
		return contract.Payload{}, err
	}
	// 工作区干净时没有「HEAD → 工作区」可比：回落到 base..HEAD，
	// 否则页面切到未提交改动只会得到空列表。
	if id == "worktree" && a.worktreeEmpty() {
		id = "range"
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if id == "" && a.current != nil {
		id = a.current.id
	}
	if rev, ok := a.cache[id]; ok {
		a.current = rev
		return rev.data, nil
	}
	if a.folder {
		return contract.Payload{}, fmt.Errorf("目录比较不支持 revision %q", id)
	}
	rev, err := a.buildRevision(id)
	if err != nil {
		return contract.Payload{}, err
	}
	a.cache[id], a.current = rev, rev
	a.printCompare(rev.data)
	return rev.data, nil
}

// syncHead 让 HEAD 与基线跟上仓库当前状态，并返回 HEAD 是否移动。
// 显式 --head <ref> 不跟随，保证「比较某个固定提交」的语义稳定。
func (a *app) syncHead() (bool, error) {
	if a.folder || a.repo == nil {
		return false, nil
	}
	if !a.headIsWorktree && !strings.EqualFold(a.opt.head, "HEAD") && a.opt.head != "." {
		return false, nil
	}
	a.mu.Lock()
	head := a.headSHA
	a.mu.Unlock()
	next, err := a.repo.Resolve("HEAD")
	if err != nil || next == "" || next == head {
		return false, nil
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if next == a.headSHA {
		return false, nil
	}
	a.headSHA = next
	if branch, err := a.repo.Branch(); err == nil && branch != "" {
		a.branch = branch
	}
	if err := a.recomputeBaseLocked(); err != nil {
		return true, err
	}
	// HEAD 动了，所有 revision 的正文都作废；worktree 由刷新重新构建。
	for key := range a.cache {
		delete(a.cache, key)
	}
	return true, nil
}

// recomputeBaseLocked 用当前 HEAD 重算基线。调用方需持有 a.mu。
func (a *app) recomputeBaseLocked() error {
	a.baseRef = a.opt.base
	if a.baseRef != "" {
		info, err := resolveExplicitBase(a.repo, a.baseRef, a.headSHA)
		if err != nil {
			return err
		}
		a.base, a.baseSHA = info, info.SHA
		return nil
	}
	info, err := detectBase(a.repo, a.headSHA)
	if err != nil {
		return err
	}
	a.base, a.baseRef, a.baseSHA = info, info.Ref, info.SHA
	return nil
}

// worktreeEmpty 表示工作区没有任何改动；显式 --head WORKTREE 时
// 用户就是要看工作区，不回落。
func (a *app) worktreeEmpty() bool {
	if a.headIsWorktree || a.folder || a.repo == nil {
		return false
	}
	dirty, err := a.repo.StatusFiles()
	return err == nil && len(dirty) == 0
}

// refreshWorktree 在读取未提交改动前重算指纹；变了就重建缓存。
// 指纹命令在锁外运行，避免 git 子进程拖住其他请求。
func (a *app) refreshWorktree(id string) error {
	a.mu.Lock()
	if a.folder || a.repo == nil {
		a.mu.Unlock()
		return nil
	}
	if id == "" && a.current != nil {
		id = a.current.id
	}
	_, cached := a.cache[id]
	previous := a.worktreeFP
	a.mu.Unlock()
	if !cached || id != "worktree" {
		return nil
	}
	state, err := a.repo.WorktreeState()
	if err != nil || state.Fingerprint == previous {
		return nil
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if state.Fingerprint == a.worktreeFP {
		return nil // 另一个请求已经重建
	}
	// 提交会让 HEAD 移动；连同其它 revision 的缓存一起失效，
	// 基线也跟着重算（rebase 后 merge-base 会变）。
	if a.headIsWorktree || strings.EqualFold(a.opt.head, "HEAD") || a.opt.head == "." {
		if state.HEAD != "" && state.HEAD != a.headSHA {
			a.headSHA = state.HEAD
			if err := a.recomputeBaseLocked(); err != nil {
				return err
			}
			for key := range a.cache {
				if key != "worktree" {
					delete(a.cache, key)
				}
			}
		}
	}
	rev, err := a.buildWorktreeRevision(state)
	if err != nil {
		return err
	}
	a.cache["worktree"] = rev
	if a.current != nil && a.current.id == "worktree" {
		a.current = rev
	}
	return nil
}

// payloadVersion 是 /api/payload 的字节缓存键。工作区指纹、当前 revision、
// 基线与终点任一变化都会换键；目录比较没有 Git，指纹为空，内容恒定。
func (a *app) payloadVersion() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	id := ""
	if a.current != nil {
		id = a.current.id
	}
	return a.worktreeFP + "\x00" + id + "\x00" + a.baseSHA + "\x00" + a.headSHA
}

func (a *app) payload() contract.Payload {
	moved, err := a.syncHead()
	if err != nil {
		diag.Warnf("重算 HEAD 与基线失败: %v", err)
	}
	_ = a.refreshWorktree("")
	a.mu.Lock()
	id := "range"
	if a.current != nil {
		id = a.current.id
	}
	a.mu.Unlock()
	// HEAD 移动后缓存已经作废；不能把 a.current 的旧正文当结果返回。
	// 工作区变干净时「HEAD → 工作区」也没有内容，回落到 base..HEAD。
	if moved || (id == "worktree" && a.worktreeEmpty()) {
		if next, err := a.load(id); err == nil {
			return next
		}
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.current == nil {
		return contract.Payload{}
	}
	return a.current.data
}

func (a *app) revisions() (contract.RevisionList, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.folder {
		return contract.RevisionList{Current: "range", Base: a.current.data.Review.Before, Head: a.current.data.Review.After,
			Revisions: []contract.Revision{{Id: "range", Kind: contract.RevisionKindRange, Label: "目录比较"}}}, nil
	}
	dirty, err := a.repo.StatusFiles()
	if err != nil {
		return contract.RevisionList{}, err
	}
	revs := []contract.Revision{}
	if len(dirty) > 0 || a.headIsWorktree {
		label := "未提交的改动"
		if len(dirty) == 0 {
			label = "工作区（无改动）"
		}
		revs = append(revs, contract.Revision{Id: "worktree", Kind: contract.RevisionKindWorktree, Label: label, Short: "WORKTREE", Files: int32(len(dirty))})
	}
	revs = append(revs, contract.Revision{Id: "range", Kind: contract.RevisionKindRange, Label: "全部改动", Sha: a.headSHA, Short: shortSHA(a.headSHA), Subject: shortSHA(a.baseSHA) + " → " + shortSHA(a.headSHA)})
	commits, err := a.repo.Commits(a.baseSHA, a.headSHA)
	if err != nil {
		return contract.RevisionList{}, err
	}
	for i := len(commits) - 1; i >= 0; i-- {
		c := commits[i]
		revs = append(revs, contract.Revision{Id: "commit:" + c.Sha, Kind: contract.RevisionKindCommit, Label: c.Short + " " + c.Subject, Sha: c.Sha, Short: c.Short, Subject: c.Subject, Author: c.Author, Date: c.Date})
	}
	// Current 必须是本次列出的范围之一：工作区干净时不再提供 worktree，
	// 当前值跟着回落到 base..HEAD，页面标题与实际比较才一致。
	current := a.current.id
	if current == "worktree" && len(dirty) == 0 && !a.headIsWorktree {
		current = "range"
	}
	return contract.RevisionList{Base: a.baseRef, Head: a.opt.head, Current: current, Dirty: len(dirty) > 0, Revisions: revs}, nil
}

func (a *app) printCompare(p contract.Payload) {
	fmt.Fprintf(a.log, "· 比较 %s → %s，%d 个改动文件\n", p.Review.Before, p.Review.After, len(p.Code.Files))
	if p.Code.Truncated {
		fmt.Fprintf(a.log, "  注意：%d 个文件超出体积上限，未携带正文\n", len(p.Code.Skipped))
	}
	if p.Session.UpdatedAt != "" {
		fmt.Fprintf(a.log, "· 已恢复 session %s：%d 条评论\n", p.Session.Context.SessionId, len(p.Session.Comments))
	}
}

func ensureRoot(dir string) (string, error) {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", fmt.Errorf("不是目录: %s", dir)
	}
	return abs, nil
}

// mainRefCandidates 是自动基线的首选 ref，顺序决定距离相同时的优先级。
var mainRefCandidates = []string{"main", "master", "origin/main", "origin/master"}

// baseInfo 描述一次比较所用的基线，以及它与主分支最新提交的关系。
type baseInfo struct {
	Ref         string // 选中的 ref，例如 origin/main 或显式 --base
	SHA         string // 实际基线提交；自动模式是 merge-base
	Ahead       int    // HEAD 比基线多出的提交数
	Upstream    string // 计算落后量所用的主分支 ref
	UpstreamSHA string // 主分支 ref 的最新提交
	Behind      int    // 基线落后主分支的提交数
	Contains    bool   // HEAD 是否已包含主分支最新提交
	MergeBase   bool   // SHA 是否来自 git merge-base
}

func (b baseInfo) label() string {
	if b.MergeBase {
		return "merge-base(" + b.Ref + "@" + shortSHA(b.SHA) + ")"
	}
	return b.Ref
}

func (b baseInfo) needsRebase() bool { return b.Upstream != "" && !b.Contains }

// nearestMain 依次尝试主分支 ref，选 merge-base 距 HEAD 最近的一个。
// 距离相同时取落后主分支更多（更新）的 ref，避免选中过期的本地 main。
func nearestMain(repo *gitcompare.Repo, head string) (baseInfo, bool) {
	snap, err := repo.Refs()
	if err != nil {
		return nearestMainLegacy(repo, head)
	}
	return nearestMainWithSnapshot(repo, snap, head)
}

func nearestMainWithSnapshot(repo *gitcompare.Repo, snap *gitcompare.RefSnapshot, head string) (baseInfo, bool) {
	groups := [][]string{mainRefCandidates}
	fallback := []string{"origin/HEAD"}
	if up := snap.UpstreamShort(); up != "" && up != "origin/HEAD" {
		fallback = append(fallback, up)
	}
	groups = append(groups, fallback)
	for _, candidates := range groups {
		if best, found := pickNearestWithSnapshot(repo, snap, head, candidates); found {
			return best, true
		}
	}
	return baseInfo{}, false
}

func nearestMainLegacy(repo *gitcompare.Repo, head string) (baseInfo, bool) {
	groups := [][]string{mainRefCandidates, fallbackRefs(repo)}
	for _, candidates := range groups {
		if best, found := pickNearest(repo, head, candidates); found {
			return best, true
		}
	}
	return baseInfo{}, false
}

func fallbackRefs(repo *gitcompare.Repo) []string {
	refs := []string{"origin/HEAD"}
	if up := repo.Upstream(); up != "" && up != "origin/HEAD" {
		refs = append(refs, up)
	}
	return refs
}

func pickNearestWithSnapshot(repo *gitcompare.Repo, snap *gitcompare.RefSnapshot, head string, candidates []string) (baseInfo, bool) {
	var best baseInfo
	found := false
	seenRef := map[string]bool{}
	seenTip := map[string]bool{}
	for _, candidate := range candidates {
		if seenRef[candidate] {
			continue
		}
		seenRef[candidate] = true
		tip := snap.Resolve(candidate)
		if tip == "" || seenTip[tip] {
			continue
		}
		seenTip[tip] = true
		mb, err := repo.MergeBase(head, tip)
		if err != nil {
			continue
		}
		ahead, behind, err := repo.AheadBehind(head, tip)
		if err != nil {
			continue
		}
		if found && (ahead > best.Ahead || (ahead == best.Ahead && behind <= best.Behind)) {
			continue
		}
		best = baseInfo{Ref: candidate, SHA: mb, Ahead: ahead, Upstream: candidate, UpstreamSHA: tip, Behind: behind, MergeBase: true, Contains: mb == tip}
		found = true
	}
	return best, found
}

func pickNearest(repo *gitcompare.Repo, head string, candidates []string) (baseInfo, bool) {
	var best baseInfo
	found := false
	for _, candidate := range candidates {
		tip, err := repo.Resolve(candidate)
		if err != nil {
			continue
		}
		mb, err := repo.MergeBase(head, tip)
		if err != nil {
			continue
		}
		distance, err := repo.Distance(mb, head)
		if err != nil {
			continue
		}
		behind, _ := repo.Distance(mb, tip)
		if found && (distance > best.Ahead || (distance == best.Ahead && behind <= best.Behind)) {
			continue
		}
		best = baseInfo{Ref: candidate, SHA: mb, Ahead: distance, Upstream: candidate, UpstreamSHA: tip, Behind: behind, MergeBase: true}
		found = true
	}
	return best, found
}

func detectBase(repo *gitcompare.Repo, head string) (baseInfo, error) {
	snap, err := repo.Refs()
	if err == nil {
		if info, ok := nearestMainWithSnapshot(repo, snap, head); ok {
			return info, nil
		}
		return baseInfo{}, fmt.Errorf("找不到可用基线：main / master / origin/main / origin/master / origin/HEAD / 当前分支上游都不可用；用 --base <ref> 指定基线")
	}
	info, ok := nearestMainLegacy(repo, head)
	if !ok {
		return baseInfo{}, fmt.Errorf("找不到可用基线：main / master / origin/main / origin/master / origin/HEAD / 当前分支上游都不可用；用 --base <ref> 指定基线")
	}
	info.Behind, _ = repo.Distance(info.SHA, info.UpstreamSHA)
	info.Contains = repo.IsAncestor(info.UpstreamSHA, head)
	return info, nil
}

// resolveExplicitBase 保留用户指定的基线，只补充与主分支的差距。
func resolveExplicitBase(repo *gitcompare.Repo, ref, head string) (baseInfo, error) {
	sha, err := repo.Resolve(ref)
	if err != nil {
		return baseInfo{}, err
	}
	info := baseInfo{Ref: ref, SHA: sha}
	info.Ahead, _ = repo.Distance(sha, head)
	if snap, err := repo.Refs(); err == nil {
		if upstream, ok := nearestMainWithSnapshot(repo, snap, head); ok {
			info.Upstream, info.UpstreamSHA = upstream.Ref, upstream.UpstreamSHA
			info.Behind, _ = repo.Distance(sha, upstream.UpstreamSHA)
			info.Contains = upstream.Contains
			return info, nil
		}
		return info, nil
	}
	if upstream, ok := nearestMainLegacy(repo, head); ok {
		info.Upstream, info.UpstreamSHA = upstream.Ref, upstream.UpstreamSHA
		info.Behind, _ = repo.Distance(sha, upstream.UpstreamSHA)
		info.Contains = repo.IsAncestor(upstream.UpstreamSHA, head)
	}
	return info, nil
}

func openTarget(target string) (*gitcompare.Repo, error) {
	if target == "" {
		target = "."
	}
	abs, err := filepath.Abs(target)
	if err != nil {
		return nil, err
	}
	r, err := gitcompare.Open(abs, "")
	if err != nil {
		return nil, err
	}
	if rel, err := filepath.Rel(r.Root, abs); err == nil && rel != "." && !outside(rel) {
		r.Subdir = filepath.ToSlash(rel)
	}
	return r, nil
}

// outside 判断 rel 是否指向父目录。不能用 HasPrefix(rel, "..")：
// Windows 上 ..foo 是合法文件名，会被误判成父目录。
func outside(rel string) bool {
	return rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func displayPath(abs string) string {
	if wd, err := os.Getwd(); err == nil {
		if rel, err := filepath.Rel(wd, abs); err == nil && !outside(rel) {
			return rel
		}
	}
	return abs
}
func shortSHA(sha string) string {
	if len(sha) > 8 {
		return sha[:8]
	}
	return sha
}
func ptr(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}
