# Changelog

## 1.1.0 - 2026-12-30

### 轻量侧栏与文件审阅

- 新增紧凑布局、步骤进度环和缓存诊断。可手动释放已保存的空闲会话，保留历史记录。
- 文件列表支持目录折叠、审阅状态筛选和增删行统计。搜索会覆盖折叠目录，清空后恢复原视图。
- 文件差异和终端日志按需加载。快速切换会话时取消尚未启动的后台连接，主动打开侧栏会立即连接。

### Sidebar and file review

- Wait 180 ms before starting a passive session connection. Cancel it if the session is left before then. Opening the panel bypasses the wait.
- Group changed files by folder and filter by review state or change type. Show line totals for the filtered list and acceptance progress across eligible files. Partially accepted files stay pending.
- Search across folded and filtered files without losing the current view. Jumping to a distant hit mounts only the target alongside the current page.
- Load file diffs and terminal streams on demand over one shared connection. Keep progress, live counts, review notifications and the timeline available while details are hidden.
- Add a compact sidebar, step completion ring, local display preferences and on-demand cache diagnostics. Release saved idle sessions without deleting history.
- Virtualize long unified diffs. Limit file navigation to 1,000 matches and bound highlights in repetitive lines. Expand the timeline only when requested.
- Minify the browser bundle and add a summary payload budget to the memory regression check.

### 验证范围 / Verification

独立 Desktop 环境完成了侧栏切换与草稿输入测试。两次空闲恢复测试中，宿主进程均在测试完成前退出，原因待查。

Desktop session switching and draft input passed in an isolated profile. Idle recovery remains unverified because the test host exited before both runs completed. The cause is unknown.

### Installation

[Download the 1.1.0 package](https://github.com/Crushlyh/dsh-plugin-task-viz/releases/download/v1.1.0/dsh-plugin-task-viz-1.1.0.tgz) or use the [stable download](https://github.com/Crushlyh/dsh-plugin-task-viz/releases/latest/download/dsh-plugin-task-viz.tgz). Restart the host after updating.

## 1.0.0 - 2026-12-29

### File review
- Compare supported file writes against the session’s first pre-write contents, even in a dirty Git worktree. Workspace mode compares with HEAD. Reload originals on demand after a restart.
- Open text files in the panel, compare side by side and accept or undo a file or a single hunk. Undo requires confirmation, checks the recorded revision and saves a local backup. Conflicting changes disable undo.
- Preserve user edits across failed writes and skip read-only editor views. Handle moves, deletions and small changes in large files.

### Progress and performance
- Show a bounded timeline, command totals, failures and elapsed time. Display nested agents, cancellation, parallel work and related files.
- Skip snapshot writes for unchanged sessions and serialize directly for WebSocket and HTTP. Coalesce hidden-window updates and recover after reconnection.
- Retain the terminal and preview limits introduced in 0.1.4. The 160-command stress test retained less than 1 MiB of extra Node heap after collection on the release test machine.

### Upgrade and limitations
- Restart the DSH host after upgrading. Desktop and Web routes require host admission. The standard and cordis presets expose the three Task Viz tools directly. PTC may restrict visibility.
- The plugin stores local file originals and undo backups under `task-viz/baselines/` in the configured data directory. These may contain private text and persist until removed.
- Workspace, truncated, binary and legacy previews without a verified revision are read-only. Shell edits outside supported file tools may appear only in Workspace. Session switch measurements cover the plugin panel, excluding the full chat history.

## 0.1.4 - 2026-12-29

### Fixed
- Bound retained terminal streams, terminal history and diff previews. Keep command status and timing when older output expires.
- Share a single initial WebSocket snapshot across views and use HTTP only for fallback or resynchronization. Cancel obsolete reads on session switches.
- Require standard DSH admission on HTTP and WebSocket routes and keep the plugin's existing connection checks.
- Release a stable download filename alongside the versioned archive.

### 使用说明
- 长日志和文件预览超出内存预算时会标明截断。保留最近 80 张命令卡片。
- 会话切换优先使用共享连接的首个快照，减少重复加载。需要重新加载宿主才能使用新版插件。

## 0.1.3 - 2026-12-21

### Fixed
- Normalize common status aliases (e.g., `completed`, `in-progress`, `running`, `cancelled`, `canceled`, `error`, `DONE`, `todo`) and accept `content`/`text`/`subject`/`label`/`description` title fallbacks in `update_steps` so checklists do not freeze after Step 1 when models emit non-canonical values.
- Scope `stepsAuthority` locks to the current turn and clear stale leftover steps when a new turn begins (`turn/end` or `turnId` change, including after hydrating an idle snapshot), while keeping completed steps visible while idle and protecting fresh `update_steps` calls issued before other tools in the new turn.
- Expand passive todo capture in `subagent-terminal.ts` to recognize `TodoWrite`, `write_todos`, `update_todo`, `update_todos`, `set_todos`, and `ops_todo_write`, support `subject`/`label`/`description` fields and normalized statuses, ignore failed (`isError: true`) calls, and classify todo tools as `正在更新任务步骤` in `deriveFallbackFocus`.
- Add concise step-advancement and completion reminders to the `update_steps` tool description and late prompt section (`order: 8900`) without re-introducing PTC/discovery pollution.

## 0.1.2 - 2026-12-21

### Fixed
- Mark `update_focus` and `update_steps` as `isConcurrencySafe: () => true` so DSH schedules them in parallel instead of exclusive serial barriers.
- Remove PTC/`ops_discover_tool`/`run_code` instructions from the system prompt section, soften guidance to strictly optional UI helpers (never altering strategy or spawning subagents), and relocate section order from `505` to `8900`.
- Wrap `tools/pre-execute` and `tools/post-execute` observer bodies in `try/catch` so plugin errors can never block or corrupt host tool calls.
- Narrow `deriveFallbackFocus` subagent detection to `subagent` / `subagent_*` instead of matching any tool name containing `agent`.
- Eliminate 50+ terminal command lag by coalescing `recordToolStart` into one WS event, skipping unchanged `files.updated` broadcasts, writing compact JSON snapshots with a 600ms debounce, RAF-batching client deltas in `useTaskViz`, isolating the 1s live timer to running cards only, rendering unsearched command streams as a single text node inside `<pre>`, memoizing `TerminalsTab` / `CommandCard` / `StreamBlock` (receiving only `terminals`), and windowing visible cards to the latest 25 with "show older" controls.

### Improved
- Add a zero-dependency safe React Markdown renderer (`src/client/markdown.ts` & `src/client/components/MarkdownView.tsx`) for `ArtifactsTab` with headings, fenced code blocks (copy button), tables, checklists, blockquotes, and safe URL filtering, plus `预览` / `源码` toggle (including HTML source view) and one-click `复制内容` / `复制路径`.
- Upgrade `FilesTab` with status filters (`全部` / `新增` / `修改` / `删除`), dual-column old/new diff line numbers (`src/client/diff-lines.ts`), per-file `复制路径` / `复制 Patch` actions, 250-line patch truncation with auto-expand on search match, and 25-file list windowing.
- Isolate slice props and `React.memo` across `ProgressTab`, `FilesTab`, `ArtifactsTab`, and `TerminalsTab`, and move `ProgressTab`'s 1s live timer into a leaf component mounted only on running/waiting subagents.
- Skip redundant pre-write file baselines in Git repos, coalesce concurrent `refreshDiff` calls per session, and add idle-session LRU flush/eviction (`MAX_RESIDENT_SESSIONS = 16`) in `TaskVizStore`.
- Make `write_artifact` `kind` and `summary` optional with automatic inference (filename-based `kind`, HTML `<title>`/`<h1>` or first Markdown heading/line `summary`), clarify its non-blocking deliverable use case vs. `requestFeedback: true` review gate in both tool description and prompt guidance (under `standard`/`cordis`).

## 0.1.1 - 2026-12-20

### Fixed
- Capture `ops_bash` structured `ShellStream` (`stdout.text` / `stderr.text`) and DSH `ContentBlock[]` outputs in `src/runtime/collectors/subagent-terminal.ts`, plus settle abandoned `running` shell calls on `turn/end` / `agent/turn-stopping`.
- Invalidate negative `isGitRepo` cache in `HybridDiffEngine.detectGitRepo` so mid-session `git init` is detected immediately on the next diff refresh.
- Deduplicate WebSocket connections and initial snapshot fetches per `sessionId` via a ref-counted shared channel in `src/client/api.ts`.
- Support non-ASCII (e.g., Chinese) and space-containing paths in Git diff parsing (`-c core.quotepath=false` and quoted/header-safe `splitGitDiffByFile`).
- Wire `autoOpenOnReview` config from runtime snapshot through to the client sidebar auto-open and `OverviewPanel` tab switch logic.
- Align cross-tab search navigation and match highlighting across `ProgressTab`, `ArtifactsTab`, and multi-terminal `TerminalsTab` (auto-switching terminals on next/previous navigation).

### Improved
- Redesign the **Terminals** tab into a newest-first **Command Cards Stream** with live-ticking running cards, status filters (`全部` / `运行中` / `失败`), smart focus auto-expand/collapse, distinct `stdout`/`stderr` blocks, horizontal scroll vs. word-wrap toggle (replacing `break-all`), compact `cwd` + tool metadata, one-click copy buttons, 80-entry cap, and automatic read-only fallback for legacy flat `lines[]` snapshots.
- Live-ticking duration counter (1s interval) for running/waiting subagents in `ProgressTab`.
- Documented `maxPatchBytes`, `maxSnapshotBytes`, and `autoOpenOnReview` configuration keys in both English and Chinese READMEs.
- Added runtime tests for Chinese/space Git paths and `autoOpenOnReview`, plus client unit tests (`test/client.test.mjs`) covering URL resolution, delta application, shared WS ref-counting, and cross-tab search.
- Added GitHub Actions release workflow (`.github/workflows/release.yml`) triggered on `v*` tags to validate, pack, and publish `.tgz` release assets.

### Dependencies
- Updated `ws` to `8.23.4` and `esbuild` to `0.28.2` (keeping `react`/`react-dom` on `18.x` and `typescript` on `5.x`).

## 0.1.0 - 2026-12-17

### Added
- Inline focus & expandable live checklist (`conversation.input.dock`) with auto-hide when idle and composer-aligned layout, plus a quick header utility button (`conversation.session.header.utilities`).
- 4-in-1 right overview panel (`Progress`, `Files`, `Artifacts`, `Terminals`) with cross-tab search, match counter (`1/N`), next/previous navigation, and diff-line highlight scrolling.
- Hybrid Diff Engine supporting Git session/workspace views and automatic pre-write unified diff fallback for non-Git directories, with session `cwd` resolution and stale snapshot self-healing.
- Artifact persistence under `~/.dsh/artifacts/<sessionId>/`, interactive review gate (`write_artifact(..., requestFeedback: true)`), and sandboxed HTML iframe preview.
- Real-time DSH subagent tracking (`subagent/start` & `subagent/end` + tool prompt enrichment) and fixed-capacity terminal output ring buffer.
- Graceful degradation across Web, Electron Desktop (`dsh-app://app/`), CLI stderr/TTY, and Headless (`fail-fast` / `auto-approve`) modes.
