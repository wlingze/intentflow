# Headless JSON API

`intentflow serve --api` 启动纯 JSON 服务，不加载前端、不打开浏览器、不写评审状态。
devplatform 的「工具」页用它做后端数据源。

## 启动

```sh
intentflow serve --api -t /path/to/repo --host 127.0.0.1 --port 8801 --no-open
```

- `-t/--target`：Git 仓库目录，必须至少有一个提交。
- `--host`：默认 `0.0.0.0`；只在本机使用时建议 `127.0.0.1`。
- `--port`：`0` 表示系统分配空闲端口，启动日志会打印实际端口。
- `--base` / `--head`：与工作台一致，默认自动取 merge-base。

健康检查：

```sh
curl -s http://127.0.0.1:8801/api/v1/health
```

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/health` | `{ok, kind, version, time}` |
| GET | `/api/v1/diff` | 完整 diff payload（等价于原 `/api/payload`），支持 `?revision=` |
| GET | `/api/v1/files` | 变更文件列表：路径、旧路径、状态、语言、前后行数 |
| GET | `/api/v1/file?path=&side=` | 单文件内容；`side=before\|after`，默认 `after` |
| GET | `/api/v1/revisions` | 可切换 revision 列表 |

示例：

```sh
curl -s 'http://127.0.0.1:8801/api/v1/files'
curl -s 'http://127.0.0.1:8801/api/v1/file?path=main.go&side=before'
```

`/api/v1/diff`、`/files`、`/file` 接受 `?revision=worktree|range|<sha>`；
切换失败返回 400。

## 约束

- 只读：不提供评审状态写入接口。
- 不执行被评审的代码。
- payload 可能很大，建议客户端按 `files` 列表逐文件取内容。
- 与前端工作台共用同一份 payload 缓存，两者不会互相修改。