# 渲染压测脚本

两个夹具 + 一个 Playwright 压测器。产物只写到 `--out` 指定的目录，脚本不写仓库。

## 1. 生成夹具

```sh
# 200 个独立 Git 仓库（约 3 秒）
node scripts/perf/fixtures.mjs dirindex /mnt/data/scan-outputs/render-perf/fixtures/dirindex

# 4284 行的大文件 + 14 个小文件；大文件 3680 行有增删。
# 仓库只提交 before，after 留在工作区，模拟 --head WORKTREE 的本地审阅。
node scripts/perf/fixtures.mjs workbench /mnt/data/scan-outputs/render-perf/fixtures/workbench
```

夹具生成后复用，不会重复 init。

## 2. 构建二进制

```sh
export GOCACHE=/mnt/data/cache/go-build GOMODCACHE=/mnt/data/cache/go-mod GOTMPDIR=/mnt/data/cache/go-tmp
(cd frontend && pnpm build)
go build -trimpath -o /mnt/data/scan-outputs/render-perf/bin/intentflow ./cmd/intentflow
```

## 3. 跑压测

```sh
export NODE_PATH=/home/wlz/.local/lib/node_modules/@playwright/cli/node_modules

# 目录主页：首行、长任务、堆、滚动帧率、翻页/筛选时延
node scripts/perf/bench.mjs --target dirindex \
  --fixture /mnt/data/scan-outputs/render-perf/fixtures/dirindex \
  --bin /mnt/data/scan-outputs/render-perf/bin/intentflow \
  --runs 5 --cpu 4 --label final \
  --out /mnt/data/scan-outputs/render-perf/final/dirindex-4x.json

# 工作台：首屏、长任务、滚动帧率、自动刷新（200/304）
node scripts/perf/bench.mjs --target workbench \
  --fixture /mnt/data/scan-outputs/render-perf/fixtures/workbench \
  --bin /mnt/data/scan-outputs/render-perf/bin/intentflow \
  --runs 7 --cpu 4 --label final \
  --out /mnt/data/scan-outputs/render-perf/final/workbench-4x.json
```

`--cpu 4` 用 CDP 把渲染进程降速 4 倍，放大大文件上的主线程差异；`--cpu 1` 是真实速度。
每轮启动新浏览器、关闭 HTTP 缓存、固定 1600×1000 视口。

## 指标含义

- `firstRowMs`：行元素第一次出现在 DOM 的时刻（MutationObserver；比应用自己的 mark 略晚）。
- `marks`：应用内 `performance.mark`，`if:file-list` / `if:diff-done` 是首屏的关键点。
- `longTasks`：≥50ms 的主线程任务，首屏期间的个数、总时长、最大值。
- `heapMB`：GC 后的 JS 堆（`HeapProfiler.collectGarbage` + `Performance.getMetrics`）。
- `scroll.*`：每帧滚动 160px（工作台）/ 220px（主页），120 帧的帧间隔。
  `scriptMsDuringScroll` / `taskMsDuringScroll` 是 CDP 计数器差，反映滚动期间的真实主线程工作。
- `refresh.changed`：改写夹具文件触发一次自动刷新（200，内容变化）。
- `refresh.same`：再写一次相同内容，只有 mtime 变化；用于验证 ETag/304 不重拉全量。

## 单次分析

`profile.mjs` 生成 CPU 采样的热点表；`profile-callers.mjs` 打印热点函数的调用栈。
两者都只用于排查，不参与验收。
