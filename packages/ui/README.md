# @intentflow/ui

intentflow 的界面库：设计令牌、视觉原语、通用组件、hooks、diff / tree / virtual / highlight / markdown 渲染工具。它不依赖 GitHub、不依赖后端 API、不依赖任何 intentflow 服务，别的项目通过 npm 依赖即可使用。

React 是 peer dependency。包内不打包 React，`highlight.js` 与 `material-file-icons` 是运行时依赖。

```sh
pnpm add @intentflow/ui react react-dom
```

```tsx
import { NoteList, Pager, Tag, Toolbar } from '@intentflow/ui';
import '@intentflow/ui/styles.css';
```

`styles.css` 必须引入一次；它包含 tokens、基础排版和原语样式。主题是 `data-theme="light" | "dark"`，默认深色。

## 入口

| 入口 | 内容 | 体积 |
| --- | --- | --- |
| `@intentflow/ui` | 原语、组件、hooks、主题、format、结构类型 | ~24 KB ESM |
| `@intentflow/ui/diff` | 行 diff、hunk、split/unified 分段、行内高亮、搜索、文件窗口 | ~27 KB |
| `@intentflow/ui/tree` | 文件树构建、折叠状态、文件行色调 | ~5 KB |
| `@intentflow/ui/virtual` | 行虚拟化、可见文件集合、滚动锚点 | ~4 KB |
| `@intentflow/ui/highlight` | highlight.js 封装与逐行 painter | ~10 KB（依赖外部） |
| `@intentflow/ui/markdown` | Review Markdown 导出 | ~2 KB |
| `@intentflow/ui/file-icon` | material-file-icons 包装 | <1 KB（依赖外部） |
| `@intentflow/ui/styles.css` | 全部 CSS | ~17 KB |

所有入口都是 ESM，带 `.d.ts` 与 sourcemap。构建脚本：`pnpm --filter @intentflow/ui build`。

## 主入口 API

### 原语

| 导出 | 说明 |
| --- | --- |
| `Button` | `variant: default/primary/ghost/danger`，`size: default/small`；默认 `type="button"` |
| `IconButton` | 必填 `label`，渲染 `aria-label` 与 `title` |
| `Toolbar` | 横向工具条容器 |
| `Panel` | 带边框与底色面板 |
| `Card` | 卡片，可选 `heading` |
| `ListRow` | 列表行，`selected` |
| `Tag` / `Badge` | `tone: default/green/red/amber/blue/accent/muted` |
| `EmptyState` | 标题、说明、操作 |
| `Tooltip` | 悬停说明 |
| `Input` / `Textarea` / `Select` | 表单控件 |
| `Modal` | 受控弹层；`Escape` 关闭；点遮罩关闭 |
| `Toast` | `kind: info/success/error`，`role="status"` |
| `Tabs<T>` | `items`、`value`、`onChange`、`ariaLabel` |
| `Splitter` | 指针拖拽，`direction: vertical/horizontal`，`onDelta` |
| `VirtualList<T>` | 固定行高窗口；`items`、`height`、`rowHeight`、`renderItem` |
| `CommentBody` | 纯文本 + 图片 Markdown 渲染；保留换行 |
| `NoteList` | 评论列表：`notes: NoteItem[]`，空态 `empty` |
| `NoteComposer` | 备注输入：`author`、`onAuthorChange`、`onSubmit`、`pending`；`Ctrl/⌘+Enter` |
| `Pager` | 分页：`page`、`pageCount`、`onChange`；越界自动夹紧 |

### Hooks

| 导出 | 说明 |
| --- | --- |
| `useResize<T>()` | `ResizeObserver` 尺寸 |
| `useHotkeys(map, enabled)` | 全局快捷键；输入控件内不触发 |
| `useDiffWindow(count, identity, active, height?, estimateAt?)` | diff 行虚拟窗口 |
| `useImagePaste(value, onChange)` | 粘贴图片转 data URL |

### 主题

`ThemeMode`、`ResolvedTheme`、`loadThemeMode`、`saveThemeMode`、`resolveTheme`、`nextThemeMode`、`themeLabel`、`themeTarget`、`applyTheme`、`watchSystemTheme`。

主题存储在 `localStorage` 的 `intentflow.theme`；`applyTheme(target?, mode?)` 可指定宿主元素。

### Format 与类型

`cx`、`baseName`、`dirName`、`shortPath`、`timeLabel`、`relativeTime`、`escapeHtml`、`formatDuration`、`formatBytes`。

结构类型：`CodeFile`（`path/old_path/status/language/before/after`）、`CodeStatus`、`Side`。

`CodeFile` 只声明渲染需要的字段，intentflow 自己的 OpenAPI 生成类型可以直接传入，不需要转换。

## `@intentflow/ui/diff`

| 分类 | 导出 |
| --- | --- |
| 行 diff | `diffLines(before, after)`、`diffStats(rows)`、`DiffRow`、`DiffStats` |
| Hunk | `buildHunks(rows, options)`、`hunkStats`、`Hunk`、`HunkOptions` |
| 分段 | `diffSections`、`splitPairs`、`growExpansion`、`DiffSection`、`SplitPair`、`DiffLine`、`Expansion` |
| 配对 | `pairBlock`、`pairChangedBlock`、`BlockPairing` |
| 行内 | `inlineDiff`、`inlineMarks`、`sideKey`、`InlineMarks`、`InlineRange` |
| 文件 | `fileDiff(file)`（WeakMap 缓存） |
| 导航 | `navModel`、`targetBefore/After/Index/InRange`、`viewportTarget`、`targetLabel`、`EMPTY_NAV`、`NavModel/NavTarget/NavAnchor` |
| 搜索 | `searchDiff`、`SearchHit`、`SearchOptions` |
| 全文 | `fillFullRows` |
| 窗口 | `fileWindow`、`fileOffsets`、`revealWindow`、`lowerBound`、`estimateFileHeight`、`estimateBodyHeight`、`FILE_GAP`、`FILE_CHROME`、`LIST_PAD_TOP`、`LIST_PAD_BOTTOM`、`RAIL_HEIGHT`、`EMPTY_BODY`、`HeightOptions`、`FileWindow` |
| 行高 | `LINE_HEIGHT`、`HUNK_HEIGHT`、`GAP_HEIGHT`、`estimateItem` |
| 代码列/选择 | `codeColumns`、`setCodeSelection`、`codeSelection`、`clearCodeSelection` |

## 其他入口

- `@intentflow/ui/tree`：`buildTree`、`compactTree`、`flattenTree`、`dirAncestors`、`autoExpanded`、`allDirs`、`countFiles`、`countViewed`、`countChanged`、`fileRowTone`、`initialExpanded`、`loadTreeOpen`、`saveTreeOpen`、`toggleDir` 与 `TreeNode` 等类型。
- `@intentflow/ui/virtual`：`RowVirtualizer`、`computeWindow`、`findRowAtOffset`、`DEFAULT_ROW_HEIGHT`、`sortedPaths`、`sameList`、`collapseAnchor`、`anchorScrollTop`、`onUserScroll`。
- `@intentflow/ui/highlight`：`highlight(code, language?, word?, emphasis?)`、`linePainter(code, language?)`。
- `@intentflow/ui/markdown`：`buildReviewMarkdown(review, session, findings?)`、`commentScope`。
- `@intentflow/ui/file-icon`：`FileIcon`（`name`、`size`）。

## 真实引用

项目监控主页 `frontend/src/dirindex/DirIndex.tsx` 直接消费主入口：

```tsx
import {
  Button, EmptyState, IconButton, Input, NoteComposer, NoteList,
  Pager, Select, Tabs, Tag, Toast, Toolbar, cx, type NoteItem,
} from '@intentflow/ui';

// 备注抽屉：列表与输入框都来自库，页面只负责请求与状态。
{notes === null
  ? <div className={styles.loading}>{/* skeleton */}</div>
  : <NoteList notes={notes} empty="还没有备注。第一条备注会同时出现在日报里。" />}
<NoteComposer author={author} onAuthorChange={updateAuthor} onSubmit={submitNote} pending={notePending} />

// 服务端分页：一次只渲染 40 行。
<Pager page={data.page} pageCount={data.total_pages} pageSize={data.page_size} onChange={setPage} busy={loading} />
```

本地工作台的 diff 渲染消费子入口 `frontend/src/components/FileDiffCard.tsx`：

```tsx
import { fileDiff, diffSections, splitPairs, inlineMarks } from '@intentflow/ui/diff';
import { highlight, linePainter } from '@intentflow/ui/highlight';
import { useDiffWindow } from '@intentflow/ui';
```

油猴注入页通过 `intentflow-frontend/workbench` 渲染同一个工作台；工作台的全部视觉原语和 diff 工具都来自本包，注入脚本只保留 GitHub DOM 适配。
