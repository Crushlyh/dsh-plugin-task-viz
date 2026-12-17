import type {
  ArtifactMeta,
  FilesSnapshot,
  SessionVizSnapshot,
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
): Promise<T> {
  let res: Response
  try {
    res = await fetch(hostRouteUrl(`task-viz/api/${method}`).href, {
      method: 'POST',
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
    updatedAt: Date.now(),
  }

  switch (event.type) {
    case 'focus.updated':
      return { ...base, focus: event.payload }
    case 'steps.updated':
      return {
        ...base,
        steps: event.payload.steps,
        stepsAuthority: event.payload.authority,
      }
    case 'subagent.upserted': {
      const idx = prev.subagents.findIndex((s) => s.taskId === event.payload.taskId)
      const next = [...prev.subagents]
      if (idx >= 0) next[idx] = event.payload
      else next.push(event.payload)
      return { ...base, subagents: next }
    }
    case 'files.updated':
      return { ...base, files: event.payload }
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
      const idx = prev.terminals.findIndex((t) => t.terminalId === event.payload.terminalId)
      const next = [...prev.terminals]
      if (idx >= 0) next[idx] = event.payload
      else next.push(event.payload)
      return { ...base, terminals: next }
    }
    default:
      return base
  }
}

export interface SessionVizSubscription {
  dispose: () => void
}

export function subscribeSessionViz(
  sessionId: string,
  callbacks: {
    onSnapshot: (snapshot: SessionVizSnapshot) => void
    onDelta: (event: VizDeltaEvent) => void
    onConnectionChange?: (connected: boolean) => void
  },
): SessionVizSubscription {
  let disposed = false
  let ws: WebSocket | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let backoffMs = 500
  let lastSeq = -1
  let resyncing = false

  const resync = async (): Promise<void> => {
    if (resyncing || disposed) return
    resyncing = true
    try {
      const snap = await callTaskVizApi<SessionVizSnapshot>('snapshot', { sessionId })
      if (!disposed) {
        lastSeq = snap.seq
        callbacks.onSnapshot(snap)
      }
    } catch {
      // Ignore transient resync failure; WS reconnect will retry.
    } finally {
      resyncing = false
    }
  }

  const connect = (): void => {
    if (disposed) return

    let url: string
    try {
      url = hostWebSocketUrl(
        `task-viz/ws?sessionId=${encodeURIComponent(sessionId)}`,
      ).href
    } catch {
      scheduleReconnect()
      return
    }

    try {
      ws = new WebSocket(url)
    } catch {
      scheduleReconnect()
      return
    }

    ws.onopen = () => {
      backoffMs = 500
      callbacks.onConnectionChange?.(true)
    }

    ws.onmessage = (msg) => {
      try {
        const frame = JSON.parse(String(msg.data)) as
          | { type: 'snapshot'; snapshot: SessionVizSnapshot }
          | { type: 'delta'; event: VizDeltaEvent }
        if (frame.type === 'snapshot') {
          lastSeq = frame.snapshot.seq
          callbacks.onSnapshot(frame.snapshot)
        } else if (frame.type === 'delta') {
          if (lastSeq >= 0 && frame.event.seq !== lastSeq + 1) {
            void resync()
            return
          }
          lastSeq = frame.event.seq
          callbacks.onDelta(frame.event)
        }
      } catch {
        // Ignore malformed frame
      }
    }

    ws.onclose = () => {
      callbacks.onConnectionChange?.(false)
      scheduleReconnect()
    }

    ws.onerror = () => {
      ws?.close()
    }
  }

  const scheduleReconnect = (): void => {
    if (disposed || retryTimer) return
    const wait = backoffMs
    backoffMs = Math.min(backoffMs * 2, 10_000)
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      connect()
    }, wait)
  }

  void resync()
  connect()

  return {
    dispose: () => {
      disposed = true
      if (retryTimer) clearTimeout(retryTimer)
      ws?.close()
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
