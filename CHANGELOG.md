# Changelog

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
