---
name: intentflow-monitor
description: Run the intentflow project-monitor workflow for a directory of Git worktrees. Start `intentflow dirindex`, open the summary page of branches and PRs, pin projects, follow them, write notes with reasons, read the note list, detect merged/stale rows, and generate a Markdown daily report whose rows carry clickable intentflow and GitHub links, then deliver it to an IM webhook. Use when a user or bot asks to watch projects, triage review branches, mark priorities, or send a daily review digest.
---

# intentflow 项目监控与日报

这套流程就是 intentflow 自己每天在用的工作流：

1. 对一个仓库目录起 `intentflow dirindex`，一个端口列出目录下所有仓库、worktree、分支。
2. 每个分支有独立的 `/wt/<id>/` 工作台，能看 diff、写行评论、提交 review。
3. 主页是「待 review」汇总：每个分支一行，带 intentflow 工作台链接与 GitHub PR/分支链接。
4. 置顶、关注、备注把人工优先级和理由写回服务端；刷新和重启都还在。
5. 定时生成 Markdown 日报，所有条目都带可点击链接，通过 IM webhook 发给关注者。
6. 服务没起来、扫描过期、分支已合并都要明确失败或剔除，不能把旧数据当新数据发出去。

## 0. 前置检查

```sh
command -v intentflow && intentflow version
```

`intentflow version` 必须包含 `watch` 子命令的版本（本仓库分支构建即可）：

```sh
intentflow watch --help
```

## 1. 起服务

```sh
intentflow dirindex --dir ~/Developer/work --host 0.0.0.0 --port 18123
```

- 主页：`http://<host>:18123/`
- 工作台：`http://<host>:18123/wt/<id>/`
- 监控 JSON：`http://<host>:18123/api/monitor.json`
- 健康检查：`http://<host>:18123/healthz`

置顶/关注/备注默认写在：

```
~/.config/intentflow/monitor/<目录路径短哈希>.json
```

需要固定位置时加 `--state /path/monitor.json` 或 `export INTENTFLOW_MONITOR_STATE=/path/monitor.json`。

服务启动后先确认扫描完成：

```sh
intentflow watch status --addr http://127.0.0.1:18123
```

输出里的 `状态：新鲜` 才可以做后续判断。`状态：陈旧` 会以退出码 3 结束。

## 2. 主页与工作台

打开主页（把 `<host>` 换成运行服务的机器地址）：

```
http://<host>:18123/
```

- 「待 review」是默认视图：未合并、无读取错误、且领先基线 / 有未提交改动 / 有 PR 的分支。
- 「全部」显示所有 worktree，包括已合并与读取失败的行。
- 排序：最近活动、名称、关注度（关注人数 + 备注数）。置顶始终排最前。
- 行内链接：分支名区域打开工作台；`PR / CI` 单元打开 GitHub PR 或分支页；操作列有置顶、备注、复制路径、打开工作台。
- 「备注」抽屉是评论列表 + 输入框；署名存在浏览器 localStorage；`Ctrl/⌘ + Enter` 发布。

工作台 URL 的 `<id>` 是 worktree 绝对路径的 SHA-256 前 12 位。用 `watch list --json` 拿 `id` 与 `intentflow_url`，不要手拼。

## 3. 命令行

地址顺序：`--addr` → `INTENTFLOW_URL` → `http://127.0.0.1:18123`。

```sh
intentflow watch status  [--max-stale 5m] [--json]
intentflow watch list    [--sort activity|name|attention] [--pending] [--pinned]
                         [--query 关键词] [--page N] [--page-size N] [--since RFC3339] [--json]
intentflow watch add     <项目> [--by 名字]
intentflow watch remove  <项目> [--by 名字]
intentflow watch pin     <项目> [--off]
intentflow watch note    <项目> --body "..." [--by 名字]
intentflow watch notes   <项目> [--json]
intentflow watch report  [--out daily.md] [--webhook-url URL]
                         [--public-url URL] [--limit 100] [--max-stale 5m] [--all]
```

`<项目>` 可以是：

- 12 位 `id`
- `repo/branch`
- 分支名（唯一时）
- worktree 绝对路径或路径后缀

匹配多个时命令失败并列出候选，不会猜。

`--body -` 从 stdin 读备注；`--body-file <文件>` 从文件读。

### 退出码

| 码 | 含义 | Bot 动作 |
| --- | --- | --- |
| 0 | 成功 | 继续 |
| 2 | 用法错误 | 修命令 |
| 3 | 未找到 / 歧义 / 数据陈旧 | 不要发提醒；报告数据问题 |
| 4 | 服务不可达 / webhook 失败 / 5xx | 重启服务或重试 |
| 5 | 校验失败（4xx，除 404） | 修参数或内容 |

### JSON 字段

`watch list --json` 的每一项都带链接，日志里直接用这两个字段，不要只写分支名：

```json
{
  "id": "92d30e217572",
  "repo": "alpha",
  "branch": "feature/alpha-fix",
  "pinned": true,
  "followers": ["bot-a"],
  "notes_count": 1,
  "attention": 2,
  "merged": false,
  "pr_number": 25,
  "github_url": "https://github.com/wlingze/intentflow/pull/25",
  "intentflow_url": "http://127.0.0.1:18321/wt/92d30e217572/"
}
```

## 4. 真实运行记录

环境：`2026-12-03 21:50`，目录里 6 个项目，3 个待 review，1 个已合并。以下命令与输出都是实际执行的。

加项目、置顶、写备注：

```console
$ intentflow watch add alpha/feature/alpha-fix --by bot-a --addr http://127.0.0.1:18321
已关注 alpha/feature/alpha-fix（bot-a）· 关注 1 · 备注 0
  工作台: http://127.0.0.1:18321/wt/92d30e217572/
  GitHub: https://github.com/wlingze/intentflow/tree/feature/alpha-fix

$ intentflow watch pin alpha/feature/alpha-fix --addr http://127.0.0.1:18321
已置顶 alpha/feature/alpha-fix
  工作台: http://127.0.0.1:18321/wt/92d30e217572/
  GitHub: https://github.com/wlingze/intentflow/tree/feature/alpha-fix

$ intentflow watch note alpha/feature/alpha-fix --by bot-a \
    --body $'权限位是重点。\n先跑 TestPermissionBits，再看 fix.txt 的未提交改动。' \
    --addr http://127.0.0.1:18321
已记录备注 ac132dd7f8be33c1 → alpha/feature/alpha-fix（备注 1）
  工作台: http://127.0.0.1:18321/wt/92d30e217572/
  GitHub: https://github.com/wlingze/intentflow/tree/feature/alpha-fix
```

再加一个带真实 PR 链接的项目：

```console
$ intentflow watch add alpha/feat/review/existing-threads --by bot-b --addr http://127.0.0.1:18321
已关注 alpha/feat/review/existing-threads（bot-b）· 关注 1 · 备注 0
  工作台: http://127.0.0.1:18321/wt/bea75ed9036f/
  GitHub: https://github.com/wlingze/intentflow/pull/25

$ intentflow watch pin alpha/feat/review/existing-threads --addr http://127.0.0.1:18321
已置顶 alpha/feat/review/existing-threads
  工作台: http://127.0.0.1:18321/wt/bea75ed9036f/
  GitHub: https://github.com/wlingze/intentflow/pull/25

$ intentflow watch note alpha/feat/review/existing-threads --by bot-b \
    --body 'PR #25 仍在 review；线评论关闭前不要合并。' \
    --addr http://127.0.0.1:18321
已记录备注 db9cd53b06ba1817 → alpha/feat/review/existing-threads（备注 1）
  工作台: http://127.0.0.1:18321/wt/bea75ed9036f/
  GitHub: https://github.com/wlingze/intentflow/pull/25
```

列表读取（按关注度）：

```console
$ intentflow watch list --pending --sort attention --addr http://127.0.0.1:18321
根目录 /mnt/data/scan-outputs/monitor-demo-20261203/projects · 待 review 3 · 置顶 2 · 已合并 1 · 共 6 个项目
扫描 2026-12-03 21:50:09（5s 前）· 第 1/1 页

置顶  项目                                  ID            关注  备注  最近活动  工作台                                      GitHub
★   alpha/feature/alpha-fix             92d30e217572  1   1   3m 前  http://127.0.0.1:18321/wt/92d30e217572/  https://github.com/wlingze/intentflow/tree/feature/alpha-fix
★   alpha/feat/review/existing-threads  bea75ed9036f  1   1   4m 前  http://127.0.0.1:18321/wt/bea75ed9036f/  https://github.com/wlingze/intentflow/pull/25
    beta/feature/beta-work              4b7c62d6c9ad  0   0   4m 前  http://127.0.0.1:18321/wt/4b7c62d6c9ad/  —
```

读备注：

```console
$ intentflow watch notes alpha/feature/alpha-fix --addr http://127.0.0.1:18321
alpha/feature/alpha-fix · 关注 1 · 备注 1
  工作台: http://127.0.0.1:18321/wt/92d30e217572/
  GitHub: https://github.com/wlingze/intentflow/tree/feature/alpha-fix

[ac132dd7f8be33c1] bot-a · 2026-12-03 21:50:10
  权限位是重点。
  先跑 TestPermissionBits，再看 fix.txt 的未提交改动。
```

状态：

```console
$ intentflow watch status --addr http://127.0.0.1:18321
服务 http://127.0.0.1:18321 · 根目录 /mnt/data/scan-outputs/monitor-demo-20261203/projects
扫描 2026-12-03 21:50:09（5s 前）· 待 review 3 · 置顶 2 · 已合并 1 · 共 6
备注 2 条 · 关注 2 个 · 状态文件 /mnt/data/scan-outputs/monitor-demo-20261203/monitor-state.json
状态：新鲜
```

`PR #25` 在演示后不久被真实合并。下一次扫描起该行：

```json
{"branch":"feat/review/existing-threads","ahead":1,"merged":true,"pr_number":25,"pr_state":"MERGED"}
```

它从「待 review」和日报中消失，但置顶与备注保留。这就是陈旧/已合并判定的真实效果。

## 5. 日报与 IM

生成并写入文件：

```console
$ intentflow watch report --addr http://127.0.0.1:18321 \
    --public-url http://<host>:18123 \
    --out daily.md --webhook-url http://127.0.0.1:18443/hook
已写入 daily.md
已发送到 IM webhook
```

日报片段（真实输出）：

```markdown
# intentflow 待 review 汇总 · 2026-12-03 21:50

- 服务：[http://127.0.0.1:18321](http://127.0.0.1:18321/)
- 扫描：2026-12-03 21:50:19（4s 前）
- 范围：6 个项目 · 待 review 3 · 置顶 2 · 已合并剔除 1
- 数据状态：新鲜

## 待 review 项目

| # | 项目 | intentflow | GitHub | 关注 | 备注 | 最近活动 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | ★ alpha/feature/alpha-fix | [打开](http://127.0.0.1:18321/wt/92d30e217572/) | [分支](https://github.com/wlingze/intentflow/tree/feature/alpha-fix) | 1 | 1 | 3m 前 |
| 2 | ★ alpha/feat/review/existing-threads | [打开](http://127.0.0.1:18321/wt/bea75ed9036f/) | [PR #25](https://github.com/wlingze/intentflow/pull/25) | 1 | 1 | 4m 前 |
| 3 | beta/feature/beta-work | [打开](http://127.0.0.1:18321/wt/4b7c62d6c9ad/) | — | 0 | 0 | 4m 前 |

## 置顶与备注

### ★ alpha/feature/alpha-fix

- 工作台：[http://127.0.0.1:18321/wt/92d30e217572/](http://127.0.0.1:18321/wt/92d30e217572/)
- GitHub：[https://github.com/wlingze/intentflow/tree/feature/alpha-fix](https://github.com/wlingze/intentflow/tree/feature/alpha-fix)
- 关注 1 · 备注 1 · 最近活动 3m 前
  - **bot-a** 2026-12-03 21:50:10：权限位是重点。 先跑 TestPermissionBits，再看 fix.txt 的未提交改动。

### ★ alpha/feat/review/existing-threads

- 工作台：[http://127.0.0.1:18321/wt/bea75ed9036f/](http://127.0.0.1:18321/wt/bea75ed9036f/)
- GitHub：[https://github.com/wlingze/intentflow/pull/25](https://github.com/wlingze/intentflow/pull/25)
- 关注 1 · 备注 1 · 最近活动 4m 前
  - **bot-b** 2026-12-03 21:50:10：PR #25 仍在 review；线评论关闭前不要合并。

## 数据状态

- 已合并剔除：1
- 读取失败：0
```

`--webhook-url` POST：

```json
{"text": "<markdown>", "markdown": "<markdown>", "generated_at": "2026-12-03T13:50:20Z"}
```

Slack/Discord 一类接收 `text` 的机器人可直接用；飞书/企业微信需要中间层转换。

### cron

```cron
0 9 * * * cd "$HOME" && INTENTFLOW_URL=http://127.0.0.1:18123 \
  intentflow watch report --out "$HOME/intentflow-daily.md" \
  --public-url http://<host>:18123 \
  --webhook-url "$INTENTFLOW_IM_WEBHOOK"
```

`--public-url` 必须是关注者能打开的地址，不是 `127.0.0.1`。

## 6. 失败与陈旧判定

| 现象 | 命令结果 | 处理 |
| --- | --- | --- |
| 服务没起来 | `watch list/status` 退出 4，消息含连接错误 | 先启动 `dirindex`；不要发日报 |
| 第一次扫描未完成 | `status` 退出 3，原因「还没有完成第一次扫描」 | 等待几秒再试 |
| 扫描超过 `--max-stale` | `status/report` 退出 3，原因「扫描结果已超过 …」 | 修服务；`report` 会写出带「数据陈旧」的草稿 |
| 某行 Git 读取失败 | 该行 `error` 非空，不在待 review | 日报「读取失败」段列出；修仓库或权限 |
| 分支已合并 | `merged: true`，不在待 review | 日报「已合并剔除」计数；记录保留 |
| PR 已合并但分支还在 | `pr_state: MERGED`，`merged: true` | 同上；不要提醒 review |
| 选择器歧义 | 退出 3，列出候选 | 用完整 `repo/branch` 或 `id` |

Bot 循环示例：

```sh
set -eu
BASE=${INTENTFLOW_URL:-http://127.0.0.1:18123}
intentflow watch status --addr "$BASE" --max-stale 5m   # 非 0 就停
intentflow watch list --addr "$BASE" --pending --json --sort activity > watch.json
# 对比上一次的 id -> (commit,last_activity)，只对变化的行发提醒
intentflow watch report --addr "$BASE" --out daily.md \
  --public-url "$PUBLIC_URL" --webhook-url "$IM_WEBHOOK"
```

提醒消息里必须带：

- `intentflow_url`：可点击的 `/wt/<id>/` 工作台
- `github_url`：PR 或分支页
- 变化的 `commit` / `last_activity`
- 备注里的理由（如果该行有 `notes_count > 0`）

不要只发分支名。

## 7. 边界

- `watch` 只读 GitHub 信息；不合并、不关闭 PR、不修改代码。
- 备注是追加式评论：`watch remove` 只取消关注，不删除备注；删除单条备注用 `DELETE /api/monitor/notes/<id>/<noteID>`。
- 每个项目最多 200 条备注、100 个关注者；正文上限 4000 字符。
- 已合并的判定：分支尖端是基线祖先，或 `gh` 返回该分支的 PR 为 `MERGED`。squash merge 依赖后者。
- 页面默认只渲染当前页 40 行；数据在服务端分页，不会把几百个项目一次推给浏览器。
- 完整的 HTTP 契约见 [docs/13-monitor.md](../../docs/13-monitor.md)。
