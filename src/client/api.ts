import { pruneAgents, updateActivity } from '../shared/activity.js'
import { MAX_TERMINAL_ENTRIES, withoutOutput } from '../shared/terminal.js'
import type {
  ArtifactMeta,
  FilesSnapshot,
  SessionVizSnapshot,
  SnapshotView,
  VizDeltaEvent,
} from '../shared/types.js'

interface ApiEnvelope<T> {
  ok: boolean
  result?: T
  error?: { code: string; message: string }
}

const PLACEHOLDER_ORIGIN = 'http://dsh.internal/'

function directoryBase(baseUrl: string): string {
  const url = new URL(baseUrl === '' ? PLACEHOLDER_ORIGIN : baseUrl, PLACEHOLDER_ORIGIN)
  url.search = ''
  url.hash = ''
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  return url.href
}

export function hostTransportBase(): string {
  const transport = (globalThis as { __DSH_TRANSPORT__?: { streamBaseUrl?: string } })
    .__DSH_TRANSPORT__
  const base = transport?.streamBaseUrl
  if (base !== undefined && base !== '') return base
  return typeof document !== 'undefined' && typeof document.baseURI === 'string'
    ? document.baseURI
    : ''
}

export function hostHttpBase(): string {
  const base = typeof document !== 'undefined' ? document.baseURI : undefined
  if (typeof base === 'string' && base !== '') return base
  return hostTransportBase()
}

export function hostRouteUrl(path: string, baseUrl: string = hostHttpBase()): URL {
  return new URL(path.replace(/^\/+/, ''), directoryBase(baseUrl))
}

export function hostWebSocketUrl(path: string, baseUrl: string = hostTransportBase()): URL {
  const url = hostRouteUrl(path, baseUrl)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url
}

export async function callTaskVizApi<T>(
  method: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> {
  let res: Response
  try {
    res = await fetch(hostRouteUrl(`task-viz/api/${method}`).href, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch (err) {
    throw new Error(err instanceof Error ? err.message : String(err))
  }
  const data = (await res.json()) as ApiEnvelope<T>
  if (!res.ok || !data.ok || data.result === undefined) {
    throw new Error(data.error?.message ?? `TaskViz API failed (${res.status})`)
  }
  return data.result
}

export function applyDeltaToSnapshot(
  prev: SessionVizSnapshot,
  event: VizDeltaEvent,
): SessionVizSnapshot {
  const base: SessionVizSnapshot = {
    ...prev,
    seq: event.seq,
    activity: updateActivity(prev.activity, event, event.at ?? Date.now()),
    updatedAt: event.at ?? Date.now(),
  }

  switch (event.type) {
    case 'counts.updated':
      return {
        ...base,
        fileCount: event.payload.fileCount ?? prev.fileCount,
        commandCount: event.payload.commandCount ?? prev.commandCount,
        isGitRepo: event.payload.isGitRepo ?? prev.isGitRepo,
      }
    case 'focus.updated':
      return { ...base, focus: event.payload }
    case 'steps.updated':
      return {
        ...base,
        steps: event.payload.steps,
        stepsAuthority: event.payload.authority,
      }
    case 'subagent.upserted': {
      const idx = prev.subagents.findIndex((s) => s.taskId === event.payload.taskId && s.parentSessionId === event.payload.parentSessionId)
      const next = [...prev.subagents]
      if (idx >= 0) next[idx] = event.payload
      else next.push(event.payload)
      return { ...base, subagents: pruneAgents(next) }
    }
    case 'files.updated':
      return { ...base, files: event.payload, isGitRepo: event.payload.isGitRepo ?? prev.isGitRepo }
    case 'artifact.upserted': {
      const idx = prev.artifacts.findIndex((a) => a.id === event.payload.id)
      const next = [...prev.artifacts]
      if (idx >= 0) next[idx] = event.payload
      else next.push(event.payload)
      return { ...base, artifacts: next }
    }
    case 'review.changed':
      return { ...base, pendingReview: event.payload }
    case 'terminal.appended': {
      const { removedTerminalIds, removedEntryIds, clearedOutputIds, ...term } = event.payload
      const next = prev.terminals.filter(t => !removedTerminalIds?.includes(t.terminalId))
      const idx = next.findIndex(t => t.terminalId === term.terminalId)
      if (idx >= 0) {
        const existing = next[idx]!
        next[idx] = {
          ...existing,
          ...term,
          ...((removedEntryIds || clearedOutputIds) && existing.entries
            ? { entries: existing.entries
                .filter(e => !removedEntryIds?.includes(e.id))
                .map(e => clearedOutputIds?.includes(e.id) ? withoutOutput(e) : e) }
            : {}),
        }
      } else {
        next.push(term)
      }
      return { ...base, terminals: next }
    }
    case 'terminal.command.upserted': {
      const { terminalId, title, command, status, exitCode, entry, truncatedEntries, updatedAt,
        removedTerminalIds, removedEntryIds, clearedOutputIds, lines, truncatedLines } = event.payload
      const next = prev.terminals.filter(t => !removedTerminalIds?.includes(t.terminalId))
      const idx = next.findIndex(t => t.terminalId === terminalId)
      if (idx >= 0) {
        const existing = next[idx]!
        const prevEntries = (existing.entries ?? [])
          .filter(e => !removedEntryIds?.includes(e.id))
          .map(e => clearedOutputIds?.includes(e.id) ? withoutOutput(e) : e)
        const eIdx = prevEntries.findIndex((e) => e.id === entry.id)
        if (eIdx >= 0) prevEntries[eIdx] = entry
        else prevEntries.push(entry)
        while (prevEntries.length > MAX_TERMINAL_ENTRIES) {
          prevEntries.shift()
        }
        next[idx] = {
          ...existing,
          title,
          ...(command !== undefined ? { command } : {}),
          status,
          ...(exitCode !== undefined ? { exitCode } : {}),
          ...(lines ? { lines, truncatedLines: truncatedLines ?? 0 } : {}),
          entries: prevEntries,
          truncatedEntries,
          updatedAt,
        }
      } else {
        next.push({
          terminalId,
          title,
          ...(command !== undefined ? { command } : {}),
          status,
          ...(exitCode !== undefined ? { exitCode } : {}),
          lines: [],
          truncatedLines: 0,
          entries: [entry],
          truncatedEntries,
          updatedAt,
        })
      }
      return { ...base, terminals: next }
    }
    default:
      return base
  }
}

export interface SessionVizSubscription {
  dispose: () => void
  setView: (view: SnapshotView) => void
}

interface SessionVizCallbacks {
  // Passive dock, title and review observers can wait for the host to switch chats.
  defer?: boolean
  view?: SnapshotView
  onSnapshot: (snapshot: SessionVizSnapshot) => void
  onDelta: (event: VizDeltaEvent, latest: SessionVizSnapshot | null) => void
  onConnectionChange?: (connected: boolean) => void
}

interface SharedSessionChannel {
  view: SnapshotView
  reconcile: () => void
  firstSnapshotMs?: number
  subscribers: Set<SessionVizCallbacks>
  latestSnapshot: SessionVizSnapshot | null
  connected: boolean
  ws?: WebSocket
  startTimer?: ReturnType<typeof setTimeout>
  start?: () => void
  retryTimer?: ReturnType<typeof setTimeout>
  initialTimer?: ReturnType<typeof setTimeout>
  request?: AbortController
  backoffMs: number
  lastSeq: number
  disposed: boolean
}

const sharedChannels = new Map<string, SharedSessionChannel>()

export function firstSnapshotMs(sessionId: string) {
  return sharedChannels.get(sessionId)?.firstSnapshotMs
}

function createSharedChannel(sessionId: string, view: SnapshotView): SharedSessionChannel {
  const started = performance.now()
  const channel: SharedSessionChannel = {
    view,
    reconcile: () => {
      let files = false
      let terminals = false
      for (const sub of channel.subscribers) {
        const scope = sub.view ?? 'full'
        files ||= scope === 'files' || scope === 'full'
        terminals ||= scope === 'terminals' || scope === 'full'
      }
      const next = files ? terminals ? 'full' : 'files' : terminals ? 'terminals' : 'summary'
      if (channel.start) {
        channel.view = next
        if ([...channel.subscribers].some(sub => !sub.defer)) channel.start()
        return
      }
      if (next === channel.view) return
      channel.view = next
      channel.request?.abort()
      channel.request = undefined
      clearTimeout(channel.initialTimer)
      channel.initialTimer = setTimeout(() => void resync(), 1000)
      if (channel.ws?.readyState === 1) channel.ws.send(next)
    },
    subscribers: new Set(),
    latestSnapshot: null,
    connected: false,
    backoffMs: 500,
    lastSeq: -1,
    disposed: false,
  }

  const notifyConnection = (connected: boolean): void => {
    channel.connected = connected
    for (const cb of channel.subscribers) {
      cb.onConnectionChange?.(connected)
    }
  }

  const notifySnapshot = (snap: SessionVizSnapshot): void => {
    if (snap.view && snap.view !== channel.view) return
    channel.firstSnapshotMs ??= performance.now() - started
    clearTimeout(channel.initialTimer)
    channel.initialTimer = undefined
    channel.latestSnapshot = snap
    channel.lastSeq = snap.seq
    for (const cb of channel.subscribers) {
      cb.onSnapshot(snap)
    }
  }

  const notifyDelta = (event: VizDeltaEvent): void => {
    channel.lastSeq = event.seq
    if (channel.latestSnapshot) {
      channel.latestSnapshot = applyDeltaToSnapshot(channel.latestSnapshot, event)
    }
    for (const cb of channel.subscribers) {
      cb.onDelta(event, channel.latestSnapshot)
    }
  }

  const resync = async (): Promise<void> => {
    if (channel.request || channel.disposed) return
    const request = channel.request = new AbortController()
    try {
      const snap = await callTaskVizApi<SessionVizSnapshot>('snapshot', { sessionId, view: channel.view }, request.signal)
      if (!request.signal.aborted && !channel.disposed && snap.seq >= channel.lastSeq) {
        notifySnapshot(snap)
      }
    } catch {
      // Ignore transient resync failure; WS reconnect will retry.
    } finally {
      if (channel.request === request) channel.request = undefined
    }
  }

  const scheduleReconnect = (): void => {
    if (channel.disposed || channel.retryTimer) return
    const wait = channel.backoffMs
    channel.backoffMs = Math.min(channel.backoffMs * 2, 10_000)
    channel.retryTimer = setTimeout(() => {
      channel.retryTimer = undefined
      connect()
    }, wait)
  }

  const connect = (): void => {
    if (channel.disposed) return

    const requested = channel.view
    let url: string
    try {
      url = hostWebSocketUrl(
        `task-viz/ws?sessionId=${encodeURIComponent(sessionId)}&view=${requested}`,
      ).href
    } catch {
      scheduleReconnect()
      return
    }

    let ws: WebSocket
    try {
      ws = new WebSocket(url)
      channel.ws = ws
    } catch {
      scheduleReconnect()
      return
    }

    ws.onopen = () => {
      if (channel.disposed || channel.ws !== ws) return
      channel.backoffMs = 500
      if (requested !== channel.view) ws.send(channel.view)
      notifyConnection(true)
    }

    ws.onmessage = (msg) => {
      if (channel.disposed || channel.ws !== ws) return
      try {
        const frame = JSON.parse(String(msg.data)) as
          | { type: 'snapshot'; snapshot: SessionVizSnapshot }
          | { type: 'delta'; event: VizDeltaEvent }
        if (frame.type === 'snapshot') {
          if (frame.snapshot.view && frame.snapshot.view !== channel.view) return
          channel.request?.abort()
          channel.request = undefined
          notifySnapshot(frame.snapshot)
        } else if (frame.type === 'delta') {
          if (frame.event.seq <= channel.lastSeq) return
          if (!channel.latestSnapshot || frame.event.seq !== channel.lastSeq + 1) {
            void resync()
            return
          }
          notifyDelta(frame.event)
        }
      } catch {
        // Ignore malformed frame
      }
    }

    ws.onclose = () => {
      if (channel.ws !== ws) return
      channel.ws = undefined
      if (channel.disposed) return
      notifyConnection(false)
      scheduleReconnect()
    }

    ws.onerror = () => {
      ws.close()
    }
  }

  // Briefly visiting a chat should cost no socket, disk read or snapshot.
  // An explicitly opened panel starts the same channel immediately.
  channel.start = () => {
    clearTimeout(channel.startTimer)
    channel.start = undefined
    channel.initialTimer = setTimeout(() => void resync(), 1000)
    connect()
  }
  channel.startTimer = setTimeout(channel.start, 180)

  return channel
}

export function subscribeSessionViz(
  sessionId: string,
  callbacks: SessionVizCallbacks,
): SessionVizSubscription {
  let channel = sharedChannels.get(sessionId)
  if (!channel) {
    channel = createSharedChannel(sessionId, callbacks.view ?? 'full')
    sharedChannels.set(sessionId, channel)
  }

  channel.subscribers.add(callbacks)
  channel.reconcile()
  callbacks.onConnectionChange?.(channel.connected)
  if (channel.latestSnapshot !== null) {
    callbacks.onSnapshot(channel.latestSnapshot)
  }

  let unsubscribed = false
  return {
    setView: (view) => {
      if (unsubscribed || callbacks.view === view) return
      callbacks.view = view
      channel.reconcile()
    },
    dispose: () => {
      if (unsubscribed) return
      unsubscribed = true
      const active = sharedChannels.get(sessionId)
      if (!active || active !== channel) return
      active.subscribers.delete(callbacks)
      if (active.subscribers.size === 0) {
        active.disposed = true
        clearTimeout(active.startTimer)
        clearTimeout(active.initialTimer)
        active.request?.abort()
        active.latestSnapshot = null
        if (active.retryTimer) {
          clearTimeout(active.retryTimer)
          active.retryTimer = undefined
        }
        const ws = active.ws
        active.ws = undefined
        ws?.close()
        sharedChannels.delete(sessionId)
      } else active.reconcile()
    },
  }
}

export async function readArtifactContent(
  sessionId: string,
  artifactId: string,
): Promise<{ meta: ArtifactMeta; content: string }> {
  return callTaskVizApi<{ meta: ArtifactMeta; content: string }>('artifact.read', {
    sessionId,
    artifactId,
  })
}

export async function resolveReviewRequest(
  sessionId: string,
  reviewId: string,
  approved: boolean,
  feedback?: string,
): Promise<{ ok: boolean; deferred: boolean }> {
  return callTaskVizApi<{ ok: boolean; deferred: boolean }>('review.resolve', {
    sessionId,
    reviewId,
    approved,
    ...(feedback ? { feedback } : {}),
  })
}

export async function switchFilesDiffMode(
  sessionId: string,
  mode: 'session' | 'workspace',
): Promise<FilesSnapshot> {
  const res = await callTaskVizApi<{ mode: 'session' | 'workspace'; entries: FilesSnapshot['entries'] }>(
    'files.mode',
    { sessionId, mode },
  )
  return {
    mode: res.mode,
    touchedPaths: [],
    entries: res.entries,
    updatedAt: Date.now(),
  }
}

export async function refreshFilesDiff(sessionId: string): Promise<FilesSnapshot['entries']> {
  const res = await callTaskVizApi<{ entries: FilesSnapshot['entries'] }>('files.refresh', {
    sessionId,
  })
  return res.entries
}
