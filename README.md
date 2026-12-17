# dsh-plugin-task-viz

Standalone Antigravity-style task execution visualization plugin for **DeepSeek Harness (`dsh`)**.

## Features

- **Inline Focus & Live Checklist**: Displays the active phase focus and expandable step checklist above the composer (`conversation.input.dock`) plus a quick header button (`conversation.session.header.utilities`).
- **4-in-1 Right Overview Tab (`sidebar.right.pane.tab`)**:
  1. **Progress & Subagents**: Live focus card, full step checklist, and subagent status tree.
  2. **Files Changed (Hybrid Diff)**: Tracks files touched during the session with debounced `git diff` (toggleable between Session-only and full Workspace), plus automatic pre-write snapshot unified diff for non-Git directories.
  3. **Artifacts & Review Gate**: Persists artifacts under `~/.dsh/artifacts/<sessionId>/` without polluting Git; `write_artifact(..., requestFeedback: true)` pauses execution until approved or rejected with feedback.
  4. **Terminals**: Fixed-capacity ring buffer (500 lines / 200 KB per terminal) with truncation counters.
- **Zero-Config Graceful Degradation**: Works across `web`, `desktop`, `cli` (compact stderr updates + TTY prompt), and `headless` (`fail-fast` or `auto-approve`).

## Installation

After building (`npm install && npm run build`):

```bash
dsh plugin --profile web add "D:\AGY_Projcet\dsh-plugin-task-viz"
# or for desktop profile:
dsh plugin --profile desktop add "D:\AGY_Projcet\dsh-plugin-task-viz"
```

## Configuration

| Key | Default | Description |
| :--- | :--- | :--- |
| `baseDir` | `~/.dsh` | Root folder for `task-viz/` snapshots and `artifacts/` |
| `maxSteps` | `12` | Maximum checklist items accepted by `update_steps` |
| `diffDebounceMs` | `300` | Debounce window for refreshing file diffs |
| `snapshotDebounceMs` | `250` | Debounce window for atomic JSON snapshot writes |
| `terminalMaxLines` | `500` | Ring buffer line cap per terminal |
| `terminalMaxBytes` | `204800` | Ring buffer byte cap per terminal |
| `headlessReviewPolicy` | `'fail-fast'` | `'fail-fast'` or `'auto-approve'` when no UI/TTY exists |
| `enablePromptHook` | `true` | Inject concise progress-reporting rules into system prompt |

## Development & Verification

```bash
npm install
npm run typecheck
npm run build
npm test
```
