import { pruneAgents, updateActivity } from '../shared/activity.js'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import type {
  ArtifactMeta,
  FilesSnapshot,
  FocusState,
  PendingReviewState,
  ResolvedTaskVizConfig,
  SessionVizSnapshot,
  SnapshotView,
  StepsAuthority,
  SubagentNode,
  TaskStep,
  TerminalCommandEntry,
  TerminalSnapshot,
  VizDeltaEvent,
  WriteArtifactInput,
} from '../shared/types.js'
import { createPatchBudget, MAX_BASELINE_BYTES } from './diff-budget.js'
import { MAX_TERMINAL_ENTRIES, withoutOutput } from '../shared/terminal.js'

export { MAX_TERMINAL_ENTRIES }
export const MAX_COMMAND_STREAM_LINES = 200
export const MAX_COMMAND_STREAM_BYTES = 32 * 1024
export const MAX_RESIDENT_SESSIONS = 16

const MAX_TERMINALS = 8

// A string slice can otherwise keep the entire original shell response alive.
function copyTail(raw: string, limit: number): string {
  if (limit <= 0) return ''
  const bytes = Buffer.from(raw.slice(-limit))
  let start = Math.max(0, bytes.length - limit)
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++
  return bytes.toString('utf8', start)
}

export function trimCommandStream(
  raw: string,
  maxLines = MAX_COMMAND_STREAM_LINES,
  maxBytes = MAX_COMMAND_STREAM_BYTES,
): { lines: string[]; truncatedLines: number } {
  if (raw === '') return { lines: [], truncatedLines: 0 }
  const lines: string[] = []
  let end = raw.endsWith('\n') ? raw.length - 1 : raw.length
  let remaining = maxBytes
  let truncatedLines = 0

  // Scan backwards without allocating a split array proportional to the input.
  while (end >= 0) {
    const prev = end === 0 ? -1 : raw.lastIndexOf('\n', end - 1)
    const stop = end < raw.length && raw[end - 1] === '\r' ? end - 1 : end
    const line = raw.slice(prev + 1, stop)
    const bytes = Buffer.byteLength(line)
    if (lines.length >= maxLines || bytes > remaining) {
      if (!lines.length && maxLines > 0) {
        const prefix = remaining >= 3 ? '…' : ''
        lines.push(prefix + copyTail(line, remaining - Buffer.byteLength(prefix)))
      } else {
        truncatedLines++
      }
      for (let i = prev; i >= 0; i--) if (raw[i] === '\n') truncatedLines++
      break
    }
    lines.push(Buffer.from(line).toString('utf8'))
    remaining -= bytes
    end = prev
  }
  return { lines: lines.reverse(), truncatedLines }
}

function streamSize(lines: string[]): number {
  return lines.reduce((sum, line) => sum + Buffer.byteLength(line), 0)
}

function boundedEntry(entry: TerminalCommandEntry, config: ResolvedTaskVizConfig): TerminalCommandEntry {
  const saved = { ...entry }
  if (entry.command.length > 16_384) {
    saved.command = Buffer.from(entry.command.slice(0, 16_384)).toString() + '…'
    saved.commandTruncated = true
  }
  if (entry.error) saved.error = copyTail(entry.error, 4096)
  let bytes = config.terminalMaxBytes
  let lines = config.terminalMaxLines
  // Prefer diagnostics when one command exceeds the entire terminal budget.
  for (const stream of ['stderr', 'stdout'] as const) {
    const key = stream === 'stderr' ? 'truncatedStderrLines' : 'truncatedStdoutLines'
    const limit = Math.min(MAX_COMMAND_STREAM_BYTES, bytes)
    const count = Math.min(MAX_COMMAND_STREAM_LINES, lines)
    const input = entry[stream]
    if (input.length > count || streamSize(input) > limit) {
      const kept = trimCommandStream(input.join('\n') + '\n', count, limit)
      saved[stream] = kept.lines
      saved[key] += kept.truncatedLines
    } else {
      saved[stream] = [...input]
    }
    bytes -= streamSize(saved[stream])
    lines -= saved[stream].length
  }
  return saved
}

// Command cards and legacy flat logs share the configured per-terminal budget.
function pruneHistory(term: RingTerminalState, config: ResolvedTaskVizConfig, keepId?: string) {
  const removedEntryIds: string[] = []
  const clearedOutputIds: string[] = []
  while (term.entries.length > MAX_TERMINAL_ENTRIES) {
    const index = term.entries.findIndex(e => e.id !== keepId && e.status !== 'running')
    const [evicted] = term.entries.splice(index < 0 ? 0 : index, 1)
    removedEntryIds.push(evicted!.id)
    term.truncatedEntries++
  }

  // Retain command, timing and exit status even when an older log expires.
  let lines = term.lines.length
  let bytes = term.totalBytes
  for (const e of term.entries) {
    lines += e.stdout.length + e.stderr.length
    bytes += streamSize(e.stdout) + streamSize(e.stderr)
  }
  const overBudget = () => lines > config.terminalMaxLines || bytes > config.terminalMaxBytes
  if (keepId) {
    while (overBudget() && term.lines.length) {
      const size = term.lineBytes.shift()!
      term.lines.shift()
      term.totalBytes -= size
      term.truncatedLines++
      bytes -= size
      lines--
    }
  }
  for (let i = 0; i < term.entries.length && overBudget(); i++) {
    const e = term.entries[i]!
    const count = e.stdout.length + e.stderr.length
    if (!count || e.id === keepId) continue
    lines -= count
    bytes -= streamSize(e.stdout) + streamSize(e.stderr)
    term.entries[i] = withoutOutput(e)
    clearedOutputIds.push(e.id)
  }
  return {
    ...(removedEntryIds.length ? { removedEntryIds } : {}),
    ...(clearedOutputIds.length ? { clearedOutputIds } : {}),
  }
}

interface RingTerminalState {
  terminalId: string
  title: string
  command?: string
  status: 'running' | 'exited'
  exitCode?: number
  lines: string[]
  lineBytes: number[]
  totalBytes: number
  truncatedLines: number
  entries: TerminalCommandEntry[]
  truncatedEntries: number
  updatedAt: number
}

interface FileBaseline {
  text: string
  binary: boolean
  omitted?: boolean
}

interface SessionRecord {
  snapshot: SessionVizSnapshot
  terminals: Map<string, RingTerminalState>
  baselines: Map<string, FileBaseline | null>
  baselineBytes: number
  dirty: boolean
  persistTimer?: ReturnType<typeof setTimeout>
  hydrated: boolean
  hydrating?: Promise<void>
  lastAccessedAt: number
  stepsTurnEnded: boolean
  stepsTurnId?: string
}

// Copy mutable containers only. Patch strings can span MiB and are immutable.
function copyFiles(files: FilesSnapshot): FilesSnapshot {
  return {
    ...files,
    touchedPaths: [...files.touchedPaths],
    entries: files.entries.map(e => e.accepted ? { ...e, accepted: [...e.accepted] } : { ...e }),
  }
}

export type DeltaListener = (event: VizDeltaEvent) => void

export function sanitizeSessionId(raw: string): string {
  const cleaned = raw.trim()
  if (!cleaned || cleaned.includes('..') || /[/\\:\0]/.test(cleaned)) {
    throw new Error(`Invalid sessionId: ${raw}`)
  }
  return cleaned
}

export function sanitizeArtifactName(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new Error('Artifact name must not be empty')
  }
  if (trimmed.includes('\0') || trimmed.includes('..') || isAbsolute(trimmed)) {
    throw new Error(`Unsafe artifact name: ${raw}`)
  }
  if (/^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('\\')) {
    throw new Error(`Unsafe artifact path prefix: ${raw}`)
  }
  const normalized = trimmed.replaceAll('\\', '/')
  const parts = normalized.split('/').filter(Boolean)
  if (parts.length === 0 || parts.some((p) => p === '.' || p === '..')) {
    throw new Error(`Invalid artifact path segments: ${raw}`)
  }
  return parts.join('/')
}

export class TaskVizStore {
  private readonly config: ResolvedTaskVizConfig
  private readonly maxResidentSessions: number
  private readonly sessions = new Map<string, SessionRecord>()
  private readonly listeners = new Map<string, Set<DeltaListener>>()
  private readonly globalListeners = new Set<DeltaListener>()
  private readonly pendingFlushes = new Map<string, Promise<void>>()
  private disposed = false

  constructor(config: ResolvedTaskVizConfig, options?: { maxResidentSessions?: number }) {
    this.config = config
    this.maxResidentSessions =
      options?.maxResidentSessions !== undefined &&
      Number.isInteger(options.maxResidentSessions) &&
      options.maxResidentSessions >= 1
        ? options.maxResidentSessions
        : MAX_RESIDENT_SESSIONS
  }

  private vizDir(): string {
    return join(this.config.baseDir, 'task-viz')
  }

  private snapshotPath(sessionId: string): string {
    return join(this.vizDir(), `${sanitizeSessionId(sessionId)}.json`)
  }

  private artifactDir(sessionId: string): string {
    return join(this.config.baseDir, 'artifacts', sanitizeSessionId(sessionId))
  }

  private createEmptySnapshot(sessionId: string, workspaceRoot: string): SessionVizSnapshot {
    const now = Date.now()
    return {
      version: 1,
      sessionId,
      workspaceRoot,
      isGitRepo: false,
      autoOpenOnReview: this.config.autoOpenOnReview,
      seq: 0,
      updatedAt: now,
      focus: {
        text: '',
        source: 'idle',
        activeToolCount: 0,
        updatedAt: now,
      },
      stepsAuthority: 'none',
      steps: [],
      subagents: [],
      files: {
        mode: 'session',
        touchedPaths: [],
        entries: [],
        updatedAt: now,
      },
      artifacts: [],
      pendingReview: null,
      terminals: [],
    }
  }

  private ensureRecord(sessionId: string, workspaceRoot = process.cwd()): SessionRecord {
    const safeId = sanitizeSessionId(sessionId)
    const now = Date.now()
    let rec = this.sessions.get(safeId)
    if (!rec) {
      rec = {
        snapshot: this.createEmptySnapshot(safeId, workspaceRoot),
        terminals: new Map(),
        baselines: new Map(),
        baselineBytes: 0,
        dirty: false,
        hydrated: false,
        lastAccessedAt: now,
        stepsTurnEnded: false,
      }
      this.sessions.set(safeId, rec)
      this.evictIdleSessionsIfNeeded(safeId)
    } else {
      rec.lastAccessedAt = now
      if (
        workspaceRoot &&
        workspaceRoot !== process.cwd() &&
        (!rec.snapshot.workspaceRoot ||
          rec.snapshot.workspaceRoot === process.cwd() ||
          rec.snapshot.workspaceRoot !== workspaceRoot)
      ) {
        rec.snapshot.workspaceRoot = workspaceRoot
      }
    }
    return rec
  }

  private isSessionEvictable(id: string, rec: SessionRecord): boolean {
    if ((this.listeners.get(id)?.size ?? 0) > 0) return false
    if (rec.hydrating || rec.snapshot.pendingReview !== null) return false
    if (rec.snapshot.focus.activeToolCount > 0) return false
    for (const term of rec.terminals.values()) {
      if (term.status === 'running') return false
    }
    return true
  }

  private evictIdleSessionsIfNeeded(excludeSessionId?: string): void {
    if (this.sessions.size <= this.maxResidentSessions) return
    const candidates: Array<[string, SessionRecord]> = []
    for (const [id, rec] of this.sessions) {
      if (id === excludeSessionId) continue
      if (this.isSessionEvictable(id, rec)) {
        candidates.push([id, rec])
      }
    }
    candidates.sort((a, b) => a[1].lastAccessedAt - b[1].lastAccessedAt)

    for (const [id, rec] of candidates) {
      if (this.sessions.size <= this.maxResidentSessions) break
      if (rec.persistTimer) {
        clearTimeout(rec.persistTimer)
        rec.persistTimer = undefined
      }
      this.sessions.delete(id)
      if (rec.dirty) {
        void this.writeSnapshotToDisk(id, this.buildPersistPayload(rec)).catch(() => undefined)
      }
    }
  }

  async hydrate(sessionId: string, workspaceRoot = process.cwd()): Promise<SessionVizSnapshot> {
    await this.ensureHydrated(sessionId, workspaceRoot)
    return this.getSnapshot(sessionId)
  }

  async ensureHydrated(sessionId: string, workspaceRoot = process.cwd()): Promise<void> {
    const safeId = sanitizeSessionId(sessionId)
    const inflightFlush = this.pendingFlushes.get(safeId)
    if (inflightFlush) {
      await inflightFlush.catch(() => undefined)
    }
    const rec = this.ensureRecord(safeId, workspaceRoot)
    if (rec.hydrated) return

    if (rec.hydrating) return rec.hydrating
    rec.hydrating = this.restoreSnapshot(safeId, workspaceRoot, rec)
    try {
      await rec.hydrating
      rec.hydrated = true
    } finally {
      rec.hydrating = undefined
    }
  }

  private async restoreSnapshot(safeId: string, workspaceRoot: string, rec: SessionRecord): Promise<void> {
    try {
      const raw = await readFile(this.snapshotPath(safeId), 'utf8')
      const parsed = JSON.parse(raw) as SessionVizSnapshot
      if (parsed && parsed.version === 1 && parsed.sessionId === safeId) {
        // Only adopt persisted fields if in-memory state hasn't mutated yet.
        if (rec.snapshot.seq === 0) {
          const resolvedRoot =
            workspaceRoot && workspaceRoot !== process.cwd() && (!parsed.workspaceRoot || parsed.workspaceRoot === process.cwd())
              ? workspaceRoot
              : parsed.workspaceRoot || workspaceRoot
          rec.snapshot = {
            ...this.createEmptySnapshot(safeId, resolvedRoot),
            ...parsed,
            workspaceRoot: resolvedRoot,
            autoOpenOnReview: this.config.autoOpenOnReview,
          }
          const budget = createPatchBudget(this.config.maxPatchBytes)
          for (const entry of rec.snapshot.files.entries) {
            const limited = budget(entry.patch)
            if (limited.truncated) Object.assign(entry, limited)
          }
          pruneAgents(rec.snapshot.subagents)
          rec.stepsTurnEnded =
            rec.snapshot.focus.source === 'idle' &&
            (rec.snapshot.steps.length > 0 || rec.snapshot.stepsAuthority !== 'none')
          rec.stepsTurnId = rec.snapshot.focus.turnId
          rec.terminals.clear()
          for (const t of rec.snapshot.terminals ?? []) {
            const tail = t.lines.length
              ? trimCommandStream(t.lines.join('\n') + '\n', this.config.terminalMaxLines, this.config.terminalMaxBytes)
              : { lines: [], truncatedLines: 0 }
            const lineBytes = tail.lines.map((l) => Buffer.byteLength(l, 'utf8'))
            const restored: RingTerminalState = {
              ...t,
              lines: tail.lines,
              truncatedLines: t.truncatedLines + tail.truncatedLines,
              lineBytes,
              totalBytes: lineBytes.reduce((a, b) => a + b, 0),
              entries: Array.isArray(t.entries) ? t.entries.map(e => boundedEntry(e, this.config)) : [],
              truncatedEntries: typeof t.truncatedEntries === 'number' ? t.truncatedEntries : 0,
            }
            pruneHistory(restored, this.config)
            if (restored.command) restored.command = Buffer.from(restored.command.slice(0, 16_384)).toString()
            rec.terminals.set(t.terminalId, restored)
          }
          rec.snapshot.terminals = []
          this.pruneTerminals(rec)
        }
      }
    } catch {
      // Snapshot file absent or unreadable; keep fresh in-memory state.
    }
  }

  private pruneTerminals(rec: SessionRecord, keepId?: string): string[] {
    const removed: string[] = []
    if (rec.terminals.size > MAX_TERMINALS) {
      const idle = [...rec.terminals.values()]
        .filter(t => t.status === 'exited' && t.terminalId !== keepId)
        .sort((a, b) => a.updatedAt - b.updatedAt)
      for (const t of idle) {
        if (rec.terminals.size <= MAX_TERMINALS) break
        rec.terminals.delete(t.terminalId)
        removed.push(t.terminalId)
      }
    }
    return removed
  }

  getPendingReview(sessionId: string): PendingReviewState | null {
    const review = this.ensureRecord(sessionId).snapshot.pendingReview
    return review ? { ...review } : null
  }

  getSubagent(sessionId: string, taskId: string): SubagentNode | undefined {
    const node = this.ensureRecord(sessionId).snapshot.subagents.find(
      item => item.taskId === taskId && item.parentSessionId === sessionId,
    )
    return node ? { ...node } : undefined
  }

  getDiffContext(sessionId: string, root?: string) {
    const { workspaceRoot, files } = this.ensureRecord(sessionId, root).snapshot
    return { workspaceRoot, mode: files.mode, touchedPaths: new Set(files.touchedPaths) }
  }

  getSnapshot(sessionId: string, workspaceRoot = process.cwd()): SessionVizSnapshot {
    const rec = this.ensureRecord(sessionId, workspaceRoot)
    return structuredClone(this.snapshotView(rec))
  }

  private commandCount(rec: SessionRecord): number {
    let count = 0
    for (const term of rec.terminals.values()) count += term.entries.length
    return count || rec.terminals.size
  }

  // Only collect diagnostics on explicit request. These are UTF-8 content sizes, not process RAM.
  diagnostics(sessionId: string, releaseIdle = false) {
    const id = sanitizeSessionId(sessionId)
    const rec = this.ensureRecord(id)
    let released = 0
    if (releaseIdle) {
      for (const [sid, other] of this.sessions) {
        if (sid === id || other.dirty || other.persistTimer || this.pendingFlushes.has(sid)) continue
        if (!this.isSessionEvictable(sid, other) || other.snapshot.focus.source !== 'idle' ||
            other.snapshot.subagents.some(a => a.status === 'running' || a.status === 'waiting')) continue
        if (this.sessions.delete(sid)) released++
      }
    }
    let terminalBytes = 0
    for (const term of rec.terminals.values()) {
      terminalBytes += term.totalBytes
      for (const e of term.entries) terminalBytes += streamSize(e.stdout) + streamSize(e.stderr)
    }
    return {
      resident: this.sessions.size, limit: this.maxResidentSessions, released,
      terminalBytes, baselineBytes: rec.baselineBytes,
      previewBytes: rec.snapshot.files.entries.reduce((n, e) => n + Buffer.byteLength(e.patch), 0),
    }
  }

  serializeSnapshot(sessionId: string, transport: 'http' | 'ws', view?: SnapshotView): string {
    const rec = this.ensureRecord(sessionId)
    const snapshot = this.snapshotView(rec, view)
    return JSON.stringify(transport === 'ws' ? { type: 'snapshot', snapshot } : { ok: true, result: snapshot })
  }

  // Preserve sequence numbers and timeline data without transferring a hidden tab's content.
  projectDelta(event: VizDeltaEvent, view: SnapshotView): VizDeltaEvent {
    if (view === 'full') return event
    const { sessionId, seq, at } = event
    if (event.type === 'files.updated' && view !== 'files') {
      return { sessionId, seq, at, type: 'counts.updated', payload: {
        fileCount: event.payload.entries.length, isGitRepo: event.payload.isGitRepo,
      } }
    }
    if (view !== 'terminals' && (event.type === 'terminal.appended' || event.type === 'terminal.command.upserted')) {
      const entry = event.type === 'terminal.command.upserted' ? event.payload.entry : undefined
      return { sessionId, seq, at, type: 'counts.updated', payload: {
        commandCount: this.commandCount(this.ensureRecord(sessionId)),
        command: entry && { toolName: entry.toolName, status: entry.status },
      } }
    }
    return event
  }

  private snapshotView(rec: SessionRecord, view?: SnapshotView): SessionVizSnapshot {
    const files = rec.snapshot.files
    const skipFiles = view === 'summary' || view === 'terminals'
    const skipTerminals = view === 'summary' || view === 'files'
    return {
      ...rec.snapshot,
      ...(view && { view }),
      ...(skipFiles && { fileCount: files.entries.length, files: { ...files, entries: [], touchedPaths: [] } }),
      ...(skipTerminals && { commandCount: this.commandCount(rec) }),
      autoOpenOnReview: this.config.autoOpenOnReview,
      terminals: skipTerminals ? [] : [...rec.terminals.values()].map(
        ({ lineBytes: _lb, totalBytes: _tb, ...rest }): TerminalSnapshot => rest,
      ),
    }
  }

  subscribe(sessionId: string, listener: DeltaListener): () => void {
    const safeId = sanitizeSessionId(sessionId)
    let set = this.listeners.get(safeId)
    if (!set) {
      set = new Set()
      this.listeners.set(safeId, set)
    }
    set.add(listener)
    return () => {
      set?.delete(listener)
      if (set && set.size === 0) {
        this.listeners.delete(safeId)
        this.evictIdleSessionsIfNeeded()
      }
    }
  }

  subscribeAll(listener: DeltaListener): () => void {
    this.globalListeners.add(listener)
    return () => {
      this.globalListeners.delete(listener)
    }
  }

  private emit(rec: SessionRecord, event: Omit<VizDeltaEvent, 'seq' | 'sessionId'>): VizDeltaEvent {
    const seq = ++rec.snapshot.seq
    const now = Date.now()
    rec.snapshot.updatedAt = now
    rec.lastAccessedAt = now
    const full = {
      ...event,
      at: now,
      sessionId: rec.snapshot.sessionId,
      seq,
    } as VizDeltaEvent
    rec.snapshot.activity = updateActivity(rec.snapshot.activity, full, now)

    this.schedulePersist(rec)

    const sessionSubs = this.listeners.get(rec.snapshot.sessionId)
    if (sessionSubs) {
      for (const fn of sessionSubs) fn(full)
    }
    for (const fn of this.globalListeners) fn(full)
    return full
  }

  private schedulePersist(rec: SessionRecord): void {
    rec.dirty = true
    if (this.disposed) return
    if (rec.persistTimer) clearTimeout(rec.persistTimer)
    rec.persistTimer = setTimeout(() => {
      rec.persistTimer = undefined
      void this.flushSession(rec.snapshot.sessionId).catch(() => undefined)
    }, this.config.snapshotDebounceMs)
    rec.persistTimer.unref?.()
  }

  private buildPersistPayload(rec: SessionRecord): SessionVizSnapshot {
    const trimmedTerminals: TerminalSnapshot[] = [...rec.terminals.values()].map(
      ({ lineBytes: _lb, totalBytes: _tb, entries, ...rest }) => ({
        ...rest,
        lines: rest.lines.slice(-100),
        truncatedLines: rest.truncatedLines + Math.max(0, rest.lines.length - 100),
        entries: entries.map((entry) => {
          const trimPersist = (arr: string[], prevTrunc: number) =>
            arr.length > 120
              ? { lines: arr.slice(-120), truncated: prevTrunc + (arr.length - 120) }
              : { lines: arr, truncated: prevTrunc }
          const out = trimPersist(entry.stdout, entry.truncatedStdoutLines)
          const err = trimPersist(entry.stderr, entry.truncatedStderrLines)
          return {
            ...entry,
            stdout: out.lines,
            truncatedStdoutLines: out.truncated,
            stderr: err.lines,
            truncatedStderrLines: err.truncated,
          }
        }),
      }),
    )

    return {
      ...rec.snapshot,
      terminals: trimmedTerminals,
    }
  }

  private writeSnapshotToDisk(safeId: string, payload: SessionVizSnapshot): Promise<void> {
    const prev = this.pendingFlushes.get(safeId)
    const run = (async (): Promise<void> => {
      if (prev) {
        await prev.catch(() => undefined)
      }
      const dir = this.vizDir()
      await mkdir(dir, { recursive: true })
      const target = this.snapshotPath(safeId)
      const tmp = `${target}.${randomUUID()}.tmp`
      await writeFile(tmp, JSON.stringify(payload), 'utf8')
      await rename(tmp, target)
    })()
    this.pendingFlushes.set(safeId, run)
    const clearPending = () => {
      if (this.pendingFlushes.get(safeId) === run) {
        this.pendingFlushes.delete(safeId)
      }
    }
    void run.then(clearPending, clearPending)
    return run
  }

  async flushSession(sessionId: string): Promise<void> {
    const safeId = sanitizeSessionId(sessionId)
    const rec = this.sessions.get(safeId)
    if (!rec) {
      const pending = this.pendingFlushes.get(safeId)
      if (pending) await pending
      return
    }
    const payload = this.buildPersistPayload(rec)
    rec.dirty = false
    try {
      await this.writeSnapshotToDisk(safeId, payload)
    } catch (error) {
      rec.dirty = true
      throw error
    }
  }

  setWorkspaceGitFlag(sessionId: string, workspaceRoot: string, isGitRepo: boolean): void {
    const rec = this.ensureRecord(sessionId, workspaceRoot)
    rec.snapshot.workspaceRoot = workspaceRoot
    if (rec.snapshot.isGitRepo === isGitRepo) return
    rec.snapshot.isGitRepo = isGitRepo
    rec.snapshot.files.isGitRepo = isGitRepo
    this.emit(rec, { type: 'files.updated', payload: copyFiles(rec.snapshot.files) })
  }

  private resetStaleStepsForNewTurn(rec: SessionRecord, incomingTurnId?: string): void {
    const turnChanged = Boolean(
      incomingTurnId && rec.stepsTurnId && rec.stepsTurnId !== incomingTurnId,
    )
    if (!rec.stepsTurnEnded && !turnChanged) return
    rec.stepsTurnEnded = false
    rec.stepsTurnId = incomingTurnId
    if (rec.snapshot.steps.length > 0 || rec.snapshot.stepsAuthority !== 'none') {
      rec.snapshot.steps = []
      rec.snapshot.stepsAuthority = 'none'
      this.emit(rec, {
        type: 'steps.updated',
        payload: {
          steps: [],
          authority: 'none',
        },
      })
    }
  }

  setFocusExplicit(sessionId: string, focusText: string, turnId?: string, workspaceRoot?: string): FocusState {
    const rec = this.ensureRecord(sessionId, workspaceRoot)
    this.resetStaleStepsForNewTurn(rec, turnId)
    const next: FocusState = {
      text: focusText.trim(),
      source: 'explicit',
      ...(turnId ? { turnId } : {}),
      activeToolCount: rec.snapshot.focus.activeToolCount,
      updatedAt: Date.now(),
    }
    rec.snapshot.focus = next
    this.emit(rec, { type: 'focus.updated', payload: next })
    return next
  }

  setFocusDerivedIfAllowed(sessionId: string, fallbackText: string, turnId?: string, workspaceRoot?: string): void {
    const rec = this.ensureRecord(sessionId, workspaceRoot)
    this.resetStaleStepsForNewTurn(rec, turnId)
    const curr = rec.snapshot.focus
    // Explicit focus holds within the same turn (or when turnId is unspecified until idle).
    if (curr.source === 'explicit' && (!turnId || !curr.turnId || curr.turnId === turnId)) {
      return
    }
    const next: FocusState = {
      text: fallbackText,
      source: 'derived',
      ...(turnId ? { turnId } : {}),
      activeToolCount: curr.activeToolCount,
      updatedAt: Date.now(),
    }
    rec.snapshot.focus = next
    this.emit(rec, { type: 'focus.updated', payload: next })
  }

  adjustActiveToolCount(sessionId: string, delta: number): FocusState {
    const rec = this.ensureRecord(sessionId)
    const nextCount = Math.max(0, rec.snapshot.focus.activeToolCount + delta)
    const next: FocusState = {
      ...rec.snapshot.focus,
      activeToolCount: nextCount,
      updatedAt: Date.now(),
    }
    rec.snapshot.focus = next
    this.emit(rec, { type: 'focus.updated', payload: next })
    return next
  }

  recordToolStart(
    sessionId: string,
    fallbackText: string,
    turnId?: string,
    workspaceRoot?: string,
  ): FocusState {
    const rec = this.ensureRecord(sessionId, workspaceRoot)
    this.resetStaleStepsForNewTurn(rec, turnId)
    const curr = rec.snapshot.focus
    const nextCount = Math.max(0, curr.activeToolCount + 1)
    const keepExplicit =
      curr.source === 'explicit' && (!turnId || !curr.turnId || curr.turnId === turnId)
    const next: FocusState = keepExplicit
      ? {
          ...curr,
          activeToolCount: nextCount,
          updatedAt: Date.now(),
        }
      : {
          text: fallbackText,
          source: 'derived',
          ...(turnId ? { turnId } : {}),
          activeToolCount: nextCount,
          updatedAt: Date.now(),
        }
    rec.snapshot.focus = next
    this.emit(rec, { type: 'focus.updated', payload: next })
    return next
  }

  markTurnIdle(sessionId: string): FocusState {
    const rec = this.ensureRecord(sessionId)
    rec.stepsTurnEnded = true
    rec.stepsTurnId = undefined
    const next: FocusState = {
      ...rec.snapshot.focus,
      source: 'idle',
      activeToolCount: 0,
      turnId: undefined,
      updatedAt: Date.now(),
    }
    rec.snapshot.focus = next
    this.emit(rec, { type: 'focus.updated', payload: next })
    return next
  }

  setSteps(
    sessionId: string,
    steps: TaskStep[],
    source: Exclude<StepsAuthority, 'none'>,
    workspaceRoot?: string,
    turnId?: string,
  ): boolean {
    const rec = this.ensureRecord(sessionId, workspaceRoot)
    const isNewTurn =
      rec.stepsTurnEnded ||
      Boolean(turnId && rec.stepsTurnId && rec.stepsTurnId !== turnId)
    if (isNewTurn) {
      rec.snapshot.stepsAuthority = 'none'
      rec.stepsTurnEnded = false
      rec.stepsTurnId = turnId
    }
    if (source === 'tool-todo' && rec.snapshot.stepsAuthority === 'update_steps') {
      return false
    }
    rec.stepsTurnEnded = false
    if (turnId) rec.stepsTurnId = turnId
    rec.snapshot.stepsAuthority = source
    rec.snapshot.steps = steps.slice(0, this.config.maxSteps).map((s) => ({ ...s }))
    this.emit(rec, {
      type: 'steps.updated',
      payload: {
        steps: rec.snapshot.steps,
        authority: rec.snapshot.stepsAuthority,
      },
    })
    return true
  }

  upsertSubagent(sessionId: string, node: SubagentNode, seen = new Set<string>()): void {
    if (seen.has(sessionId)) return
    seen.add(sessionId)
    const rec = this.ensureRecord(sessionId)
    const idx = rec.snapshot.subagents.findIndex((s) => s.taskId === node.taskId && s.parentSessionId === node.parentSessionId)
    const existing = idx >= 0 ? rec.snapshot.subagents[idx] : undefined
    let saved: SubagentNode
    if (existing) {
      const incomingRole = node.role?.trim()
      const preservedRole =
        existing.role && existing.role !== 'Subagent' && (!incomingRole || incomingRole === 'Subagent')
          ? existing.role
          : incomingRole || existing.role || 'Subagent'
      const preservedFocus =
        node.focus !== undefined && node.focus !== '' ? node.focus : existing.focus
      saved = {
        ...existing,
        ...node,
        role: preservedRole,
        ...(preservedFocus !== undefined ? { focus: preservedFocus } : {}),
        startedAt: existing.startedAt || node.startedAt,
      }
      rec.snapshot.subagents[idx] = saved
    } else {
      saved = { ...node }
      rec.snapshot.subagents.push(saved)
    }
    pruneAgents(rec.snapshot.subagents)
    this.emit(rec, { type: 'subagent.upserted', payload: { ...saved } })
    // Surface descendants in the root view even when the host emits only direct-parent events.
    for (const [id, parent] of this.sessions) {
      if (parent.snapshot.subagents.some(s => s.childSessionId === sessionId)) {
        this.upsertSubagent(id, saved, seen)
      }
    }
  }

  hasFileEntry(sessionId: string, path: string): boolean {
    return this.ensureRecord(sessionId).snapshot.files.entries.some(e => e.path === path)
  }

  getFilesState(sessionId: string): FilesSnapshot {
    const rec = this.ensureRecord(sessionId)
    return copyFiles(rec.snapshot.files)
  }

  addTouchedPath(sessionId: string, relPath: string, workspaceRoot?: string): void {
    const rec = this.ensureRecord(sessionId, workspaceRoot)
    const normalized = relPath.replaceAll('\\', '/')
    if (!rec.snapshot.files.touchedPaths.includes(normalized)) {
      rec.snapshot.files.touchedPaths.push(normalized)
      for (const [id, parent] of this.sessions) {
        const node = parent.snapshot.subagents.find(s => s.childSessionId === sessionId && s.parentSessionId === id)
        if (node) this.upsertSubagent(id, { ...node, files: rec.snapshot.files.touchedPaths.slice(-20) })
      }
      this.schedulePersist(rec)
    }
  }

  setFilesMode(sessionId: string, mode: 'session' | 'workspace'): FilesSnapshot {
    const rec = this.ensureRecord(sessionId)
    rec.snapshot.files.mode = mode
    rec.snapshot.files.updatedAt = Date.now()
    this.emit(rec, { type: 'files.updated', payload: copyFiles(rec.snapshot.files) })
    return copyFiles(rec.snapshot.files)
  }

  updateFilesEntries(sessionId: string, entries: FilesSnapshot['entries']): boolean {
    const rec = this.ensureRecord(sessionId)
    const prev = rec.snapshot.files.entries
    if (prev.length === entries.length) {
      let same = true
      for (let i = 0; i < prev.length; i++) {
        const a = prev[i]!
        const b = entries[i]!
        if (
          a.path !== b.path ||
          a.status !== b.status ||
          a.additions !== b.additions ||
          a.deletions !== b.deletions ||
          a.patch !== b.patch ||
          a.truncated !== b.truncated ||
          a.binary !== b.binary ||
          a.revision !== b.revision || a.conflict !== b.conflict ||
          a.touchedBySession !== b.touchedBySession
        ) {
          same = false
          break
        }
      }
      if (same) return false
    }
    rec.snapshot.files.entries = entries.map((e) => ({ ...e }))
    rec.snapshot.files.updatedAt = Date.now()
    this.emit(rec, { type: 'files.updated', payload: copyFiles(rec.snapshot.files) })
    return true
  }

  getBaseline(sessionId: string, relPath: string): FileBaseline | null | undefined {
    const rec = this.ensureRecord(sessionId)
    return rec.baselines.get(relPath.replaceAll('\\', '/'))
  }

  setBaselineOnce(sessionId: string, relPath: string, value: { text: string; binary: boolean } | null): void {
    const rec = this.ensureRecord(sessionId)
    const key = relPath.replaceAll('\\', '/')
    if (!rec.baselines.has(key)) {
      const size = value ? Buffer.byteLength(value.text) : 0
      if (rec.baselineBytes + size > MAX_BASELINE_BYTES) {
        rec.baselines.set(key, { text: '', binary: false, omitted: true })
        return
      }
      rec.baselineBytes += size
      rec.baselines.set(key, value)
    }
  }

  async writeArtifactFile(sessionId: string, input: WriteArtifactInput): Promise<ArtifactMeta> {
    const safeSession = sanitizeSessionId(sessionId)
    const safeRel = sanitizeArtifactName(input.name)
    const rec = this.ensureRecord(safeSession)

    const baseDir = this.artifactDir(safeSession)
    await mkdir(baseDir, { recursive: true })
    const realBase = await realpath(baseDir)

    const targetPath = resolve(realBase, safeRel)
    const relFromBase = relative(realBase, targetPath)
    if (relFromBase.startsWith('..') || isAbsolute(relFromBase)) {
      throw new Error(`Artifact path escapes session directory: ${input.name}`)
    }

    await mkdir(resolve(targetPath, '..'), { recursive: true })
    const realParent = await realpath(resolve(targetPath, '..'))
    const parentRel = relative(realBase, realParent)
    if (parentRel.startsWith('..') || isAbsolute(parentRel)) {
      throw new Error(`Artifact parent escapes session directory via symlink: ${input.name}`)
    }

    const existing = rec.snapshot.artifacts.find((a) => a.name === safeRel)
    if (existing && input.overwrite === false) {
      throw new Error(`Artifact "${safeRel}" already exists and overwrite=false`)
    }

    await writeFile(targetPath, input.content, 'utf8')
    const realTarget = await realpath(targetPath)
    const finalRel = relative(realBase, realTarget)
    if (finalRel.startsWith('..') || isAbsolute(finalRel)) {
      throw new Error(`Artifact symlink escape detected: ${input.name}`)
    }

    const now = Date.now()
    const meta: ArtifactMeta = {
      id: existing?.id ?? randomUUID(),
      name: safeRel,
      kind: input.kind ?? 'report',
      summary: (input.summary ?? safeRel).trim() || safeRel,
      userFacing: input.userFacing ?? true,
      requestFeedback: input.requestFeedback ?? false,
      path: realTarget,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      ...(input.requestFeedback ? { reviewStatus: 'pending' as const } : {}),
    }

    const idx = rec.snapshot.artifacts.findIndex((a) => a.id === meta.id)
    if (idx >= 0) {
      rec.snapshot.artifacts[idx] = meta
    } else {
      rec.snapshot.artifacts.push(meta)
    }

    this.emit(rec, { type: 'artifact.upserted', payload: { ...meta } })
    return meta
  }

  async readArtifactFile(
    sessionId: string,
    artifactIdOrName: string,
  ): Promise<{ meta: ArtifactMeta; content: string } | null> {
    const rec = this.ensureRecord(sessionId)
    const meta = rec.snapshot.artifacts.find(
      (a) => a.id === artifactIdOrName || a.name === artifactIdOrName || basename(a.name) === artifactIdOrName,
    )
    if (!meta) return null

    const baseDir = await realpath(this.artifactDir(sessionId))
    const realTarget = await realpath(meta.path)
    const rel = relative(baseDir, realTarget)
    if (rel.startsWith('..') || isAbsolute(rel)) {
      throw new Error('Artifact path escaped session artifact directory')
    }
    const content = await readFile(realTarget, 'utf8')
    return { meta: { ...meta }, content }
  }

  setPendingReview(sessionId: string, review: PendingReviewState | null): void {
    const rec = this.ensureRecord(sessionId)
    rec.snapshot.pendingReview = review ? { ...review } : null
    this.emit(rec, { type: 'review.changed', payload: rec.snapshot.pendingReview })
  }

  recordArtifactResolution(
    sessionId: string,
    artifactId: string,
    approved: boolean,
    feedback: string | undefined,
    resolvedBy: 'ui' | 'cli' | 'headless_policy',
  ): void {
    const rec = this.ensureRecord(sessionId)
    const idx = rec.snapshot.artifacts.findIndex((a) => a.id === artifactId)
    if (idx >= 0) {
      const prev = rec.snapshot.artifacts[idx]!
      const updated: ArtifactMeta = {
        ...prev,
        reviewStatus: approved ? 'approved' : 'rejected',
        ...(feedback !== undefined ? { reviewFeedback: feedback } : {}),
        resolvedAt: Date.now(),
        resolvedBy,
      }
      rec.snapshot.artifacts[idx] = updated
      this.emit(rec, { type: 'artifact.upserted', payload: { ...updated } })
    }
  }

  appendTerminalOutput(
    sessionId: string,
    input: {
      terminalId: string
      title?: string
      command?: string
      chunk: string
      status?: 'running' | 'exited'
      exitCode?: number
    },
  ): void {
    const rec = this.ensureRecord(sessionId)
    let term = rec.terminals.get(input.terminalId)
    if (!term) {
      term = {
        terminalId: input.terminalId,
        title: input.title ?? input.terminalId,
        ...(input.command ? { command: input.command } : {}),
        status: input.status ?? 'running',
        ...(input.exitCode !== undefined ? { exitCode: input.exitCode } : {}),
        lines: [],
        lineBytes: [],
        totalBytes: 0,
        truncatedLines: 0,
        entries: [],
        truncatedEntries: 0,
        updatedAt: Date.now(),
      }
      rec.terminals.set(input.terminalId, term)
    } else {
      if (input.title) term.title = input.title
      if (input.command) term.command = input.command
      if (input.status) term.status = input.status
      if (input.exitCode !== undefined) term.exitCode = input.exitCode
    }

    if (term.command && term.command.length > 16_384) {
      term.command = Buffer.from(term.command.slice(0, 16_384)).toString() + '…'
    }
    const incoming = trimCommandStream(
      input.chunk, this.config.terminalMaxLines, this.config.terminalMaxBytes,
    )
    term.truncatedLines += incoming.truncatedLines

    for (const line of incoming.lines) {
      const bytes = Buffer.byteLength(line, 'utf8')
      term.lines.push(line)
      term.lineBytes.push(bytes)
      term.totalBytes += bytes

      while (
        term.lines.length > this.config.terminalMaxLines ||
        term.totalBytes > this.config.terminalMaxBytes
      ) {
        term.lines.shift()
        const evictedBytes = term.lineBytes.shift() ?? 0
        term.totalBytes = Math.max(0, term.totalBytes - evictedBytes)
        term.truncatedLines += 1
      }
    }

    const history = pruneHistory(term, this.config)
    const removedTerminalIds = this.pruneTerminals(rec, term.terminalId)
    term.updatedAt = Date.now()
    this.emit(rec, {
      type: 'terminal.appended',
      payload: {
        terminalId: term.terminalId,
        title: term.title,
        ...(term.command ? { command: term.command } : {}),
        status: term.status,
        ...(term.exitCode !== undefined ? { exitCode: term.exitCode } : {}),
        ...history,
        truncatedEntries: term.truncatedEntries,
        ...(removedTerminalIds.length ? { removedTerminalIds } : {}),
        lines: [...term.lines],
        truncatedLines: term.truncatedLines,
        updatedAt: term.updatedAt,
      },
    })
  }

  upsertTerminalCommand(
    sessionId: string,
    input: {
      terminalId: string
      title?: string
      entry: TerminalCommandEntry
    },
  ): TerminalCommandEntry {
    const rec = this.ensureRecord(sessionId)
    let term = rec.terminals.get(input.terminalId)
    if (!term) {
      term = {
        terminalId: input.terminalId,
        title: input.title ?? input.entry.toolName,
        command: input.entry.command,
        status: input.entry.status === 'running' ? 'running' : 'exited',
        ...(typeof input.entry.exitCode === 'number' ? { exitCode: input.entry.exitCode } : {}),
        lines: [],
        lineBytes: [],
        totalBytes: 0,
        truncatedLines: 0,
        entries: [],
        truncatedEntries: 0,
        updatedAt: Date.now(),
      }
      rec.terminals.set(input.terminalId, term)
    }

    const saved = boundedEntry(input.entry, this.config)
    const idx = term.entries.findIndex((e) => e.id === saved.id)
    if (idx >= 0) {
      term.entries[idx] = saved
    } else {
      term.entries.push(saved)
    }

    const oldLines = term.lines.length
    const history = pruneHistory(term, this.config, saved.id)

    if (input.title) term.title = input.title
    term.command = saved.command
    term.status = term.entries.some((e) => e.status === 'running') ? 'running' : 'exited'
    if (typeof saved.exitCode === 'number') {
      term.exitCode = saved.exitCode
    }
    term.updatedAt = Date.now()

    this.emit(rec, {
      type: 'terminal.command.upserted',
      payload: {
        terminalId: term.terminalId,
        title: term.title,
        ...(term.command ? { command: term.command } : {}),
        status: term.status,
        ...(term.exitCode !== undefined ? { exitCode: term.exitCode } : {}),
        entry: saved,
        ...(oldLines !== term.lines.length ? { lines: [...term.lines], truncatedLines: term.truncatedLines } : {}),
        ...history,
        removedTerminalIds: this.pruneTerminals(rec, term.terminalId),
        truncatedEntries: term.truncatedEntries,
        updatedAt: term.updatedAt,
      },
    })
    return saved
  }

  async dispose(): Promise<void> {
    this.disposed = true
    const flushes: Promise<void>[] = []
    for (const rec of this.sessions.values()) {
      if (rec.persistTimer) {
        clearTimeout(rec.persistTimer)
        rec.persistTimer = undefined
      }
      if (rec.dirty) flushes.push(this.flushSession(rec.snapshot.sessionId).catch(() => undefined))
    }
    await Promise.all([...flushes, ...this.pendingFlushes.values()])
    this.sessions.clear()
    this.listeners.clear()
    this.globalListeners.clear()
  }
}
