GO ?= go
PNPM ?= pnpm
OAPI ?= $(shell $(GO) env GOPATH)/bin/oapi-codegen
OAPI_VERSION ?= v2.4.1
DEMO_BEFORE ?= examples/demo-go/before
DEMO_AFTER ?= examples/demo-go/after
DEMO_OUT ?= examples/demo-go/out
ADDR ?= 127.0.0.1:8123
E2E_URL ?= http://127.0.0.1:8123
TREE_BIN ?= bin/intentflow
# e2e 需要 Playwright。NODE_PATH 指向全局安装的包，没有就退回本地解析。
PLAYWRIGHT_PATH ?= $(HOME)/.local/lib/node_modules/@playwright/cli/node_modules

.PHONY: tools schema frontend build check e2e e2e-tree e2e-ui e2e-update e2e-review e2e-copy e2e-refresh demo serve release-check site site-check clean

# 一次性安装生成器。oapi-codegen 固定在 v2.4.1，避免生成物漂移。
tools:
	$(GO) install github.com/oapi-codegen/oapi-codegen/v2/cmd/oapi-codegen@$(OAPI_VERSION)
	cd frontend && $(PNPM) install

# 唯一事实来源：schema/openapi.yaml。生成 Go 与 TS 两侧类型。
schema:
	$(OAPI) -config oapi-codegen.yaml schema/openapi.yaml
	cd frontend && $(PNPM) exec openapi-typescript ../schema/openapi.yaml -o src/api/schema.gen.ts

frontend:
	cd frontend && $(PNPM) build

build:
	./scripts/build.sh

check:
	$(GO) vet ./...
	$(GO) test ./cmd/... ./internal/...
	cd frontend && $(PNPM) typecheck
	cd frontend && $(PNPM) test

# 渲染层检查：真实布局下的滚动、行内标记、文件树色调与跳转。
# 需要已启动的服务，以及 Playwright（全局或本地安装均可，用 PLAYWRIGHT_PATH 覆盖）。
e2e:
	INTENTFLOW_NO_UPDATE_CHECK=1 NODE_PATH=$(PLAYWRIGHT_PATH) node scripts/e2e/render.mjs $(E2E_URL)

# 文件树默认展开：脚本自己用固定夹具起一个工作台，不需要预先启动服务。
e2e-tree:
	INTENTFLOW_NO_UPDATE_CHECK=1 NODE_PATH=$(PLAYWRIGHT_PATH) node scripts/e2e/tree.mjs $(TREE_BIN)

# 文件树跳转与跨行着色：脚本自己用固定夹具起一个工作台，不需要预先启动服务。
# 设置 SCREENSHOT_DIR 可同时保存整页截图。
e2e-ui:
	INTENTFLOW_NO_UPDATE_CHECK=1 NODE_PATH=$(PLAYWRIGHT_PATH) node scripts/e2e/ui.mjs $(TREE_BIN)

# 更新提示：预置缓存，验证提示条、关闭与「没有新版本」场景。
e2e-update:
	NODE_PATH=$(PLAYWRIGHT_PATH) node scripts/e2e/update.mjs $(TREE_BIN)

# agent 审阅链路：真实浏览器点「提交并关闭」，校验 CLI 的 JSON 与退出码。
e2e-review:
	INTENTFLOW_NO_UPDATE_CHECK=1 NODE_PATH=$(PLAYWRIGHT_PATH) node scripts/e2e/review.mjs $(TREE_BIN)

# 关闭服务后 CLI 必须返回 0；脚本自己起工作台并保持一条 SSE 连接。
e2e-shutdown:
	INTENTFLOW_NO_UPDATE_CHECK=1 node scripts/e2e/shutdown.mjs $(TREE_BIN)

# 本地工作台：底部为复制 / 复制并关闭，剪贴板内容与 Markdown 导出一致。
e2e-copy:
	INTENTFLOW_NO_UPDATE_CHECK=1 NODE_PATH=$(PLAYWRIGHT_PATH) node scripts/e2e/local-copy.mjs $(TREE_BIN)

# 实时刷新：worktree 改动自动出现；覆盖二进制后服务重启、页面重载。
e2e-refresh:
	INTENTFLOW_NO_UPDATE_CHECK=1 NODE_PATH=$(PLAYWRIGHT_PATH) node scripts/e2e/live-refresh.mjs $(TREE_BIN)

# 生成 demo 的 review.json。
demo:
	$(GO) build -o bin/intentflow ./cmd/intentflow
	./bin/intentflow diff --before $(DEMO_BEFORE) --after $(DEMO_AFTER) --out $(DEMO_OUT)

# 分析后直接启动工作台。前端已嵌进二进制，不需要 dist 目录。
serve: build
	./bin/intentflow --before $(DEMO_BEFORE) --after $(DEMO_AFTER) --host 127.0.0.1 --port 8123

# 本地验证发布：六个平台都能交叉编译，且版本号注入生效。
release-check:
	@for target in linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64 windows/arm64; do \
	  os=$${target%/*}; arch=$${target#*/}; \
	  CGO_ENABLED=0 GOOS=$$os GOARCH=$$arch $(GO) build -trimpath \
	    -ldflags "-s -w -X github.com/wlingze/intentflow/internal/version.Version=0.1.0-check" \
	    -o /tmp/intentflow-$$os-$$arch ./cmd/intentflow || exit 1; \
	  echo "ok $$os/$$arch"; \
	done

# 官网本地预览。纯静态文件，不需要构建。
site:
	python3 -m http.server --directory website --bind 0.0.0.0 8131

# 官网校验：文件齐全、双语文案 key 对齐、相对路径、无第三方资源。
site-check:
	node scripts/check-site.mjs

# 不提供 rm -rf：需要清理时请手动确认路径后删除。
clean:
	$(GO) clean
	@echo "bin/ 与 frontend/dist/ 保留，避免误删"
