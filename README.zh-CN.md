# dsh-plugin-task-viz

[English](README.md) | 简体中文

为 **DeepSeek Harness (`dsh`)** 打造的 Antigravity 风格独立任务执行可视化插件。

## 核心特性

- **内联焦点与实时步骤清单（`conversation.input.dock`）**：与输入框对齐展示当前执行焦点与可展开步骤清单，任务空闲时自动收起；并在会话顶栏提供快捷入口按钮（`conversation.session.header.utilities`）。
- **右侧四合一总览面板（`sidebar.right.pane.tab`）**，支持**跨 Tab 搜索**、命中计数（`1/N`）、`↑`/`↓`（`Enter` / `Shift+Enter`）跳转定位与 Diff 行高亮居中滚动：
  1. **进度（Progress）**：实时焦点 / 空闲状态卡、完整步骤清单（支持 `update_steps` 并兼容被动捕获 `todo_write`），以及基于 `subagent/start` 与 `subagent/end` 的实时子代理任务追踪。
  2. **文件变更（Files）**：混合 Diff 引擎，Git 仓库下支持“仅本会话”与“整个工作区”切换，非 Git 目录下自动启用写前快照对比，并支持过期 `workspaceRoot` 自动修复。
  3. **产物与审阅门禁（Artifacts）**：产物独立持久化至 `~/.dsh/artifacts/<sessionId>/` 不污染 Git 工作区；调用 `write_artifact(..., requestFeedback: true)` 可暂停执行等待用户在侧边栏“批准 / 拒绝并返回意见”；HTML 产物通过沙箱 `<iframe>` 安全预览。
  4. **终端（Terminals）**：固定容量环形缓冲区（单终端默认上限 `500` 行 / `200 KB`）并统计截断行数。
- **零配置多端降级**：自动适配 **Web**、**Electron Desktop**（`dsh-app://app/`）、**CLI**（精简 stderr 进度与 TTY 交互确认）以及 **Headless**（`fail-fast` / `auto-approve`）。

## 安装方式

### 方式一：通过 GitHub Releases 预编译包安装（推荐）

```bash
# Desktop 配置
dsh plugin --profile desktop add https://github.com/Crushlyh/dsh-plugin-task-viz/releases/download/v0.1.1/dsh-plugin-task-viz-0.1.1.tgz

# Web 配置
dsh plugin --profile web add https://github.com/Crushlyh/dsh-plugin-task-viz/releases/download/v0.1.1/dsh-plugin-task-viz-0.1.1.tgz
```

### 方式二：直接从 GitHub 安装

`package.json` 已内置 `"prepare": "npm run build"`，从 Git 源安装时会自动完成构建：

```bash
dsh plugin --profile desktop add github:Crushlyh/dsh-plugin-task-viz
```

### 方式三：本地克隆编译安装

```bash
git clone https://github.com/Crushlyh/dsh-plugin-task-viz.git
cd dsh-plugin-task-viz
npm install
npm run build
dsh plugin --profile desktop add .
```

## 与 `dsh-ops`（`ops-ptc` 预设）兼容性说明

如果你的环境启用了 `dsh-ops` 且当前会话或默认 Agent 预设为 **`ops-ptc`**，`dsh-ops` 会启用工具面锁定（仅保留 `run_code` 与 `ops_*` 目录发现接口），默认会屏蔽未接入目录的第三方工具（`update_focus`、`update_steps`、`write_artifact`）以及原生 Bash / PowerShell 终端工具。

如需开箱即用体验全部可视化工具与终端采集功能，请将 Agent 预设切换为 **`standard`** 或 **`cordis`**（或通过 `dsh-ops` 的 `toolIndexFile` 显式注册宿主工具）。

## 配置项

| 配置键 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `baseDir` | `~/.dsh` | `task-viz/` 快照与 `artifacts/` 存储根目录 |
| `maxSteps` | `12` | `update_steps` 允许的最大步骤数 |
| `diffDebounceMs` | `300` | 文件变更 Diff 刷新的防抖窗口（ms） |
| `snapshotDebounceMs` | `250` | JSON 快照原子落盘的防抖窗口（ms） |
| `maxPatchBytes` | `204800` | 单文件内联 Diff Patch 截断上限（字节） |
| `maxSnapshotBytes` | `524288` | 写前快照对比允许的最大单文件体积（字节） |
| `terminalMaxLines` | `500` | 单终端环形缓冲区最大保留行数 |
| `terminalMaxBytes` | `204800` | 单终端环形缓冲区最大字节数 |
| `headlessReviewPolicy` | `'fail-fast'` | 无 UI / TTY 时的默认审阅策略（`'fail-fast'` 或 `'auto-approve'`） |
| `autoOpenOnReview` | `true` | 触发审阅门禁时是否自动打开右侧 Artifacts 面板 |
| `enablePromptHook` | `true` | 是否向系统提示词注入简洁的任务进度汇报指引 |

## 开发与校验

```bash
npm install
npm run typecheck
npm run build
npm test
```

## 开源协议

[MIT](LICENSE)
