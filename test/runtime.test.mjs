import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Readable } from 'node:stream'
import { createTaskVizApply } from '../lib/runtime.js'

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

function mockHttpCall(route, { method = 'POST', url, body } = {}) {
  return new Promise((resolve) => {
    const stream = Readable.from(body !== undefined ? [JSON.stringify(body)] : [])
    const req = Object.assign(stream, {
      method,
      url,
      headers: {},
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
