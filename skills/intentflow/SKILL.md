---
name: intentflow
description: Get a blocking human review of a diff with intentflow. Check the binary, start `intentflow review --wait --json` in the background, hand the URL to the user, end the turn, then read the submitted JSON and edit code from the line comments. Use when the user asks to review changes, a branch, a patch or a GitHub PR, and wants a verdict plus line-level comments instead of a summary the agent invented.
---

# intentflow

一个本地 diff 工作台。人在浏览器里读 diff、写行级评论、选结论；代理拿回
一份稳定的 JSON，逐条改代码。内容不发到任何服务：评审只存在用户的浏览器里。

`intentflow review` 一次只做一件事：打开页面、等人提交、输出结果。
加 `--json` 时 stdout 只有 JSON；不加时 stdout 是完整 Markdown。URL 和
日志在 stderr 与 `--ready-file`。

已经验证过的流程是 **后台启动 → 把 URL 给用户 → 结束本轮 → 用户提交后
再读结果**。不要在同一轮里阻塞等待，否则用户看不到 URL。

## 1. 检查命令

```bash
command -v intentflow
command -v jq
```

`intentflow` 没有输出就安装：安装脚本读最新 release、校验 SHA-256、装完
用 `--version` 自检。不要为了这个 skill 从源码构建：`make build` 需要 Go
和 Node，release 资产不需要。

macOS / Linux（默认 `/usr/local/bin/intentflow`，只有这个目录需要 `sudo`；
`INTENTFLOW_INSTALL_DIR="$HOME/.local/bin"` 可装到用户目录）：

```bash
installer=$(curl -fsSL https://wlingze.github.io/intentflow/install.sh) &&
  sh -c "$installer"
```

Windows，PowerShell 5.1 或 7（默认
`%LOCALAPPDATA%\intentflow\bin\intentflow.exe`，不需要管理员权限）：

```powershell
& ([scriptblock]::Create((curl.exe -fsSL https://wlingze.github.io/intentflow/install.ps1 | Out-String)))
```

两者都读 `HTTPS_PROXY` / `HTTP_PROXY`。`jq` 没有就装一个；本文的解析
示例都用它。

## 2. 启动（复制整段）

```bash
run_dir="${INTENTFLOW_RUN_DIR:-$(mktemp -d)}"
mkdir -p "$run_dir"
run_dir=$(cd "$run_dir" && pwd)
detach=""
command -v setsid >/dev/null 2>&1 && detach="setsid"

$detach nohup bash -c '
  intentflow review --wait --json \
    --base HEAD --head WORKTREE \
    --ready-file "$1/ready.json" \
    --timeout 45m --no-open \
    >"$1/result.json" 2>"$1/stderr.log"
  echo $? >"$1/exit-code"
' _ "$run_dir" >/dev/null 2>&1 &

echo "$run_dir" >"$run_dir/path.txt"
for _ in $(seq 1 300); do
  [ -s "$run_dir/ready.json" ] && break
  if [ -s "$run_dir/exit-code" ]; then
    cat "$run_dir/stderr.log" >&2
    cat "$run_dir/result.json" >&2
    exit 1
  fi
  sleep 0.2
done
url=$(jq -r .url "$run_dir/ready.json")
printf 'RUN_DIR=%s\nOPEN=%s\n' "$run_dir" "$url"
```

范围按需要替换：

| 想审什么 | 参数 |
| --- | --- |
| 代理自己的未提交改动（推荐） | `--base HEAD --head WORKTREE` |
| 分支相对 main | `--base main --head HEAD` |
| 一个提交 | `--base <sha>~1 --head <sha>` |
| 一个 unified diff | `--diff change.patch` |
| GitHub PR | `--pr owner/repo#123`（优先 `gh`，失败走公开 `.diff`） |
| 两个目录，无 Git | `--before ./a --after ./b` |

- `--head WORKTREE` 总是和 HEAD 比，不使用自定义 `--base`；要看分支提交用 `--head HEAD`。
- `--diff` / `--pr` 不能和 `--base`、`--head`、`--before`、`--after`、`--rebase` 同用。
- 不给 `--base` 时取 main / master / origin/main / origin/master 的最近 merge-base；
  都不存在就试 `origin/HEAD`、分支 upstream，再失败会要求显式传 `--base`。
- 只有用户要求移动分支时才加 `--rebase`；冲突自动 abort，范围仍从 merge-base 起。
- 默认只监听 `127.0.0.1`；不要为了分享把提交入口暴露到 `0.0.0.0`。

**启动后立刻在回复里给出 `OPEN=` 的 URL，并结束本轮。** 告诉用户：看完
diff、写评论，在右上角「提交 Review」菜单里选结论、写总结，然后点
「提交并关闭」。页面会尝试自己关闭；浏览器拦住时显示「审阅已提交」页。
不要在这期间改代码，也不要猜评论。把 `RUN_DIR` 记在上下文里，下一轮要用。

如果 harness 会在工具调用结束后回收后台进程，示例里的 `setsid` 是关键；
没有 `setsid` 时先确认 `nohup` 起的进程还能存活。否则这个跨轮次模式不
成立，退回普通工作台 + Markdown 导出（见第 8 节）。

## 3. 等用户提交

用户说「提交了」后，读结果：

```bash
run_dir=<上一轮的 RUN_DIR>
for _ in $(seq 1 1800); do
  [ -s "$run_dir/exit-code" ] && break
  sleep 2
done
cat "$run_dir/result.json" | jq .
exit_code=$(cat "$run_dir/exit-code")
```

不要用 `wait`：后台进程可能不是当前 shell 的子进程。用 `exit-code` 或
`result.json` 判断结束。

## 4. 先看状态，再决定动作

```bash
r="$run_dir/result.json"
status=$(jq -r .status "$r")
verdict=$(jq -r '.verdict // ""' "$r")
```

| status | 退出码 | 你该做什么 |
| --- | --- | --- |
| `submitted` | 0 | 按 `verdict` 和 `comments` 行动 |
| `cancelled` / `user` | 2 | 用户取消；停下来问用户 |
| `cancelled` / `page-closed` | 2 | 页面关了；确认是否重开 |
| `cancelled` / `interrupted` | 130 | CLI 被中断；不要假装有结果 |
| `timeout` | 3 | 超时；问用户是否重开 |
| `error` | 1 | 读 stderr；不要编造评论 |

`verdict` 只有三个值：

- `approve`：不改代码，报告已通过。
- `request-changes`：按未解决评论修改。
- `comment`：可以只回复，也可按评论修改；以 `comments` 为准。

## 5. 解析评论（jq）

```bash
jq -r '.comments[]
  | "\(.file // "GENERAL"):\(.line // 0)-\(.end_line // 0) [\(.side // "-")] \(.body)"' "$r"
```

只要文件列表：

```bash
jq -r '.comments[] | select(.file != null) | .file' "$r" | sort -u
```

只要整体意见：

```bash
jq -r '.comments[] | select(.file == null) | .body' "$r"
```

判断是否通过：

```bash
jq -e '.status == "submitted" and .verdict == "approve"' "$r"
```

字段是固定的，空值写 `null`，`comments` 永远是数组：

```json
{
  "schema_version": 1,
  "status": "submitted",
  "reason": null,
  "verdict": "request-changes",
  "summary": "把 SQL 拼接改成参数化查询。",
  "comments": [{
    "file": "store.go",
    "line": 7,
    "end_line": 7,
    "side": "after",
    "body": "改成参数化查询。"
  }],
  "revision": {
    "id": "worktree",
    "base": "1e36d0df…",
    "head": "WORKTREE"
  }
}
```

规则：

- `file` 是仓库相对路径。`line` 从 1 开始，`side=after` 指新文件，
  `side=before` 指旧文件。
- 结果只含未解决评论；已解决项不出现。
- `file: null` 是整体意见，不是某一行的任务。
- 需要看评论引用的代码时，直接读当前文件；不加 `--json` 时 Markdown
  会带引用片段。
- 只改评论要求的内容；不要顺手重构。

## 6. 按评论改代码

示例：一条 `store.go:7` 的评论要求参数化查询。

```bash
# 先看评论指的那一行
sed -n '7p' store.go
# 再改
```

改完自己验证：

```bash
gofmt -w store.go
go test ./...
git diff --stat
```

每条评论在最终回复里给一行：改了什么、在哪里；没改的写原因。

## 7. 再次提交

代码改完后，重新跑同一条 `review` 命令（新的一轮）。diff 变了，
`comparison_id` 也变，页面从空白评审开始；旧评论仍在浏览器旧
comparison 下。可以生成新 patch：

```bash
git diff -U1000000 > change.patch
```

或继续用默认 Git 范围。把新 URL 再给用户，重复第 2–6 步。

如果 `verdict=approve`，不要为了「再确认」自己开一轮；直接报告通过。

## 8. 普通工作台（不阻塞）

需要人自己看、不需要跨轮次时，用普通工作台：起 `intentflow --no-open`，
把 URL 给用户，等他们在「提交 Review」菜单里复制或保存 Markdown / JSON。
没有 CLI 侧的结果文件。

```bash
intentflow diff --before ./a --after ./b --out ./review-out
```

写出 `review.json`（比较载荷：文件、hunk、事实）；`comments` 为空，因为
评论在浏览器里输入。它只用来检查一次比较，不是绕过第 2 步的捷径。

## 9. 不要做

- 不要解析 `stderr` 判断结果：那里是 URL、日志和错误原文。
- 不要解析 Markdown 文案做机器分支。
- 不要在等待期间改代码或猜评论。
- 不要同时开两个 review 进程审同一份 diff，页面会分不清。
- 不要把 `--host 0.0.0.0` 当默认：提交入口是本机 IPC。

## 10. 不要声称

工具展示文本 diff 和评审存储。它不做分析：没有 SSA 事实、没有行为图、
没有 LLM 摘要。不要描述成做了这些，也不要说用户的代码被扫描过。

完整协议、字段表和边界条件见仓库的 `docs/11-agent-review.md`。
