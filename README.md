# dsh-plugin-task-viz

English | [简体中文](README.zh-CN.md)

Lightweight task visualization plugin for **DeepSeek Harness (`dsh`)**.

## Features

- **Inline Focus & Live Checklist (`conversation.input.dock`)**: Displays the active phase focus and expandable step checklist aligned with the composer, auto-hides when idle, and pairs with a quick header utility button (`conversation.session.header.utilities`).
- **4-in-1 Right Overview Panel (`sidebar.right.pane.tab`)** with **Cross-Tab Search**, match counters (`1/N`), `↑`/`↓` navigation (`Enter` / `Shift+Enter`), and diff-line highlight scrolling:
  1. **Progress & Subagents**: Live focus/idle status card, full step checklist (`update_steps` or passive `todo_write` compatibility), and real-time DSH subagent tracking (`subagent/start` & `subagent/end`).
  2. **Files Changed** compares supported writes with the contents immediately before the first edit. Switch to Workspace to inspect the full Git diff, including staged changes.
  3. **Artifacts & Review Gate**: Persists artifacts under `~/.dsh/artifacts/<sessionId>/` without polluting Git; `write_artifact(..., requestFeedback: true)` pauses execution until approved or rejected with feedback, and renders HTML artifacts inside a sandboxed `<iframe>`.
  4. **Terminals**: Fixed-capacity ring buffer (`500` lines / `200 KB` per terminal) with truncation counters.
- **Zero-Config Graceful Degradation**: Works across **Web**, **Electron Desktop** (`dsh-app://app/`), **CLI** (compact stderr updates + TTY prompt), and **Headless** (`fail-fast` or `auto-approve`).

## Screenshots

Development preview with sample data. The 1.0.0 release still uses the earlier layout.

| Progress | Compact mode | Settings and diagnostics |
| :---: | :---: | :---: |
| ![Progress and agents](assets/screenshots/panel-progress.png) | ![Narrow dark sidebar](assets/screenshots/panel-dark.png) | ![Loading preferences and diagnostics](assets/screenshots/panel-settings.png) |

In the [development file panel](assets/screenshots/panel-files.png), use the folder button to group files by directory. The pending filter includes partially accepted files. Line totals follow the filter. An asterisk indicates that binary or incomplete previews were excluded. Acceptance progress covers all reviewable files in scope. Clearing a search restores your filter and folded folders.

### 1.0.0 interface

| Progress & Inline Dock | Hybrid Diff & Cross-Tab Search |
| :---: | :---: |
| ![Progress & Inline Dock](assets/screenshots/progress-inline-dock.png) | ![Hybrid Diff & Cross-Tab Search](assets/screenshots/files-diff.png) |
| **Artifacts & Review Gate** | **Command-Card Terminals** |
| ![Artifacts & Review Gate](assets/screenshots/artifacts-review.png) | ![Command-Card Terminals](assets/screenshots/terminals-cards.png) |

## Usage Guide

### 1. Where It Appears in DSH

- **Inline Dock (`conversation.input.dock`)**: Automatically appears right above the composer during active turns, showing the current phase focus, expandable checklist (`步骤 X/Y`), or pending review badge; auto-hides when idle.
- **Session Header Button (`conversation.session.header.utilities`)**: Click **`Task Viz`** in the top-right header anytime to open the overview panel.
- **Right Overview Panel (`sidebar.right.pane.tab`)**: A 4-in-1 panel with **Progress**, **Files**, **Artifacts**, and **Terminals**. It opens automatically on the Artifacts tab when a review gate triggers (unless `autoOpenOnReview: false`).

### 2. Agent Tools & Automatic Passive Capture

When using the **`standard`** or **`cordis`** Agent Preset, the plugin exposes three tools to the model (plus concise prompt guidance when `enablePromptHook: true`):

#### `update_focus` — Live phase headline (3–8 words)
```json
{
  "focus": "Refactoring terminal command cards"
}
```

#### `update_steps` — Full ordered checklist (up to `maxSteps`, default 12)
```json
{
  "steps": [
    { "title": "Inspect ops_bash result schema", "status": "done" },
    { "title": "Redesign TerminalsTab cards", "status": "in_progress" },
    { "title": "Run typecheck, build, and tests", "status": "pending" }
  ]
}
```
Supported statuses: `pending`, `in_progress`, `done`, `skipped`, `failed`.

#### `write_artifact` — Deliverables & human review gate
```json
{
  "name": "implementation_plan.md",
  "kind": "plan",
  "summary": "Terminals tab command-card redesign & output capture fix.",
  "content": "# Plan\n\n...",
  "requestFeedback": true
}
```
Supported kinds: `plan`, `walkthrough`, `report`, `diagram`, `html` (`html` renders inside a sandboxed `<iframe>` with no `allow-same-origin`). When `requestFeedback: true`, execution pauses until you click **Approve** or **Request Changes** with optional feedback.

Even if the model does not call these tools explicitly, the plugin automatically captures:
- Fallback focus derived from active tool calls.
- Passive `todo_write` checklists (until `update_steps` takes authority).
- Session diffs from pre-write snapshots, with Git workspace support for Chinese names, spaces and mid-session `git init`.
- Real-time DSH subagents (`subagent/start` & `subagent/end`) with live ticking duration.
- Shell commands (`ops_bash`, `bash`, `pwsh`, etc.) as structured cards with `stdout`/`stderr`, exit code, and duration.

### 3. Interactive Controls & Shortcuts

In the development build, open the sliders at the top right for on-demand loading, tab counts and compact spacing. Preferences are local to the client. The default stream skips file patches and terminal logs until the corresponding tab opens. Cross-tab search requests both and indexes the first 1,000 file matches. Unified diffs render a window of rows around the viewport. Use the copy patch action for the entire available preview.

Diagnostics run only when you open settings, refresh or release idle cache. First snapshot latency starts at subscription and excludes rendering the conversation. Text sizes count UTF-8 bytes. Releasing cache keeps active, subscribed, unsaved and pending-review sessions and leaves disk history and backups intact.

- **Cross-Tab Search**: Type in the top search bar of the right panel.
  - `Enter` / `↓`: Jump to next match (auto-switches terminals and auto-expands matched file diffs / command cards).
  - `Shift+Enter` / `↑`: Jump to previous match.
  - `Esc`: Clear search query.
- **Files Tab**: Toggle between **Session** changes and full **Workspace** uncommitted Git diff, or click **Refresh**.
- **Terminals Tab**: Filter by **All / Running / Failed**, toggle **Word Wrap** vs horizontal scroll, **Expand All / Collapse All**, expand long multi-line commands inline, and one-click **Copy Command / Copy Output**.

### 4. Customizing Configuration (`cordis.patch.yml`)

Add a `config:` block under the `task-viz` entry in your profile's `cordis.patch.yml`:

```yaml
- id: task-viz
  name: 'dsh-plugin-task-viz'
  config:
    autoOpenOnReview: true
    headlessReviewPolicy: 'fail-fast'
    maxSteps: 12
    terminalMaxLines: 500
    enablePromptHook: true
```

## Installation

### Option A: Install prebuilt tarball from GitHub Releases (Recommended)

```bash
# Desktop profile
dsh plugin --profile desktop add https://github.com/Crushlyh/dsh-plugin-task-viz/releases/latest/download/dsh-plugin-task-viz.tgz

# Web profile
dsh plugin --profile web add https://github.com/Crushlyh/dsh-plugin-task-viz/releases/latest/download/dsh-plugin-task-viz.tgz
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

## File review and local storage

In **Files → Session**, expand a change to preview the current text, switch between unified and side-by-side views, or accept a file or hunk. Acceptance records a review decision locally. It leaves the Git index alone. Undo changes the working file after confirmation, and can remove a newly created file. If the content has changed, refresh and resolve the conflict manually. Accepted changes are protected. Later writes that could invalidate their positions disable undo.

The plugin saves originals for supported file tools (up to 512 KiB per file by default) under `<baseDir>/task-viz/baselines/<sessionId>/`. A `.backup` JSON file records the path and content immediately before each undo. A null `after` means the file was absent. These files can include private text and have no automatic expiry. Keep the data directory private. After closing DSH, archive or remove obsolete session data if you no longer need recovery.

Large, binary, truncated and unverified changes remain read-only. Older sessions without originals may fall back to Git. Shell operations can bypass the file hooks. Use Workspace for the broader Git view. The progress tab retains up to 100 timeline events and shows nested agents with their latest 20 touched paths.

## Configuration

| Key | Default | Description |
| :--- | :--- | :--- |
| `baseDir` | `DSH_HOME` or `~/.dsh` | Root folder for `task-viz/` snapshots, baselines and `artifacts/` |
| `maxSteps` | `12` | Maximum checklist items accepted by `update_steps` |
| `diffDebounceMs` | `300` | Debounce window for refreshing file diffs |
| `snapshotDebounceMs` | `600` | Debounce window for atomic JSON snapshot writes |
| `maxPatchBytes` | `204800` | Maximum inline diff patch size in bytes before truncation |
| `maxSnapshotBytes` | `524288` | Maximum file size in bytes eligible for pre-write snapshot diff |
| `terminalMaxLines` | `500` | Ring buffer line cap per terminal |
| `terminalMaxBytes` | `204800` | Ring buffer byte cap per terminal |
| `headlessReviewPolicy` | `'fail-fast'` | `'fail-fast'` or `'auto-approve'` when no UI/TTY exists |
| `autoOpenOnReview` | `true` | Auto-open the right sidebar Artifacts tab when a review gate triggers |
| `enablePromptHook` | `true` | Inject concise progress-reporting rules into system prompt |

### Memory and retention

- Command output shares the per-terminal budget (500 lines and 200 KiB by default). Each command stream retains up to 200 lines and 32 KiB. Older output expires first, while the latest 80 cards retain status and timing. Commands longer than 16,384 UTF-16 code units are shortened and cannot be copied from the card.
- Each session normally retains eight terminals, protecting running jobs. Diff previews share 2 MiB and the in-memory baseline cache holds up to 4 MiB per session. Other originals load from disk on demand. The limits apply to plugin history and previews.
- See the [roadmap](ROADMAP.md) for stress tests and host verification.

## Development & Verification

```bash
npm install
npm run typecheck
npm run build
npm test
npm run test:memory
```

## License

[MIT](LICENSE)
