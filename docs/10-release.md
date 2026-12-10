# 发布

项目有两条独立发布链路：CLI 与油猴脚本。两者不共享 release，也不互相上传资产。

| 链路 | 工作流 | 触发 | 产物 |
| --- | --- | --- | --- |
| CLI | `.github/workflows/release.yml` | tag `v*` | 6 个平台压缩包 + `checksums.txt` + `intentflow.user.js` |
| 油猴脚本 | `.github/workflows/userscript.yml` | master 上 `chrome/**`、`frontend/**`、`packages/**` 变更 | `intentflow.user.js` |

## CLI

### 版本号

语义化版本，tag 形如 `v0.1.0`。

版本号、提交、构建时间在链接期注入 `internal/version`：

```bash
go build -ldflags "-X github.com/wlingze/intentflow/internal/version.Version=0.1.0 ..."
```

`intentflow version` 打印三者加运行平台。开发构建显示 `git describe` 结果，
带未提交改动时后缀 `-dirty`。

## 产物

每个 CLI tag 产出 6 个压缩包、一份 `checksums.txt` 与一份油猴脚本：

| 目标 | 文件 |
| --- | --- |
| `linux/amd64` | `intentflow_<版本>_linux_amd64.tar.gz` |
| `linux/arm64` | `intentflow_<版本>_linux_arm64.tar.gz` |
| `darwin/amd64` | `intentflow_<版本>_darwin_amd64.tar.gz` |
| `darwin/arm64` | `intentflow_<版本>_darwin_arm64.tar.gz` |
| `windows/amd64` | `intentflow_<版本>_windows_amd64.zip` |
| `windows/arm64` | `intentflow_<版本>_windows_arm64.zip` |

每个包只有一个可执行文件；Linux 与 macOS 包另附 `LICENSE` 与 `README.md`。
`intentflow.user.js` 与滚动发布是同一份源码构建，`@version` 取
`chrome/package.json` 的版本，因此 tag 构建可复现；`checksums.txt` 也覆盖它。

前端在 CI 里只构建一次，六个平台共用同一份 embed 产物。二进制是纯 Go 静态
链接，`CGO_ENABLED=0`。

## 流程

1. 本地跑 `make check` 与 `make release-check`。
2. 打 tag 并推送：`git tag v0.1.0 && git push origin v0.1.0`。
3. `.github/workflows/release.yml` 依次构建前端、构建油猴脚本、交叉编译、打包、
   计算 SHA-256。
4. 用 `gh release create` 发布；同名 release 已存在时改为覆盖上传。
5. 发布后重新下载 `intentflow.user.js` 与 `checksums.txt`，校验资产存在、
   `@version` 正确、清单覆盖脚本。任一不符则 workflow 失败。

`workflow_dispatch` 指定 `tag` 时按该 tag 检出，产物与 tag 内容一致；
`dry_run=true` 只构建并上传 workflow artifact，不碰 release。

日期后缀的 tag（`v0.4.1.20261203`、`v0.4.1-nightly.20261203`）是 nightly，
发布为 prerelease 且 `--latest=false`，不会顶掉正式版的 Latest。

官网的 `install.sh` 和 `install.ps1` 由 Pages 随 `website/` 部署，不依赖某个 tag。
它们读取 `releases/latest/download/checksums.txt`，从目标平台的唯一一行取得版本、文件名和 SHA-256，再从对应 tag 下载该文件。发新版无需修改 README 或官网。请保留上述包名、包内可执行文件路径和清单格式。

需要重跑：

```bash
echo "latest formal tag: $(git describe --tags --abbrev=0 --match 'v[0-9]*')"
gh workflow run release.yml -f tag=v0.1.0
```

`scripts/release-version.sh` 把 tag 解析成二进制里的版本：`v0.1.0` → `0.1.0`，
nightly 形式 → `0.1.0.20261203`。

### 更新渠道

`intentflow update` 按当前版本判断渠道：4 段版本（`0.1.0.20261203`）是
nightly，其余是 stable。`--channel auto|stable|nightly` 可覆盖。

- stable 读 `releases/latest`，只拿正式版。
- nightly 读 `repos/<owner>/<repo>/releases?per_page=100`，只留
  `prerelease` 且 tag 形如 `v<版本>-nightly.<日期>` 的项，按版本取最新；
  限流（403/429）时退回公开的 `/releases` 页面。
- 比较前先用 `ReleaseVersion` 把 tag 规范成二进制版本：
  `v0.4.0-nightly.20261203` → `0.4.0.20261203`。不规范的比较会把
  nightly 当成比 `0.4.0` 旧，从而降级。
- 版本缓存按渠道分目录（`intentflow/nightly/update-check.json`），两个渠道
  不会互相覆盖「最新版本」。

nightly 用户永远看不到稳定版，因此不会被降级；想看正式版要显式加
`--channel stable`。

## 油猴脚本

脚本走 `.github/workflows/userscript.yml`，与 CLI 的 tag 无关。

### 触发

- master 上 `chrome/**`、`frontend/**`、`packages/**`、`scripts/assert-userscript.sh`
  或该 workflow 自身变化；
- 手动 `gh workflow run userscript.yml`。

### 构建与版本

1. `cd chrome && pnpm install --frozen-lockfile && pnpm test && pnpm build`。
2. `INTENTFLOW_VERSION` 注入 `chrome/package.json` 的主干版本加 CI run number，
   例如 `0.4.41.123`。构建号只增不减，脚本按数字段比较版本。线上 release 可能
   已由本地构建用更大的 patch 发布；此时 `scripts/userscript-version.sh` 取
   「构建号」与「线上 patch + 1」中较大者，避免版本回退。主干版本落后于线上
   版本时直接失败，需要先升 `chrome/package.json`。
3. `scripts/assert-userscript.sh` 检查 `@version`、`@author wlingze`，以及
   `@updateURL` / `@downloadURL` 是否指向固定地址。任一不符则失败。
4. 发布前再和线上资产比较一次：新版本不能低于线上版本；版本相同则字节必须
   完全一致。版本回退会让已安装的副本永远收不到更新，静默替换则会绕过版本
   比较。两者都直接失败。

### 滚动 release

- tag 固定为 `userscript`，release 标为 prerelease、`--latest=false`，
  不占用 CLI 的 Latest，也不会被 CLI nightly 覆盖。
- 每次先删同名 release 与 tag，再以当前 master 提交重建，因此下载地址恒定：

  ```text
  https://github.com/wlingze/intentflow/releases/download/userscript/intentflow.user.js
  ```

- 发布后把同一份文件复制到 `website/intentflow.user.js`，提交到 master，
  再显式触发 `pages.yml`。GITHUB_TOKEN 的 push 不会自动触发其他 workflow，
  所以必须显式 dispatch。官网复制件与 release 资产字节相同。
  只在 master 上提交：手动在分支上 dispatch 时跳过这一步，避免把分支推到 master。

### 更新检查

Tampermonkey 只读 `@updateURL` 返回的字节，比较 `@version` 的数字段，不读
GitHub 的 release 元数据。因此 `--prerelease` 与 `--latest=false` 本身不影响
更新检查，它们只决定 `releases/latest` 指向谁。

`releases/latest/download/intentflow.user.js` 解析到最近一个非 prerelease 的
release。`release.yml` 给每个 tag 都上传油猴脚本，所以这个地址也有内容；
0.4.37 之前安装的副本读的是这个地址，升级一次后脚本头会改写为固定 tag 的
稳定地址。

TM 默认每 24 小时检查一次（`scriptUpdateCheckPeriod: 86400000`），手动检查在
脚本面板里。检查失败保持静默，不弹错误。

### 手动验证

```bash
gh workflow run userscript.yml
curl -sI https://github.com/wlingze/intentflow/releases/download/userscript/intentflow.user.js
curl -fsSL https://github.com/wlingze/intentflow/releases/download/userscript/intentflow.user.js | head -14
```

## 校验

```bash
sha256sum -c checksums.txt --ignore-missing
```

## macOS 签名

产物未做 Developer ID 签名与公证：`codesign -dvv` 显示 `Signature=adhoc`，
`spctl --assess --type execute` 返回 `rejected`。因此用浏览器下载并解压的运行会
被 Gatekeeper 拦截，提示无法验证开发者。

`curl` 下载不带 `com.apple.quarantine` 属性，`install.sh` 装出的文件可直接运行
（已在 macOS 15.7.3 arm64 实测）。文档不要引导用户关闭 Gatekeeper 或整体取消
隔离属性；需要支持浏览器下载时，再补 Developer ID 签名与公证。

## 兼容性

- Go 1.24 以上构建。产物不依赖 libc，可在 Alpine 等最小镜像运行。
- 运行只依赖系统 `git`。
- 前端已 embed，不需要 `frontend/dist`、Node.js 或 pnpm。
