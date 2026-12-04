# 数据契约

`schema/openapi.yaml` 是唯一事实来源。Go 和 TypeScript 类型都由它生成，不手写第二套。

## 1. 生成

```bash
make schema
```

- Go：`internal/contract/types.gen.go`（oapi-codegen）
- TypeScript：`frontend/src/api/schema.gen.ts`（openapi-typescript）

不要手改生成物。

## 2. Payload

`GET /api/payload` 返回一次比较的完整快照。

```text
Payload
├── review : Review
│   ├── before / after
│   ├── comparison : Comparison
│   ├── baseLabel / baseBehind / baseUpstream / needsRebase
│   └── notes : string[]
├── code : CodeBundle
│   ├── root
│   ├── files : CodeFile[]        # 只含改动文件
│   ├── truncated : bool
│   └── skipped : string[]
├── session : ReviewSession       # 当前范围的评审草稿
├── submission : SubmissionState  # 是否接受一次审阅提交
└── capabilities? : Capabilities  # 服务端能力；静态导出没有这个字段
```

`submission.enabled` 只在 `intentflow review --wait` 下为 true。普通工作台
始终为 false，页面不显示提交入口。

`Capabilities` 含 `shutdown`、`watch` 与 `build`。`shutdown` 表示页面可调用
`POST /api/shutdown`；`watch` 表示页面可连 `GET /api/events` 收本地改动；
`build` 是运行中可执行文件的构建 ID，页面在 SSE 重连后用它判断服务是否
换了二进制。三者都由启动方式决定，不由 URL 猜测。

`Review` 仍保留早期语义分析的占位字段（`scan`、`findings`、`ai` 等）。当前版本固定为
`scan.status = skipped`，`findings = []`，前端不读取。

基线状态四个字段只用于提示，不阻断启动：

- `baseLabel`：自动模式为 `merge-base(<ref>@<short sha>)`，显式 `--base` 时为该 ref。
- `baseUpstream`：计算落后量所用的主分支 ref，例如 `origin/main`；未知时为空。
- `baseBehind`：`base..baseUpstream` 的提交数，即基线落后多少提交。
- `needsRebase`：HEAD 是否尚未包含 `baseUpstream` 的最新提交。

目录比较没有 Git 基线，四个字段分别为空、0、空、false。

### CodeFile

```text
path / old_path? / status / language / before / after
```

`status` 为 `added | removed | modified | unchanged | renamed`。`renamed` 时
`old_path` 是改名前路径，`before` 与 `after` 分别是旧、新内容。
重命名优先取 `git diff -M`；目录比较与未跟踪文件按内容完全一致配对。
文本文件上限 2MB，
整次 payload 正文上限 24MB；预算按文件体积从小到大分配，避免大文件挤掉小文件。
超限文件保留路径和状态，正文为空，`code.truncated` 为 true。

### Comparison

```text
mode : folder | git | patch
beforeLabel / afterLabel
repo? / subdir? / baseRef? / headRef?
commits : Commit[]
selected : string[]
note
```

目录比较只有 folder；Git 比较带仓库、子目录和 ref；`patch` 来自
`--diff` / `--pr`，没有仓库和 ref，文件来自补丁本身。

## 3. Revision

`GET /api/revisions` 返回顶部下拉框的选项。

```text
RevisionList
├── base / head / current
├── dirty : bool
└── revisions : Revision[]
    ├── id          # range | worktree | commit:<sha>
    ├── kind
    ├── label / sha / short / subject / author / date
    └── files : int
```

`GET /api/payload?revision=<id>` 切换范围。切换前若当前评审有未保存修改，前端先保存。

## 4. ReviewSession

一个“仓库 + 分支 + 子目录”对应一个 session。`session_id` 是该组合的稳定摘要；
`comparison_id` 额外包含 base/head/revision 和 diff 内容摘要。

```text
ReviewSession
├── version : 1
├── context : ReviewContext
│   ├── session_id / comparison_id
│   ├── repository / branch / subdir
│   ├── base / head / revision
│   └── diff_digest
├── comments : Comment[]
├── viewed : string[]             # <file>#<file digest>
├── reviewed_hunks : string[]     # <file>@<row>#<hunk digest>
└── updated_at : string
```

`Comment` 包含 `id/text/title/source/signalId/createdAt/quote/resolved`。
`quote` 是 `file/side/start/end/snippet`，可以省略：没有 `quote` 的条目是不绑定行号的意见。
图片以 Markdown 图片写进 `text`，内容内联为 data URL。

## 5. 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/payload` | 当前比较快照；`?revision=` 切换 |
| GET | `/api/revisions` | 比较范围列表 |
| GET | `/api/events` | SSE：`build`、`repo-changed`、`server-updated`、ping；`review --wait` 下跟踪在线页面 |
| POST | `/api/submission` | `review --wait` 下提交一次评审或取消 |
| POST | `/api/shutdown` | 写 200 后优雅关闭；只接受同源或本机请求 |

普通工作台的评审状态仍只存在浏览器，服务端不落盘。`review --wait` 的
`POST /api/submission` 只在进程内唤醒一次等待，写一次结果后进程退出。
完整协议见 [docs/11-agent-review.md](11-agent-review.md)。

服务端只读仓库。关闭接口不写磁盘，幂等，重复调用仍返回 200。

`/api/events` 轮询工作区指纹（HEAD + `git status --porcelain` + 改动文件
的 stat），两次轮询一致后才推一次 `repo-changed`，避免编辑器保存中途
触发多次刷新。没有页面订阅时不运行 git。

连接建立时先推一次 `build`，内容是进程启动时读到的构建（`id`、`built_at`、
`size`）。磁盘上的可执行文件被重新构建后推 `server-updated`，内容是新文件
的信息；正在运行的进程仍是旧版本，页面据此提示或等待重启。页面重连后
比较 `build.id` 与加载时的 `capabilities.build`，不同才整页重载。

## 6. 必填策略

`ReviewSession` 和 `ReviewContext` 的字段均为必填，空数组表示“没有”。
`Comment.quote` 可选，因为评论可以不绑定行号；`resolved` 缺省为 false。

`Payload.submission` 必填：普通工作台 `enabled=false`，`review --wait` 为
`true`。`ReviewSubmission.action` 与 `comparison_id` 必填；`verdict` 在
`action=submit` 时由服务端校验，`comments` 可为空数组。

## 7. 兼容

已删除的 `/api/scan`、`/api/commits` 不再注册，返回 404。旧 `--mode scan|review`
明确报错。当前阶段没有扫描、SSA、AI 或数据库依赖。

`Review` 里的 `scan/findings/ai/symbols/behavior` 字段保留，供第二阶段接回事实层。
现在固定为 `skipped` 和空数组，前端不读取。

## 8. 导出文件

- `--out/review.json`：`intentflow diff` 写出的评审 JSON，字段与浏览器里的文档一致。
- 手动导出的 Markdown 把图片内联为 data URL，单个文件即可分享。
