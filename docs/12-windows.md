# Windows 使用与排障

本文覆盖 Windows 上的安装、日志开关、解析卡住的已知原因与排查步骤。
发布产物是 `windows/amd64`、`windows/arm64` 的单个 exe，前端已内嵌。

## 运行前提

- Windows 10/11 或 Windows Server 2019+。
- Git for Windows 在 `PATH` 上（`git --version` 能执行）。
- 不需要 Go、Node、Python；运行只依赖 Git。

## 日志

诊断默认关闭：不写 stderr，也不创建日志文件。只有显式设置环境变量或参数
才会开启。开启后默认同时写 stderr 和用户缓存目录：

```
%LOCALAPPDATA%\intentflow\logs\intentflow.log
```

可用参数与环境变量：

| 参数 | 环境变量 | 默认 | 说明 |
| --- | --- | --- | --- |
| - | `INTENTFLOW_DIAG` | `off` | `debug`/`info`/`warn` 开启；`off` 关闭 |
| `--log-level debug\|info\|warn` | `INTENTFLOW_LOG_LEVEL`（旧名） | 关闭 | 显式开启并设级别 |
| `--log-file <路径>` | `INTENTFLOW_LOG_FILE` | 用户缓存目录 | 显式开启；写 `off` 关闭文件 |
| `--debug` | - | 关闭 | 显式开启 debug |
| `--no-log` | - | - | 只写 stderr，不写文件；需配合级别开关 |
| `--stuck-after <时长>` | `INTENTFLOW_STUCK_AFTER` | `45s` | 超过该时长没有进度就告警；不单独开启 |
| `--slow-file <时长>` | `INTENTFLOW_SLOW_FILE` | `2s` | 单文件处理超过该时长打 warn；不单独开启 |
| - | `INTENTFLOW_TMPDIR` | 系统临时目录 | 解析临时目录的根 |

日志文件在写入过程中按 8 MiB 轮转，只保留一份 `.1`，最多约 16 MiB。
单条日志最多 2048 字节，goroutine 堆栈也按长度截断。

打开 debug 并复现问题：

```powershell
$env:INTENTFLOW_DIAG="debug"
intentflow --stuck-after 15s
# 或
intentflow --log-level debug --stuck-after 15s
```

跑完后收集：

```powershell
notepad "$env:LOCALAPPDATA\intentflow\logs\intentflow.log"
```

### 日志会记录什么

以下内容只在诊断显式开启后记录；默认不产生日志文件。

- 阶段耗时：`archive`、`walk`、`parse`、`hash`、`diff`、`payload`、`revision`。
- 每条 git 命令的参数和耗时（debug），失败时带 stderr（截断）。
- 每个文件的读取耗时（debug）；超过 `--slow-file` 打 `WARN 慢文件`。
- 目录统计：文件数、文本数、二进制、超大、非普通文件、读取错误、字节数。
- tar 解包统计：条目数、文件数、目录数、跳过数、写入字节、排空的填充字节。
- 看门狗：超过阈值没有 `Progress` 更新时输出当前阶段、文件、计数与堆栈。
  服务启动后进入 `idle`，等待请求不会误报；请求内的解析仍有进度监控。

### 卡住看门狗示例

真实 Windows 运行，故意让 `git archive` 停 8 秒，
`--log-level info --stuck-after 2s`：

```
2026-12-01T17:15:08.727+08:00 WARN 看门狗: 2s 无进度 stage=archive file="C:\Users\admin\AppData\Local\Temp\intentflow-rev-881939190\before" done=0 total=0
2026-12-01T17:15:08.727+08:00 WARN 看门狗: goroutine 堆栈（已截断到 2048 字节）
... goroutine 1 [syscall]:
... archive/tar.(*Reader).readHeader
... internal/gitcompare.extractTar
... internal/gitcompare.(*Repo).archive
```

看到 `stage` 和 `file` 就能判断卡在扫描、解包还是读取工作区。

### 正常解析示例

```
INFO archive 完成 treeish="ca2d082d" entries=3 files=2 dirs=0 bytes=24 skipped=0 drained=6144 elapsed=107ms
INFO 目录读取完成 tree=before seen=2 text=2 binary=0 large=0 nonregular=0 read_errors=0 bytes=24 elapsed=1ms
INFO 目录读取完成 tree=after  seen=2 text=2 binary=0 large=0 nonregular=0 read_errors=0 bytes=24 elapsed=1ms
INFO 阶段完成 stage=hash elapsed=0s added=0 removed=0 hashed=0 pairs=0
INFO diff 完成 renames=0 content_pairs=0 entries=2 elapsed=0s
INFO payload 完成 files=0 skipped=0 truncated=false elapsed=2ms
INFO revision 完成 id=range files=0 elapsed=328ms
```

`drained=6144` 是 tar 记录填充。旧版本没有排空这段数据，在 Windows 上会卡死；
见下一节。

## 已修复：解析时一直无响应

### 现象

- 终端只打印「分支 …；基线 …」后不再输出。
- 进程存在，CPU 接近 0，不退出，也不启动浏览器。
- 换成任意 Git 仓库都能复现；目录比较（`--before/--after`）正常。

### 根因

`git archive --format=tar` 的输出按 tar 记录补齐到 10 KiB。Go 的
`archive/tar.Reader` 读到两个零块就返回 EOF，但子进程还会继续写补齐字节。
旧代码直接调用 `cmd.Wait()`，没有把 stdout 剩余内容读完：

- Linux 匿名管道默认 64 KiB，剩下的几 KiB 可以塞进管道，`Wait` 返回。
- Windows 匿名管道默认 4 KiB，剩余补齐字节写不进去，`git` 阻塞在写，
  `Wait` 永远等不到进程退出。

所以这是 Windows 特有的死锁，不是解析算法慢。

### 修复

- 解包结束后先 `io.Copy(io.Discard, stdout)` 排空剩余输出，再 `Wait`。
- 解包失败时先结束 git，再排空，保证错误能返回而不是卡住。
- 单个 tar 条目失败（非法文件名、路径过长、权限）只跳过该条目并打 warn，
  不中断整个解析；越界路径仍然拒绝。
- 增加阶段日志与看门狗，下一次出现类似问题能直接看到阶段和文件。

### 升级后确认

```powershell
intentflow version
intentflow --log-level info --log-file "$env:TEMP\intentflow.log"
Select-String -Path "$env:TEMP\intentflow.log" -Pattern "archive 完成","revision 完成"
```

`archive 完成` 行应带 `drained=...`，随后出现 `revision 完成`。

## 其他 Windows 差异

### 路径

- 盘符与反斜杠路径已在实机验证。`\\server\share` 的 UNC 路径未在实机验证；
  解析失败时日志里的 `root=`、`dst=` 会带具体路径。
- 目标路径里的 `\` 会统一成 `/`；Git 路径始终用 `/`。
- 长路径：Go 运行时会启用 long path aware，`os` 自动加 `\\?\` 前缀。
  Git 自己的 checkout/status 仍受 `core.longpaths` 影响；建议：

  ```powershell
  git config --global core.longpaths true
  ```

  解析临时目录在 `%LOCALAPPDATA%\Temp\intentflow-rev-*`。如果仓库层级很深，
  用 `INTENTFLOW_TMPDIR` 指到更短的目录。
- 大小写：Windows 文件系统不区分大小写。归档里同时有 `Case.go` 和 `case.go`
  时只能保留一个；日志会打 `WARN Windows 大小写冲突`。

### 文件名与文件系统

- Git for Windows 默认拒绝 `< > : " | ? *`、结尾点/空格、`CON`/`AUX` 等路径，
  `git archive` 会直接报 `invalid path`。这是 Git 的保护，不是 intentflow 卡住。
- 如果归档来自 Linux/WSL 且包含 Windows 非法名，解包会跳过该条目并打 warn。
- 符号链接、junction、FIFO、设备文件不进入 payload；日志 debug 级会显示跳过原因。
- 文件被占用、被杀毒软件锁定、临时目录权限不足时，解包会记录具体路径和错误。

### 换行与编码

- 比较按字节进行。`git archive` 取的是 blob（通常是 LF），工作区取的是磁盘
  文件（`core.autocrlf` 可能已转成 CRLF），因此同一文件可能出现整片差异。
  需要严格一致时在仓库里固定 `.gitattributes`。
- UTF-8 BOM 会保留在正文里。
- GBK/GB18030 文件不是合法 UTF-8；JSON 会用 U+FFFD 替换非法字节，日志 debug
  级会提示 `文件不是合法 UTF-8`。建议仓库统一 UTF-8。

### 浏览器

旧版本在 Windows 上检查 `DISPLAY`，永远不打开浏览器，容易误以为卡住。
现在按平台调用：

- Windows：`rundll32.exe url.dll,FileProtocolHandler <url>`
- macOS：`open <url>`
- Linux：`xdg-open <url>`

`--no-open` 可关闭。默认监听 `0.0.0.0` 时 Windows 防火墙可能弹窗；只在本机
使用可加 `--host 127.0.0.1`。

### WSL

- 不要让 Windows 的 `intentflow.exe` 直接解析 `\\wsl$\...` 里的仓库：跨文件
  系统调用很慢，且 Git 路径/大小写语义不同。先把仓库放到 `C:` 盘。
- 在 WSL 里交叉编译并验证：

  ```bash
  GOOS=windows GOARCH=amd64 go build -o intentflow.exe ./cmd/intentflow
  cp intentflow.exe /mnt/c/Users/<you>/intentflow.exe
  cd /mnt/c/Users/<you> && ./intentflow.exe diff -t <repo>
  ```

## 排查清单

1. 先看日志最后一条：`stage` 是 `archive`、`parse` 还是 `status`。
2. 等 45 秒看门狗是否输出 `无进度`；有堆栈就把整段日志留下。
3. 升级到包含本次修复的版本，确认 `archive 完成 ... drained=` 出现。
4. 仍然慢：用 `--log-level debug` 看 `慢文件` / `慢操作`，把仓库和
   `%LOCALAPPDATA%\Temp` 加入杀毒软件排除项。
5. 路径问题：先 `git -C <repo> status` 和 `git -C <repo> archive --format=tar HEAD > nul`
   看 Git 自己是否报错；Git 报 `invalid path` 时 intentflow 无法绕过。
