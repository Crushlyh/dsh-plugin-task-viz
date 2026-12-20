# dsh-plugin-task-viz

English | [简体中文](README.zh-CN.md)

Standalone Antigravity-style task execution visualization plugin for **DeepSeek Harness (`dsh`)**.

## Features

- **Inline Focus & Live Checklist (`conversation.input.dock`)**: Displays the active phase focus and expandable step checklist aligned with the composer, auto-hides when idle, and pairs with a quick header utility button (`conversation.session.header.utilities`).
- **4-in-1 Right Overview Panel (`sidebar.right.pane.tab`)** with **Cross-Tab Search**, match counters (`1/N`), `↑`/`↓` navigation (`Enter` / `Shift+Enter`), and diff-line highlight scrolling:
  1. **Progress & Subagents**: Live focus/idle status card, full step checklist (`update_steps` or passive `todo_write` compatibility), and real-time DSH subagent tracking (`subagent/start` & `subagent/end`).
  2. **Files Changed (Hybrid Diff)**: Tracks session-touched files with debounced `git diff` (switchable between Session-only and full Workspace views), plus automatic pre-write snapshot unified diff for non-Git directories and stale workspace snapshot self-healing.
  3. **Artifacts & Review Gate**: Persists artifacts under `~/.dsh/artifacts/<sessionId>/` without polluting Git; `write_artifact(..., requestFeedback: true)` pauses execution until approved or rejected with feedback, and renders HTML artifacts inside a sandboxed `<iframe>`.
  4. **Terminals**: Fixed-capacity ring buffer (`500` lines / `200 KB` per terminal) with truncation counters.
- **Zero-Config Graceful Degradation**: Works across **Web**, **Electron Desktop** (`dsh-app://app/`), **CLI** (compact stderr updates + TTY prompt), and **Headless** (`fail-fast` or `auto-approve`).

## Installation

### Option A: Install prebuilt tarball from GitHub Releases (Recommended)

```bash
# Desktop profile
dsh plugin --profile desktop add https://github.com/Crushlyh/dsh-plugin-task-viz/releases/download/v0.1.0/dsh-plugin-task-viz-0.1.0.tgz

# Web profile
dsh plugin --profile web add https://github.com/Crushlyh/dsh-plugin-task-viz/releases/download/v0.1.0/dsh-plugin-task-viz-0.1.0.tgz
```

### Option B: Install directly from GitHub

`package.json` defines `"prepare": "npm run build"` so Git installs compile automatically:

```bash
dsh plugin --profile desktop add github:Crushlyh/dsh-plugin-task-viz
```

### Option C: Build from local clone

```bash
git clone https://github.com/Crushlyh/dsh-plugin-task-viz.git
cd dsh-plugin-task-viz
npm install
npm run build
dsh plugin --profile desktop add .
```

## Compatibility Note (`dsh-ops` / `ops-ptc` Preset)

If you have `dsh-ops` enabled and the session/default Agent Preset is set to **`ops-ptc`**, `dsh-ops` activates its tool surface lock (`run_code` + `ops_*` catalog discovery) and intentionally hides non-catalog third-party tools (`update_focus`, `update_steps`, `write_artifact`) as well as default Bash/PowerShell shells.

To use all task visualization tools and terminal capture out of the box, switch the Agent Preset to **`standard`** or **`cordis`** (or explicitly register host tools in `dsh-ops` via `toolIndexFile`).

## Configuration

| Key | Default | Description |
| :--- | :--- | :--- |
| `baseDir` | `~/.dsh` | Root folder for `task-viz/` snapshots and `artifacts/` |
| `maxSteps` | `12` | Maximum checklist items accepted by `update_steps` |
| `diffDebounceMs` | `300` | Debounce window for refreshing file diffs |
| `snapshotDebounceMs` | `250` | Debounce window for atomic JSON snapshot writes |
| `maxPatchBytes` | `204800` | Maximum inline diff patch size in bytes before truncation |
| `maxSnapshotBytes` | `524288` | Maximum file size in bytes eligible for pre-write snapshot diff |
| `terminalMaxLines` | `500` | Ring buffer line cap per terminal |
| `terminalMaxBytes` | `204800` | Ring buffer byte cap per terminal |
| `headlessReviewPolicy` | `'fail-fast'` | `'fail-fast'` or `'auto-approve'` when no UI/TTY exists |
| `autoOpenOnReview` | `true` | Auto-open the right sidebar Artifacts tab when a review gate triggers |
| `enablePromptHook` | `true` | Inject concise progress-reporting rules into system prompt |

## Development & Verification

```bash
npm install
npm run typecheck
npm run build
npm test
```

## License

[MIT](LICENSE)
