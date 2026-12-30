# dsh-plugin-task-viz

[English](README.md) | 简体中文

为 **DeepSeek Harness (`dsh`)** 打造的轻量任务可视化插件。

## 核心特性

- **内联焦点与实时步骤清单（`conversation.input.dock`）**：与输入框对齐展示当前执行焦点与可展开步骤清单，任务空闲时自动收起；并在会话顶栏提供快捷入口按钮（`conversation.session.header.utilities`）。
- **右侧四合一总览面板（`sidebar.right.pane.tab`）**，支持**跨 Tab 搜索**、命中计数（`1/N`）、`↑`/`↓`（`Enter` / `Shift+Enter`）跳转定位与 Diff 行高亮居中滚动：
  1. **进度（Progress）**：实时焦点 / 空闲状态卡、完整步骤清单（支持 `update_steps` 并兼容被动捕获 `todo_write`），以及基于 `subagent/start` 与 `subagent/end` 的实时子代理任务追踪。
  2. **文件变更（Files）**：混合 Diff 引擎，Git 仓库下支持“仅本会话”与“整个工作区”切换，非 Git 目录下自动启用写前快照对比，并支持过期 `workspaceRoot` 自动修复。
  3. **产物与审阅门禁（Artifacts）**：产物独立持久化至 `~/.dsh/artifacts/<sessionId>/` 不污染 Git 工作区；调用 `write_artifact(..., requestFeedback: true)` 可暂停执行等待用户在侧边栏“批准 / 拒绝并返回意见”；HTML 产物通过沙箱 `<iframe>` 安全预览。
  4. **终端（Terminals）**：固定容量环形缓冲区（单终端默认上限 `500` 行 / `200 KB`）并统计截断行数。
- **零配置多端降级**：自动适配 **Web**、**Electron Desktop**（`dsh-app://app/`）、**CLI**（精简 stderr 进度与 TTY 交互确认）以及 **Headless**（`fail-fast` / `auto-approve`）。

## 界面预览

下方三张图展示开发版的轻量侧栏，使用示例会话数据。安装正式版 1.0.0 时仍会看到旧布局。

| 进度 | 紧凑模式 | 设置与性能诊断 |
| :---: | :---: | :---: |
| ![进度与子代理](assets/screenshots/panel-progress.png) | ![窄屏深色布局](assets/screenshots/panel-dark.png) | ![按需加载与缓存诊断](assets/screenshots/panel-settings.png) |

开发版的[文件审阅面板](assets/screenshots/panel-files.png)默认平铺，点文件夹图标可按目录折叠。选择“待审阅”可继续处理尚未接受或仅接受部分变更的文件。增删行数随筛选更新，星号表示跳过了二进制或预览不完整的文件。接受进度按当前范围内可审阅的文件计算。搜索会临时显示跨目录结果，清空后恢复筛选和折叠状态。

### 1.0.0 界面

| 进度与内联步骤清单（Inline Dock） | 混合 Diff 与跨 Tab 搜索高亮 |
| :---: | :---: |
| ![进度与内联步骤清单](assets/screenshots/progress-inline-dock.png) | ![混合 Diff 与跨 Tab 搜索高亮](assets/screenshots/files-diff.png) |
| **产物预览与审阅门禁（Artifacts）** | **命令卡片式终端监控（Terminals）** |
| ![产物预览与审阅门禁](assets/screenshots/artifacts-review.png) | ![命令卡片式终端监控](assets/screenshots/terminals-cards.png) |

## 使用指南

### 1. 界面入口位置

- **内联焦点栏（`conversation.input.dock`）**：任务执行期间自动出现在输入框上方，展示当前焦点、可展开步骤清单（`步骤 X/Y`）或黄色待审阅提示；空闲时自动收起。
- **顶栏快捷按钮（`conversation.session.header.utilities`）**：点击会话右上角的 **`Task Viz`** 按钮即可随时打开总览面板。
- **右侧四合一总览面板（`sidebar.right.pane.tab`）**：集成**进度**、**文件变更**、**Artifacts**、**终端**四个视图；触发审阅门禁时默认自动切换至 Artifacts（可通过 `autoOpenOnReview: false` 关闭）。

### 2. Agent 工具与自动被动采集

在 **`standard`** 或 **`cordis`** Agent 预设下，插件会自动向模型注册以下 3 个工具（开启 `enablePromptHook: true` 时附带简洁汇报指引）：

#### `update_focus` — 更新当前执行焦点（3–8 词）
```json
{
  "focus": "重构终端命令卡片流与 Diff 引擎"
}
```

#### `update_steps` — 发布完整有序步骤清单（默认上限 12 步）
```json
{
  "steps": [
    { "title": "分析 ops_bash 返回结构", "status": "done" },
    { "title": "重构 TerminalsTab 命令卡片流", "status": "in_progress" },
    { "title": "运行 typecheck、build 与测试", "status": "pending" }
  ]
}
```
支持状态：`pending`、`in_progress`、`done`、`skipped`、`failed`。

#### `write_artifact` — 输出结构化交付物与人工审阅门禁
```json
{
  "name": "implementation_plan.md",
  "kind": "plan",
  "summary": "终端命令卡片流重构与输出采集修复方案。",
  "content": "# 实施方案\n\n...",
  "requestFeedback": true
}
```
支持类型：`plan`、`walkthrough`、`report`、`diagram`、`html`（HTML 在无 `allow-same-origin` 的沙箱 `<iframe>` 中渲染）。当 `requestFeedback: true` 时会暂停执行，等待用户在右侧面板点击**批准继续**或**退回修改**并附带反馈意见。

即使模型不主动调用上述工具，插件也会自动被动采集：
- 基于工具调用推导的默认焦点。
- 被动兼容 `todo_write` 步骤清单（一旦调用 `update_steps` 即以 `update_steps` 为准）。
- 会话按首次写入前的内容对比，Git 工作区支持中文、空格路径与会话中途 `git init`。
- 实时子代理任务（`subagent/start` & `subagent/end`）及秒级递增耗时。
- 终端命令（`ops_bash`、`bash`、`pwsh` 等）结构化卡片，含 `stdout`/`stderr` 分层、退出码与耗时。

### 3. 常用交互与快捷键

开发版右上角的调节按钮可切换按需加载、标签数量和紧凑布局。设置保存在当前客户端。默认仅传输进度、审阅信息和计数，打开文件或终端时加载相应内容。跨面板搜索需要两类详情，文件搜索最多定位前 1,000 处匹配。较长的统一差异视图只渲染当前可见区域附近的行，复制完整预览请用「复制 Patch」。

性能诊断只在打开设置、刷新或释放缓存时读取。首个快照耗时从订阅开始计算，不包含完整聊天记录渲染。终端、文件预览和原文缓存按文本字节统计。释放空闲缓存会保留活动、待审阅、仍有订阅或未完成保存的会话，不删除磁盘历史与备份。

- **跨 Tab 搜索**：在右侧面板顶部搜索框输入关键词：
  - `Enter` / `↓`：跳到下一处命中（自动展开目标文件 Diff / 命令卡片，并自动跨终端切换）。
  - `Shift+Enter` / `↑`：跳到上一处命中。
  - `Esc`：清空搜索。
- **文件变更 Tab**：在**本会话改动**与**全工作区**（Git 仓库）之间切换，支持手动**刷新**。
- **终端 Tab**：支持**全部 / 运行中 / 失败**筛选、**自动换行**（默认横向滚动）、**全部展开 / 全部折叠**、长命令折叠展开以及一键**复制命令 / 复制输出**。

### 4. 在 `cordis.patch.yml` 中覆盖配置

在对应 profile 的 `cordis.patch.yml` 里为 `task-viz` 添加 `config:` 即可：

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

## 安装方式

### 方式一：通过 GitHub Releases 预编译包安装（推荐）

```bash
# Desktop 配置
dsh plugin --profile desktop add https://github.com/Crushlyh/dsh-plugin-task-viz/releases/latest/download/dsh-plugin-task-viz.tgz

# Web 配置
dsh plugin --profile web add https://github.com/Crushlyh/dsh-plugin-task-viz/releases/latest/download/dsh-plugin-task-viz.tgz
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

## 文件审阅与本地存储

在「文件变更 → 本会话改动」展开文件，可预览当前文本，切换统一或分栏对比，按文件或代码块接受、撤销。接受只记录审阅结果，不会暂存或提交文件。确认撤销会改写工作区，也可能移除本次新增的文件。文件内容已改变时，请刷新并手动处理冲突。已接受的内容受保护，后续写入可能改变代码块位置时会禁用撤销。

插件会把支持的文件工具写入前的原文保存在 `<baseDir>/task-viz/baselines/<sessionId>/`，默认每个文件最多 512 KiB。撤销前会生成 `.backup` 备份，JSON 中的 `path` 是文件路径，`after` 是撤销前的内容，值为 `null` 表示当时文件不存在。原文和备份可能包含私密内容，不会自动过期。请妥善保护数据目录，确认无需恢复后可在关闭 DSH 的情况下归档或清理旧会话数据。

超限、二进制、预览被截断或缺少可核验版本的文件仅供查看。旧会话缺少原文时可能回退到 Git 对比。Shell 命令可能绕过文件工具采集，可切换到 Git 工作区查看。进度页保留最近 100 条时间线事件，子代理树显示每个任务最近涉及的 20 个路径。

## 配置项

| 配置键 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `baseDir` | `DSH_HOME` 或 `~/.dsh` | `task-viz/` 快照、写前基线与 `artifacts/` 的存储根目录 |
| `maxSteps` | `12` | `update_steps` 允许的最大步骤数 |
| `diffDebounceMs` | `300` | 文件变更 Diff 刷新的防抖窗口（ms） |
| `snapshotDebounceMs` | `600` | JSON 快照原子落盘的防抖窗口（ms） |
| `maxPatchBytes` | `204800` | 单文件内联 Diff Patch 截断上限（字节） |
| `maxSnapshotBytes` | `524288` | 写前快照对比允许的最大单文件体积（字节） |
| `terminalMaxLines` | `500` | 单终端环形缓冲区最大保留行数 |
| `terminalMaxBytes` | `204800` | 单终端环形缓冲区最大字节数 |
| `headlessReviewPolicy` | `'fail-fast'` | 无 UI / TTY 时的默认审阅策略（`'fail-fast'` 或 `'auto-approve'`） |
| `autoOpenOnReview` | `true` | 触发审阅门禁时是否自动打开右侧 Artifacts 面板 |
| `enablePromptHook` | `true` | 是否向系统提示词注入简洁的任务进度汇报指引 |

### 内存与历史保留

- 每个终端的所有命令共享输出上限，默认保留 500 行、200 KiB。单条命令的标准输出和错误输出各保留最多 200 行、32 KiB。达到上限会清理旧输出，最近 80 张命令卡片仍显示状态和耗时。超长命令只显示前 16,384 个 UTF-16 代码单元，并禁用复制命令。
- 每个会话通常保留 8 个终端，运行中的终端受保护。文件预览正文共用 2 MiB，写前基线的内存缓存共用 4 MiB，其余原文从磁盘按需读取。超限时文件列表会提示预览受限。
- [稳定版路线图](ROADMAP.md) 包含压力测试与真实宿主验收项。

## 开发与校验

```bash
npm install
npm run typecheck
npm run build
npm test
npm run test:memory
```

## 开源协议

[MIT](LICENSE)
