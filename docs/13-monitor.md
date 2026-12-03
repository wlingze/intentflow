# 项目监控：目录索引上的置顶、关注与备注

`intentflow dirindex` 把目录下的所有 Git 仓库、worktree 和分支列成一个主页。每个分支有独立的 `/wt/<id>/` 工作台。监控层在这个主页上增加三类人工标注：

- **置顶**：置顶的项目排在最前，跨刷新保留。
- **关注**：每个项目记录关注者名字；关注度 = 关注人数 + 备注数。
- **备注**：追加式评论列表，带署名与时间；日报会引用置顶项目和最近备注。

标注保存在服务端的一个 JSON 文件里，页面、CLI 和日报读同一份数据。

## 启动

```sh
intentflow dirindex --dir ~/Developer/work --host 0.0.0.0 --port 18123
```

- 主页：`http://<host>:18123/`（待 review 汇总，默认只看待 review）
- 工作台：`http://<host>:18123/wt/<id>/`
- 监控 JSON：`http://<host>:18123/api/monitor.json`
- 原始快照：`http://<host>:18123/api/repos.json`

默认状态文件在用户配置目录：

```
~/.config/intentflow/monitor/<目录路径短哈希>.json
```

用 `--state <文件>` 或 `INTENTFLOW_MONITOR_STATE` 覆盖。文件每次写入先写同目录临时文件，`fsync` 后 `rename`，权限 `0600`。文件损坏、或版本号高于当前二进制时，`dirindex` 启动失败并打印路径；不会静默清空已有标注。同一个状态文件只应由一个 `dirindex` 进程写入；多实例请给每个实例不同的 `--state`。

## 项目 id

`id` 是 worktree 绝对路径的 SHA-256 前 12 位。同一个工作区重启服务后 id 不变，因此置顶与备注不会丢。分支删除后记录保留；分支以同一个路径回来时，标注自动恢复。

## 判定规则

| 状态 | 规则 |
| --- | --- |
| 待 review | 未合并、无读取错误，且 `ahead > 0`、`dirty > 0`、`changed > 0` 或存在 PR |
| 已合并 | 分支尖端是基线祖先（`git merge-base --is-ancestor`），或 `gh` 返回该分支的 PR 为 `MERGED` |
| 读取失败 | 行上 `error` 非空；不出现在待 review，日报单独列出 |
| 数据陈旧 | `/api/monitor/status` 的 `scanned_at` 超过阈值，或 `error` 非空，或还没完成第一次扫描 |

`gh` 不可用、仓库没有 GitHub remote 时，PR 字段为空，`github_url` 退回分支 URL。已合并分支仍会出现在「全部」页，但不会进入待 review 与日报。

## API

所有响应是 JSON。错误统一为：

```json
{"error":{"code":"not_found","message":"项目不存在: a1b2c3d4e5f6"}}
```

### `GET /api/monitor`

查询参数：

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `sort` | `activity` | `activity` 最近活动、`name` 名称、`attention` 关注度 |
| `page` | `1` | 正整数 |
| `page_size` | `50` | 1-200 |
| `q` | 空 | 匹配 repo、branch、path、subject、commit、remote |
| `pinned` | 空 | `1`/`true` 只看置顶 |
| `pending` | 空 | `1`/`true` 只看待 review |
| `since` | 空 | RFC3339；只看该时间之后有活动 |
| `refresh` | 空 | 非空时同步重扫目录 |

排序始终置顶优先。响应：

```json
{
  "root": "/home/wlz/Developer/work",
  "title": "intentflow · 项目监控",
  "sort": "attention",
  "page": 1,
  "page_size": 50,
  "total": 12,
  "total_pages": 1,
  "counts": {"total": 24, "pinned": 3, "pending": 12, "merged": 5},
  "items": [{
    "id": "a1b2c3d4e5f6",
    "repo": "intentflow",
    "branch": "feat/monitor",
    "path": "/home/wlz/Developer/work/intentflow/.worktree/feat-monitor",
    "base": "origin/main",
    "ahead": 3, "behind": 0, "changed": 7, "dirty": 1,
    "commit": "1a2b3c4", "subject": "feat(monitor): ...",
    "last_activity": "2026-12-04T09:00:00Z",
    "pr_number": 25, "pr_state": "OPEN", "ci": "success",
    "remote": "wlingze/intentflow",
    "github_url": "https://github.com/wlingze/intentflow/pull/25",
    "merged": false,
    "pinned": true, "pinned_at": "2026-12-04T08:00:00Z",
    "followers": ["bot-a"], "notes_count": 2, "attention": 3
  }],
  "scanning": false,
  "scanned_at": "2026-12-04T09:00:10Z"
}
```

`counts` 统计整个目录，不受 `page`、`q`、`pending`、`pinned` 影响。

### `GET /api/monitor/status`

```json
{
  "ok": true, "root": "/home/wlz/Developer/work",
  "state_path": "/home/wlz/.config/intentflow/monitor/1a2b3c4d5e6f.json",
  "scanning": false, "scanned_at": "2026-12-04T09:00:10Z", "age_seconds": 35,
  "counts": {"total": 24, "pinned": 3, "pending": 12, "merged": 5},
  "notes": 7, "followers": 4, "monitor_updated_at": "2026-12-04T08:59:00Z"
}
```

### `GET /api/monitor/project/<id>`

```json
{"item": { "...": "同上" }, "notes": [{"id": "9f8e", "author": "bot-a", "body": "先看权限位", "created_at": "2026-12-04T08:30:00Z"}]}
```

### `POST /api/monitor/pin`

```json
{"id":"a1b2c3d4e5f6","pinned":true}
```

返回 `{"item": {...}}`。`pinned` 必填。

### `POST /api/monitor/follow`

```json
{"id":"a1b2c3d4e5f6","follower":"bot-a","follow":true}
```

同名关注者幂等；`follow:false` 取消。返回 `{"item": {...}}`。

### `POST /api/monitor/notes`

```json
{"id":"a1b2c3d4e5f6","author":"bot-a","body":"先看权限位"}
```

返回 `201` 与 `{"item": {...}, "note": {...}}`。正文 1-4000 字符；每个项目最多 200 条备注。

### `DELETE /api/monitor/notes/<id>/<noteID>`

返回 `204`。备注不存在返回 `404 note_not_found`。

### 错误码

| HTTP | code | 触发 |
| --- | --- | --- |
| 400 | `invalid_json` | 请求体不是单个 JSON 对象或含未知字段 |
| 400 | `bad_request` | 缺少 `id`、`pinned`、`follow` 等必填字段 |
| 400 | `bad_sort` / `bad_page` / `bad_page_size` / `bad_since` | 查询参数非法 |
| 400 | `invalid_note` | 备注为空或超过 4000 字符 |
| 400 | `invalid_author` | 署名为空、含换行或超过 64 字符 |
| 404 | `not_found` | 项目不存在 |
| 404 | `note_not_found` | 备注不存在 |
| 405 | `method_not_allowed` | 方法不匹配；`Allow` 头给出允许的方法 |
| 409 | `limit_reached` | 备注或关注者达到上限 |
| 503 | `monitor_disabled` | 服务没有启用监控存储 |

## CLI

`intentflow watch` 通过 HTTP 读写同一个服务。地址顺序：`--addr`、`INTENTFLOW_URL`、`http://127.0.0.1:18123`。

```sh
intentflow watch status [--max-stale 5m]
intentflow watch list [--sort activity|name|attention] [--pending] [--pinned] [--query q] [--page N] [--page-size N] [--since RFC3339] [--json]
intentflow watch add <项目> [--by 名字]
intentflow watch remove <项目> [--by 名字]
intentflow watch pin <项目> [--off]
intentflow watch note <项目> --body "..." [--by 名字]      # --body-file <文件>，或 --body - 读 stdin
intentflow watch notes <项目>
intentflow watch report [--out daily.md] [--webhook-url URL] [--public-url URL] [--limit 100] [--max-stale 5m] [--all]
```

`<项目>` 可以是 12 位 id、`repo/branch`、分支名、绝对路径，或路径后缀。匹配多个时命令失败并列出候选，不猜。

`--json` 输出每一项都包含：

- `intentflow_url`：`<addr>/wt/<id>/`
- `github_url`：PR 或分支的 GitHub URL

退出码：

| 码 | 含义 |
| --- | --- |
| 0 | 成功 |
| 2 | 用法或必填参数缺失 |
| 3 | 项目未找到、选择器歧义、数据陈旧 |
| 4 | 服务不可达、webhook 失败、5xx |
| 5 | 请求校验失败（4xx，除 404） |

## 日报

`watch report` 生成 Markdown：

- 表头含服务 URL、扫描时间、待 review / 置顶 / 已合并数量。
- 每行都有 intentflow 工作台链接与 GitHub PR/分支链接。
- 置顶与有备注的项目展开「置顶与备注」段。
- 末尾「数据状态」列出已合并剔除数、读取失败行、服务错误。
- 数据陈旧时标题下方明确标注，并且退出码为 3。

`--webhook-url` 把同一份 Markdown 以 `{"text": ..., "markdown": ...}` POST 出去，适合 Slack/Discord 一类接收 `text` 的 IM 机器人；飞书/企业微信需要在中间加一层转换。

定时任务示例：

```cron
0 9 * * * cd "$HOME" && INTENTFLOW_URL=http://127.0.0.1:18123 \
  intentflow watch report --out "$HOME/intentflow-daily.md" \
  --public-url http://<host>:18123 \
  --webhook-url "$INTENTFLOW_IM_WEBHOOK"
```

## 页面行为

- 默认进入「待 review」，可切到「全部」。两种视图都只渲染当前页（40 行），数据在服务端分页。
- 排序：最近活动 / 名称 / 关注度。置顶项目始终排在最前。
- 行尾按钮：置顶、备注、复制 worktree 路径、打开工作台；PR 单元直接链到 GitHub。
- 备注抽屉：评论列表 + 署名 + 输入框；`Ctrl/⌘ + Enter` 发布。署名保存在浏览器 localStorage。
- SSE 只负责触发当前页刷新，因此目录变化不会把整棵树推到浏览器。
