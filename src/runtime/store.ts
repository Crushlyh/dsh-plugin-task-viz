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
  StepsAuthority,
  SubagentNode,
  TaskStep,
  TerminalCommandEntry,
  TerminalSnapshot,
  VizDeltaEvent,
  WriteArtifactInput,
} from '../shared/types.js'

export const MAX_TERMINAL_ENTRIES = 80
export const MAX_COMMAND_STREAM_LINES = 200
export const MAX_COMMAND_STREAM_BYTES = 32 * 1024
export const MAX_RESIDENT_SESSIONS = 16

export function trimCommandStream(
  raw: string,
  maxLines = MAX_COMMAND_STREAM_LINES,
  maxBytes = MAX_COMMAND_STREAM_BYTES,
): { lines: string[]; truncatedLines: number } {
  if (raw === '') return { lines: [], truncatedLines: 0 }
  const normalized = raw.replace(/\r\n/g, '\n').split('\n')
  if (normalized.length > 1 && normalized[normalized.length - 1] === '') {
    normalized.pop()
  }

  const lines: string[] = []
  const lineBytes: number[] = []
  let totalBytes = 0
  let truncatedLines = 0

  for (const line of normalized) {
    const bytes = Buffer.byteLength(line, 'utf8')
    lines.push(line)
    lineBytes.push(bytes)
    totalBytes += bytes

    while (lines.length > maxLines || (lines.length > 1 && totalBytes > maxBytes)) {
      lines.shift()
      const evicted = lineBytes.shift() ?? 0
      totalBytes = Math.max(0, totalBytes - evicted)
      truncatedLines += 1
    }
  }

  return { lines, truncatedLines }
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

interface SessionRecord {
  snapshot: SessionVizSnapshot
  terminals: Map<string, RingTerminalState>
  baselines: Map<string, { text: string; binary: boolean } | null>
  persistTimer?: ReturnType<typeof setTimeout>
  hydrated: boolean
  lastAccessedAt: number
  stepsTurnEnded: boolean
  stepsTurnId?: string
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
    if (rec.snapshot.pendingReview !== null) return false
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
      const payload = this.buildPersistPayload(rec)
      this.sessions.delete(id)
      void this.writeSnapshotToDisk(id, payload).catch(() => undefined)
    }
  }

  async hydrate(sessionId: string, workspaceRoot = process.cwd()): Promise<SessionVizSnapshot> {
    const safeId = sanitizeSessionId(sessionId)
    const inflightFlush = this.pendingFlushes.get(safeId)
    if (inflightFlush) {
      await inflightFlush.catch(() => undefined)
    }
    const rec = this.ensureRecord(safeId, workspaceRoot)
    if (rec.hydrated) return this.cloneSnapshot(rec)

    rec.hydrated = true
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
          rec.stepsTurnEnded =
            rec.snapshot.focus.source === 'idle' &&
            (rec.snapshot.steps.length > 0 || rec.snapshot.stepsAuthority !== 'none')
          rec.stepsTurnId = rec.snapshot.focus.turnId
          rec.terminals.clear()
          for (const t of rec.snapshot.terminals ?? []) {
            const lineBytes = t.lines.map((l) => Buffer.byteLength(l, 'utf8'))
            rec.terminals.set(t.terminalId, {
              ...t,
              lineBytes,
              totalBytes: lineBytes.reduce((a, b) => a + b, 0),
              entries: Array.isArray(t.entries) ? structuredClone(t.entries) : [],
              truncatedEntries: typeof t.truncatedEntries === 'number' ? t.truncatedEntries : 0,
            })
          }
        }
      }
    } catch {
      // Snapshot file absent or unreadable; keep fresh in-memory state.
    }
    return this.cloneSnapshot(rec)
  }

  getSnapshot(sessionId: string, workspaceRoot = process.cwd()): SessionVizSnapshot {
    const rec = this.ensureRecord(sessionId, workspaceRoot)
    return this.cloneSnapshot(rec)
  }

  private cloneSnapshot(rec: SessionRecord): SessionVizSnapshot {
    return structuredClone({
      ...rec.snapshot,
      autoOpenOnReview: this.config.autoOpenOnReview,
      terminals: [...rec.terminals.values()].map(
        ({ lineBytes: _lb, totalBytes: _tb, ...rest }): TerminalSnapshot => rest,
      ),
    })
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
      sessionId: rec.snapshot.sessionId,
      seq,
    } as VizDeltaEvent

    this.schedulePersist(rec)

    const sessionSubs = this.listeners.get(rec.snapshot.sessionId)
    if (sessionSubs) {
      for (const fn of sessionSubs) fn(full)
    }
    for (const fn of this.globalListeners) fn(full)
    return full
  }

  private schedulePersist(rec: SessionRecord): void {
    if (this.disposed) return
    if (rec.persistTimer) clearTimeout(rec.persistTimer)
    rec.persistTimer = setTimeout(() => {
      rec.persistTimer = undefined
      void this.flushSession(rec.snapshot.sessionId)
    }, this.config.snapshotDebounceMs)
    rec.persistTimer.unref?.()
  }

  private buildPersistPayload(rec: SessionRecord): SessionVizSnapshot {
    const trimmedTerminals: TerminalSnapshot[] = [...rec.terminals.values()].map(
      ({ lineBytes: _lb, totalBytes: _tb, entries, ...rest }) => ({
        ...rest,
        lines: rest.lines.slice(-100),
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
    void run.finally(() => {
      if (this.pendingFlushes.get(safeId) === run) {
        this.pendingFlushes.delete(safeId)
      }
    })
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
    await this.writeSnapshotToDisk(safeId, payload)
  }

  setWorkspaceGitFlag(sessionId: string, workspaceRoot: string, isGitRepo: boolean): void {
    const rec = this.ensureRecord(sessionId, workspaceRoot)
    rec.snapshot.workspaceRoot = workspaceRoot
    rec.snapshot.isGitRepo = isGitRepo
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

  upsertSubagent(sessionId: string, node: SubagentNode): void {
    const rec = this.ensureRecord(sessionId)
    const idx = rec.snapshot.subagents.findIndex((s) => s.taskId === node.taskId)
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
    this.emit(rec, { type: 'subagent.upserted', payload: { ...saved } })
  }

  getFilesState(sessionId: string): FilesSnapshot {
    const rec = this.ensureRecord(sessionId)
    return structuredClone(rec.snapshot.files)
  }

  addTouchedPath(sessionId: string, relPath: string, workspaceRoot?: string): void {
    const rec = this.ensureRecord(sessionId, workspaceRoot)
    const normalized = relPath.replaceAll('\\', '/')
    if (!rec.snapshot.files.touchedPaths.includes(normalized)) {
      rec.snapshot.files.touchedPaths.push(normalized)
    }
  }

  setFilesMode(sessionId: string, mode: 'session' | 'workspace'): FilesSnapshot {
    const rec = this.ensureRecord(sessionId)
    rec.snapshot.files.mode = mode
    rec.snapshot.files.updatedAt = Date.now()
    this.emit(rec, { type: 'files.updated', payload: structuredClone(rec.snapshot.files) })
    return structuredClone(rec.snapshot.files)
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
    this.emit(rec, { type: 'files.updated', payload: structuredClone(rec.snapshot.files) })
    return true
  }

  getBaseline(sessionId: string, relPath: string): { text: string; binary: boolean } | null | undefined {
    const rec = this.ensureRecord(sessionId)
    return rec.baselines.get(relPath.replaceAll('\\', '/'))
  }

  setBaselineOnce(sessionId: string, relPath: string, value: { text: string; binary: boolean } | null): void {
    const rec = this.ensureRecord(sessionId)
    const key = relPath.replaceAll('\\', '/')
    if (!rec.baselines.has(key)) {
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

    const incomingLines = input.chunk === '' ? [] : input.chunk.replace(/\r\n/g, '\n').split('\n')
    // Drop trailing empty line produced by trailing newline unless chunk was just empty.
    if (incomingLines.length > 1 && incomingLines[incomingLines.length - 1] === '') {
      incomingLines.pop()
    }

    const maxLines = this.config.terminalMaxLines
    const maxBytes = this.config.terminalMaxBytes

    for (const line of incomingLines) {
      const bytes = Buffer.byteLength(line, 'utf8')
      term.lines.push(line)
      term.lineBytes.push(bytes)
      term.totalBytes += bytes

      while (
        term.lines.length > maxLines ||
        (term.lines.length > 1 && term.totalBytes > maxBytes)
      ) {
        term.lines.shift()
        const evictedBytes = term.lineBytes.shift() ?? 0
        term.totalBytes = Math.max(0, term.totalBytes - evictedBytes)
        term.truncatedLines += 1
      }
    }

    term.updatedAt = Date.now()
    this.emit(rec, {
      type: 'terminal.appended',
      payload: {
        terminalId: term.terminalId,
        title: term.title,
        ...(term.command ? { command: term.command } : {}),
        status: term.status,
        ...(term.exitCode !== undefined ? { exitCode: term.exitCode } : {}),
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

    const saved: TerminalCommandEntry = {
      ...input.entry,
      stdout: [...input.entry.stdout],
      stderr: [...input.entry.stderr],
    }
    const idx = term.entries.findIndex((e) => e.id === saved.id)
    if (idx >= 0) {
      term.entries[idx] = saved
    } else {
      term.entries.push(saved)
    }

    while (term.entries.length > MAX_TERMINAL_ENTRIES) {
      term.entries.shift()
      term.truncatedEntries += 1
    }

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
      flushes.push(this.flushSession(rec.snapshot.sessionId).catch(() => undefined))
    }
    await Promise.all([...flushes, ...this.pendingFlushes.values()])
    this.listeners.clear()
    this.globalListeners.clear()
  }
}
