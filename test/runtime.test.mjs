import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { createServer } from 'node:http'
import { WebSocket } from 'ws'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Readable } from 'node:stream'
import { createTaskVizApply, deriveFallbackFocus, normalizeConfig, TaskVizStore } from '../lib/runtime.js'

function createMockHost({ withWebServer = false, admitAll = true, services = {} } = {}) {
  const tools = new Map()
  const listeners = new Map()
  const routes = []
  const upgrades = []
  const effects = []
  const promptSections = []
  let provided = null

  const ctx = {
    get(name) {
      return services[name]
    },
    tools: {
      register(def) {
        tools.set(def.name, def)
        return () => tools.delete(def.name)
      },
    },
    systemPrompt: {
      getSectionOrder: () => 500,
      section(def) {
        promptSections.push(def)
        return () => {}
      },
    },
    on(event, fn) {
      const list = listeners.get(event) ?? []
      list.push(fn)
      listeners.set(event, list)
      return () => {
        const cur = listeners.get(event) ?? []
        listeners.set(
          event,
          cur.filter((f) => f !== fn),
        )
      }
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') effects.push(dispose)
      return () => {}
    },
    provide(_name, val) {
      provided = val
    },
    inject(deps, cb) {
      if (withWebServer && deps.includes('webServer')) {
        const scoped = {
          ...ctx,
          webServer: {
            register(route) {
              routes.push(route)
              return () => {}
            },
            registerUpgrade(up) {
              upgrades.push(up)
              return () => {}
            },
          },
          connection: {
            admit: () => (admitAll ? { ok: true } : { rejection: 'forbidden' }),
          },
        }
        const dispose = cb(scoped)
        return { dispose: () => dispose?.() }
      }
      if (withWebServer && deps.includes('connection.authentication')) {
        const dispose = cb({
          ...ctx,
          connection: {
            admit: () => (admitAll ? { ok: true } : { rejection: 'forbidden' }),
          },
        })
        return { dispose: () => dispose?.() }
      }
      return { dispose: () => {} }
    },
  }

  async function emitPreExecute(exec) {
    const fns = listeners.get('tools/pre-execute') ?? []
    let idx = 0
    const next = async () => {
      if (idx < fns.length) {
        const fn = fns[idx++]
        return fn(exec, next)
      }
      return { kind: 'allow' }
    }
    return next()
  }

  async function emitPostExecute(exec, result) {
    const fns = listeners.get('tools/post-execute') ?? []
    let idx = 0
    const next = async () => {
      if (idx < fns.length) {
        const fn = fns[idx++]
        return fn(exec, result, next)
      }
      return result
    }
    return next()
  }

  function emitEvent(eventName, ...args) {
    for (const fn of listeners.get(eventName) ?? []) {
      fn(...args)
    }
  }

  async function disposeAll() {
    for (const d of effects.reverse()) {
      await d()
    }
  }

  return {
    ctx,
    tools,
    routes,
    upgrades,
    promptSections,
    getProvided: () => provided,
    emitPreExecute,
    emitPostExecute,
    emitEvent,
    disposeAll,
  }
}

function mockHttpCall(route, { method = 'POST', url, body, headers = {} } = {}) {
  return new Promise((resolve) => {
    const stream = Readable.from(body !== undefined ? [JSON.stringify(body)] : [])
    const req = Object.assign(stream, {
      method,
      url,
      headers,
    })
    const headersOut = {}
    let statusCode = 200
    const chunks = []
    const res = Object.assign(new EventEmitter(), {
      writeHead(code, headers = {}) {
        statusCode = code
        Object.assign(headersOut, headers)
      },
      end(data) {
        if (data !== undefined) chunks.push(String(data))
        resolve({ status: statusCode, headers: headersOut, body: chunks.join('') })
      },
    })
    void route.handler(req, res)
  })
}

const defineTool = (def) => def

test('one socket projects hidden collections and switches views without missing events', { timeout: 8000 }, async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-view-'))
  const host = createMockHost({ withWebServer: true })
  createTaskVizApply({ defineTool })(host.ctx, { baseDir })
  const { store } = host.getProvided()
  const server = createServer()
  const sid = 'view'
  let ws
  try {
    server.on('upgrade', host.upgrades[0].handler)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    store.setFocusExplicit(sid, 'visible')
    store.updateFilesEntries(sid, [{ path: 'x', patch: 'file-body', status: 'M' }])
    ws = new WebSocket('ws://127.0.0.1:' + server.address().port + '/task-viz/ws?sessionId=view&view=summary')
    const receive = async () => JSON.parse((await once(ws, 'message'))[0].toString())
    const { snapshot } = await receive()
    assert.equal(snapshot.view, 'summary')
    assert.equal(snapshot.fileCount, 1)
    assert.deepEqual(snapshot.files.entries, [])
    assert.equal(snapshot.focus.text, 'visible')
    store.upsertTerminalCommand(sid, { terminalId: 'shell', entry: {
      id: '1', terminalId: 'shell', command: 'private-command', toolName: 'bash', status: 'completed',
      stdout: ['log-body'], stderr: [], startedAt: 1, truncatedStdoutLines: 0, truncatedStderrLines: 0,
    } })
    const { event } = await receive()
    assert.equal(event.seq, snapshot.seq + 1)
    assert.equal(event.type, 'counts.updated')
    assert.equal(event.payload.commandCount, 1)
    assert.doesNotMatch(JSON.stringify(event), /private-command|log-body/)
    ws.send('files')
    const files = (await receive()).snapshot
    assert.equal(files.files.entries[0].patch, 'file-body')
    assert.deepEqual(files.terminals, [])
    ws.send('terminals')
    const terminals = (await receive()).snapshot
    assert.equal(terminals.terminals[0].entries[0].stdout[0], 'log-body')
    assert.equal(terminals.fileCount, 1)
    store.updateFilesEntries(sid, [{ path: 'x', patch: 'new-body', status: 'M' }])
    const fileEvent = (await receive()).event
    assert.equal(fileEvent.payload.fileCount, 1)
    assert.doesNotMatch(JSON.stringify(fileEvent), /new-body/)
    ws.send('full')
    const full = (await receive()).snapshot
    assert.equal(full.files.entries[0].patch, 'new-body')
    assert.equal(full.terminals.length, 1)
    const api = host.routes.find(r => r.path === '/task-viz/api')
    const result = await mockHttpCall(api, { url: '/task-viz/api/snapshot', body: { sessionId: sid, view: 'summary' } })
    assert.doesNotMatch(result.body, /new-body|log-body/)
    assert.equal(JSON.parse(result.body).result.commandCount, 1)
    const legacy = await mockHttpCall(api, { url: '/task-viz/api/snapshot', body: { sessionId: sid } })
    assert.match(legacy.body, /new-body/)
  } finally {
    ws?.terminate()
    server.close()
    await host.disposeAll()
    cleanDir(baseDir)
  }
})

test('diagnostics release only safe idle records and never delete persisted state', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-cache-'))
  const host = createMockHost({ withWebServer: true })
  createTaskVizApply({ defineTool })(host.ctx, { baseDir, snapshotDebounceMs: 60000 })
  const { store } = host.getProvided()
  try {
    await store.ensureHydrated('current')
    await store.ensureHydrated('watching')
    const off = store.subscribe('watching', () => {})
    store.setFocusExplicit('dirty', 'in progress')
    store.markTurnIdle('dirty')
    store.updateFilesEntries('current', [{ path: 'x', patch: '中文' }])
    const seed = new TaskVizStore(normalizeConfig({ baseDir }))
    try {
      seed.setFocusExplicit('idle', 'saved')
      seed.markTurnIdle('idle')
    } finally { await seed.dispose() }
    await store.ensureHydrated('idle')
    const api = host.routes.find(r => r.path === '/task-viz/api')
    const req = { url: '/task-viz/api/diagnostics', body: { sessionId: 'current', releaseIdle: true } }
    assert.equal((await mockHttpCall(api, req)).status, 415)
    const result = await mockHttpCall(api, { ...req, headers: { 'content-type': 'application/json' } })
    const stats = JSON.parse(result.body).result
    assert.equal(stats.previewBytes, 6)
    assert.equal(stats.released, 1)
    assert.equal(stats.resident, 3)
    assert.equal((await store.hydrate('idle')).focus.text, 'saved')
    off()
  } finally {
    await host.disposeAll()
    cleanDir(baseDir)
  }
})

function cleanDir(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })
  } catch {
    // Ignore transient Windows Defender/indexer lock on OS temp dir cleanup
  }
}

test('update_focus explicit precedence over fallback and turn/end idle transition', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-focus-'))
  const host = createMockHost()
  createTaskVizApply({ defineTool })(host.ctx, { baseDir, snapshotDebounceMs: 20 })

  const updateFocus = host.tools.get('update_focus')
  assert.ok(updateFocus)

  const sessionId = 'sess-focus'
  await host.emitPreExecute({ name: 'read_file', arguments: { path: 'src/auth.ts' }, sessionId, turnId: 't1' })
  let snap = host.getProvided().store.getSnapshot(sessionId)
  assert.equal(snap.focus.source, 'derived')
  assert.match(snap.focus.text, /auth\.ts/)

  await updateFocus.execute({ focus: 'Refactoring auth middleware' }, { sessionId, turnId: 't1' })
  await host.emitPreExecute({ name: 'read_file', arguments: { path: 'src/other.ts' }, sessionId, turnId: 't1' })
  snap = host.getProvided().store.getSnapshot(sessionId)
  assert.equal(snap.focus.source, 'explicit')
  assert.equal(snap.focus.text, 'Refactoring auth middleware')

  host.emitEvent('session/event', { id: sessionId }, { type: 'turn/end', data: { reason: 'completed' } })
  snap = host.getProvided().store.getSnapshot(sessionId)
  assert.equal(snap.focus.source, 'idle')
  assert.equal(snap.focus.activeToolCount, 0)

  await host.disposeAll()
  cleanDir(baseDir)
})

test('update_steps validation and tool-todo compatibility lock', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-steps-'))
  const host = createMockHost()
  createTaskVizApply({ defineTool })(host.ctx, { baseDir })

  const updateSteps = host.tools.get('update_steps')
  const sessionId = 'sess-steps'

  // Passive read-through from tool-todo initially works
  await host.emitPostExecute(
    { name: 'todo_write', arguments: { todos: [{ content: 'Read repo', status: 'in_progress' }] }, sessionId },
    { value: 'ok' },
  )
  let snap = host.getProvided().store.getSnapshot(sessionId)
  assert.equal(snap.stepsAuthority, 'tool-todo')
  assert.equal(snap.steps[0].title, 'Read repo')

  // Calling update_steps locks authority to update_steps
  await updateSteps.execute(
    {
      steps: [
        { title: 'Step A', status: 'done' },
        { title: 'Step B', status: 'in_progress' },
        { title: 'Step C', status: 'pending' },
      ],
    },
    { sessionId },
  )
  await host.emitPostExecute(
    { name: 'todo_write', arguments: { todos: [{ content: 'Overwrite attempt', status: 'pending' }] }, sessionId },
    { value: 'ok' },
  )
  snap = host.getProvided().store.getSnapshot(sessionId)
  assert.equal(snap.stepsAuthority, 'update_steps')
  assert.equal(snap.steps.length, 3)
  assert.equal(snap.steps[0].title, 'Step A')

  // Exceeding maxSteps (12) rejects
  await assert.rejects(
    updateSteps.execute(
      {
        steps: Array.from({ length: 13 }, (_, i) => ({ title: `S${i}`, status: 'pending' })),
      },
      { sessionId },
    ),
    /at most 12/,
  )

  await host.disposeAll()
  cleanDir(baseDir)
})

test('write_artifact path traversal safety, review gate blocking, and headless policies', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-art-'))

  // 1. Headless fail-fast
  const hostFail = createMockHost({ withWebServer: false })
  createTaskVizApply({ defineTool })(hostFail.ctx, { baseDir, headlessReviewPolicy: 'fail-fast' })
  const writeArtFail = hostFail.tools.get('write_artifact')

  await assert.rejects(
    writeArtFail.execute(
      { name: '../escape.md', kind: 'plan', content: 'bad', summary: 'bad' },
      { sessionId: 's1' },
    ),
    /Unsafe artifact name/,
  )
  await assert.rejects(
    writeArtFail.execute(
      { name: 'C:\\abs.md', kind: 'plan', content: 'bad', summary: 'bad' },
      { sessionId: 's1' },
    ),
    /Unsafe artifact/,
  )

  const failRes = await writeArtFail.execute(
    {
      name: 'plan.md',
      kind: 'plan',
      content: '# Plan',
      summary: 'Initial plan',
      requestFeedback: true,
    },
    { sessionId: 's1' },
  )
  assert.equal(failRes.approved, false)
  assert.equal(failRes.resolvedBy, 'headless_policy')
  await hostFail.disposeAll()

  // 2. Interactive UI review blocking & HTTP route resolution
  const hostUi = createMockHost({ withWebServer: true, admitAll: true })
  createTaskVizApply({ defineTool })(hostUi.ctx, { baseDir })
  assert.deepEqual([...hostUi.routes, ...hostUi.upgrades].map(r => r.auth), ['required', 'required', 'required'])
  const writeArtUi = hostUi.tools.get('write_artifact')

  const pendingPromise = writeArtUi.execute(
    {
      name: 'review_plan.md',
      kind: 'plan',
      content: '# Plan v2',
      summary: 'Wait for approval',
      requestFeedback: true,
    },
    { sessionId: 's2' },
  )

  // Allow microtask to register pendingReview
  await new Promise((r) => setTimeout(r, 20))
  const snap = hostUi.getProvided().store.getSnapshot('s2')
  assert.ok(snap.pendingReview)

  const apiRoute = hostUi.routes.find((r) => r.path === '/task-viz/api')
  assert.ok(apiRoute)

  const resolveResp = await mockHttpCall(apiRoute, {
    method: 'POST',
    url: '/task-viz/api/review.resolve',
    body: {
      sessionId: 's2',
      reviewId: snap.pendingReview.reviewId,
      approved: false,
      feedback: 'Please split step 2',
    },
  })
  assert.equal(resolveResp.status, 200)

  const artResult = await pendingPromise
  assert.equal(artResult.approved, false)
  assert.equal(artResult.feedback, 'Please split step 2')
  assert.equal(artResult.resolvedBy, 'ui')

  // HTML artifact CSP route check
  const htmlRes = await writeArtUi.execute(
    {
      name: 'preview.html',
      kind: 'html',
      content: '<h1>Hello</h1><script>console.log(1)</script>',
      summary: 'HTML widget',
    },
    { sessionId: 's2' },
  )
  const htmlRoute = hostUi.routes.find((r) => r.path === '/task-viz/artifact-html')
  const htmlResp = await mockHttpCall(htmlRoute, {
    method: 'GET',
    url: `/task-viz/artifact-html?sessionId=s2&artifactId=${htmlRes.artifactId}`,
  })
  assert.equal(htmlResp.status, 200)
  assert.equal(htmlResp.headers['content-security-policy'], "sandbox allow-scripts; object-src 'none'")

  await hostUi.disposeAll()

  // 3. Fence denies unauthenticated requests with 403
  const hostDenied = createMockHost({ withWebServer: true, admitAll: false })
  createTaskVizApply({ defineTool })(hostDenied.ctx, { baseDir })
  const deniedApi = hostDenied.routes.find((r) => r.path === '/task-viz/api')
  const deniedResp = await mockHttpCall(deniedApi, {
    method: 'POST',
    url: '/task-viz/api/snapshot',
    body: { sessionId: 's2' },
  })
  assert.equal(deniedResp.status, 403)
  await hostDenied.disposeAll()

  cleanDir(baseDir)
})

test('hybrid diff engine works in both Git repos and non-Git directories', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-diff-base-'))
  const gitDir = mkdtempSync(join(tmpdir(), 'tv-diff-git-'))
  const plainDir = mkdtempSync(join(tmpdir(), 'tv-diff-plain-'))

  // Prepare Git repo
  execFileSync('git', ['init'], { cwd: gitDir })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: gitDir })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: gitDir })
  writeFileSync(join(gitDir, 'a.txt'), 'hello\n', 'utf8')
  writeFileSync(join(gitDir, 'b.txt'), 'untouched-by-session\n', 'utf8')
  execFileSync('git', ['add', '.'], { cwd: gitDir })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: gitDir })

  // Modify both files, but session only touches a.txt + untracked c.txt
  writeFileSync(join(gitDir, 'a.txt'), 'hello\nworld\n', 'utf8')
  writeFileSync(join(gitDir, 'b.txt'), 'changed-outside-session\n', 'utf8')
  writeFileSync(join(gitDir, 'c.txt'), 'new file\n', 'utf8')

  const host = createMockHost()
  createTaskVizApply({ defineTool })(host.ctx, { baseDir, diffDebounceMs: 10 })
  const { diffEngine, store } = host.getProvided()

  diffEngine.markFileTouched('s-git', gitDir, 'a.txt')
  diffEngine.markFileTouched('s-git', gitDir, 'c.txt')
  const sessionEntries = await diffEngine.refreshDiff('s-git', gitDir)
  assert.deepEqual(
    sessionEntries.map((e) => e.path),
    ['a.txt', 'c.txt'],
  )
  assert.equal(sessionEntries[0].additions, 1)

  store.setFilesMode('s-git', 'workspace')
  const wsEntries = await diffEngine.refreshDiff('s-git', gitDir)
  assert.deepEqual(
    wsEntries.map((e) => e.path),
    ['a.txt', 'b.txt', 'c.txt'],
  )

  // Non-Git directory fallback using pre-write snapshot
  mkdirSync(plainDir, { recursive: true })
  writeFileSync(join(plainDir, 'notes.md'), 'line 1\nline 2\n', 'utf8')
  await host.emitPreExecute({
    name: 'edit_file',
    arguments: { path: join(plainDir, 'notes.md') },
    sessionId: 's-plain',
    cwd: plainDir,
  })
  writeFileSync(join(plainDir, 'notes.md'), 'line 1\nline 2 modified\n', 'utf8')
  await host.emitPostExecute(
    {
      name: 'edit_file',
      arguments: { path: join(plainDir, 'notes.md') },
      sessionId: 's-plain',
      cwd: plainDir,
    },
    { value: 'ok' },
  )
  const plainEntries = await diffEngine.refreshDiff('s-plain', plainDir)
  assert.equal(plainEntries.length, 1)
  assert.equal(plainEntries[0].status, 'M')
  assert.match(plainEntries[0].patch, /\+line 2 modified/)

  await host.disposeAll()
  cleanDir(baseDir)
  cleanDir(gitDir)
  cleanDir(plainDir)
})

test('terminal ring buffer eviction, subagent upsert, and snapshot atomic persistence', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-ring-'))
  const host1 = createMockHost()
  createTaskVizApply({ defineTool })(host1.ctx, {
    baseDir,
    terminalMaxLines: 5,
    snapshotDebounceMs: 10,
  })
  const { store } = host1.getProvided()

  store.appendTerminalOutput('s-ring', {
    terminalId: 't1',
    chunk: 'L1\nL2\nL3\nL4\nL5\nL6\nL7\n',
  })
  store.upsertSubagent('s-ring', {
    taskId: 'sub-1',
    parentSessionId: 's-ring',
    role: 'Tester',
    status: 'running',
    startedAt: 1000,
    updatedAt: 1000,
  })

  const snap1 = store.getSnapshot('s-ring')
  assert.equal(snap1.terminals[0].lines.length, 5)
  assert.deepEqual(snap1.terminals[0].lines, ['L3', 'L4', 'L5', 'L6', 'L7'])
  assert.equal(snap1.terminals[0].truncatedLines, 2)
  assert.equal(snap1.subagents.length, 1)
  assert.equal(snap1.seq >= 2, true)

  await store.flushSession('s-ring')
  const persisted = JSON.parse(readFileSync(join(baseDir, 'task-viz', 's-ring.json'), 'utf8'))
  assert.equal(persisted.sessionId, 's-ring')
  await host1.disposeAll()

  // Hydrate into a fresh mount
  const host2 = createMockHost()
  createTaskVizApply({ defineTool })(host2.ctx, { baseDir })
  const hydrated = await host2.getProvided().store.hydrate('s-ring')
  assert.equal(hydrated.terminals[0].truncatedLines, 2)
  assert.equal(hydrated.subagents[0].role, 'Tester')

  await host2.disposeAll()
  cleanDir(baseDir)
})

test('session cwd resolves via workingDirectory and session.header.cwd, healing stale process.cwd snapshots', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-cwd-base-'))
  const projectDir = mkdtempSync(join(tmpdir(), 'tv-cwd-proj-'))
  const sessionId = 's-cwd-heal'

  // Seed stale snapshot with process.cwd() as workspaceRoot
  mkdirSync(join(baseDir, 'task-viz'), { recursive: true })
  writeFileSync(
    join(baseDir, 'task-viz', `${sessionId}.json`),
    JSON.stringify({
      version: 1,
      sessionId,
      workspaceRoot: process.cwd(),
      isGitRepo: false,
      seq: 0,
      updatedAt: 1000,
      focus: { text: '', source: 'idle', activeToolCount: 0, updatedAt: 1000 },
      stepsAuthority: 'none',
      steps: [],
      subagents: [],
      files: { mode: 'session', touchedPaths: [], entries: [], updatedAt: 1000 },
      artifacts: [],
      pendingReview: null,
      terminals: [],
    }),
    'utf8',
  )

  const liveSession = { id: sessionId, header: { cwd: projectDir } }
  const host = createMockHost({
    services: {
      sessions: { get: (id) => (id === sessionId ? liveSession : undefined) },
      workingDirectory: { get: (s) => s?.header?.cwd },
    },
  })
  createTaskVizApply({ defineTool })(host.ctx, { baseDir, diffDebounceMs: 10 })

  await host.emitPreExecute({
    name: 'write_file',
    arguments: { path: 'demo.txt' },
    session: liveSession,
  })
  writeFileSync(join(projectDir, 'demo.txt'), 'line 1\nline 2\n', 'utf8')
  await host.emitPostExecute(
    {
      name: 'write_file',
      arguments: { path: 'demo.txt' },
      session: liveSession,
    },
    { value: 'ok' },
  )

  const entries = await host.getProvided().diffEngine.refreshDiff(sessionId, projectDir)
  const snap = host.getProvided().store.getSnapshot(sessionId)
  assert.equal(snap.workspaceRoot, projectDir)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].path, 'demo.txt')
  assert.equal(entries[0].status, 'A')

  await host.disposeAll()
  cleanDir(baseDir)
  cleanDir(projectDir)
})

test('tracks top-level subagent/start and subagent/end events with prompt enrichment and duration preservation', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-subagent-'))
  const host = createMockHost()
  createTaskVizApply({ defineTool })(host.ctx, { baseDir, snapshotDebounceMs: 20 })

  const parentSessionId = 'sess-parent'
  const { store } = host.getProvided()

  // 1. Pre-execute enriches the upcoming subagent/start
  await host.emitPreExecute({
    name: 'subagent',
    arguments: { role: 'Code Reviewer', description: 'Inspect API diff and edge cases' },
    sessionId: parentSessionId,
  })
  host.emitEvent('subagent/start', {
    runId: 'run-1',
    id: 'child-1',
    parentSessionId,
    provider: 'default-provider',
    local: true,
  })

  let snap = store.getSnapshot(parentSessionId)
  assert.equal(snap.subagents.length, 1)
  assert.equal(snap.subagents[0].taskId, 'run-1')
  assert.equal(snap.subagents[0].childSessionId, 'child-1')
  assert.equal(snap.subagents[0].role, 'Code Reviewer')
  assert.equal(snap.subagents[0].focus, 'Inspect API diff and edge cases')
  assert.equal(snap.subagents[0].status, 'running')
  const startedAt1 = snap.subagents[0].startedAt

  await new Promise((r) => setTimeout(r, 15))
  host.emitEvent('subagent/end', {
    runId: 'run-1',
    id: 'child-1',
    parentSessionId,
    provider: 'default-provider',
    local: true,
    stopReason: 'stop',
    lastAssistantMessage: { content: [{ type: 'text', text: 'Reviewed 3 files cleanly.' }] },
  })

  snap = store.getSnapshot(parentSessionId)
  assert.equal(snap.subagents[0].status, 'done')
  assert.equal(snap.subagents[0].role, 'Code Reviewer')
  assert.equal(snap.subagents[0].startedAt, startedAt1)
  assert.equal(snap.subagents[0].endedAt >= startedAt1, true)
  assert.equal(snap.subagents[0].focus, 'Reviewed 3 files cleanly.')

  // 2. Failed subagent run marks status failed and sets error
  host.emitEvent('subagent/start', {
    runId: 'run-2',
    id: 'child-2',
    parentSessionId,
    provider: 'worker-provider',
    local: true,
  })
  host.emitEvent('subagent/end', {
    runId: 'run-2',
    id: 'child-2',
    parentSessionId,
    provider: 'worker-provider',
    local: true,
    stopReason: 'error',
    lastAssistantMessage: 'Network timeout while fetching schema',
  })

  snap = store.getSnapshot(parentSessionId)
  const run2 = snap.subagents.find((s) => s.taskId === 'run-2')
  assert.ok(run2)
  assert.equal(run2.role, 'worker-provider')
  assert.equal(run2.status, 'failed')
  assert.equal(run2.error, 'Network timeout while fetching schema')

  await host.disposeAll()
  cleanDir(baseDir)
})

test('git diff supports Chinese and space-containing file paths', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-i18n-base-'))
  const gitDir = mkdtempSync(join(tmpdir(), 'tv-i18n-git-'))

  execFileSync('git', ['init'], { cwd: gitDir })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: gitDir })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: gitDir })

  const zhRel = '中文 目录/说明.md'
  const spRel = 'hello world.txt'
  mkdirSync(join(gitDir, '中文 目录'), { recursive: true })
  writeFileSync(join(gitDir, zhRel), '第一行\n', 'utf8')
  writeFileSync(join(gitDir, spRel), 'alpha\n', 'utf8')
  execFileSync('git', ['add', '.'], { cwd: gitDir })
  execFileSync('git', ['commit', '-m', 'init i18n'], { cwd: gitDir })

  writeFileSync(join(gitDir, zhRel), '第一行\n第二行新增\n', 'utf8')
  writeFileSync(join(gitDir, spRel), 'alpha\nbeta line\n', 'utf8')

  const host = createMockHost()
  createTaskVizApply({ defineTool })(host.ctx, { baseDir, diffDebounceMs: 10 })
  const { diffEngine } = host.getProvided()

  diffEngine.markFileTouched('s-i18n', gitDir, zhRel)
  diffEngine.markFileTouched('s-i18n', gitDir, spRel)
  const entries = await diffEngine.refreshDiff('s-i18n', gitDir)

  assert.equal(entries.length, 2)
  const zhEntry = entries.find((e) => e.path === zhRel)
  const spEntry = entries.find((e) => e.path === spRel)
  assert.ok(zhEntry)
  assert.ok(spEntry)
  assert.equal(zhEntry.status, 'M')
  assert.equal(zhEntry.additions, 1)
  assert.match(zhEntry.patch, /\+第二行新增/)
  assert.equal(spEntry.status, 'M')
  assert.equal(spEntry.additions, 1)
  assert.match(spEntry.patch, /\+beta line/)

  await host.disposeAll()
  cleanDir(baseDir)
  cleanDir(gitDir)
})

test('autoOpenOnReview config is exposed in snapshot and preserved across hydrate', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-auto-open-'))
  const sessionId = 's-auto-open'

  const host1 = createMockHost()
  createTaskVizApply({ defineTool })(host1.ctx, { baseDir, autoOpenOnReview: false })
  const { store: store1 } = host1.getProvided()
  assert.equal(store1.getSnapshot(sessionId).autoOpenOnReview, false)
  store1.setFocusExplicit(sessionId, 'Working on task')
  await store1.flushSession(sessionId)
  await host1.disposeAll()

  const host2 = createMockHost()
  createTaskVizApply({ defineTool })(host2.ctx, { baseDir, autoOpenOnReview: false })
  const hydrated = await host2.getProvided().store.hydrate(sessionId)
  assert.equal(hydrated.autoOpenOnReview, false)
  await host2.disposeAll()

  // Changing plugin config overrides stale persisted flag on hydrate
  const host3 = createMockHost()
  createTaskVizApply({ defineTool })(host3.ctx, { baseDir, autoOpenOnReview: true })
  const hydratedOverride = await host3.getProvided().store.hydrate(sessionId)
  assert.equal(hydratedOverride.autoOpenOnReview, true)
  await host3.disposeAll()

  cleanDir(baseDir)
})

test('captures ops_bash ShellStream stdout/stderr, ContentBlock fallback, and aborts inflight shells on turn/end', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-shell-cards-'))
  const host = createMockHost()
  createTaskVizApply({ defineTool })(host.ctx, { baseDir })
  const { store } = host.getProvided()
  const sessionId = 's-shell'

  // 1. Pre-execute creates a running command entry immediately
  await host.emitPreExecute({
    callId: 'call-1',
    name: 'ops_bash',
    arguments: {
      command: 'echo hello\necho warn >&2',
      description: 'Run smoke command',
      workdir: '/work/demo',
    },
    sessionId,
  })
  let snap = store.getSnapshot(sessionId)
  assert.equal(snap.terminals.length, 1)
  assert.equal(snap.terminals[0].status, 'running')
  assert.equal(snap.terminals[0].entries.length, 1)
  assert.equal(snap.terminals[0].entries[0].status, 'running')
  assert.equal(snap.terminals[0].entries[0].description, 'Run smoke command')

  // 2. Post-execute settles ops_bash ShellStream object { text } fields in place
  await host.emitPostExecute(
    {
      callId: 'call-1',
      name: 'ops_bash',
      arguments: { command: 'echo hello\necho warn >&2', description: 'Run smoke command' },
      sessionId,
    },
    {
      value: {
        kind: 'foreground',
        status: 'completed',
        exitCode: 0,
        timedOut: false,
        aborted: false,
        stdout: { text: 'hello line 1\nhello line 2\n', truncated: false },
        stderr: { text: 'warn line\n', truncated: false },
        diagnostics: { durationMs: 42 },
      },
    },
  )
  snap = store.getSnapshot(sessionId)
  assert.equal(snap.terminals[0].entries.length, 1)
  const e1 = snap.terminals[0].entries[0]
  assert.equal(e1.status, 'completed')
  assert.equal(e1.exitCode, 0)
  assert.equal(e1.durationMs, 42)
  assert.deepEqual(e1.stdout, ['hello line 1', 'hello line 2'])
  assert.deepEqual(e1.stderr, ['warn line'])

  // 3. ContentBlock[] fallback when value has no stdout/stderr text
  await host.emitPreExecute({
    callId: 'call-2',
    name: 'bash',
    arguments: { command: 'false' },
    sessionId,
  })
  await host.emitPostExecute(
    {
      callId: 'call-2',
      name: 'bash',
      arguments: { command: 'false' },
      sessionId,
    },
    {
      isError: true,
      content: [{ type: 'text', text: 'permission denied' }],
    },
  )
  snap = store.getSnapshot(sessionId)
  const e2 = snap.terminals[0].entries.find((e) => e.id === 'call-2')
  assert.equal(e2.status, 'failed')
  assert.deepEqual(e2.stderr, ['permission denied'])

  // 4. Abandoned running shell settles as aborted on turn/end
  await host.emitPreExecute({
    callId: 'call-3',
    name: 'ops_bash',
    arguments: { command: 'sleep 999', description: 'Long command' },
    sessionId,
  })
  host.emitEvent('session/event', { id: sessionId }, { type: 'turn/end', data: { reason: 'cancelled' } })
  snap = store.getSnapshot(sessionId)
  const e3 = snap.terminals[0].entries.find((e) => e.id === 'call-3')
  assert.equal(e3.status, 'aborted')
  assert.equal(snap.terminals[0].status, 'exited')

  await host.disposeAll()
  cleanDir(baseDir)
})

test('mid-session git init flips isGitRepo from false to true', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-gitinit-base-'))
  const workDir = mkdtempSync(join(tmpdir(), 'tv-gitinit-work-'))
  const host = createMockHost()
  createTaskVizApply({ defineTool })(host.ctx, { baseDir, diffDebounceMs: 10 })
  const { diffEngine, store } = host.getProvided()
  const sessionId = 's-gitinit'

  await diffEngine.refreshDiff(sessionId, workDir)
  assert.equal(store.getSnapshot(sessionId).isGitRepo, false)

  execFileSync('git', ['init'], { cwd: workDir })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: workDir })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: workDir })
  writeFileSync(join(workDir, 'init.txt'), 'v1\n', 'utf8')
  execFileSync('git', ['add', '.'], { cwd: workDir })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: workDir })
  writeFileSync(join(workDir, 'init.txt'), 'v1\nv2\n', 'utf8')

  diffEngine.markFileTouched(sessionId, workDir, 'init.txt')
  const entries = await diffEngine.refreshDiff(sessionId, workDir)
  assert.equal(store.getSnapshot(sessionId).isGitRepo, true)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].path, 'init.txt')
  assert.match(entries[0].patch, /\+v2/)

  await host.disposeAll()
  cleanDir(baseDir)
  cleanDir(workDir)
})

test('status tools are concurrency-safe, prompt is non-intrusive/late, and observers never break host calls', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-safe-'))
  const host = createMockHost()
  createTaskVizApply({ defineTool })(host.ctx, { baseDir })

  // 1. Concurrency-safe declarations prevent serial tool barriers
  assert.equal(host.tools.get('update_focus').isConcurrencySafe?.({}), true)
  assert.equal(host.tools.get('update_steps').isConcurrencySafe?.({}), true)
  assert.equal(Boolean(host.tools.get('write_artifact').isConcurrencySafe?.({})), false)

  // 2. Prompt section sits late (>= 8000) and contains no PTC/discovery pollution
  assert.equal(host.promptSections.length, 1)
  const sec = host.promptSections[0]
  assert.ok(sec.order >= 8000, `expected late prompt order >= 8000, got ${sec.order}`)
  const text = sec.text({ sessionId: 's-prompt' })
  assert.doesNotMatch(text, /ops_discover_tool/)
  assert.doesNotMatch(text, /run_code/)
  assert.match(text, /optional/i)
  assert.match(text, /write_artifact/)
  assert.match(text, /requestFeedback:\s*false/)

  // 3. Fallback focus does not misclassify unrelated "agent" tools as subagents
  assert.notEqual(deriveFallbackFocus('agent_teams_status'), '正在调度子代理任务')
  assert.equal(deriveFallbackFocus('subagent'), '正在调度子代理任务')
  assert.equal(deriveFallbackFocus('subagent_fork'), '正在调度子代理任务')

  // 4. Observer errors (e.g. invalid sessionId) never throw or corrupt host tool calls
  const preRes = await host.emitPreExecute({ name: 'read_file', sessionId: '../bad', arguments: {} })
  assert.equal(preRes.kind, 'allow')
  const postRes = await host.emitPostExecute(
    { name: 'read_file', sessionId: '../bad', arguments: {} },
    { value: 'host-ok' },
  )
  assert.equal(postRes.value, 'host-ok')

  // 5. recordToolStart coalesces count + focus into 1 delta, and refreshDiff skips identical updates
  const { store, diffEngine } = host.getProvided()
  const events = []
  const off = store.subscribe('s-perf', (e) => events.push(e))
  await host.emitPreExecute({ name: 'read_file', sessionId: 's-perf', arguments: { path: 'a.ts' } })
  const focusEvents = events.filter((e) => e.type === 'focus.updated')
  assert.equal(focusEvents.length, 1)
  assert.equal(focusEvents[0].payload.activeToolCount, 1)

  const workDir = mkdtempSync(join(tmpdir(), 'tv-perf-work-'))
  await diffEngine.refreshDiff('s-perf', workDir)
  const fileEventsAfter1 = events.filter((e) => e.type === 'files.updated').length
  await diffEngine.refreshDiff('s-perf', workDir)
  const fileEventsAfter2 = events.filter((e) => e.type === 'files.updated').length
  assert.equal(fileEventsAfter2, fileEventsAfter1)
  off()

  await host.disposeAll()
  cleanDir(baseDir)
  cleanDir(workDir)
})

test('write_artifact infers kind and summary when omitted and still rejects invalid kind', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-art-infer-'))
  const host = createMockHost()
  createTaskVizApply({ defineTool })(host.ctx, { baseDir })
  const writeArt = host.tools.get('write_artifact')
  const { store } = host.getProvided()
  const sessionId = 's-infer'

  await writeArt.execute(
    { name: 'implementation_plan.md', content: '# Auth Refactor Plan\n\nStep 1...' },
    { sessionId },
  )
  await writeArt.execute(
    { name: 'dashboard.html', content: '<html><head><title>Metrics Preview</title></head><body>Hi</body></html>' },
    { sessionId },
  )
  await writeArt.execute(
    { name: 'audit_notes.md', content: 'Plain audit findings for review.' },
    { sessionId },
  )

  const snap = store.getSnapshot(sessionId)
  const plan = snap.artifacts.find((a) => a.name === 'implementation_plan.md')
  const html = snap.artifacts.find((a) => a.name === 'dashboard.html')
  const report = snap.artifacts.find((a) => a.name === 'audit_notes.md')
  assert.equal(plan.kind, 'plan')
  assert.equal(plan.summary, 'Auth Refactor Plan')
  assert.equal(html.kind, 'html')
  assert.equal(html.summary, 'Metrics Preview')
  assert.equal(report.kind, 'report')
  assert.equal(report.summary, 'Plain audit findings for review.')

  await assert.rejects(
    writeArt.execute(
      { name: 'bad.md', kind: 'invalid', content: 'oops' },
      { sessionId },
    ),
    /Invalid artifact kind/,
  )

  await host.disposeAll()
  cleanDir(baseDir)
})

test('capturePreWriteBaseline records dirty Git worktrees and refreshDiff coalesces concurrent calls', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-git-skip-base-'))
  const gitDir = mkdtempSync(join(tmpdir(), 'tv-git-skip-repo-'))
  execFileSync('git', ['init'], { cwd: gitDir })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: gitDir })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: gitDir })
  writeFileSync(join(gitDir, 'tracked.txt'), 'v1\n', 'utf8')
  execFileSync('git', ['add', '.'], { cwd: gitDir })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: gitDir })

  const host = createMockHost()
  createTaskVizApply({ defineTool })(host.ctx, { baseDir })
  const { store, diffEngine } = host.getProvided()
  const sessionId = 's-git-skip'

  await diffEngine.capturePreWriteBaseline(sessionId, gitDir, 'tracked.txt')
  assert.equal(store.getBaseline(sessionId, 'tracked.txt').text, 'v1\n')

  writeFileSync(join(gitDir, 'tracked.txt'), 'v1\nv2\n', 'utf8')
  diffEngine.markFileTouched(sessionId, gitDir, 'tracked.txt')

  const [r1, r2, r3] = await Promise.all([
    diffEngine.refreshDiff(sessionId, gitDir),
    diffEngine.refreshDiff(sessionId, gitDir),
    diffEngine.refreshDiff(sessionId, gitDir),
  ])
  assert.equal(r1.length, 1)
  assert.equal(r2.length, 1)
  assert.equal(r3.length, 1)
  assert.equal(r1[0].path, 'tracked.txt')

  await host.disposeAll()
  cleanDir(baseDir)
  cleanDir(gitDir)
})

test('TaskVizStore LRU eviction flushes idle sessions, protects active ones, and re-hydrates seamlessly', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-lru-'))
  const store = new TaskVizStore(normalizeConfig({ baseDir, snapshotDebounceMs: 1000 }), {
    maxResidentSessions: 2,
  })

  // s1 is protected by an active listener
  const off1 = store.subscribe('s1', () => {})
  store.setFocusExplicit('s1', 'Protected session')

  // s2 is idle and oldest evictable session
  store.setFocusExplicit('s2', 'Idle session to evict')
  await new Promise((r) => setTimeout(r, 15))

  // Adding s3 exceeds maxResidentSessions=2 -> should evict s2 (not s1)
  store.setFocusExplicit('s3', 'Newest session')
  await store.flushSession('s2')

  // Re-hydrating s2 should restore its flushed state from disk
  const rehydrated2 = await store.hydrate('s2')
  assert.equal(rehydrated2.focus.text, 'Idle session to evict')

  // Clean up listener & s4 with pendingReview should also be protected
  off1()
  store.setPendingReview('s1', {
    reviewId: 'r-1',
    artifactId: 'a-1',
    artifactName: 'plan.md',
    kind: 'plan',
    summary: 'Waiting',
    createdAt: Date.now(),
  })
  store.setFocusExplicit('s4', 'Another session')
  assert.equal(store.getSnapshot('s1').pendingReview?.reviewId, 'r-1')

  await store.dispose()
  cleanDir(baseDir)
})

test('update_steps normalizes status aliases and title fallbacks while rejecting invalid values', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-step-alias-'))
  const host = createMockHost()
  createTaskVizApply({ defineTool })(host.ctx, { baseDir })

  const updateSteps = host.tools.get('update_steps')
  const { store } = host.getProvided()
  const sessionId = 's-alias'

  // Step 1 succeeds with canonical values
  await updateSteps.execute(
    {
      steps: [
        { title: 'Read config', status: 'in_progress' },
        { title: 'Update code', status: 'pending' },
        { title: 'Run tests', status: 'pending' },
      ],
    },
    { sessionId, turnId: 't1' },
  )

  // Step 2 uses common aliases and content/subject fallbacks
  await updateSteps.execute(
    {
      steps: [
        { title: 'Read config', status: 'completed' },
        { content: 'Update code', status: 'in-progress' },
        { subject: 'Run tests', status: 'todo' },
        { label: 'Extra running', status: 'running' },
        { title: 'Optional skip', status: 'cancelled' },
        { title: 'Known error', status: 'error' },
        { title: 'Upper done', status: 'DONE' },
      ],
    },
    { sessionId, turnId: 't1' },
  )

  const snap = store.getSnapshot(sessionId)
  assert.deepEqual(
    snap.steps.map((s) => ({ title: s.title, status: s.status })),
    [
      { title: 'Read config', status: 'done' },
      { title: 'Update code', status: 'in_progress' },
      { title: 'Run tests', status: 'pending' },
      { title: 'Extra running', status: 'in_progress' },
      { title: 'Optional skip', status: 'skipped' },
      { title: 'Known error', status: 'failed' },
      { title: 'Upper done', status: 'done' },
    ],
  )

  await assert.rejects(
    updateSteps.execute(
      { steps: [{ title: 'Bad status', status: 'banana' }] },
      { sessionId, turnId: 't1' },
    ),
    /Invalid step status "banana" at index 0/,
  )
  await assert.rejects(
    updateSteps.execute(
      { steps: [{ title: '   ', status: 'done' }] },
      { sessionId, turnId: 't1' },
    ),
    /requires a non-empty title/,
  )

  await host.disposeAll()
  cleanDir(baseDir)
})

test('stepsAuthority unlocks across turns after turn/end while staying locked within same turn', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-step-auth-turn-'))
  const host = createMockHost()
  createTaskVizApply({ defineTool })(host.ctx, { baseDir })

  const updateSteps = host.tools.get('update_steps')
  const { store } = host.getProvided()
  const sessionId = 's-auth-turn'

  await updateSteps.execute(
    {
      steps: [
        { title: 'Turn 1 Step A', status: 'in_progress' },
        { title: 'Turn 1 Step B', status: 'pending' },
      ],
    },
    { sessionId, turnId: 't1' },
  )

  // Same turn: todo_write is still ignored while update_steps owns authority
  await host.emitPostExecute(
    {
      name: 'todo_write',
      arguments: { todos: [{ content: 'Blocked same-turn todo', status: 'in_progress' }] },
      sessionId,
      turnId: 't1',
    },
    { value: 'ok' },
  )
  assert.equal(store.getSnapshot(sessionId).steps[0].title, 'Turn 1 Step A')
  assert.equal(store.getSnapshot(sessionId).stepsAuthority, 'update_steps')

  // Turn ends -> next turn unlocks stepsAuthority for todo_write
  host.emitEvent('session/event', { id: sessionId }, { type: 'turn/end', data: { reason: 'completed' } })
  await host.emitPreExecute({ name: 'todo_write', arguments: {}, sessionId, turnId: 't2' })
  await host.emitPostExecute(
    {
      name: 'todo_write',
      arguments: { todos: [{ content: 'Turn 2 Todo Step', status: 'in_progress' }] },
      sessionId,
      turnId: 't2',
    },
    { value: 'ok' },
  )

  const snap = store.getSnapshot(sessionId)
  assert.equal(snap.stepsAuthority, 'tool-todo')
  assert.deepEqual(snap.steps, [{ title: 'Turn 2 Todo Step', status: 'in_progress' }])

  await host.disposeAll()
  cleanDir(baseDir)
})

test('stale steps remain visible while idle, clear on next turn, survive parallel start, and clear after idle hydrate', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-step-stale-'))
  const host = createMockHost()
  createTaskVizApply({ defineTool })(host.ctx, { baseDir })

  const updateSteps = host.tools.get('update_steps')
  const { store } = host.getProvided()
  const sessionId = 's-stale'

  // 1. Turn 1 leaves 1/3 unfinished steps -> visible while idle -> cleared on Turn 2 read_file
  await updateSteps.execute(
    {
      steps: [
        { title: 'Step 1', status: 'done' },
        { title: 'Step 2', status: 'in_progress' },
        { title: 'Step 3', status: 'pending' },
      ],
    },
    { sessionId, turnId: 't1' },
  )
  host.emitEvent('session/event', { id: sessionId }, { type: 'turn/end', data: { reason: 'completed' } })
  assert.equal(store.getSnapshot(sessionId).steps.length, 3)

  await host.emitPreExecute({ name: 'read_file', arguments: { path: 'a.ts' }, sessionId, turnId: 't2' })
  let snap = store.getSnapshot(sessionId)
  assert.deepEqual(snap.steps, [])
  assert.equal(snap.stepsAuthority, 'none')

  // 2. Turn 2 calls update_steps BEFORE read_file -> fresh steps must NOT be wiped
  await updateSteps.execute(
    { steps: [{ title: 'Fresh T2', status: 'in_progress' }] },
    { sessionId, turnId: 't2' },
  )
  host.emitEvent('session/event', { id: sessionId }, { type: 'turn/end', data: { reason: 'completed' } })
  await updateSteps.execute(
    { steps: [{ title: 'Fresh T3', status: 'in_progress' }] },
    { sessionId, turnId: 't3' },
  )
  await host.emitPreExecute({ name: 'read_file', arguments: { path: 'b.ts' }, sessionId, turnId: 't3' })
  snap = store.getSnapshot(sessionId)
  assert.deepEqual(snap.steps, [{ title: 'Fresh T3', status: 'in_progress' }])

  // 3. Hydrated idle snapshot with leftover steps stays visible until next turn starts
  const hydratedSession = 's-stale-hydrate'
  mkdirSync(join(baseDir, 'task-viz'), { recursive: true })
  writeFileSync(
    join(baseDir, 'task-viz', `${hydratedSession}.json`),
    JSON.stringify({
      version: 1,
      sessionId: hydratedSession,
      workspaceRoot: process.cwd(),
      isGitRepo: false,
      seq: 5,
      updatedAt: 1000,
      focus: { text: 'Old focus', source: 'idle', activeToolCount: 0, updatedAt: 1000 },
      stepsAuthority: 'update_steps',
      steps: [{ title: 'Old leftover step', status: 'in_progress' }],
      subagents: [],
      files: { mode: 'session', touchedPaths: [], entries: [], updatedAt: 1000 },
      artifacts: [],
      pendingReview: null,
      terminals: [],
    }),
    'utf8',
  )
  const hydrated = await store.hydrate(hydratedSession)
  assert.equal(hydrated.steps.length, 1)
  await host.emitPreExecute({ name: 'read_file', arguments: { path: 'c.ts' }, sessionId: hydratedSession, turnId: 't9' })
  const afterNextTurn = store.getSnapshot(hydratedSession)
  assert.deepEqual(afterNextTurn.steps, [])
  assert.equal(afterNextTurn.stepsAuthority, 'none')

  await host.disposeAll()
  cleanDir(baseDir)
})

test('turnId change without turn/end clears stale steps and unlocks stepsAuthority', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-step-turnid-'))
  const host = createMockHost()
  createTaskVizApply({ defineTool })(host.ctx, { baseDir })

  const updateSteps = host.tools.get('update_steps')
  const { store } = host.getProvided()
  const sessionId = 's-turnid'

  await updateSteps.execute(
    {
      steps: [
        { title: 'Old T1 Step', status: 'in_progress' },
        { title: 'Old T1 Step 2', status: 'pending' },
      ],
    },
    { sessionId, turnId: 't1' },
  )

  // No turn/end emitted; turnId switches directly from t1 -> t2
  await host.emitPreExecute({ name: 'read_file', arguments: { path: 'x.ts' }, sessionId, turnId: 't2' })
  assert.deepEqual(store.getSnapshot(sessionId).steps, [])
  assert.equal(store.getSnapshot(sessionId).stepsAuthority, 'none')

  // Direct todo_write on t2 after t1 update_steps without turn/end also succeeds
  await updateSteps.execute(
    { steps: [{ title: 'T2 update_steps', status: 'in_progress' }] },
    { sessionId, turnId: 't2' },
  )
  await host.emitPostExecute(
    {
      name: 'todo_write',
      arguments: { todos: [{ content: 'T3 todo after missed turn/end', status: 'in_progress' }] },
      sessionId,
      turnId: 't3',
    },
    { value: 'ok' },
  )
  assert.equal(store.getSnapshot(sessionId).stepsAuthority, 'tool-todo')
  assert.deepEqual(store.getSnapshot(sessionId).steps, [
    { title: 'T3 todo after missed turn/end', status: 'in_progress' },
  ])

  await host.disposeAll()
  cleanDir(baseDir)
})

test('passive todo capture supports tool/field/status variants, ignores isError, and classifies focus', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-todo-variants-'))
  const host = createMockHost()
  createTaskVizApply({ defineTool })(host.ctx, { baseDir })
  const { store } = host.getProvided()
  const sessionId = 's-todo-var'

  await host.emitPostExecute(
    {
      name: 'TodoWrite',
      arguments: {
        todos: [
          { subject: 'Inspect code', status: 'in-progress' },
          { label: 'Skip obsolete', status: 'canceled' },
        ],
      },
      sessionId,
      turnId: 't1',
    },
    { value: 'ok' },
  )
  assert.deepEqual(store.getSnapshot(sessionId).steps, [
    { title: 'Inspect code', status: 'in_progress' },
    { title: 'Skip obsolete', status: 'skipped' },
  ])

  await host.emitPostExecute(
    {
      name: 'write_todos',
      arguments: {
        items: [{ description: 'Verify fix', status: 'completed' }],
      },
      sessionId,
      turnId: 't1',
    },
    { value: 'ok' },
  )
  assert.deepEqual(store.getSnapshot(sessionId).steps, [{ title: 'Verify fix', status: 'done' }])

  // Failed todo call must not overwrite good steps
  await host.emitPostExecute(
    {
      name: 'ops_todo_write',
      arguments: {
        todos: [{ content: 'Should be ignored', status: 'failed' }],
      },
      sessionId,
      turnId: 't1',
    },
    { isError: true, content: [{ type: 'text', text: 'tool error' }] },
  )
  assert.deepEqual(store.getSnapshot(sessionId).steps, [{ title: 'Verify fix', status: 'done' }])

  assert.equal(deriveFallbackFocus('todo_write'), '正在更新任务步骤')
  assert.equal(deriveFallbackFocus('TodoWrite'), '正在更新任务步骤')
  assert.equal(deriveFallbackFocus('write_todos'), '正在更新任务步骤')

  await host.disposeAll()
  cleanDir(baseDir)
})

test('prompt and update_steps description guide step advancement without PTC pollution', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-step-prompt-'))
  const host = createMockHost()
  createTaskVizApply({ defineTool })(host.ctx, { baseDir })

  const desc = host.tools.get('update_steps').description
  assert.match(desc, /advancing/i)
  assert.match(desc, /done/i)

  const promptText = host.promptSections[0].text({ sessionId: 's-p' })
  assert.match(promptText, /update it again as each step completes/i)
  assert.match(promptText, /before your final reply/i)
  assert.doesNotMatch(promptText, /ops_discover_tool/)
  assert.doesNotMatch(promptText, /run_code/)

  await host.disposeAll()
  cleanDir(baseDir)
})

test('large single-line terminal responses are bounded and UTF-8 safe, including legacy logs', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-bounds-'))
  const host = createMockHost()
  createTaskVizApply({ defineTool })(host.ctx, { baseDir, terminalMaxBytes: 17 })
  const { store } = host.getProvided()
  try {
    const exec = { sessionId: 's', name: 'ops_bash', callId: 'a', arguments: { command: 'x'.repeat(100_000) } }
    await host.emitPreExecute(exec)
    const text = '前一行\r\n' + '😀'.repeat(100_000) + '末尾\r\n'
    await host.emitPostExecute(exec, { value: { stdout: { text } } })
    const entry = store.getSnapshot('s').terminals[0].entries[0]
    assert.equal(entry.commandTruncated, true)
    assert.ok(entry.command.length < 17_000)
    assert.equal(entry.truncatedStdoutLines, 1)
    assert.deepEqual(entry.stdout, ['…😀😀末尾'])
    store.appendTerminalOutput('s', { terminalId: 'flat', chunk: text })
    const flat = store.getSnapshot('s').terminals[1]
    assert.equal(flat.truncatedLines, 1)
    assert.deepEqual(flat.lines, entry.stdout)
  } finally {
    await host.disposeAll()
    cleanDir(baseDir)
  }
})

test('terminal budgets apply across cards and hydration without losing command metadata', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-history-'))
  const config = normalizeConfig({ baseDir, terminalMaxLines: 4, terminalMaxBytes: 16 })
  const store = new TaskVizStore(config)
  const restored = new TaskVizStore({ ...config, terminalMaxLines: 1 })
  try {
    const events = []
    store.subscribe('s', e => events.push(e))
    for (let i = 0; i < 85; i++) {
      store.upsertTerminalCommand('s', {
        terminalId: 'shell',
        entry: {
          id: String(i), terminalId: 'shell', command: 'build', toolName: 'bash',
          startedAt: i, status: 'completed', exitCode: 0, stdout: ['line', 'next'],
          stderr: [], truncatedStdoutLines: 0, truncatedStderrLines: 0,
        },
      })
    }
    const term = store.getSnapshot('s').terminals[0]
    assert.equal(term.entries.length, 80)
    assert.equal(term.truncatedEntries, 5)
    assert.equal(term.entries[0].exitCode, 0)
    assert.equal(term.entries[0].truncatedStdoutLines, 2)
    assert.equal(term.entries.flatMap(e => e.stdout).join('').length, 16)
    assert.deepEqual(events.at(-1).payload.clearedOutputIds, ['82'])
    assert.deepEqual(events.at(-1).payload.removedEntryIds, ['4'])
    await store.flushSession('s')
    const [snap, concurrent] = await Promise.all([restored.hydrate('s'), restored.hydrate('s')])
    assert.deepEqual(snap, concurrent)
    assert.deepEqual(snap.terminals[0].entries.flatMap(e => e.stdout), ['next'])
    snap.terminals.length = 0
    assert.equal(restored.getSnapshot('s').terminals.length, 1)
  } finally {
    await store.dispose()
    await restored.dispose()
    cleanDir(baseDir)
  }
})

test('terminal churn reclaims idle terminals and preserves running jobs', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-churn-'))
  const store = new TaskVizStore(normalizeConfig({ baseDir }))
  try {
    store.appendTerminalOutput('s', { terminalId: 'live', chunk: 'running' })
    for (let i = 0; i < 60; i++) {
      store.appendTerminalOutput('s', { terminalId: String(i), chunk: 'done', status: 'exited' })
    }
    const { terminals } = store.getSnapshot('s')
    assert.equal(terminals.length, 8)
    assert.equal(terminals[0].terminalId, 'live')
    assert.equal(terminals.at(-1).terminalId, '59')
  } finally {
    await store.dispose()
    cleanDir(baseDir)
  }
})

test('many file previews and non-Git baselines stay within session budgets', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-many-files-'))
  const host = createMockHost()
  createTaskVizApply({ defineTool })(host.ctx, { baseDir })
  const { store, diffEngine } = host.getProvided()
  try {
    for (let i = 0; i < 14; i++) {
      const name = 'file-' + i + '.txt'
      store.addTouchedPath('s', name, baseDir)
      writeFileSync(join(baseDir, name), '中'.repeat(68_000))
    }
    const files = await diffEngine.refreshDiff('s', baseDir)
    assert.equal(files.length, 14)
    assert.ok(files.every(f => f.additions === 1 && !f.patch.includes('�')))
    assert.ok(files.some(f => f.truncated))
    assert.ok(files.reduce((n, f) => n + Buffer.byteLength(f.patch), 0) < 2 * 1024 * 1024 + 1024)
    for (let i = 0; i < 9; i++) {
      const name = 'file-' + i + '.txt'
      store.setBaselineOnce('s', name, { text: 'x'.repeat(512 * 1024), binary: false })
    }
    assert.equal(store.getBaseline('s', 'file-8.txt').omitted, true)
    const limited = await diffEngine.refreshDiff('s', baseDir)
    const skipped = limited.find(f => f.path === 'file-8.txt')
    assert.equal(skipped.truncated, true)
    assert.match(skipped.patch, /baseline memory limit/)
  } finally {
    await host.disposeAll()
    cleanDir(baseDir)
  }
})
test('editor views and failed writes cannot turn later manual edits into undoable changes', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-read-only-'))
  const host = createMockHost()
  createTaskVizApply({ defineTool })(host.ctx, { baseDir, diffDebounceMs: 60000 })
  const { store, diffEngine } = host.getProvided()
  const path = 'example.txt'
  const target = join(baseDir, path)
  const call = { sessionId: 'viewer', cwd: baseDir, name: 'str_replace_editor', arguments: { command: 'view', path } }
  try {
    writeFileSync(target, 'original')
    await host.emitPreExecute(call)
    await host.emitPostExecute(call, { value: 'ok' })
    assert.deepEqual(store.getSnapshot('viewer').files.touchedPaths, [])
    assert.equal(await diffEngine.journal.read(diffEngine.journal.key('viewer', baseDir, path)), undefined)
    call.arguments.command = 'str_replace'
    await host.emitPreExecute(call)
    await host.emitPostExecute(call, { isError: true })
    writeFileSync(target, 'manual')
    await host.emitPreExecute(call)
    writeFileSync(target, 'agent')
    await host.emitPostExecute(call, { value: 'ok' })
    const [file] = await diffEngine.refreshDiff('viewer', baseDir)
    await diffEngine.fileAction('viewer', { path, action: 'undo', revision: file.revision })
    assert.equal(readFileSync(target, 'utf8'), 'manual')
  } finally {
    await host.disposeAll()
    cleanDir(baseDir)
  }
})

test('session diff preserves staged and unstaged work, follows moves, and survives a restart', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-journal-'))
  const root = join(baseDir, 'repo')
  mkdirSync(root)
  const git = (...args) => execFileSync('git', args, { cwd: root })
  git('init', '-q')
  const target = join(root, 'file.txt')
  writeFileSync(target, 'start\n')
  git('add', '.')
  git('-c', 'user.name=Tester', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base')
  writeFileSync(target, 'start\nstaged\n')
  git('add', '.')
  writeFileSync(target, 'start\nstaged\nmanual\n')
  const cfg = { baseDir, diffDebounceMs: 60000 }
  const start = () => {
    const host = createMockHost()
    createTaskVizApply({ defineTool })(host.ctx, cfg)
    return host
  }
  let host = start()
  try {
    const edit = { sessionId: 'review', name: 'edit_file', cwd: root, arguments: { path: 'file.txt' } }
    await host.emitPreExecute(edit)
    writeFileSync(target, 'start\nstaged\nmanual\nagent\n')
    await host.emitPostExecute(edit, { value: 'ok' })
    const { store, diffEngine } = host.getProvided()
    const [file] = await diffEngine.refreshDiff('review', root)
    assert.equal(file.additions, 1)
    assert.match(file.patch, /\+agent/)
    assert.doesNotMatch(file.patch, /\+(staged|manual)/)
    store.setFilesMode('review', 'workspace')
    assert.equal((await diffEngine.refreshDiff('review', root))[0].additions, 3)
    store.setFilesMode('review', 'session')
    await host.disposeAll()
    host = start()
    const runtime = host.getProvided()
    await runtime.store.ensureHydrated('review', root)
    assert.equal((await runtime.diffEngine.refreshDiff('review', root))[0].additions, 1)
    const move = { ...edit, name: 'move_file', arguments: { from: 'file.txt', to: '新 文件.txt' } }
    await host.emitPreExecute(move)
    git('mv', 'file.txt', '新 文件.txt')
    await host.emitPostExecute(move, { value: 'ok' })
    const moved = await runtime.diffEngine.refreshDiff('review', root)
    assert.deepEqual(moved.map(f => f.status).sort(), ['A', 'D'])
    runtime.store.setFilesMode('review', 'workspace')
    const ws = await runtime.diffEngine.refreshDiff('review', root)
    assert.ok(ws.some(e => e.path === '新 文件.txt'))
  } finally {
    await host.disposeAll()
    cleanDir(baseDir)
  }
})

test('non-Git changes past the RAM budget load on demand after restart, including line 501', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-large-journal-'))
  const root = join(baseDir, 'work')
  mkdirSync(root)
  const session = 'large'
  for (const phase of ['write', 'restore']) {
    const host = createMockHost()
    createTaskVizApply({ defineTool })(host.ctx, { baseDir, diffDebounceMs: 60000 })
    const { store, diffEngine } = host.getProvided()
    try {
      await store.ensureHydrated(session, root)
      if (phase === 'write') {
        for (let i = 0; i < 9; i++) {
          const path = join(root, i + '.txt')
          const body = ('a'.repeat(989) + '\n').repeat(500)
          writeFileSync(path, body + 'original\n')
          await diffEngine.capturePreWriteBaseline(session, root, path)
          writeFileSync(path, body + 'modified\n')
          await diffEngine.recordWrite(session, root, path)
        }
      }
      const entries = await diffEngine.refreshDiff(session, root)
      assert.equal(entries.length, 9)
      for (const e of entries) {
        assert.equal(e.status, 'M')
        assert.equal(e.additions, 1)
        assert.equal(e.deletions, 1)
        assert.match(e.patch, /-original\n\+modified/)
      }
    } finally {
      await host.disposeAll()
    }
  }
  cleanDir(baseDir)
})

test('deferred artifact review survives a restart and is scoped to its session', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-review-restart-'))
  const host = createMockHost({ withWebServer: true })
  createTaskVizApply({ defineTool })(host.ctx, { baseDir })
  const { store } = host.getProvided()
  const artifact = await store.writeArtifactFile('original', { name: 'plan.md', content: '# Plan', requestFeedback: true })
  store.setPendingReview('original', {
    reviewId: 'r', artifactId: artifact.id, artifactName: artifact.name,
    kind: artifact.kind, summary: artifact.summary, createdAt: Date.now(),
  })
  await host.disposeAll()
  const resumed = createMockHost({ withWebServer: true })
  createTaskVizApply({ defineTool })(resumed.ctx, { baseDir })
  const runtime = resumed.getProvided()
  await runtime.store.ensureHydrated('original')
  assert.equal(runtime.gate.resolveReview('different', 'r', true).ok, false)
  assert.equal(runtime.gate.resolveReview('original', 'r', true).deferred, true)
  assert.equal(runtime.gate.drainDeferredNotices('original').length, 1)
  assert.equal(runtime.gate.drainDeferredNotices('original').length, 0)
  await resumed.disposeAll()
  cleanDir(baseDir)
})
test('review accepts one hunk, backs up and restores another, and rejects stale or conflicting edits', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-review-files-'))
  const root = join(baseDir, 'work')
  mkdirSync(root)
  const host = createMockHost()
  createTaskVizApply({ defineTool })(host.ctx, { baseDir, diffDebounceMs: 60000 })
  const { diffEngine } = host.getProvided()
  const target = join(root, 'notes.txt')
  const middle = '\r\nunchanged'.repeat(14) + '\r\n'
  const before = 'manual' + middle + 'old'
  const after = 'first' + middle + 'last'
  const review = (revision, action, hunk) =>
    diffEngine.fileAction('s', { path: 'notes.txt', revision, action, hunk })
  const refresh = async () => (await diffEngine.refreshDiff('s', root))[0]
  try {
    writeFileSync(target, before)
    await diffEngine.capturePreWriteBaseline('s', root, target)
    writeFileSync(target, after)
    await diffEngine.recordWrite('s', root, target)
    const first = await refresh()
    assert.ok(first.revision)
    assert.equal((await review(first.revision, 'read')).text, after)
    await review(first.revision, 'accept', 0)
    await assert.rejects(review(first.revision, 'undo', 1))
    const second = await refresh()
    assert.deepEqual(second.accepted, [0])
    await assert.rejects(review(second.revision, 'undo'))
    await assert.rejects(review(second.revision, 'undo', 0))
    await review(second.revision, 'undo', 1)
    assert.equal(readFileSync(target, 'utf8'), 'first' + middle + 'old')
    const backup = diffEngine.journal.key('s', root, 'notes.txt') + '.' + second.revision + '.backup'
    assert.equal(JSON.parse(readFileSync(backup, 'utf8')).after, after)
    const third = await refresh()
    writeFileSync(target, 'manual revision')
    await assert.rejects(review(third.revision, 'undo', 0))
    await assert.rejects(diffEngine.fileAction('s', { action: 'read', path: '../private.txt' }))
    assert.equal((await refresh()).conflict, true)
    assert.equal(readFileSync(target, 'utf8'), 'manual revision')
    writeFileSync(target, 'first' + middle + 'old')
    await diffEngine.capturePreWriteBaseline('s', root, target)
    writeFileSync(target, 'first' + middle + 'subsequent tool edit')
    await diffEngine.recordWrite('s', root, target)
    assert.equal((await refresh()).conflict, true)
    await assert.rejects(review(third.revision, 'undo'))
  } finally {
    await host.disposeAll()
    cleanDir(baseDir)
  }
})

test('single-file undo is reversible, including new and deleted files and concurrent requests', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-revert-'))
  const host = createMockHost()
  createTaskVizApply({ defineTool })(host.ctx, { baseDir, diffDebounceMs: 60000 })
  const { diffEngine } = host.getProvided()
  try {
    for (const [name, before, after] of [['a', null, 'new'], ['d', 'deleted', null], ['m', 'manual', 'agent']]) {
      const target = join(baseDir, name)
      if (before !== null) writeFileSync(target, before)
      await diffEngine.capturePreWriteBaseline(name, baseDir, name)
      if (after === null) rmSync(target)
      else writeFileSync(target, after)
      await diffEngine.recordWrite(name, baseDir, name)
      const [file] = await diffEngine.refreshDiff(name, baseDir)
      const undo = () => diffEngine.fileAction(name, { action: 'undo', path: name, revision: file.revision })
      const results = await Promise.allSettled([undo(), undo()])
      assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
      if (before === null) assert.throws(() => readFileSync(target), { code: 'ENOENT' })
      else assert.equal(readFileSync(target, 'utf8'), before)
      assert.deepEqual(await diffEngine.refreshDiff(name, baseDir), [])
    }
  } finally {
    await host.disposeAll()
    cleanDir(baseDir)
  }
})
test('nested and concurrent agents report changed files and cancellation in the root session', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-tree-'))
  const host = createMockHost()
  createTaskVizApply({ defineTool })(host.ctx, { baseDir })
  const { store } = host.getProvided()
  try {
    for (const [parentSessionId, id] of [['root', 'a'], ['root', 'b'], ['a', 'nested']]) {
      host.emitEvent('subagent/start', { parentSessionId, id, runId: 'run-' + id, provider: id })
    }
    store.addTouchedPath('nested', 'lib/main.ts')
    host.emitEvent('subagent/end', { parentSessionId: 'a', id: 'nested', runId: 'run-nested', stopReason: 'cancelled' })
    host.emitEvent('subagent/end', { parentSessionId: 'root', id: 'b', runId: 'run-b', stopReason: 'error' })
    const nodes = store.getSnapshot('root').subagents
    assert.equal(nodes.length, 3)
    assert.equal(nodes[0].status, 'running')
    assert.equal(nodes[1].status, 'failed')
    assert.equal(nodes[2].parentSessionId, 'a')
    assert.equal(nodes[2].status, 'cancelled')
    assert.deepEqual(nodes[2].files, ['lib/main.ts'])
  } finally {
    await host.disposeAll()
    cleanDir(baseDir)
  }
})

test('read-only session switches preserve snapshots without writing them back', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-revisit-'))
  const store = new TaskVizStore(normalizeConfig({ baseDir }), { maxResidentSessions: 1 })
  try {
    store.setFocusExplicit('original', 'stable')
    await store.flushSession('original')
    const snap = store.getSnapshot('original')
    for (const [transport, key] of [['http', 'result'], ['ws', 'snapshot']]) {
      const body = JSON.parse(store.serializeSnapshot('original', transport))
      assert.deepEqual(body[key], JSON.parse(JSON.stringify(snap)))
    }
    await store.ensureHydrated('empty')
    await store.ensureHydrated('original')
    assert.equal(store.getSnapshot('original').focus.text, 'stable')
    await store.dispose()
    assert.throws(() => readFileSync(join(baseDir, 'task-viz', 'empty.json')), { code: 'ENOENT' })
  } finally {
    await store.dispose()
    cleanDir(baseDir)
  }
})

test('activity counts completed commands once, bounds history, and starts a fresh turn', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'tv-activity-'))
  const store = new TaskVizStore(normalizeConfig({ baseDir }))
  try {
    for (let i = 0; i < 150; i++) {
      store.setFocusExplicit('s', 'activity ' + i)
      for (const status of ['running', i % 3 === 0 ? 'failed' : 'completed']) {
        store.upsertTerminalCommand('s', { terminalId: 't', entry: {
          id: String(i), terminalId: 't', toolName: 'bash', command: 'test', status, startedAt: i,
          stdout: [], stderr: [], truncatedStdoutLines: 0, truncatedStderrLines: 0,
        } })
      }
    }
    store.markTurnIdle('s')
    const { activity } = store.getSnapshot('s')
    assert.equal(activity.timeline.length, 100)
    assert.equal(activity.commands, 150)
    assert.equal(activity.failures, 50)
    assert.ok(activity.endedAt >= activity.startedAt)
    store.recordToolStart('s', 'new turn')
    assert.equal(store.getSnapshot('s').activity.commands, 0)
  } finally {
    await store.dispose()
    cleanDir(baseDir)
  }
})
