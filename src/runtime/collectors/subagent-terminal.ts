import { randomUUID } from 'node:crypto'
import type {
  DshHostContext,
  DshToolExec,
  DshToolResult,
  SubagentStatus,
  TaskStep,
  TerminalCommandEntry,
  TerminalCommandStatus,
} from '../../shared/types.js'
import { extractStepTitle, normalizeStepStatus } from '../step-utils.js'
import { trimCommandStream, type TaskVizStore } from '../store.js'
import { resolveSessionCwd } from '../session-cwd.js'
import type { HybridDiffEngine } from './diff-engine.js'
import { deriveFallbackFocus } from './focus-fallback.js'

const MUTATING_FILE_TOOLS = new Set([
  'write',
  'write_file',
  'edit',
  'edit_file',
  'apply_patch',
  'str_replace_editor',
  'ops_write_file',
  'ops_edit_file',
  'ops_replace',
  'ops_batch',
  'delete_file',
  'move_file',
  'rename_file',
  'ops_delete_file',
  'ops_move_file',
])

const SHELL_TOOLS = new Set([
  'bash',
  'pwsh',
  'shell',
  'terminal_send',
  'terminal_read',
  'user_terminal_read',
  'job_output',
  'run_command',
  'ops_bash',
  'ops_pwsh',
  'bash_persistent',
  'pwsh_persistent',
])

const SUBAGENT_TOOLS = new Set(['subagent', 'subagent_fork'])

const TODO_TOOLS = new Set([
  'todo_write',
  'todowrite',
  'write_todos',
  'update_todo',
  'update_todos',
  'set_todos',
  'ops_todo_write',
])

const VIZ_SELF_TOOLS = new Set(['update_focus', 'update_steps', 'write_artifact'])

export function resolveSessionId(execOrPayload: unknown): string {
  const obj = execOrPayload as Record<string, unknown> | undefined
  if (!obj) return 'default'

  const agent = obj['agent'] as Record<string, unknown> | undefined
  const session = (obj['session'] ?? agent?.['session']) as Record<string, unknown> | undefined
  const candidates = [
    obj['sessionId'],
    session?.['id'],
    session?.['sessionId'],
    agent?.['sessionId'],
  ]
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim() !== '') return c.trim()
  }
  return 'default'
}

function extractFilePaths(tool: string, args?: Record<string, unknown>): string[] {
  const paths = new Set<string>()
  function collect(input: unknown, depth: number) {
    if (!input || typeof input !== 'object' || depth > 3) return
    const obj = input as Record<string, unknown>
    const name = obj.name ?? obj.tool ?? obj.toolName
    if (tool === 'ops_batch' && typeof name === 'string' && !MUTATING_FILE_TOOLS.has(name)) return
    if (obj.command === 'view') return
    for (const key of ['path', 'file_path', 'filePath', 'target', 'Path', 'from', 'to', 'source',
      'destination', 'oldPath', 'newPath', 'old_path', 'new_path']) {
      const val = obj[key]
      if (typeof val === 'string' && val.trim()) paths.add(val.trim())
    }
    for (const key of ['items', 'operations', 'calls', 'edits']) {
      const list = obj[key]
      if (Array.isArray(list)) for (const row of list) collect(row, depth + 1)
    }
    for (const key of ['arguments', 'args']) collect(obj[key], depth + 1)
    for (const key of ['patch', 'input', 'patchText']) {
      const patch = obj[key]
      if (typeof patch !== 'string') continue
      for (const m of patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)) {
        paths.add(m[1]!.trim())
      }
    }
  }
  collect(args, 0)
  return [...paths]
}

function extractShellCommand(args?: Record<string, unknown>): string | undefined {
  if (!args) return undefined
  for (const key of ['command', 'CommandLine', 'cmd', 'script', 'input', 'scriptPath']) {
    const val = args[key]
    if (typeof val === 'string' && val.trim() !== '') return val.trim()
  }
  return undefined
}

function extractShellDescription(args?: Record<string, unknown>): string | undefined {
  if (!args) return undefined
  for (const key of ['description', 'label', 'title']) {
    const val = args[key]
    if (typeof val === 'string' && val.trim() !== '') return clipSingleLine(val, 120)
  }
  return undefined
}

function extractShellCwd(args?: Record<string, unknown>, fallback?: string): string | undefined {
  if (args) {
    for (const key of ['workdir', 'cwd', 'workingDirectory']) {
      const val = args[key]
      if (typeof val === 'string' && val.trim() !== '') return val.trim()
    }
  }
  return fallback && fallback.trim() !== '' ? fallback.trim() : undefined
}

function extractShellTerminalId(args?: Record<string, unknown>): string {
  if (args) {
    for (const key of ['terminalId', 'jobId']) {
      const val = args[key]
      if (typeof val === 'string' && val.trim() !== '') return val.trim()
    }
  }
  return 'shell-main'
}

function readStreamField(val: unknown): string {
  if (typeof val === 'string') return val
  if (val && typeof val === 'object') {
    const text = (val as Record<string, unknown>)['text']
    if (typeof text === 'string') return text
  }
  return ''
}

function extractContentBlockText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (block && typeof block === 'object') {
      const rec = block as Record<string, unknown>
      if (rec['type'] === 'text' && typeof rec['text'] === 'string') {
        parts.push(rec['text'])
      }
    }
  }
  return parts.join('\n')
}

interface ExtractedTerminalOutcome {
  stdout: string
  stderr: string
  exitCode?: number | null
  signal?: string | null
  timedOut?: boolean
  aborted?: boolean
  durationMs?: number
  cwd?: string
  error?: string
  status: TerminalCommandStatus
}

function extractTerminalOutcome(result?: DshToolResult): ExtractedTerminalOutcome {
  let stdout = ''
  let stderr = ''
  let exitCode: number | null | undefined
  let signal: string | null | undefined
  let timedOut = false
  let aborted = false
  let durationMs: number | undefined
  let cwd: string | undefined
  let error: string | undefined
  let rawStatus: string | undefined

  const val = result?.value
  if (typeof val === 'string') {
    stdout = val
  } else if (val && typeof val === 'object') {
    const rec = val as Record<string, unknown>
    if (typeof rec['status'] === 'string') rawStatus = rec['status']
    if (typeof rec['exitCode'] === 'number' || rec['exitCode'] === null) {
      exitCode = rec['exitCode'] as number | null
    } else if (typeof rec['code'] === 'number') {
      exitCode = rec['code']
    }
    if (typeof rec['signal'] === 'string' || rec['signal'] === null) {
      signal = rec['signal'] as string | null
    }
    if (rec['timedOut'] === true) timedOut = true
    if (rec['aborted'] === true || rec['cancelled'] === true) aborted = true

    const diag = rec['diagnostics'] as Record<string, unknown> | undefined
    if (typeof diag?.['durationMs'] === 'number') {
      durationMs = diag['durationMs']
    } else if (typeof rec['durationMs'] === 'number') {
      durationMs = rec['durationMs']
    }

    if (typeof rec['cwd'] === 'string' && rec['cwd'].trim()) cwd = rec['cwd'].trim()
    else if (typeof rec['resolvedFrom'] === 'string' && rec['resolvedFrom'].trim()) {
      cwd = rec['resolvedFrom'].trim()
    }

    const failure = rec['failure'] as Record<string, unknown> | undefined
    if (typeof rec['error'] === 'string' && rec['error'].trim()) {
      error = rec['error'].trim()
    } else if (typeof failure?.['message'] === 'string' && failure['message'].trim()) {
      error = failure['message'].trim()
    }

    stdout = readStreamField(rec['stdout'])
    stderr = readStreamField(rec['stderr'])
    if (!stdout && typeof rec['output'] === 'string') {
      stdout = rec['output']
    }
    if (!stdout && rec['kind'] === 'background' && typeof rec['jobId'] === 'string') {
      const label = typeof rec['label'] === 'string' && rec['label'].trim() ? `: ${rec['label'].trim()}` : ''
      stdout = `[background job ${rec['jobId']}${label}]`
    }
  }

  if (!stdout && !stderr) {
    const fallback = extractContentBlockText(result?.content)
    if (fallback) {
      if (result?.isError) stderr = fallback
      else stdout = fallback
    }
  }

  let status: TerminalCommandStatus = 'completed'
  if (timedOut) status = 'timed_out'
  else if (aborted) status = 'aborted'
  else if (
    result?.isError ||
    (typeof exitCode === 'number' && exitCode !== 0) ||
    Boolean(error) ||
    rawStatus === 'failed'
  ) {
    status = 'failed'
  }

  return {
    stdout,
    stderr,
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(signal !== undefined ? { signal } : {}),
    ...(timedOut ? { timedOut: true } : {}),
    ...(aborted ? { aborted: true } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(cwd ? { cwd } : {}),
    ...(error ? { error } : {}),
    status,
  }
}

function parseTodoWriteArgs(args?: Record<string, unknown>): TaskStep[] | null {
  const list = args?.['todos'] ?? args?.['items'] ?? args?.['steps']
  if (!Array.isArray(list)) return null

  const out: TaskStep[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const title = extractStepTitle(rec, ['content', 'title', 'text', 'subject', 'label', 'description'])
    if (!title) continue
    out.push({
      title,
      status: normalizeStepStatus(rec['status']) ?? 'pending',
    })
  }
  return out
}

function clipSingleLine(raw: string, maxLen: number): string {
  const single = raw.replace(/\s+/g, ' ').trim()
  if (single.length <= maxLen) return single
  return `${single.slice(0, maxLen - 1)}…`
}

function extractSubagentPromptMeta(args?: Record<string, unknown>): { role?: string; focus?: string } {
  if (!args) return {}
  let role: string | undefined
  for (const key of ['role', 'agent', 'preset', 'name']) {
    const v = args[key]
    if (typeof v === 'string' && v.trim()) {
      role = clipSingleLine(v, 48)
      break
    }
  }
  let focus: string | undefined
  for (const key of ['description', 'title', 'prompt', 'task']) {
    const v = args[key]
    if (typeof v === 'string' && v.trim()) {
      focus = clipSingleLine(v, 120)
      break
    }
  }
  return {
    ...(role ? { role } : {}),
    ...(focus ? { focus } : {}),
  }
}

function extractAssistantPreview(msg: unknown): string | undefined {
  if (!msg) return undefined
  if (typeof msg === 'string') {
    const trimmed = clipSingleLine(msg, 160)
    return trimmed || undefined
  }
  if (typeof msg !== 'object') return undefined
  const rec = msg as Record<string, unknown>
  if (typeof rec['text'] === 'string' && rec['text'].trim()) {
    return clipSingleLine(rec['text'], 160)
  }
  const content = rec['content']
  if (typeof content === 'string' && content.trim()) {
    return clipSingleLine(content, 160)
  }
  if (Array.isArray(content)) {
    const parts: string[] = []
    for (const part of content) {
      if (part && typeof part === 'object') {
        const text = (part as Record<string, unknown>)['text']
        if (typeof text === 'string' && text.trim()) parts.push(text)
      }
    }
    const joined = clipSingleLine(parts.join(' '), 160)
    return joined || undefined
  }
  return undefined
}

function mapStopReasonToStatus(stopReason: unknown): SubagentStatus {
  const s = typeof stopReason === 'string' ? stopReason : ''
  if (/abort|cancel/i.test(s)) return 'cancelled'
  if (/error|fail|timeout/i.test(s)) return 'failed'
  return 'done'
}

function mapSubagentStatus(eventType: string, rawStatus: unknown): SubagentStatus {
  const combined = `${eventType} ${typeof rawStatus === 'string' ? rawStatus : ''}`.toLowerCase()
  if (/abort|cancel/.test(combined)) return 'cancelled'
  if (/fail|error|timeout/.test(combined)) return 'failed'
  if (combined.includes('subagent/end') || combined.includes('done') || combined.includes('complete') || combined.includes('finish')) return 'done'
  if (combined.includes('wait') || combined.includes('pause') || combined.includes('idle')) return 'waiting'
  return 'running'
}

export function installLifecycleCollectors(
  ctx: DshHostContext,
  store: TaskVizStore,
  diffEngine: HybridDiffEngine,
): void {
  const pendingSubagents = new Map<string, Array<{ role?: string; focus?: string; createdAt: number }>>()
  const PENDING_TTL_MS = 60_000

  interface InflightShellEntry {
    sessionId: string
    terminalId: string
    toolName: string
    entry: TerminalCommandEntry
  }
  const inflightByCallId = new Map<string, InflightShellEntry>()
  const inflightFallbackQueues = new Map<string, string[]>()

  function abortInflightShells(sessionId: string): void {
    const now = Date.now()
    for (const [key, item] of inflightByCallId) {
      if (item.sessionId !== sessionId) continue
      inflightByCallId.delete(key)
      const qKey = `${item.sessionId}:${item.toolName}`
      const q = inflightFallbackQueues.get(qKey)
      if (q) {
        const nextQ = q.filter((id) => id !== key)
        if (nextQ.length > 0) inflightFallbackQueues.set(qKey, nextQ)
        else inflightFallbackQueues.delete(qKey)
      }
      store.upsertTerminalCommand(sessionId, {
        terminalId: item.terminalId,
        title: item.toolName,
        entry: {
          ...item.entry,
          status: 'aborted',
          aborted: true,
          endedAt: now,
          durationMs: Math.max(0, now - item.entry.startedAt),
        },
      })
    }
  }

  function pruneAndGetQueue(sessionId: string) {
    const now = Date.now()
    const list = (pendingSubagents.get(sessionId) ?? []).filter((x) => now - x.createdAt <= PENDING_TTL_MS)
    if (list.length > 0) pendingSubagents.set(sessionId, list)
    else pendingSubagents.delete(sessionId)
    return list
  }

  ctx.effect(() => {
    const offPre = ctx.on('tools/pre-execute', async (exec: DshToolExec, next: () => Promise<unknown>) => {
      try {
        const toolName = exec?.name
        if (toolName && !VIZ_SELF_TOOLS.has(toolName)) {
          const sessionId = resolveSessionId(exec)
          const workspaceRoot = await resolveSessionCwd(ctx, sessionId, exec)
          await store.ensureHydrated(sessionId, workspaceRoot)
          store.recordToolStart(
            sessionId,
            deriveFallbackFocus(toolName, exec.arguments),
            exec.turnId,
            workspaceRoot,
          )

          if (SUBAGENT_TOOLS.has(toolName)) {
            const meta = extractSubagentPromptMeta(exec.arguments)
            const queue = pruneAndGetQueue(sessionId)
            queue.push({ ...meta, createdAt: Date.now() })
            pendingSubagents.set(sessionId, queue)
          }

          if (MUTATING_FILE_TOOLS.has(toolName)) {
            for (const targetPath of extractFilePaths(toolName, exec.arguments)) {
              await diffEngine.capturePreWriteBaseline(sessionId, workspaceRoot, targetPath)
            }
          } else if (SHELL_TOOLS.has(toolName)) {
            const callId = typeof exec.callId === 'string' && exec.callId.trim() ? exec.callId.trim() : undefined
            const entryId = callId ?? randomUUID()
            const terminalId = extractShellTerminalId(exec.arguments)
            const command = extractShellCommand(exec.arguments) ?? toolName
            const description = extractShellDescription(exec.arguments)
            const cwd = extractShellCwd(exec.arguments, workspaceRoot)
            const startedAt = Date.now()
            const entry: TerminalCommandEntry = {
              id: entryId,
              terminalId,
              toolName,
              ...(description ? { description } : {}),
              command,
              ...(cwd ? { cwd } : {}),
              status: 'running',
              stdout: [],
              stderr: [],
              truncatedStdoutLines: 0,
              truncatedStderrLines: 0,
              startedAt,
            }
            const saved = store.upsertTerminalCommand(sessionId, { terminalId, title: toolName, entry })
            inflightByCallId.set(entryId, { sessionId, terminalId, toolName, entry: saved })
            if (!callId) {
              const qKey = `${sessionId}:${toolName}`
              const q = inflightFallbackQueues.get(qKey) ?? []
              q.push(entryId)
              inflightFallbackQueues.set(qKey, q)
            }
          }
        }
      } catch {
        // Never block or fail host tool execution from visualization observer errors
      }
      return next()
    })

    const offPost = ctx.on(
      'tools/post-execute',
      async (exec: DshToolExec, result: DshToolResult, next: () => Promise<unknown>) => {
        const downstream = await next()
        try {
          const toolName = exec?.name
          if (!toolName || VIZ_SELF_TOOLS.has(toolName)) {
            return downstream
          }

          const sessionId = resolveSessionId(exec)
          const workspaceRoot = await resolveSessionCwd(ctx, sessionId, exec)
          store.adjustActiveToolCount(sessionId, -1)

          if (!result?.isError && TODO_TOOLS.has(toolName.toLowerCase())) {
            const mapped = parseTodoWriteArgs(exec.arguments)
            if (mapped) {
              store.setSteps(sessionId, mapped, 'tool-todo', workspaceRoot, exec.turnId)
            }
          }

          if (MUTATING_FILE_TOOLS.has(toolName)) {
            if (!result?.isError) {
              for (const targetPath of extractFilePaths(toolName, exec.arguments)) {
                await diffEngine.recordWrite(sessionId, workspaceRoot, targetPath)
              }
            }
          } else if (SHELL_TOOLS.has(toolName)) {
            const callId = typeof exec.callId === 'string' && exec.callId.trim() ? exec.callId.trim() : undefined
            let inflight: InflightShellEntry | undefined
            if (callId) {
              inflight = inflightByCallId.get(callId)
              if (inflight) inflightByCallId.delete(callId)
            } else {
              const qKey = `${sessionId}:${toolName}`
              const q = inflightFallbackQueues.get(qKey)
              const fallbackId = q?.shift()
              if (q && q.length === 0) inflightFallbackQueues.delete(qKey)
              if (fallbackId) {
                inflight = inflightByCallId.get(fallbackId)
                if (inflight) inflightByCallId.delete(fallbackId)
              }
            }

            const terminalId = inflight?.terminalId ?? extractShellTerminalId(exec.arguments)
            const command = inflight?.entry.command ?? extractShellCommand(exec.arguments) ?? toolName
            const description = inflight?.entry.description ?? extractShellDescription(exec.arguments)
            const outcome = extractTerminalOutcome(result)
            const cwd = outcome.cwd ?? inflight?.entry.cwd ?? extractShellCwd(exec.arguments, workspaceRoot)
            const startedAt = inflight?.entry.startedAt ?? Date.now()
            const endedAt = Date.now()
            const durationMs = outcome.durationMs ?? Math.max(0, endedAt - startedAt)
            const stdoutTrimmed = trimCommandStream(outcome.stdout)
            const stderrTrimmed = trimCommandStream(outcome.stderr)

            const settledEntry: TerminalCommandEntry = {
              id: inflight?.entry.id ?? callId ?? randomUUID(),
              terminalId,
              toolName,
              ...(description ? { description } : {}),
              command,
              ...(cwd ? { cwd } : {}),
              ...(inflight?.entry.commandTruncated ? { commandTruncated: true } : {}),
              status: outcome.status,
              ...(outcome.exitCode !== undefined ? { exitCode: outcome.exitCode } : {}),
              ...(outcome.signal !== undefined ? { signal: outcome.signal } : {}),
              ...(outcome.timedOut ? { timedOut: true } : {}),
              ...(outcome.aborted ? { aborted: true } : {}),
              stdout: stdoutTrimmed.lines,
              stderr: stderrTrimmed.lines,
              truncatedStdoutLines: stdoutTrimmed.truncatedLines,
              truncatedStderrLines: stderrTrimmed.truncatedLines,
              startedAt,
              endedAt,
              durationMs,
              ...(outcome.error ? { error: outcome.error } : {}),
            }

            store.upsertTerminalCommand(sessionId, {
              terminalId,
              title: toolName,
              entry: settledEntry,
            })
            diffEngine.scheduleRefresh(sessionId, workspaceRoot)
          }
        } catch {
          // Never corrupt or fail host tool results from visualization observer errors
        }

        return downstream
      },
    )

    const offSessionEvent = ctx.on('session/event', (sessionOrPayload: unknown, maybeEvent?: unknown) => {
      const event = (maybeEvent ?? sessionOrPayload) as Record<string, unknown> | undefined
      if (!event || typeof event !== 'object') return

      const sessionId = resolveSessionId(maybeEvent ? { session: sessionOrPayload } : event)
      const type = typeof event['type'] === 'string' ? event['type'] : ''
      const data = (event['data'] as Record<string, unknown> | undefined) ?? event

      if (type === 'turn/end') {
        abortInflightShells(sessionId)
        pendingSubagents.delete(sessionId)
        store.markTurnIdle(sessionId)
        return
      }

      if (type.startsWith('subagent/')) {
        const taskId = String(data['taskId'] ?? data['id'] ?? data['childSessionId'] ?? '')
        if (!taskId) return
        const status = mapSubagentStatus(type, data['status'])
        const now = Date.now()
        store.upsertSubagent(sessionId, {
          taskId,
          parentSessionId: sessionId,
          ...(typeof data['childSessionId'] === 'string' ? { childSessionId: data['childSessionId'] } : {}),
          role: typeof data['role'] === 'string' ? data['role'] : 'Subagent',
          status,
          ...(typeof data['focus'] === 'string' ? { focus: data['focus'] } : {}),
          startedAt: typeof data['startedAt'] === 'number' ? data['startedAt'] : now,
          updatedAt: now,
          ...(status === 'running' || status === 'waiting' ? {} : { endedAt: now }),
          ...(typeof data['error'] === 'string' ? { error: data['error'] } : {}),
        })
      }
    })

    const offSubagentStart = ctx.on('subagent/start', (rawInfo: unknown) => {
      if (!rawInfo || typeof rawInfo !== 'object') return
      const info = rawInfo as Record<string, unknown>
      const parentSessionId =
        typeof info['parentSessionId'] === 'string' && info['parentSessionId'].trim()
          ? info['parentSessionId'].trim()
          : resolveSessionId(info)
      const taskId = String(info['runId'] ?? info['id'] ?? '').trim()
      if (!taskId) return

      const queue = pruneAndGetQueue(parentSessionId)
      const pending = queue.shift()
      if (queue.length > 0) pendingSubagents.set(parentSessionId, queue)
      else pendingSubagents.delete(parentSessionId)

      const providerRole =
        typeof info['provider'] === 'string' && info['provider'].trim() ? info['provider'].trim() : ''
      const role = pending?.role || providerRole || 'Subagent'
      const now = Date.now()
      store.upsertSubagent(parentSessionId, {
        taskId,
        parentSessionId,
        ...(typeof info['childSessionId'] === 'string' ? { childSessionId: info['childSessionId'] }
          : typeof info['id'] === 'string' ? { childSessionId: info['id'] } : {}),
        role,
        status: 'running',
        ...(pending?.focus ? { focus: pending.focus } : {}),
        startedAt: now,
        updatedAt: now,
      })
    })

    const offSubagentEnd = ctx.on('subagent/end', (rawInfo: unknown) => {
      if (!rawInfo || typeof rawInfo !== 'object') return
      const info = rawInfo as Record<string, unknown>
      const parentSessionId =
        typeof info['parentSessionId'] === 'string' && info['parentSessionId'].trim()
          ? info['parentSessionId'].trim()
          : resolveSessionId(info)
      const taskId = String(info['runId'] ?? info['id'] ?? '').trim()
      if (!taskId) return

      const status = mapStopReasonToStatus(info['stopReason'])
      const preview = extractAssistantPreview(info['lastAssistantMessage'])
      const existing = store.getSubagent(parentSessionId, taskId)
      const providerRole =
        typeof info['provider'] === 'string' && info['provider'].trim() ? info['provider'].trim() : ''
      const role = existing?.role || providerRole || 'Subagent'
      const now = Date.now()
      store.upsertSubagent(parentSessionId, {
        taskId,
        parentSessionId,
        ...(typeof info['childSessionId'] === 'string' ? { childSessionId: info['childSessionId'] }
          : typeof info['id'] === 'string' ? { childSessionId: info['id'] } : {}),
        role,
        status,
        ...(preview ? { focus: preview } : existing?.focus ? { focus: existing.focus } : {}),
        startedAt: existing?.startedAt ?? now,
        updatedAt: now,
        endedAt: now,
        ...(status === 'failed'
          ? { error: preview || (typeof info['stopReason'] === 'string' ? info['stopReason'] : 'failed') }
          : {}),
      })
    })

    const offTurnStopping = ctx.on('agent/turn-stopping', (payload: unknown) => {
      const sessionId = resolveSessionId(payload)
      abortInflightShells(sessionId)
      pendingSubagents.delete(sessionId)
      store.markTurnIdle(sessionId)
    })

    return () => {
      offPre()
      offPost()
      offSessionEvent()
      offSubagentStart()
      offSubagentEnd()
      offTurnStopping()
    }
  }, 'dsh-plugin-task-viz: lifecycle collectors')
}
