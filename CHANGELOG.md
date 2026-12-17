# Changelog

## 0.1.0 - 2026-12-17

### Added
- Inline focus & expandable live checklist (`conversation.input.dock`) with auto-hide when idle and composer-aligned layout, plus a quick header utility button (`conversation.session.header.utilities`).
- 4-in-1 right overview panel (`Progress`, `Files`, `Artifacts`, `Terminals`) with cross-tab search, match counter (`1/N`), next/previous navigation, and diff-line highlight scrolling.
- Hybrid Diff Engine supporting Git session/workspace views and automatic pre-write unified diff fallback for non-Git directories, with session `cwd` resolution and stale snapshot self-healing.
- Artifact persistence under `~/.dsh/artifacts/<sessionId>/`, interactive review gate (`write_artifact(..., requestFeedback: true)`), and sandboxed HTML iframe preview.
- Real-time DSH subagent tracking (`subagent/start` & `subagent/end` + tool prompt enrichment) and fixed-capacity terminal output ring buffer.
- Graceful degradation across Web, Electron Desktop (`dsh-app://app/`), CLI stderr/TTY, and Headless (`fail-fast` / `auto-approve`) modes.
