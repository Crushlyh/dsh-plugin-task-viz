import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import type { ComponentType, ReactNode } from 'react'

export type StepStatus = 'pending' | 'in_progress' | 'done' | 'skipped' | 'failed'

export interface TaskStep {
  title: string
  status: StepStatus
}

export type ArtifactKind = 'plan' | 'walkthrough' | 'report' | 'diagram' | 'html'

export interface ArtifactMeta {
  id: string
  name: string
  kind: ArtifactKind
  summary: string
  userFacing: boolean
  requestFeedback: boolean
  path: string
  createdAt: number
  updatedAt: number
  reviewStatus?: 'pending' | 'approved' | 'rejected'
  reviewFeedback?: string
  resolvedAt?: number
  resolvedBy?: 'ui' | 'cli' | 'headless_policy'
}

export interface PendingReviewState {
  reviewId: string
  artifactId: string
  artifactName: string
  kind: ArtifactKind
  summary: string
  createdAt: number
}

export type FileDiffStatus = 'M' | 'A' | 'D' | 'R' | 'U'

export interface FileDiffEntry {
  path: string
  status: FileDiffStatus
  additions: number
  deletions: number
  patch: string
  truncated?: boolean
  binary?: boolean
  touchedBySession: boolean
  revision?: string
  accepted?: number[]
  conflict?: boolean
}

export type SubagentStatus = 'running' | 'waiting' | 'done' | 'failed' | 'cancelled'

export interface SubagentNode {
  taskId: string
  parentSessionId: string
  childSessionId?: string
  files?: string[]
  role: string
  status: SubagentStatus
  focus?: string
  startedAt: number
  updatedAt: number
  endedAt?: number
  error?: string
}

export type TerminalCommandStatus = 'running' | 'completed' | 'failed' | 'timed_out' | 'aborted'

export interface TerminalCommandEntry {
  id: string
  terminalId: string
  toolName: string
  description?: string
  command: string
  commandTruncated?: boolean
  cwd?: string
  status: TerminalCommandStatus
  exitCode?: number | null
  signal?: string | null
  timedOut?: boolean
  aborted?: boolean
  stdout: string[]
  stderr: string[]
  truncatedStdoutLines: number
  truncatedStderrLines: number
  startedAt: number
  endedAt?: number
  durationMs?: number
  error?: string
}

export interface TerminalSnapshot {
  terminalId: string
  title: string
  command?: string
  status: 'running' | 'exited'
  exitCode?: number
  lines: string[]
  truncatedLines: number
  entries?: TerminalCommandEntry[]
  truncatedEntries?: number
  updatedAt: number
}

export interface FocusState {
  text: string
  source: 'explicit' | 'derived' | 'idle'
  turnId?: string
  activeToolCount: number
  updatedAt: number
}

export type StepsAuthority = 'none' | 'tool-todo' | 'update_steps'

export interface FilesSnapshot {
  isGitRepo?: boolean
  mode: 'session' | 'workspace'
  touchedPaths: string[]
  entries: FileDiffEntry[]
  updatedAt: number
}

export type SnapshotView = 'summary' | 'files' | 'terminals' | 'full'

export interface SessionVizSnapshot {
  /** Only present on scoped wire snapshots. Omitted collections have a count instead. */
  view?: SnapshotView
  fileCount?: number
  commandCount?: number
  activity?: import('./activity.js').RunActivity
  version: 1
  sessionId: string
  workspaceRoot: string
  isGitRepo: boolean
  autoOpenOnReview?: boolean
  seq: number
  updatedAt: number
  focus: FocusState
  stepsAuthority: StepsAuthority
  steps: TaskStep[]
  subagents: SubagentNode[]
  files: FilesSnapshot
  artifacts: ArtifactMeta[]
  pendingReview: PendingReviewState | null
  terminals: TerminalSnapshot[]
}

export type VizDeltaEvent = { at?: number } & VizPayload

type VizPayload =
  | { sessionId: string; seq: number; type: 'counts.updated'; payload: {
      fileCount?: number
      isGitRepo?: boolean
      commandCount?: number
      command?: Pick<TerminalCommandEntry, 'status' | 'toolName'>
    } }
  | { sessionId: string; seq: number; type: 'focus.updated'; payload: FocusState }
  | {
      sessionId: string
      seq: number
      type: 'steps.updated'
      payload: { steps: TaskStep[]; authority: StepsAuthority }
    }
  | { sessionId: string; seq: number; type: 'subagent.upserted'; payload: SubagentNode }
  | { sessionId: string; seq: number; type: 'files.updated'; payload: FilesSnapshot }
  | { sessionId: string; seq: number; type: 'artifact.upserted'; payload: ArtifactMeta }
  | { sessionId: string; seq: number; type: 'review.changed'; payload: PendingReviewState | null }
  | {
      sessionId: string
      seq: number
      type: 'terminal.appended'
      payload: {
        terminalId: string
        removedTerminalIds?: string[]
        removedEntryIds?: string[]
        clearedOutputIds?: string[]
        title: string
        command?: string
        status: 'running' | 'exited'
        exitCode?: number
        truncatedEntries?: number
        lines: string[]
        truncatedLines: number
        updatedAt: number
      }
    }
  | {
      sessionId: string
      seq: number
      type: 'terminal.command.upserted'
      payload: {
        terminalId: string
        removedTerminalIds?: string[]
        removedEntryIds?: string[]
        clearedOutputIds?: string[]
        title: string
        command?: string
        status: 'running' | 'exited'
        exitCode?: number
        lines?: string[]
        truncatedLines?: number
        entry: TerminalCommandEntry
        truncatedEntries: number
        updatedAt: number
      }
    }

export interface UpdateFocusInput {
  focus: string
}

export interface UpdateStepsInput {
  steps: TaskStep[]
}

export interface WriteArtifactInput {
  name: string
  kind?: ArtifactKind
  content: string
  summary?: string
  userFacing?: boolean
  requestFeedback?: boolean
  overwrite?: boolean
}

export interface WriteArtifactResult {
  artifactId: string
  path: string
  approved: boolean
  feedback?: string
  resolvedBy?: 'ui' | 'cli' | 'headless_policy'
}

export type HeadlessReviewPolicy = 'fail-fast' | 'auto-approve'

export interface TaskVizConfig {
  baseDir?: string
  maxSteps?: number
  diffDebounceMs?: number
  snapshotDebounceMs?: number
  maxPatchBytes?: number
  maxSnapshotBytes?: number
  terminalMaxLines?: number
  terminalMaxBytes?: number
  headlessReviewPolicy?: HeadlessReviewPolicy
  autoOpenOnReview?: boolean
  enablePromptHook?: boolean
}

export interface ResolvedTaskVizConfig {
  baseDir: string
  maxSteps: number
  diffDebounceMs: number
  snapshotDebounceMs: number
  maxPatchBytes: number
  maxSnapshotBytes: number
  terminalMaxLines: number
  terminalMaxBytes: number
  headlessReviewPolicy: HeadlessReviewPolicy
  autoOpenOnReview: boolean
  enablePromptHook: boolean
}

/* ── Structural DSH Runtime & Client Contracts (aligned to 0.3.0-rc.1) ── */

export type DshHttpRequest = IncomingMessage
export type DshHttpResponse = ServerResponse

export interface DshSessionLike {
  id?: string
  sessionId?: string
  cwd?: string
  workspaceRoot?: string
  header?: { cwd?: string }
  workspace?: { root?: string; path?: string; cwd?: string }
  append?: (type: string, data: unknown) => void
}

export interface DshAgentLike {
  id?: string
  sessionId?: string
  cwd?: string
  workspaceRoot?: string
  session?: DshSessionLike
  ctx?: DshHostContext
}

export interface DshToolExec {
  callId?: string
  rootCallId?: string
  name: string
  arguments?: Record<string, unknown>
  agent?: DshAgentLike
  session?: DshSessionLike
  sessionId?: string
  turnId?: string
  cwd?: string
  signal?: AbortSignal
  deferContext?: (msg: unknown) => void
}

export interface DshToolResult {
  isError?: boolean
  value?: unknown
  content?: unknown
  additionalContexts?: unknown[]
}

export interface DshToolDefinition<TArgs = Record<string, unknown>, TOut = unknown> {
  name: string
  host?: 'independent' | string
  description: string
  parameters: Record<string, unknown>
  isConcurrencySafe?: (args: unknown) => boolean
  output?: {
    schema: Record<string, unknown>
    render?: (args: TArgs, value: TOut) => Array<{ type: 'text'; text: string }>
  }
  execute: (args: TArgs, exec?: DshToolExec) => Promise<TOut> | TOut
}

export type DshDefineTool = <TArgs = Record<string, unknown>, TOut = unknown>(
  def: DshToolDefinition<TArgs, TOut>,
) => DshToolDefinition<TArgs, TOut>

export interface DshWebServerService {
  register(route: {
    auth: 'required'
    kind: 'prefix' | 'exact'
    path: string
    handler: (req: DshHttpRequest, res: DshHttpResponse) => Promise<void> | void
  }): () => void
  registerUpgrade?(upgrade: {
    auth: 'required'
    path: string
    handler: (req: DshHttpRequest, socket: Duplex, head: Buffer) => void
  }): () => void
}

export interface DshConnectionService {
  admit(req: DshHttpRequest): unknown
}

export interface DshHostContext {
  tools: {
    register(tool: DshToolDefinition<any, any>): () => void
  }
  systemPrompt?: {
    getSectionOrder?(name: string): number
    section(def: {
      name: string
      order?: number
      replacement?: string
      retirement?: string
      text: string | ((context: unknown) => string)
    }): () => void
  }
  webServer?: DshWebServerService
  connection?: DshConnectionService
  logger?: {
    info?(...args: unknown[]): void
    warn?(...args: unknown[]): void
    error?(...args: unknown[]): void
  }
  on(event: string, listener: (...args: any[]) => unknown): () => void
  effect(fn: () => (() => void) | void, label?: string): () => void
  inject?(deps: string[], callback: (scoped: DshHostContext) => (() => void) | void): { dispose(): Promise<void> | void }
  get?(name: string): unknown
  provide?(name: string, value: unknown): void
}

export interface DshObservableSnapshot<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

export interface DshClientSessionHook {
  (): { id?: string; sessionId?: string } | undefined
}

export interface DshSlotRegistration {
  name: string
  id?: string
  key?: string
  order?: number
  registrant?: string
  label?: () => string
  inject?: (...args: any[]) => Record<string, unknown>
}

export interface DshClientContext {
  slots: {
    inject(slotName: string, factory: () => () => void): () => void
    register(def: DshSlotRegistration, Component: ComponentType<any>): () => void
  }
  sessions?: {
    current?: DshObservableSnapshot<{ id?: string; sessionId?: string } | undefined>
    get?(id: string): DshSessionLike | undefined
  }
  sidebarRightTabs?: {
    register(def: {
      id: string
      kind: string
      multiple?: boolean
      keepMounted?: boolean
      priority?: 'extension' | 'builtin' | 'fallback'
      title: (address: string) => string
      guide?: ReadonlyArray<{
        id: string
        order: number
        title: () => string
        description?: () => string
        icon?: ComponentType<{ size?: number }>
      }>
    }): () => void
  }
  sidebarRight?: {
    mounted?: DshObservableSnapshot<string | undefined>
    openTab(kind: string, options?: { params?: Record<string, unknown>; revealIfOpened?: boolean }): void
    isExpanded?(): boolean
  }
  effect(fn: () => (() => void) | void, label?: string): () => void
  inject(deps: string[], callback: (scoped: DshClientContext) => (() => void) | void): { dispose(): Promise<void> | void }
  get?(name: string): unknown
}

export interface InlineSlotProps {
  sessionId?: string
  session?: { id?: string; sessionId?: string }
  children?: ReactNode
}
