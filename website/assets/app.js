/* UI behaviour: language and theme switches, copy buttons, the screenshot
   lightbox, and the docs sidebar. The dictionary is plain data so
   scripts/check-site.mjs can read it: one 'key': 'value', per line. */

const messages = {
  en: {
    'page.title': 'intentflow — a PR workbench for GitHub',
    'page.description': 'Install the userscript, open a GitHub pull request, click intentflow. Read the diff full-screen, comment the exact line, and publish the review without leaving GitHub.',
    'nav.label': 'Site',
    'nav.skip': 'Skip to content',
    'nav.features': 'Features',
    'nav.try': 'Try it',
    'nav.install': 'Install',
    'nav.docs': 'Docs',
    'nav.installCta': 'Install',
    'nav.github': 'GitHub',
    'brand.tag': 'PR review',
    'tools.lang': 'Switch language',
    'tools.themeLight': 'Switch to the light theme',
    'tools.themeDark': 'Switch to the dark theme',
    'theme.toLight': 'light',
    'theme.toDark': 'dark',
    'btn.copy': 'Copy',
    'copy.done': 'Copied',
    'hero.kicker': 'GitHub PR',
    'hero.kicker2': 'userscript',
    'hero.title': 'Read the PR like a workbench, not a webpage.',
    'hero.lead': 'One userscript turns any GitHub pull request into a full-screen review desk: file tree, collapsed hunks, inline comments, whole-file view. Publish the review when you are done.',
    'hero.install': 'Install the userscript',
    'hero.server': 'Download the local server',
    'hero.try': 'Try a test PR',
    'hero.note': 'Tampermonkey and Violentmonkey both work. No token, no server, no repository changes.',
    'hero.factsLabel': 'Highlights',
    'hero.fact1': 'line comments',
    'hero.fact2': 'batch read',
    'hero.fact3': 'dark and light',
    'features.kicker': 'What it does',
    'features.title': 'Six moves, one page.',
    'features.lead': 'The workbench replaces GitHub\'s Files changed view for reading, not for merging. Everything below runs in the page you already have open.',
    'feature.comments.kicker': 'Comments',
    'feature.comments.title': 'Comment the line. Publish the review.',
    'feature.comments.body': 'Write on the exact line, reply to existing GitHub threads, and keep drafts in the browser until you submit. Publishing uses your GitHub session: no token, no second app.',
    'feature.comments.tagsLabel': 'Comment features',
    'feature.comments.tag1': 'line',
    'feature.comments.tag2': 'multi-line',
    'feature.comments.tag3': 'resolve',
    'feature.comments.tag4': 'approve / request changes',
    'feature.tree.kicker': 'File tree',
    'feature.tree.title': 'See the shape of the PR first.',
    'feature.tree.body': 'A directory tree with add and remove counts plus comment badges. Mark files read one by one, or mark the whole PR read; viewed files fade and collapse.',
    'feature.tree.tagsLabel': 'File tree features',
    'feature.tree.tag1': 'counts',
    'feature.tree.tag2': 'comment badges',
    'feature.tree.tag3': 'mark all read',
    'feature.nav.kicker': 'Collapse and jump',
    'feature.nav.title': 'Long diffs do not need a long scroll.',
    'feature.nav.body': 'Every file opens as collapsed hunks. Reveal five lines at a time, or jump between changes with previous and next; the current hunk gets an amber marker and a position count.',
    'feature.nav.tagsLabel': 'Navigation features',
    'feature.nav.tag1': 'collapsed hunks',
    'feature.nav.tag2': 'five lines',
    'feature.nav.tag3': 'previous / next',
    'feature.full.kicker': 'Whole file',
    'feature.full.title': 'Expand the diff back into the file.',
    'feature.full.body': 'Switch any card to the full file with the same syntax colors and line numbers. Copy the repository path in one click for a script, an issue, or an agent.',
    'feature.full.tagsLabel': 'Whole-file features',
    'feature.full.tag1': 'full file',
    'feature.full.tag2': 'copy path',
    'feature.full.tag3': 'unified / split',
    'feature.standalone.kicker': 'Standalone page',
    'feature.standalone.title': 'GitHub gets out of the way.',
    'feature.standalone.body': 'Click the intentflow tab and the workbench fills the viewport. GitHub\'s header, sidebar, and timeline are gone; one button takes you back. Light and dark use the same tokens.',
    'feature.standalone.tagsLabel': 'Standalone page features',
    'feature.standalone.tag1': 'full viewport',
    'feature.standalone.tag2': 'light / dark',
    'feature.standalone.tag3': 'return to GitHub',
    'feature.update.kicker': 'Updates',
    'feature.update.title': 'The script updates itself.',
    'feature.update.body': 'New builds ship to one stable URL. When a newer version exists, a badge appears next to the title; open it to see the version, the notes, and the update link. No badge means you are current.',
    'feature.update.tagsLabel': 'Update features',
    'feature.update.tag1': 'version badge',
    'feature.update.tag2': 'release notes',
    'feature.update.tag3': 'one-click update',
    'shot.hint': 'Click to enlarge',
    'shot.hero.open': 'Enlarge screenshot: the workbench on a 64-file pull request',
    'shot.hero.alt': 'The intentflow workbench on a 64-file pull request: file tree on the left, diff in the middle, review controls in the top bar.',
    'shot.comments.open': 'Enlarge screenshot: inline comments and the review panel',
    'shot.comments.alt': 'Two inline drafts and existing GitHub threads in the diff, with the Comments panel listing three unresolved threads on the right.',
    'shot.comments.caption': 'Existing threads and two drafts, PR #6',
    'shot.tree.open': 'Enlarge screenshot: the file tree with viewed marks',
    'shot.tree.alt': 'The file tree showing four of sixty-four files marked as read, with checks and struck-through names, next to the diff.',
    'shot.tree.caption': '4 of 64 files marked read, PR #10',
    'shot.nav.open': 'Enlarge screenshot: collapsed hunks and change navigation',
    'shot.nav.alt': 'A renamed file with a collapsed hunk, the second of four changes selected, and an amber marker on the target line.',
    'shot.nav.caption': 'Hunk 2 of 4, PR #8',
    'shot.full.open': 'Enlarge screenshot: a package.json expanded to the whole file with the path copied',
    'shot.full.alt': 'The package.json card expanded to the whole file, with the button showing Copied and the surrounding diff above.',
    'shot.full.caption': 'package.json expanded, path copied, PR #30',
    'shot.standalone.open': 'Enlarge screenshot: the workbench in the light theme, filling the viewport',
    'shot.standalone.alt': 'The same pull request in the light theme: the workbench fills the whole viewport with no GitHub header or sidebar.',
    'shot.standalone.caption': 'The same PR in the light theme, PR #10',
    'shot.update.open': 'Enlarge screenshot: the update badge and its panel',
    'shot.update.alt': 'The amber 0.4.40.5 update badge next to the intentflow mark, with a panel showing 0.4.40 to 0.4.40.5, release notes link, dismiss, and update buttons.',
    'shot.update.caption': '0.4.40 to 0.4.40.5, the update panel',
    'try.kicker': 'Try it',
    'try.title': 'Open a pull request. Write something.',
    'try.lead': 'These PRs live in a throwaway repository. Open one, click the intentflow tab, and comment anywhere. Comments are posted for real, so treat it as a sandbox.',
    'try.note': 'Comments go to wlingze/intentflow-review-e2e. Nothing here touches a real project.',
    'try.cta': 'Open the test PR list',
    'try.pr1': 'Single file',
    'try.pr2': 'Nine files',
    'try.pr3': 'One 4077-line file',
    'try.pr4': 'Rename and delete',
    'try.pr5': 'Docs only',
    'install.kicker': 'Install',
    'install.title': 'Two ways in.',
    'install.lead': 'Use the userscript for pull requests. Use the local server for uncommitted changes, commits, or folders. Both render the same workbench.',
    'install.userscript.kicker': '01 / Userscript',
    'install.userscript.title': 'For GitHub pull requests',
    'install.userscript.step1': 'Install a userscript manager:',
    'install.userscript.step2': 'Install',
    'install.userscript.step3': 'Open any GitHub PR and click the intentflow tab.',
    'install.userscript.action': 'Install the userscript',
    'install.userscript.note': 'Publishing a review uses your existing GitHub session. No token, no extra permissions.',
    'install.or': 'or',
    'install.server.kicker': '02 / Local server',
    'install.server.title': 'For local diffs',
    'install.server.lead': 'The same workbench for uncommitted changes, commits, two folders, or a patch file.',
    'install.server.binary': 'static binary',
    'install.server.unix': 'Linux / macOS',
    'install.server.windows': 'Windows (PowerShell)',
    'install.server.note': 'The installer checks SHA-256 before unpacking and runs `--version` after installation. The binary needs only Git at runtime.',
    'install.server.releases': 'Latest release and checksums',
    'install.docs': 'Read the full docs',
    'footer.tagline': 'A PR workbench that stays in the browser.',
    'footer.label': 'Footer',
    'footer.docs': 'Docs',
    'footer.github': 'GitHub',
    'footer.issues': 'Issues',
    'footer.releases': 'Releases',
    'footer.license': 'Apache-2.0',
    'footer.note': 'No analytics, no third-party requests.',
    'lightbox.close': 'Close',
    'lightbox.prev': 'Previous screenshot',
    'lightbox.next': 'Next screenshot',
    'lightbox.hint': 'Esc to close · arrow keys to switch',
    'docs.pageTitle': 'Docs — intentflow',
    'docs.pageDescription': 'Install, pick a range, review a diff, export the result. One page.',
    'docs.head.kicker': 'Reference',
    'docs.head.title': 'Intentflow docs',
    'docs.head.lead': 'Install, pick a range, review, export.',
    'docs.toc': 'Contents',
    'docs.group.start': 'Getting started',
    'docs.group.review': 'Reviewing',
    'docs.group.reference': 'Reference',
    'docs.nav.start': 'Start',
    'docs.nav.range': 'Pick a range',
    'docs.nav.rangeCommands': 'Common ranges',
    'docs.nav.rangeFlags': 'Flags',
    'docs.nav.review': 'Review',
    'docs.nav.reviewMarks': 'Viewed marks',
    'docs.nav.symbols': 'Symbols',
    'docs.nav.symbolsUsage': 'How to use it',
    'docs.nav.export': 'Export',
    'docs.nav.agents': 'Agent skill',
    'docs.agents.title': '6. For agents',
    'docs.agents.body': 'The repo ships a skill at `skills/intentflow/SKILL.md`.',
    'docs.agents.say': 'Say “review my changes with intentflow”. The agent runs the command and gives you the URL.',
    'docs.agents.you': 'You still write the comments; the agent reads the Markdown you paste back.',
    'docs.nav.data': 'Where reviews live',
    'docs.nav.build': 'Build',
    'docs.nav.design': 'Design documents',
    'docs.start.title': '1. Start',
    'docs.start.body': 'Run it in the repo you want to review. It opens the browser.',
    'docs.start.install': 'One static binary; assets and checksums:',
    'docs.start.cmd': 'cd /path/to/your/repo\nintentflow\nintentflow --no-open',
    'docs.range.title': '2. Pick a range',
    'docs.range.commandsTitle': 'Common ranges',
    'docs.range.flagsTitle': 'Flags',
    'docs.range.table.caption': 'Common ranges',
    'docs.range.table.command': 'Command',
    'docs.range.table.meaning': 'Meaning',
    'docs.range.all': 'auto base to HEAD',
    'docs.range.main': 'main to HEAD',
    'docs.range.worktree': 'main to the worktree, with untracked files',
    'docs.range.commits': 'tag or commit range',
    'docs.range.folders': 'two directories, no Git',
    'docs.range.note': 'With no `--base` it uses the nearest merge-base; the branch does not need to be a descendant of main.',
    'docs.params.caption': 'Flags',
    'docs.params.flag': 'Flag',
    'docs.params.meaning': 'Meaning',
    'params.target': 'repo directory, default `.`',
    'params.base': 'baseline; nearest merge-base of main, master, origin/main, origin/master',
    'params.rebase': 'rebase onto the baseline first; abort on conflict and continue with merge-base',
    'params.head': 'end point, default `HEAD`; `WORKTREE` adds uncommitted files',
    'params.beforeAfter': 'two directories instead of a Git range',
    'params.host': 'listen address, default `0.0.0.0`',
    'params.port': 'port; `0` picks a free one',
    'params.out': 'where `intentflow diff` writes `review.json`',
    'params.dist': 'override the embedded frontend, debug only',
    'params.noOpen': 'do not open the browser',
    'params.verbose': 'print progress',
    'docs.review.title': '3. Review',
    'docs.review.body': 'Comments and marks belong to this comparison, in the browser.',
    'docs.review.line': 'Comment a line, or drag a range.',
    'docs.review.search': '`Ctrl`+`F` searches every file, with case and whole-word switches.',
    'docs.review.rename': 'A rename is one card: old path, arrow, new name.',
    'docs.review.marksTitle': 'Viewed marks',
    'docs.review.marksBody': 'Keyed by file, row and content digest, so an edited hunk loses its mark.',
    'docs.review.marksFile': 'Marking a file marks its hunks.',
    'docs.review.marksTree': 'A viewed file greys out and collapses.',
    'docs.symbols.title': '4. Symbols',
    'docs.symbols.body': 'Click an identifier to list every place it appears.',
    'docs.symbols.scopeTitle': 'Scope:',
    'docs.symbols.scopeBody': 'changed files of this comparison, both sides. No index, no language server.',
    'docs.symbols.usageTitle': 'How to use it',
    'docs.symbols.step1': 'Click a word to open the panel.',
    'docs.symbols.step3': 'Click a row to jump to that line.',
    'docs.symbols.step4': 'Whole word by default: `hit` does not match `hits`.',
    'docs.symbols.scale': '`$hit` returned 1457 rows in one comparison.',
    'docs.export.title': '5. Export',
    'docs.export.body': 'Two rows: copy to the clipboard or save a file.',
    'docs.export.markdown': 'Markdown: path, side, line, quoted code.',
    'docs.export.json': 'JSON: the full document.',
    'docs.export.shortcut': '`Ctrl`+`Enter` copies Markdown without the menu.',
    'docs.export.sample': '# Review: main → HEAD\n\n## Review 意见\n\n### 1. internal/store/store.go:15 · 改动后\n\n> query = fmt.Sprintf("... WHERE name LIKE \'%s%\'", name)\n\n改成参数化查询。\n\n### 2. 整体意见\n这次改动建议整体退回。',
    'docs.data.title': '7. Where reviews live',
    'data.reviews': 'Reviews: `localStorage`, key `intentflow.review.<comparison_id>`.',
    'data.images': 'Images: inline data URLs, up to 1.5MB each.',
    'data.layout': 'Layout preferences: the same store, `intentflow.` prefix.',
    'data.server': 'The server writes no files.',
    'docs.build.title': '8. Build',
    'docs.build.body': 'Go 1.24+, pnpm and git. `schema/openapi.yaml` generates both sides.',
    'docs.build.cmd': 'make tools          # oapi-codegen and frontend deps, once\nmake schema         # schema/openapi.yaml -> Go and TypeScript types\nmake check          # go vet, Go tests, tsc, Vitest\nmake build          # frontend build and static binary\nmake release-check  # cross-compile the six release targets',
    'docs.build.site': 'No binary yet? Run `./scripts/build.sh`. Site: `make site`, port 8131.',
    'docs.design.title': '9. Design documents',
    'docs.design.thesis': 'code cannot express intent',
    'docs.design.layers': 'the three layers',
    'docs.design.frontend': 'workbench layout',
    'docs.design.behavior': 'behaviour view',
    'docs.design.contract': 'one schema, both languages',
    'docs.design.release': 'artifacts and checksums',
    'docs.foot.question': 'Something missing?',
    'docs.foot.issues': 'Open an issue',
    'docs.foot.home': 'Back to the index',
  },
  zh: {
    'page.title': 'intentflow — a PR workbench for GitHub',
    'page.description': 'Install the userscript, open a GitHub pull request, click intentflow. Read the diff full-screen, comment the exact line, and publish the review without leaving GitHub.',
    'nav.label': 'Site',
    'nav.skip': 'Skip to content',
    'nav.features': 'Features',
    'nav.try': 'Try it',
    'nav.install': 'Install',
    'nav.docs': 'Docs',
    'nav.installCta': 'Install',
    'nav.github': 'GitHub',
    'brand.tag': 'PR review',
    'tools.lang': 'Switch language',
    'tools.themeLight': 'Switch to the light theme',
    'tools.themeDark': 'Switch to the dark theme',
    'theme.toLight': 'light',
    'theme.toDark': 'dark',
    'btn.copy': 'Copy',
    'copy.done': 'Copied',
    'hero.kicker': 'GitHub PR',
    'hero.kicker2': 'userscript',
    'hero.title': 'Read the PR like a workbench, not a webpage.',
    'hero.lead': 'One userscript turns any GitHub pull request into a full-screen review desk: file tree, collapsed hunks, inline comments, whole-file view. Publish the review when you are done.',
    'hero.install': 'Install the userscript',
    'hero.server': 'Download the local server',
    'hero.try': 'Try a test PR',
    'hero.note': 'Tampermonkey and Violentmonkey both work. No token, no server, no repository changes.',
    'hero.factsLabel': 'Highlights',
    'hero.fact1': 'line comments',
    'hero.fact2': 'batch read',
    'hero.fact3': 'dark and light',
    'features.kicker': 'What it does',
    'features.title': 'Six moves, one page.',
    'features.lead': 'The workbench replaces GitHub\'s Files changed view for reading, not for merging. Everything below runs in the page you already have open.',
    'feature.comments.kicker': 'Comments',
    'feature.comments.title': 'Comment the line. Publish the review.',
    'feature.comments.body': 'Write on the exact line, reply to existing GitHub threads, and keep drafts in the browser until you submit. Publishing uses your GitHub session: no token, no second app.',
    'feature.comments.tagsLabel': 'Comment features',
    'feature.comments.tag1': 'line',
    'feature.comments.tag2': 'multi-line',
    'feature.comments.tag3': 'resolve',
    'feature.comments.tag4': 'approve / request changes',
    'feature.tree.kicker': 'File tree',
    'feature.tree.title': 'See the shape of the PR first.',
    'feature.tree.body': 'A directory tree with add and remove counts plus comment badges. Mark files read one by one, or mark the whole PR read; viewed files fade and collapse.',
    'feature.tree.tagsLabel': 'File tree features',
    'feature.tree.tag1': 'counts',
    'feature.tree.tag2': 'comment badges',
    'feature.tree.tag3': 'mark all read',
    'feature.nav.kicker': 'Collapse and jump',
    'feature.nav.title': 'Long diffs do not need a long scroll.',
    'feature.nav.body': 'Every file opens as collapsed hunks. Reveal five lines at a time, or jump between changes with previous and next; the current hunk gets an amber marker and a position count.',
    'feature.nav.tagsLabel': 'Navigation features',
    'feature.nav.tag1': 'collapsed hunks',
    'feature.nav.tag2': 'five lines',
    'feature.nav.tag3': 'previous / next',
    'feature.full.kicker': 'Whole file',
    'feature.full.title': 'Expand the diff back into the file.',
    'feature.full.body': 'Switch any card to the full file with the same syntax colors and line numbers. Copy the repository path in one click for a script, an issue, or an agent.',
    'feature.full.tagsLabel': 'Whole-file features',
    'feature.full.tag1': 'full file',
    'feature.full.tag2': 'copy path',
    'feature.full.tag3': 'unified / split',
    'feature.standalone.kicker': 'Standalone page',
    'feature.standalone.title': 'GitHub gets out of the way.',
    'feature.standalone.body': 'Click the intentflow tab and the workbench fills the viewport. GitHub\'s header, sidebar, and timeline are gone; one button takes you back. Light and dark use the same tokens.',
    'feature.standalone.tagsLabel': 'Standalone page features',
    'feature.standalone.tag1': 'full viewport',
    'feature.standalone.tag2': 'light / dark',
    'feature.standalone.tag3': 'return to GitHub',
    'feature.update.kicker': 'Updates',
    'feature.update.title': 'The script updates itself.',
    'feature.update.body': 'New builds ship to one stable URL. When a newer version exists, a badge appears next to the title; open it to see the version, the notes, and the update link. No badge means you are current.',
    'feature.update.tagsLabel': 'Update features',
    'feature.update.tag1': 'version badge',
    'feature.update.tag2': 'release notes',
    'feature.update.tag3': 'one-click update',
    'shot.hint': 'Click to enlarge',
    'shot.hero.open': 'Enlarge screenshot: the workbench on a 64-file pull request',
    'shot.hero.alt': 'The intentflow workbench on a 64-file pull request: file tree on the left, diff in the middle, review controls in the top bar.',
    'shot.comments.open': 'Enlarge screenshot: inline comments and the review panel',
    'shot.comments.alt': 'Two inline drafts and existing GitHub threads in the diff, with the Comments panel listing three unresolved threads on the right.',
    'shot.comments.caption': 'Existing threads and two drafts, PR #6',
    'shot.tree.open': 'Enlarge screenshot: the file tree with viewed marks',
    'shot.tree.alt': 'The file tree showing four of sixty-four files marked as read, with checks and struck-through names, next to the diff.',
    'shot.tree.caption': '4 of 64 files marked read, PR #10',
    'shot.nav.open': 'Enlarge screenshot: collapsed hunks and change navigation',
    'shot.nav.alt': 'A renamed file with a collapsed hunk, the second of four changes selected, and an amber marker on the target line.',
    'shot.nav.caption': 'Hunk 2 of 4, PR #8',
    'shot.full.open': 'Enlarge screenshot: a package.json expanded to the whole file with the path copied',
    'shot.full.alt': 'The package.json card expanded to the whole file, with the button showing Copied and the surrounding diff above.',
    'shot.full.caption': 'package.json expanded, path copied, PR #30',
    'shot.standalone.open': 'Enlarge screenshot: the workbench in the light theme, filling the viewport',
    'shot.standalone.alt': 'The same pull request in the light theme: the workbench fills the whole viewport with no GitHub header or sidebar.',
    'shot.standalone.caption': 'The same PR in the light theme, PR #10',
    'shot.update.open': 'Enlarge screenshot: the update badge and its panel',
    'shot.update.alt': 'The amber 0.4.40.5 update badge next to the intentflow mark, with a panel showing 0.4.40 to 0.4.40.5, release notes link, dismiss, and update buttons.',
    'shot.update.caption': '0.4.40 to 0.4.40.5, the update panel',
    'try.kicker': 'Try it',
    'try.title': 'Open a pull request. Write something.',
    'try.lead': 'These PRs live in a throwaway repository. Open one, click the intentflow tab, and comment anywhere. Comments are posted for real, so treat it as a sandbox.',
    'try.note': 'Comments go to wlingze/intentflow-review-e2e. Nothing here touches a real project.',
    'try.cta': 'Open the test PR list',
    'try.pr1': 'Single file',
    'try.pr2': 'Nine files',
    'try.pr3': 'One 4077-line file',
    'try.pr4': 'Rename and delete',
    'try.pr5': 'Docs only',
    'install.kicker': 'Install',
    'install.title': 'Two ways in.',
    'install.lead': 'Use the userscript for pull requests. Use the local server for uncommitted changes, commits, or folders. Both render the same workbench.',
    'install.userscript.kicker': '01 / Userscript',
    'install.userscript.title': 'For GitHub pull requests',
    'install.userscript.step1': 'Install a userscript manager:',
    'install.userscript.step2': 'Install',
    'install.userscript.step3': 'Open any GitHub PR and click the intentflow tab.',
    'install.userscript.action': 'Install the userscript',
    'install.userscript.note': 'Publishing a review uses your existing GitHub session. No token, no extra permissions.',
    'install.or': 'or',
    'install.server.kicker': '02 / Local server',
    'install.server.title': 'For local diffs',
    'install.server.lead': 'The same workbench for uncommitted changes, commits, two folders, or a patch file.',
    'install.server.binary': 'static binary',
    'install.server.unix': 'Linux / macOS',
    'install.server.windows': 'Windows (PowerShell)',
    'install.server.note': 'The installer checks SHA-256 before unpacking and runs `--version` after installation. The binary needs only Git at runtime.',
    'install.server.releases': 'Latest release and checksums',
    'install.docs': 'Read the full docs',
    'footer.tagline': 'A PR workbench that stays in the browser.',
    'footer.label': 'Footer',
    'footer.docs': 'Docs',
    'footer.github': 'GitHub',
    'footer.issues': 'Issues',
    'footer.releases': 'Releases',
    'footer.license': 'Apache-2.0',
    'footer.note': 'No analytics, no third-party requests.',
    'lightbox.close': 'Close',
    'lightbox.prev': 'Previous screenshot',
    'lightbox.next': 'Next screenshot',
    'lightbox.hint': 'Esc to close · arrow keys to switch',
    'docs.pageTitle': 'Docs — intentflow',
    'docs.pageDescription': 'Install, pick a range, review a diff, export the result. One page.',
    'docs.head.kicker': 'Reference',
    'docs.head.title': 'Intentflow docs',
    'docs.head.lead': 'Install, pick a range, review, export.',
    'docs.toc': 'Contents',
    'docs.group.start': 'Getting started',
    'docs.group.review': 'Reviewing',
    'docs.group.reference': 'Reference',
    'docs.nav.start': 'Start',
    'docs.nav.range': 'Pick a range',
    'docs.nav.rangeCommands': 'Common ranges',
    'docs.nav.rangeFlags': 'Flags',
    'docs.nav.review': 'Review',
    'docs.nav.reviewMarks': 'Viewed marks',
    'docs.nav.symbols': 'Symbols',
    'docs.nav.symbolsUsage': 'How to use it',
    'docs.nav.export': 'Export',
    'docs.nav.agents': 'Agent skill',
    'docs.agents.title': '6. For agents',
    'docs.agents.body': 'The repo ships a skill at `skills/intentflow/SKILL.md`.',
    'docs.agents.say': 'Say “review my changes with intentflow”. The agent runs the command and gives you the URL.',
    'docs.agents.you': 'You still write the comments; the agent reads the Markdown you paste back.',
    'docs.nav.data': 'Where reviews live',
    'docs.nav.build': 'Build',
    'docs.nav.design': 'Design documents',
    'docs.start.title': '1. Start',
    'docs.start.body': 'Run it in the repo you want to review. It opens the browser.',
    'docs.start.install': 'One static binary; assets and checksums:',
    'docs.start.cmd': 'cd /path/to/your/repo\nintentflow\nintentflow --no-open',
    'docs.range.title': '2. Pick a range',
    'docs.range.commandsTitle': 'Common ranges',
    'docs.range.flagsTitle': 'Flags',
    'docs.range.table.caption': 'Common ranges',
    'docs.range.table.command': 'Command',
    'docs.range.table.meaning': 'Meaning',
    'docs.range.all': 'auto base to HEAD',
    'docs.range.main': 'main to HEAD',
    'docs.range.worktree': 'main to the worktree, with untracked files',
    'docs.range.commits': 'tag or commit range',
    'docs.range.folders': 'two directories, no Git',
    'docs.range.note': 'With no `--base` it uses the nearest merge-base; the branch does not need to be a descendant of main.',
    'docs.params.caption': 'Flags',
    'docs.params.flag': 'Flag',
    'docs.params.meaning': 'Meaning',
    'params.target': 'repo directory, default `.`',
    'params.base': 'baseline; nearest merge-base of main, master, origin/main, origin/master',
    'params.rebase': 'rebase onto the baseline first; abort on conflict and continue with merge-base',
    'params.head': 'end point, default `HEAD`; `WORKTREE` adds uncommitted files',
    'params.beforeAfter': 'two directories instead of a Git range',
    'params.host': 'listen address, default `0.0.0.0`',
    'params.port': 'port; `0` picks a free one',
    'params.out': 'where `intentflow diff` writes `review.json`',
    'params.dist': 'override the embedded frontend, debug only',
    'params.noOpen': 'do not open the browser',
    'params.verbose': 'print progress',
    'docs.review.title': '3. Review',
    'docs.review.body': 'Comments and marks belong to this comparison, in the browser.',
    'docs.review.line': 'Comment a line, or drag a range.',
    'docs.review.search': '`Ctrl`+`F` searches every file, with case and whole-word switches.',
    'docs.review.rename': 'A rename is one card: old path, arrow, new name.',
    'docs.review.marksTitle': 'Viewed marks',
    'docs.review.marksBody': 'Keyed by file, row and content digest, so an edited hunk loses its mark.',
    'docs.review.marksFile': 'Marking a file marks its hunks.',
    'docs.review.marksTree': 'A viewed file greys out and collapses.',
    'docs.symbols.title': '4. Symbols',
    'docs.symbols.body': 'Click an identifier to list every place it appears.',
    'docs.symbols.scopeTitle': 'Scope:',
    'docs.symbols.scopeBody': 'changed files of this comparison, both sides. No index, no language server.',
    'docs.symbols.usageTitle': 'How to use it',
    'docs.symbols.step1': 'Click a word to open the panel.',
    'docs.symbols.step3': 'Click a row to jump to that line.',
    'docs.symbols.step4': 'Whole word by default: `hit` does not match `hits`.',
    'docs.symbols.scale': '`$hit` returned 1457 rows in one comparison.',
    'docs.export.title': '5. Export',
    'docs.export.body': 'Two rows: copy to the clipboard or save a file.',
    'docs.export.markdown': 'Markdown: path, side, line, quoted code.',
    'docs.export.json': 'JSON: the full document.',
    'docs.export.shortcut': '`Ctrl`+`Enter` copies Markdown without the menu.',
    'docs.export.sample': '# Review: main → HEAD\n\n## Review 意见\n\n### 1. internal/store/store.go:15 · 改动后\n\n> query = fmt.Sprintf("... WHERE name LIKE \'%s%\'", name)\n\n改成参数化查询。\n\n### 2. 整体意见\n这次改动建议整体退回。',
    'docs.data.title': '7. Where reviews live',
    'data.reviews': 'Reviews: `localStorage`, key `intentflow.review.<comparison_id>`.',
    'data.images': 'Images: inline data URLs, up to 1.5MB each.',
    'data.layout': 'Layout preferences: the same store, `intentflow.` prefix.',
    'data.server': 'The server writes no files.',
    'docs.build.title': '8. Build',
    'docs.build.body': 'Go 1.24+, pnpm and git. `schema/openapi.yaml` generates both sides.',
    'docs.build.cmd': 'make tools          # oapi-codegen and frontend deps, once\nmake schema         # schema/openapi.yaml -> Go and TypeScript types\nmake check          # go vet, Go tests, tsc, Vitest\nmake build          # frontend build and static binary\nmake release-check  # cross-compile the six release targets',
    'docs.build.site': 'No binary yet? Run `./scripts/build.sh`. Site: `make site`, port 8131.',
    'docs.design.title': '9. Design documents',
    'docs.design.thesis': 'code cannot express intent',
    'docs.design.layers': 'the three layers',
    'docs.design.frontend': 'workbench layout',
    'docs.design.behavior': 'behaviour view',
    'docs.design.contract': 'one schema, both languages',
    'docs.design.release': 'artifacts and checksums',
    'docs.foot.question': 'Something missing?',
    'docs.foot.issues': 'Open an issue',
    'docs.foot.home': 'Back to the index',
  },
};

(function () {
  const LANG_KEY = 'intentflow.lang';
  const THEME_KEY = 'intentflow.theme';
  const root = document.documentElement;
  let currentLang = 'en';

  function read(key) {
    try {
      return localStorage.getItem(key);
    } catch (_) {
      return null;
    }
  }

  function write(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch (_) {
      /* Private mode and file:// can refuse storage; the page still works. */
    }
  }

  function detectLang() {
    const stored = read(LANG_KEY);
    if (stored === 'zh' || stored === 'en') return stored;
    const tags = navigator.languages && navigator.languages.length
      ? Array.prototype.slice.call(navigator.languages)
      : [navigator.language || ''];
    return tags.some((tag) => String(tag).toLowerCase().indexOf('zh') === 0) ? 'zh' : 'en';
  }

  function themeName() {
    return root.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  }

  function renderThemeButton() {
    const button = document.querySelector('[data-theme-toggle]');
    const dark = themeName() === 'dark';
    const table = messages[currentLang];
    // The label names the action, not the current state: "light" means
    // clicking gives a light page.
    if (button) {
      button.textContent = dark ? table['theme.toLight'] : table['theme.toDark'];
      button.setAttribute('aria-label', dark ? table['tools.themeLight'] : table['tools.themeDark']);
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#080b10' : '#ffffff');
  }

  // renderInline keeps the mono styling for commands and keys after a language
  // switch. Dictionaries write `like this`; the text is escaped first, so the
  // only markup that reaches the page is the element added here.
  function escapeHtml(text) {
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function renderInline(text) {
    if (text.indexOf('`') < 0) return escapeHtml(text);
    const keys = { Ctrl: 1, Cmd: 1, Enter: 1, Escape: 1, Tab: 1, F: 1 };
    return escapeHtml(text).replace(/`([^`]+)`/g, (all, token) =>
      keys[token] ? `<kbd>${token}</kbd>` : `<code>${token}</code>`);
  }

  let lightboxRefresh = function () {};

  function applyLang(lang) {
    currentLang = lang === 'zh' ? 'zh' : 'en';
    const table = messages[currentLang];
    root.lang = currentLang === 'zh' ? 'zh-CN' : 'en';

    document.querySelectorAll('[data-i18n]').forEach((node) => {
      const value = table[node.getAttribute('data-i18n')];
      if (typeof value !== 'string') return;
      if (value.indexOf('`') >= 0) node.innerHTML = renderInline(value);
      else node.textContent = value;
    });
    document.querySelectorAll('[data-i18n-alt]').forEach((node) => {
      const value = table[node.getAttribute('data-i18n-alt')];
      if (typeof value === 'string') node.setAttribute('alt', value);
    });
    document.querySelectorAll('[data-i18n-label]').forEach((node) => {
      const value = table[node.getAttribute('data-i18n-label')];
      if (typeof value === 'string') node.setAttribute('aria-label', value);
    });
    document.querySelectorAll('[data-i18n-content]').forEach((node) => {
      const value = table[node.getAttribute('data-i18n-content')];
      if (typeof value === 'string') node.setAttribute('content', value);
    });

    const langButton = document.querySelector('[data-lang-toggle]');
    if (langButton) langButton.textContent = currentLang === 'zh' ? 'English' : '中文';

    renderThemeButton();
    lightboxRefresh();

    document.querySelectorAll('[data-copy]').forEach((button) => {
      if (button.hasAttribute('data-copied')) return;
      button.textContent = table['btn.copy'];
    });
  }

  function applyTheme(theme, remember) {
    root.setAttribute('data-theme', theme === 'light' ? 'light' : 'dark');
    if (remember) write(THEME_KEY, theme);
    renderThemeButton();
  }

  const langButton = document.querySelector('[data-lang-toggle]');
  if (langButton) {
    langButton.addEventListener('click', () => {
      const next = currentLang === 'zh' ? 'en' : 'zh';
      write(LANG_KEY, next);
      applyLang(next);
    });
  }

  const themeButton = document.querySelector('[data-theme-toggle]');
  if (themeButton) {
    themeButton.addEventListener('click', () => {
      applyTheme(themeName() === 'dark' ? 'light' : 'dark', true);
    });
  }

  if (window.matchMedia) {
    const media = window.matchMedia('(prefers-color-scheme: light)');
    if (media.addEventListener) {
      media.addEventListener('change', (event) => {
        if (!read(THEME_KEY)) applyTheme(event.matches ? 'light' : 'dark', false);
      });
    }
    if (!read(THEME_KEY)) applyTheme(media.matches ? 'light' : 'dark', false);
  }

  function legacyCopy(text) {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    document.body.appendChild(area);
    area.select();
    try {
      document.execCommand('copy');
    } catch (_) {
      /* The text stays selected for a manual copy. */
    }
    document.body.removeChild(area);
  }

  document.querySelectorAll('[data-copy]').forEach((button) => {
    button.addEventListener('click', () => {
      const target = document.getElementById(button.getAttribute('data-copy'));
      if (!target) return;
      const text = target.textContent;
      const done = () => {
        button.setAttribute('data-copied', 'true');
        button.textContent = messages[currentLang]['copy.done'];
        window.setTimeout(() => {
          button.removeAttribute('data-copied');
          button.textContent = messages[currentLang]['btn.copy'];
        }, 1800);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, () => {
          legacyCopy(text);
          done();
        });
        return;
      }
      legacyCopy(text);
      done();
    });
  });

  // ── Screenshot lightbox ────────────────────────────────────────────
  // One dialog for every figure. It reads the caption from the figcaption,
  // so language switches update it without a second dictionary.
  const dialog = document.querySelector('[data-lightbox-root]');
  const triggers = Array.prototype.slice.call(document.querySelectorAll('[data-lightbox]'));

  if (dialog && triggers.length) {
    const image = dialog.querySelector('[data-lightbox-img]');
    const count = dialog.querySelector('[data-lightbox-count]');
    const caption = dialog.querySelector('[data-lightbox-caption]');
    const closeButton = dialog.querySelector('[data-lightbox-close]');
    const previousButton = dialog.querySelector('[data-lightbox-prev]');
    const nextButton = dialog.querySelector('[data-lightbox-next]');
    const stage = dialog.querySelector('.lightbox__stage');
    const pageParts = [
      document.querySelector('.site-header'),
      document.querySelector('main'),
      document.querySelector('.site-footer')
    ].filter(Boolean);
    let index = 0;
    let lastFocus = null;
    let open = false;
    let touchX = 0;
    let touchY = 0;

    const captionOf = (button) => {
      const figure = button.closest('figure');
      const span = figure ? figure.querySelector('figcaption > span') : null;
      return span ? span.textContent.trim() : '';
    };

    const altOf = (button) => {
      const source = button.querySelector('img');
      return source ? source.alt : '';
    };

    const render = () => {
      const button = triggers[index];
      if (!button) return;
      const source = button.querySelector('img');
      image.src = button.getAttribute('data-full') || (source ? source.src : '');
      image.alt = altOf(button);
      count.textContent = (index + 1) + ' / ' + triggers.length;
      caption.textContent = captionOf(button);
    };

    const focusables = () => [closeButton, previousButton, nextButton].filter(Boolean);

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        step(-1);
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        step(1);
        return;
      }
      if (event.key === 'Tab') {
        const list = focusables();
        if (!list.length) return;
        const current = list.indexOf(document.activeElement);
        if (event.shiftKey && current <= 0) {
          event.preventDefault();
          list[list.length - 1].focus();
        } else if (!event.shiftKey && current === list.length - 1) {
          event.preventDefault();
          list[0].focus();
        }
      }
    };

    function step(direction) {
      index = (index + direction + triggers.length) % triggers.length;
      render();
    }

    function close() {
      if (!open) return;
      open = false;
      dialog.hidden = true;
      root.style.overflow = '';
      pageParts.forEach((part) => part.removeAttribute('inert'));
      document.removeEventListener('keydown', onKeyDown);
      if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
    }

    function show(position, trigger) {
      index = (position + triggers.length) % triggers.length;
      lastFocus = trigger || document.activeElement;
      render();
      if (open) return;
      open = true;
      dialog.hidden = false;
      root.style.overflow = 'hidden';
      pageParts.forEach((part) => part.setAttribute('inert', ''));
      document.addEventListener('keydown', onKeyDown);
      closeButton.focus();
    }

    triggers.forEach((button, position) => {
      button.addEventListener('click', () => show(position, button));
    });

    if (closeButton) closeButton.addEventListener('click', close);
    if (previousButton) previousButton.addEventListener('click', () => step(-1));
    if (nextButton) nextButton.addEventListener('click', () => step(1));

    if (stage) {
      stage.addEventListener('click', (event) => {
        if (event.target === stage) close();
      });
      stage.addEventListener('pointerdown', (event) => {
        touchX = event.clientX;
        touchY = event.clientY;
      });
      stage.addEventListener('pointerup', (event) => {
        if (event.target.closest('button')) return;
        const dx = event.clientX - touchX;
        const dy = event.clientY - touchY;
        if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy)) step(dx > 0 ? -1 : 1);
      });
    }

    lightboxRefresh = () => {
      if (open) render();
    };
  }

  // ── Docs sidebar ──────────────────────────────────────────────────
  // On wide screens the sidebar is always visible and the current section
  // is marked from an IntersectionObserver. On narrow screens the same
  // markup becomes an overlay panel driven by the toggle button.
  const docNav = document.querySelector('[data-docnav-panel]');
  if (docNav) {
    const aside = docNav.closest('.docs-aside');
    const toggle = document.querySelector('[data-docnav-toggle]');
    const overlay = document.querySelector('[data-docnav-overlay]');
    const links = Array.prototype.slice.call(docNav.querySelectorAll('a[href^="#"]'));
    const targets = links
      .map((link) => document.getElementById(decodeURIComponent(link.getAttribute('href').slice(1))))
      .filter(Boolean);

    const setCurrent = (id) => {
      links.forEach((link) => {
        const match = link.getAttribute('href') === '#' + id;
        if (match) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      });
    };

    // Pick the last heading that has passed the reading line.
    const readingLine = () => {
      const header = document.querySelector('.site-header');
      const chrome = header ? header.getBoundingClientRect().height : 0;
      return Math.max(chrome + 12, window.innerHeight * 0.2);
    };

    let pinUntil = 0;

    const sync = () => {
      if (Date.now() < pinUntil) return;
      const line = readingLine();
      let chosen = targets[0] ? targets[0].id : null;
      for (const target of targets) {
        if (target.getBoundingClientRect().top <= line) chosen = target.id;
      }
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2 && targets.length) {
        chosen = targets[targets.length - 1].id;
      }
      if (chosen) setCurrent(chosen);
    };

    if ('IntersectionObserver' in window && targets.length) {
      const observer = new IntersectionObserver(sync, {
        rootMargin: '-72px 0px -40% 0px',
        threshold: [0, 0.25, 0.5, 1],
      });
      targets.forEach((target) => observer.observe(target));
      sync();

      window.addEventListener('hashchange', () => {
        const id = decodeURIComponent(window.location.hash.slice(1));
        if (id) setCurrent(id);
      });
      if (window.location.hash) setCurrent(decodeURIComponent(window.location.hash.slice(1)));
    }

    const isNarrow = () => window.matchMedia('(max-width: 900px)').matches;

    const closeNav = (restoreFocus = true) => {
      if (!aside) return;
      aside.removeAttribute('data-open');
      if (overlay) overlay.hidden = true;
      if (toggle) {
        toggle.setAttribute('aria-expanded', 'false');
        if (restoreFocus) toggle.focus();
      }
    };

    const openNav = () => {
      if (!aside) return;
      aside.setAttribute('data-open', 'true');
      if (overlay) overlay.hidden = false;
      if (toggle) toggle.setAttribute('aria-expanded', 'true');
      const first = docNav.querySelector('a');
      if (first) first.focus();
    };

    if (toggle) {
      toggle.addEventListener('click', () => {
        const isOpen = aside && aside.getAttribute('data-open') === 'true';
        if (isOpen) closeNav();
        else openNav();
      });
    }

    if (overlay) overlay.addEventListener('click', closeNav);

    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (aside && aside.getAttribute('data-open') === 'true') {
        event.preventDefault();
        closeNav();
      }
    });

    docNav.addEventListener('click', (event) => {
      const picked = event.target.closest ? event.target.closest('a[href^="#"]') : null;
      if (!picked) return;
      const pickedId = decodeURIComponent(picked.getAttribute('href').slice(1));
      pinUntil = Date.now() + 900;
      if (pickedId) setCurrent(pickedId);
    });

    docNav.addEventListener('click', (event) => {
      const link = event.target.closest ? event.target.closest('a[href^="#"]') : null;
      if (!link || !isNarrow()) return;
      const id = decodeURIComponent(link.getAttribute('href').slice(1));
      const target = document.getElementById(id);
      closeNav(false);
      if (target) {
        target.setAttribute('tabindex', '-1');
        target.focus({ preventScroll: true });
      }
    });
  }

  applyLang(detectLang());
})();
