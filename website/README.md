# intentflow 官网

纯静态站点，无构建步骤、无包管理器、无第三方运行时请求。设计 token 直接对齐
`frontend/src/styles/tokens.css`：同一套颜色、11px 圆角、64px 顶栏、同一组
系统字体与绿色主按钮。

部署地址：<https://wlingze.github.io/intentflow/>，由 `.github/workflows/pages.yml`
在 `master` 上 `website/**` 变更时发布。仓库是项目页，所以站点挂在
`/intentflow/` 子路径下。

## 本地预览

```bash
make site          # http://0.0.0.0:8131/
make site-check    # node scripts/check-site.mjs
```

`make site` 只调用 `python3 -m http.server`。不要用 `file://` 打开：
`localStorage` 与语言/主题切换在 `file://` 下行为不一致。

## 文件

```
index.html            首页：hero → 六个功能 → 试试 → 安装 → 页脚
docs.html             用法文档，左侧常驻目录，窄屏收成覆盖层
404.html              未找到页。必须自包含：样式与文案都内联，链接写绝对地址
.nojekyll             关闭 Jekyll，保留 `_` 前缀文件名
assets/tokens.css     颜色、圆角、字体变量；深浅两套，值来自工作台
assets/base.css       重置与元素默认样式
assets/style.css      页面布局、截图框、lightbox、文档页
assets/app.js         中英字典、语言/主题切换、复制按钮、lightbox、文档侧边栏
assets/theme-init.js  首屏前应用主题，避免闪烁
assets/shots/         真机截图，7 张，全部 1440x900
```

## 编辑规则

1. **所有站内链接与资源用相对路径**（`./assets/...`）。绝对路径在子路径部署下会 404。
   唯一例外是 `404.html`：GitHub Pages 把它返回给任意深度的缺失路径，地址栏保留原
   URL，所以那里不能用相对路径，也不能引用共享样式或脚本。
2. **文案只写一份**。HTML 里写英文（无脚本时的兜底），中文进 `app.js` 的 `zh` 字典。
   每个可见文案都带 `data-i18n`；图片 `alt` 用 `data-i18n-alt`，`aria-label` 用
   `data-i18n-label`，`meta` 用 `data-i18n-content`。
3. **两种语言 key 集合必须一致**，HTML 里的英文必须与 `en` 字典一致。
   `node scripts/check-site.mjs` 会逐条比对。
4. **不引入外部资源**。字体用系统栈，图片放本地，只有 GitHub 与两个油猴管理器
   （Tampermonkey、Violentmonkey）可以外链。
5. **截图全部 1440x900、单张不超过 600KB**。新增截图先压到这个规格，再放进
   `assets/shots/`。`check-site.mjs` 会读 PNG 头校验尺寸。
6. 主题默认跟随 `prefers-color-scheme`，选择存 `intentflow.theme`；语言存
   `intentflow.lang`。两者都只在浏览器里，不上报任何数据。
7. **字典里需要等宽样式的词用反引号**，例如 `` `--base main` ``、`` `Ctrl`+`F` ``。
   切换语言时 `app.js` 会把反引号渲染成 `<code>` / `<kbd>`，所以命令与快捷键在
   两种语言下都保留字形区别。反引号里的文字会被转义，不允许写 HTML。
8. **首页六个功能块固定为** `#feature-comments`、`#feature-tree`、
   `#feature-navigate`、`#feature-full-file`、`#feature-standalone`、
   `#feature-update`，每块一个 `data-i18n` 标题、一张对应截图、一个
   `data-lightbox`。`check-site.mjs` 会校验这六项与截图分配。
9. **每张截图必须带 `data-lightbox`、`data-full`、`data-i18n-alt` 和
   `width="1440" height="900"`**。lightbox 的说明文字取自该 `figure` 的
   `figcaption > span`，所以标题行要写在第一个 `span` 里，语言切换才能同步。
10. **`docs.html` 的侧边栏与正文 `id` 必须双向一致**：侧边栏每个 `#锚点` 都要有
   对应元素，正文每个 `<section>` / `<h2>` / `<h3>` 的 `id` 都要在侧边栏出现。
   不要重新引入顶部横向 TOC。
11. **不写「全仓」「整个仓库」**。符号面板只覆盖当前比较内的改动文件，
   `check-site.mjs` 会直接拒绝这些说法。
12. **不要恢复「当前发布范围」阶段表**。它已经删除，`check-site.mjs` 会拒绝
   `id="status"` 与 `status.*` 键。

## 截图

截图来自真实 PR，由自动化浏览器（独立 profile）注入 `website/intentflow.user.js`
后抓取，全部 1440x900：

| 文件 | 页面 |
| --- | --- |
| `workbench-hero.png` | `wlingze/intentflow-review-e2e` PR #10，64 文件 |
| `feature-comments.png` | PR #6，已有 thread + 两条草稿 |
| `feature-tree.png` | PR #10，4/64 已读 |
| `feature-navigate.png` | PR #8，第 2/4 处改动 |
| `feature-full-file.png` | `wlingze/intentflow` PR #30，展开 package.json |
| `feature-standalone.png` | PR #10，浅色主题全屏 |
| `feature-update.png` | 0.4.40 → 0.4.40.5 的真实更新面板（2x 局部） |

`feature-update.png` 用 0.4.40 版脚本对当前的滚动 release（0.4.40.5）抓取，
所以徽标与面板是真实的更新状态；其余截图用仓库里的当前脚本。

## 内容边界

站点只描述仓库里已有的事实：README、`docs/05-frontend.md`、`docs/10-release.md`
与真实 PR 截图。不写 benchmark、用户数、Star 数、性能数字或路线图承诺。
