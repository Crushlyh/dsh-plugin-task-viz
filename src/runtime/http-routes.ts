import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer } from 'ws'
import type {
  DshHostContext,
  DshHttpRequest,
  DshHttpResponse,
  SnapshotView,
  VizDeltaEvent,
} from '../shared/types.js'
import type { HybridDiffEngine } from './collectors/diff-engine.js'
import type { ReviewGateController } from './gate.js'
import { resolveSessionCwd } from './session-cwd.js'
import type { TaskVizStore } from './store.js'

const MAX_JSON_BODY_BYTES = 1024 * 1024

function validView(input: unknown): SnapshotView | undefined {
  return input === 'summary' || input === 'files' || input === 'terminals' || input === 'full' ? input : undefined
}

function writeJson(res: DshHttpResponse, status: number, body: unknown): void {
  writeJsonText(res, status, JSON.stringify(body))
}

function writeJsonText(res: DshHttpResponse, status: number, text: string): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(text)
}

async function readJsonBody(req: DshHttpRequest): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    total += buf.length
    if (total > MAX_JSON_BODY_BYTES) {
      throw new Error('Request JSON body exceeds 1 MiB limit')
    }
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  const parsed = JSON.parse(raw) as unknown
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Request JSON body must be an object')
  }
  return parsed as Record<string, unknown>
}

export function registerTaskVizRoutes(deps: {
  ctx: DshHostContext
  fence: (req: DshHttpRequest) => boolean
  store: TaskVizStore
  gate: ReviewGateController
  diffEngine: HybridDiffEngine
}): () => void {
  const { ctx, fence, store, gate, diffEngine } = deps
  const webServer = ctx.webServer
  if (!webServer) return () => {}

  const disposers: Array<() => void> = []

  // 1. JSON API routes: POST /task-viz/api/<method>
  disposers.push(
    webServer.register({
      auth: 'required',
      kind: 'prefix',
      path: '/task-viz/api',
      handler: async (req, res) => {
        if (!fence(req)) {
          writeJson(res, 403, { ok: false, error: { code: 'forbidden', message: 'forbidden' } })
          return
        }
        if (req.method !== 'POST') {
          writeJson(res, 405, { ok: false, error: { code: 'method-error', message: 'method not allowed' } })
          return
        }

        const pathname = new URL(req.url ?? '/', 'http://dsh.internal').pathname
        const method = pathname.startsWith('/task-viz/api/')
          ? pathname.slice('/task-viz/api/'.length)
          : ''

        try {
          const body = await readJsonBody(req)
          const sessionId =
            typeof body['sessionId'] === 'string' && body['sessionId'].trim() !== ''
              ? body['sessionId'].trim()
              : 'default'

          if (method === 'snapshot') {
            const workspaceRoot = await resolveSessionCwd(ctx, sessionId)
            await store.ensureHydrated(sessionId, workspaceRoot)
            writeJsonText(res, 200, store.serializeSnapshot(sessionId, 'http', validView(body.view)))
            return
          }

          if (method === 'diagnostics') {
            if (req.headers?.['content-type']?.split(';')[0]?.trim() !== 'application/json') {
              writeJson(res, 415, { ok: false, error: { message: 'JSON required' } })
              return
            }
            await store.ensureHydrated(sessionId)
            writeJson(res, 200, { ok: true, result: store.diagnostics(sessionId, body.releaseIdle === true) })
            return
          }

          if (method === 'artifact.read') {
            const artifactId = typeof body['artifactId'] === 'string' ? body['artifactId'] : ''
            if (!artifactId) {
              writeJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'artifactId is required' } })
              return
            }
            await store.ensureHydrated(sessionId)
            const data = await store.readArtifactFile(sessionId, artifactId)
            if (!data) {
              writeJson(res, 404, { ok: false, error: { code: 'not-found', message: 'artifact not found' } })
              return
            }
            writeJson(res, 200, { ok: true, result: data })
            return
          }

          if (method === 'review.resolve') {
            const reviewId = typeof body['reviewId'] === 'string' ? body['reviewId'] : ''
            const approved = body['approved'] === true
            const feedback = typeof body['feedback'] === 'string' ? body['feedback'] : undefined
            if (!reviewId) {
              writeJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'reviewId is required' } })
              return
            }
            await store.ensureHydrated(sessionId)
            const outcome = gate.resolveReview(sessionId, reviewId, approved, feedback, 'ui')
            if (!outcome.ok) {
              writeJson(res, 404, { ok: false, error: { code: 'not-found', message: 'pending review not found' } })
              return
            }
            writeJson(res, 200, { ok: true, result: outcome })
            return
          }

          if (method === 'files.review') {
            if (req.headers?.['content-type']?.split(';')[0]?.trim() !== 'application/json') {
              writeJson(res, 415, { ok: false, error: { message: 'JSON required' } })
              return
            }
            await store.ensureHydrated(sessionId)
            const result = await diffEngine.fileAction(sessionId, body)
            writeJson(res, 200, { ok: true, result })
            return
          }

          if (method === 'files.mode') {
            const mode = body['mode'] === 'workspace' ? 'workspace' : 'session'
            const workspaceRoot = await resolveSessionCwd(ctx, sessionId)
            await store.ensureHydrated(sessionId, workspaceRoot)
            store.setFilesMode(sessionId, mode)
            const entries = await diffEngine.refreshDiff(sessionId, workspaceRoot)
            writeJson(res, 200, { ok: true, result: { mode, entries } })
            return
          }

          if (method === 'files.refresh') {
            const workspaceRoot = await resolveSessionCwd(ctx, sessionId)
            await store.ensureHydrated(sessionId, workspaceRoot)
            const entries = await diffEngine.refreshDiff(sessionId, workspaceRoot)
            writeJson(res, 200, { ok: true, result: { entries } })
            return
          }

          writeJson(res, 404, {
            ok: false,
            error: { code: 'not-found', message: `unknown task-viz API method "${method}"` },
          })
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          writeJson(res, 400, { ok: false, error: { code: 'bad-request', message } })
        }
      },
    }),
  )

  // 2. Sandboxed HTML Artifact route: GET /task-viz/artifact-html?sessionId=...&artifactId=...
  disposers.push(
    webServer.register({
      auth: 'required',
      kind: 'exact',
      path: '/task-viz/artifact-html',
      handler: async (req, res) => {
        if (!fence(req)) {
          res.writeHead(403)
          res.end('forbidden')
          return
        }
        if (req.method !== 'GET') {
          res.writeHead(405)
          res.end()
          return
        }
        try {
          const url = new URL(req.url ?? '/', 'http://dsh.internal')
          const sessionId = url.searchParams.get('sessionId') ?? 'default'
          const artifactId = url.searchParams.get('artifactId') ?? ''
          if (!artifactId) {
            res.writeHead(400)
            res.end('artifactId is required')
            return
          }
          await store.ensureHydrated(sessionId)
          const data = await store.readArtifactFile(sessionId, artifactId)
          if (!data || data.meta.kind !== 'html') {
            res.writeHead(404)
            res.end('html artifact not found')
            return
          }
          res.writeHead(200, {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-cache',
            'x-content-type-options': 'nosniff',
            'referrer-policy': 'no-referrer',
            // Strict sandbox: allow scripts inside opaque origin, explicitly omit allow-same-origin.
            'content-security-policy': "sandbox allow-scripts; object-src 'none'",
          })
          res.end(data.content)
        } catch (err) {
          res.writeHead(400)
          res.end(err instanceof Error ? err.message : String(err))
        }
      },
    }),
  )

  // 3. Real-time Delta WebSocket: WS /task-viz/ws?sessionId=...
  if (typeof webServer.registerUpgrade === 'function') {
    const wss = new WebSocketServer({ noServer: true, maxPayload: 128 })
    disposers.push(
      webServer.registerUpgrade({
        auth: 'required',
        path: '/task-viz/ws',
        handler: (req, socket, head) => {
          if (!fence(req)) {
            socket.destroy()
            return
          }
          wss.handleUpgrade(req as IncomingMessage, socket as Duplex, head, (ws) => {
            void attachVizSocket(ctx, store, ws, req)
          })
        },
      }),
    )
    disposers.push(() => {
      for (const client of wss.clients) {
        client.close()
      }
      wss.close()
    })
  }

  return () => {
    for (const dispose of disposers.reverse()) {
      try {
        dispose()
      } catch {
        // Ignore teardown errors
      }
    }
  }
}

async function attachVizSocket(
  ctx: DshHostContext,
  store: TaskVizStore,
  ws: WebSocket,
  req: DshHttpRequest,
): Promise<void> {
  try {
    const url = new URL(req.url ?? '/', 'http://dsh.internal')
    const sessionId = url.searchParams.get('sessionId') ?? 'default'
    let view = validView(url.searchParams.get('view'))
    let ready = false
    const sendSnapshot = () => {
      if (ws.readyState !== WebSocket.OPEN) return
      if (ws.bufferedAmount > 8 * 1024 * 1024) return ws.terminate()
      ws.send(store.serializeSnapshot(sessionId, 'ws', view))
    }
    ws.on('error', () => ws.terminate())
    ws.on('message', (message, binary) => {
      const next = !binary && validView(message.toString())
      if (!next || next === view) return
      view = next
      if (ready) sendSnapshot()
    })
    const workspaceRoot = await resolveSessionCwd(ctx, sessionId)
    await store.ensureHydrated(sessionId, workspaceRoot)

    // The connection may already have closed while resolving the session.
    if (ws.readyState !== WebSocket.OPEN) return
    ready = true
    sendSnapshot()

    const unsubscribe = store.subscribe(sessionId, (event: VizDeltaEvent) => {
      if (ws.readyState !== WebSocket.OPEN) return
      // A stalled peer can reconnect for a snapshot instead of queuing unbounded deltas.
      if (ws.bufferedAmount > 8 * 1024 * 1024) {
        ws.terminate()
        return
      }
      ws.send(JSON.stringify({ type: 'delta', event: view ? store.projectDelta(event, view) : event }))
    })

    ws.on('close', unsubscribe)
    ws.on('error', unsubscribe)
  } catch (err) {
    ws.close(1011, err instanceof Error ? err.message : String(err))
  }
}
