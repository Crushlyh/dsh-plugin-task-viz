import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const root = resolve(import.meta.dirname, '..')
let tempDir
let api
let search
let md
let diffLines

before(async () => {
  tempDir = mkdtempSync(join(tmpdir(), 'tv-client-test-'))
  const entry = join(tempDir, 'entry.ts')
  const out = join(tempDir, 'bundle.mjs')
  writeFileSync(
    entry,
    [
      `export * from ${JSON.stringify(resolve(root, 'src/shared/activity.ts').replaceAll('\\', '/'))}`,
      `export * from ${JSON.stringify(resolve(root, 'src/client/components/FileReview.tsx').replaceAll('\\', '/'))}`,
      `export * from ${JSON.stringify(resolve(root, 'src/client/api.ts').replaceAll('\\', '/'))}`,
      `export * from ${JSON.stringify(resolve(root, 'src/client/file-list.ts').replaceAll('\\', '/'))}`,
      `export * from ${JSON.stringify(resolve(root, 'src/client/search.ts').replaceAll('\\', '/'))}`,
      `export * from ${JSON.stringify(resolve(root, 'src/client/markdown.ts').replaceAll('\\', '/'))}`,
      `export * from ${JSON.stringify(resolve(root, 'src/client/diff-lines.ts').replaceAll('\\', '/'))}`,
    ].join('\n'),
    'utf8',
  )
  await build({
    entryPoints: [entry],
    outfile: out,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
  })
  const mod = await import(pathToFileURL(out).href)
  api = mod
  search = mod
  md = mod
  diffLines = mod
})

after(() => {
  if (tempDir) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 })
    } catch {
      // Ignore temp cleanup races on Windows
    }
  }
})

function makeEmptySnapshot(sessionId = 's-test', seq = 1) {
  return {
    version: 1,
    sessionId,
    workspaceRoot: '/repo',
    isGitRepo: true,
    autoOpenOnReview: true,
    seq,
    updatedAt: 1000,
    focus: { text: 'Initial focus', source: 'explicit', activeToolCount: 0, updatedAt: 1000 },
    stepsAuthority: 'none',
    steps: [],
    subagents: [],
    files: { mode: 'session', touchedPaths: [], entries: [], updatedAt: 1000 },
    artifacts: [],
    pendingReview: null,
    terminals: [],
  }
}

test('hostRouteUrl and hostWebSocketUrl handle Web and Electron Desktop bases', () => {
  const prevDoc = globalThis.document
  const prevTransport = globalThis.__DSH_TRANSPORT__
  try {
    assert.equal(
      api.hostRouteUrl('task-viz/api/snapshot', 'http://localhost:3000/app').href,
      'http://localhost:3000/app/task-viz/api/snapshot',
    )
    assert.equal(
      api.hostWebSocketUrl('task-viz/ws?sessionId=s1', 'https://example.com/dsh/').href,
      'wss://example.com/dsh/task-viz/ws?sessionId=s1',
    )

    globalThis.document = { baseURI: 'dsh-app://app/' }
    globalThis.__DSH_TRANSPORT__ = { streamBaseUrl: 'http://127.0.0.1:4312/' }
    assert.equal(
      api.hostRouteUrl('task-viz/api/snapshot').href,
      'dsh-app://app/task-viz/api/snapshot',
    )
    assert.equal(
      api.hostWebSocketUrl('task-viz/ws?sessionId=s2').href,
      'ws://127.0.0.1:4312/task-viz/ws?sessionId=s2',
    )
  } finally {
    if (prevDoc === undefined) delete globalThis.document
    else globalThis.document = prevDoc
    if (prevTransport === undefined) delete globalThis.__DSH_TRANSPORT__
    else globalThis.__DSH_TRANSPORT__ = prevTransport
  }
})

test('applyDeltaToSnapshot updates every delta event type immutably', () => {
  const snap0 = makeEmptySnapshot('s-delta', 0)

  const s1 = api.applyDeltaToSnapshot(snap0, {
    sessionId: 's-delta',
    seq: 1,
    type: 'focus.updated',
    payload: { text: 'Building', source: 'explicit', activeToolCount: 1, updatedAt: 1010 },
  })
  assert.equal(s1.seq, 1)
  assert.equal(s1.focus.text, 'Building')
  assert.equal(snap0.focus.text, 'Initial focus')

  const s2 = api.applyDeltaToSnapshot(s1, {
    sessionId: 's-delta',
    seq: 2,
    type: 'steps.updated',
    payload: { authority: 'update_steps', steps: [{ title: 'Step 1', status: 'in_progress' }] },
  })
  assert.equal(s2.stepsAuthority, 'update_steps')
  assert.equal(s2.steps.length, 1)

  const s3 = api.applyDeltaToSnapshot(s2, {
    sessionId: 's-delta',
    seq: 3,
    type: 'subagent.upserted',
    payload: {
      taskId: 'sub-1',
      parentSessionId: 's-delta',
      role: 'Reviewer',
      status: 'running',
      startedAt: 1000,
      updatedAt: 1020,
    },
  })
  assert.equal(s3.subagents.length, 1)
  const s3b = api.applyDeltaToSnapshot(s3, {
    sessionId: 's-delta',
    seq: 4,
    type: 'subagent.upserted',
    payload: { ...s3.subagents[0], status: 'done', endedAt: 1200 },
  })
  assert.equal(s3b.subagents.length, 1)
  assert.equal(s3b.subagents[0].status, 'done')

  const s4 = api.applyDeltaToSnapshot(s3b, {
    sessionId: 's-delta',
    seq: 5,
    type: 'files.updated',
    payload: {
      mode: 'workspace',
      touchedPaths: ['a.ts'],
      entries: [{ path: 'a.ts', status: 'M', additions: 2, deletions: 1, patch: '+x', touchedBySession: true }],
      updatedAt: 1030,
    },
  })
  assert.equal(s4.files.mode, 'workspace')
  assert.equal(s4.files.entries.length, 1)

  const s5 = api.applyDeltaToSnapshot(s4, {
    sessionId: 's-delta',
    seq: 6,
    type: 'artifact.upserted',
    payload: {
      id: 'art-1',
      name: 'plan.md',
      kind: 'plan',
      summary: 'Plan summary',
      userFacing: true,
      requestFeedback: true,
      path: '/tmp/plan.md',
      createdAt: 1000,
      updatedAt: 1040,
    },
  })
  assert.equal(s5.artifacts.length, 1)

  const s6 = api.applyDeltaToSnapshot(s5, {
    sessionId: 's-delta',
    seq: 7,
    type: 'review.changed',
    payload: {
      reviewId: 'rev-1',
      artifactId: 'art-1',
      artifactName: 'plan.md',
      kind: 'plan',
      summary: 'Plan summary',
      createdAt: 1050,
    },
  })
  assert.equal(s6.pendingReview?.reviewId, 'rev-1')

  const s7 = api.applyDeltaToSnapshot(s6, {
    sessionId: 's-delta',
    seq: 8,
    type: 'terminal.appended',
    payload: {
      terminalId: 't1',
      title: 'bash',
      status: 'exited',
      exitCode: 0,
      lines: ['ok'],
      truncatedLines: 0,
      updatedAt: 1060,
    },
  })
  assert.equal(s7.terminals.length, 1)
  assert.deepEqual(s7.terminals[0].lines, ['ok'])
})

test('subscribeSessionViz shares the socket snapshot and fetches only on a sequence gap', async () => {
  const prevWs = globalThis.WebSocket
  const prevFetch = globalThis.fetch
  const prevDoc = globalThis.document
  const prevTransport = globalThis.__DSH_TRANSPORT__

  const sockets = []
  let fetchCount = 0

  class MockWebSocket {
    constructor(url) {
      this.url = url
      this.closed = false
      this.onopen = null
      this.onmessage = null
      this.onclose = null
      this.onerror = null
      sockets.push(this)
    }
    close() {
      this.closed = true
      this.onclose?.()
    }
    emitOpen() {
      this.onopen?.()
    }
    emitMessage(data) {
      this.onmessage?.({ data: JSON.stringify(data) })
    }
  }

  try {
    globalThis.document = { baseURI: 'http://127.0.0.1:4321/' }
    globalThis.__DSH_TRANSPORT__ = { streamBaseUrl: 'http://127.0.0.1:4321/' }
    globalThis.WebSocket = MockWebSocket
    globalThis.fetch = async () => {
      fetchCount++
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: makeEmptySnapshot('s-shared', 1) }),
      }
    }

    const received = [[], [], []]
    const connStates = [[], [], []]
    const deltas = [[], [], []]
    const shared = []

    const sub1 = api.subscribeSessionViz('s-shared', {
      onSnapshot: (s) => received[0].push(s),
      onDelta: (e, latest) => { deltas[0].push(e); shared.push(latest) },
      onConnectionChange: (c) => connStates[0].push(c),
    })
    const sub2 = api.subscribeSessionViz('s-shared', {
      onSnapshot: (s) => received[1].push(s),
      onDelta: (e, latest) => { deltas[1].push(e); shared.push(latest) },
      onConnectionChange: (c) => connStates[1].push(c),
    })
    const sub3 = api.subscribeSessionViz('s-shared', {
      onSnapshot: (s) => received[2].push(s),
      onDelta: (e, latest) => { deltas[2].push(e); shared.push(latest) },
      onConnectionChange: (c) => connStates[2].push(c),
    })

    sockets[0].emitMessage({ type: 'snapshot', snapshot: makeEmptySnapshot('s-shared', 1) })
    await new Promise((r) => setTimeout(r, 10))

    assert.equal(sockets.length, 1)
    assert.equal(fetchCount, 0)
    assert.equal(received[0].length, 1)
    assert.equal(received[1].length, 1)
    assert.equal(received[2].length, 1)

    sockets[0].emitOpen()
    assert.equal(connStates[0].at(-1), true)
    assert.equal(connStates[1].at(-1), true)
    assert.equal(connStates[2].at(-1), true)

    sockets[0].emitMessage({
      type: 'delta',
      event: {
        sessionId: 's-shared',
        seq: 2,
        type: 'focus.updated',
        payload: { text: 'Broadcasted', source: 'explicit', activeToolCount: 1, updatedAt: 2000 },
      },
    })
    assert.equal(deltas[0].length, 1)
    assert.equal(deltas[1].length, 1)
    assert.equal(deltas[2].length, 1)

    assert.equal(shared.length, 3)
    assert.equal(shared[0].focus.text, 'Broadcasted')
    assert.ok(shared.every(snapshot => snapshot === shared[0]))

    sockets[0].emitMessage({ type: 'delta', event: { seq: 4, type: 'focus.updated' } })
    await new Promise(r => setTimeout(r, 10))
    assert.equal(fetchCount, 1)
    // An older HTTP snapshot must not overwrite the more recent socket state.
    assert.equal(received[0].length, 1)

    // Disposing first two keeps socket open
    sub1.dispose()
    sub2.dispose()
    assert.equal(sockets[0].closed, false)

    sockets[0].close()
    assert.equal(connStates[2].at(-1), false)
    await new Promise(r => setTimeout(r, 550))
    assert.equal(sockets.length, 2)
    sockets[1].emitOpen()
    sockets[1].emitMessage({ type: 'snapshot', snapshot: makeEmptySnapshot('s-shared', 7) })
    assert.equal(received[2].at(-1).seq, 7)
    assert.equal(received[0].length, 1)
    assert.equal(connStates[2].at(-1), true)
    assert.equal(fetchCount, 1)

    // Disposing final subscriber closes shared socket
    sub3.dispose()
    assert.equal(sockets[1].closed, true)
  } finally {
    if (prevWs === undefined) delete globalThis.WebSocket
    else globalThis.WebSocket = prevWs
    if (prevFetch === undefined) delete globalThis.fetch
    else globalThis.fetch = prevFetch
    if (prevDoc === undefined) delete globalThis.document
    else globalThis.document = prevDoc
    if (prevTransport === undefined) delete globalThis.__DSH_TRANSPORT__
    else globalThis.__DSH_TRANSPORT__ = prevTransport
  }
})

test('scoped subscribers share one socket and drop obsolete snapshots on fast switches', () => {
  const old = globalThis.WebSocket
  const sockets = []
  const sent = []
  const snapshots = []
  globalThis.WebSocket = class {
    readyState = 0
    constructor(url) { this.url = url; sockets.push(this) }
    send(value) { sent.push(value) }
    close() { this.readyState = 3 }
  }
  const listen = view => api.subscribeSessionViz('lazy', {
    view, onSnapshot: snap => snapshots.push(snap.view), onDelta() {},
  })
  const dock = listen('summary')
  const panel = listen('files')
  try {
    const socket = sockets[0]
    assert.match(socket.url, /view=summary/)
    socket.readyState = 1
    socket.onopen()
    const show = view => socket.onmessage({ data: JSON.stringify({
      type: 'snapshot', snapshot: { ...makeEmptySnapshot('lazy', 2), view },
    }) })
    show('summary')
    assert.equal(snapshots.length, 0)
    show('files')
    panel.setView('full')
    panel.setView('terminals')
    show('full')
    show('terminals')
    panel.dispose()
    show('summary')
    assert.equal(sockets.length, 1)
    assert.deepEqual(sent, ['files', 'full', 'terminals', 'summary'])
    assert.deepEqual(snapshots, ['files', 'files', 'terminals', 'terminals', 'summary'])
    assert.ok(api.firstSnapshotMs('lazy') >= 0)
  } finally {
    panel.dispose()
    dock.dispose()
    globalThis.WebSocket = old
  }
  assert.equal(api.firstSnapshotMs('lazy'), undefined)
})

test('summary deltas preserve timeline and counts without log bodies', () => {
  const snap = makeEmptySnapshot('lazy', 1)
  const cmd = { toolName: 'bash', status: 'failed' }
  const event = { sessionId: 'lazy', seq: 2, at: 2000 }
  const full = api.applyDeltaToSnapshot(snap, { ...event, type: 'terminal.command.upserted',
    payload: { terminalId: 't', entry: { ...cmd, id: 'one', stdout: ['secret'] } } })
  const small = api.applyDeltaToSnapshot(snap, { ...event, type: 'counts.updated',
    payload: { commandCount: 1, command: cmd } })
  assert.deepEqual(small.activity, full.activity)
  assert.equal(small.commandCount, 1)
  assert.equal(small.terminals.length, 0)
  const files = api.applyDeltaToSnapshot(small, { ...event, seq: 3, type: 'counts.updated',
    payload: { fileCount: 4, isGitRepo: false } })
  assert.equal(files.fileCount, 4)
  assert.equal(files.commandCount, 1)
  assert.equal(files.isGitRepo, false)
})

test('broad file searches have a bounded navigation index', () => {
  const hits = api.collectFileMatches([{ path: 'big', patch: 'x'.repeat(200000) }], 'x')
  assert.equal(hits.length, 1000)
  assert.equal(hits.at(-1).globalIndex, 999)
})

test('a suspended animation frame keeps one latest state and releases timers on switch', async () => {
  const out = join(tempDir, 'suspended.mjs')
  await build({
    entryPoints: [join(root, 'src/client/hooks/useTaskViz.ts')],
    outfile: out, bundle: true, platform: 'node', format: 'esm',
    plugins: [{
      name: 'hook-harness',
      setup(b) {
        b.onResolve({ filter: /^(react|\.\.\/api\.js)$/ }, args => ({ path: args.path, namespace: 'mock' }))
        b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: `
          export const useState = v => [v, x => globalThis.hookHarness.updates.push(x)]
          export const useEffect = fn => { const off = fn(); if (off) globalThis.hookHarness.cleanup = off }
          export const useRef = () => ({})
          export const useCallback = fn => fn
          export const subscribeSessionViz = (_, sub) => {
            globalThis.hookHarness.sub = sub
            return { dispose() {}, setView() {} }
          }
          export const readArtifactContent = () => {}
          export const refreshFilesDiff = () => {}
          export const resolveReviewRequest = () => {}
          export const switchFilesDiffMode = () => {}
        ` }))
      },
    }],
  })
  const { useTaskViz } = await import(pathToFileURL(out).href)
  const saved = [globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame]
  const h = globalThis.hookHarness = { updates: [] }
  let requests = 0
  let cancelled = 0
  try {
    globalThis.requestAnimationFrame = () => ++requests
    globalThis.cancelAnimationFrame = () => ++cancelled
    useTaskViz('pending')
    for (let seq = 1; seq <= 10000; seq++) h.sub.onDelta({}, { seq })
    assert.equal(requests, 1)
    await new Promise(r => setTimeout(r, 1050))
    assert.deepEqual(h.updates, [null, false, { seq: 10000 }])
    assert.equal(cancelled, 1)
    h.sub.onDelta({}, { seq: 10001 })
    h.cleanup()
    assert.equal(cancelled, 2)
  } finally {
    h.cleanup?.()
    delete globalThis.hookHarness
    ;[globalThis.requestAnimationFrame, globalThis.cancelAnimationFrame] = saved
  }
})

test('search helpers compute consistent matches across all 4 tabs including ANSI stripping', () => {
  const snap = {
    ...makeEmptySnapshot('s-search', 5),
    steps: [
      { title: 'Build client bundle', status: 'done' },
      { title: 'Verify error handling', status: 'in_progress' },
    ],
    subagents: [
      {
        taskId: 'sub-err',
        parentSessionId: 's-search',
        role: 'Error Auditor',
        status: 'running',
        startedAt: 1000,
        updatedAt: 1000,
      },
    ],
    files: {
      mode: 'session',
      touchedPaths: ['a.ts', 'b.ts'],
      updatedAt: 1000,
      entries: [
        {
          path: 'a.ts',
          status: 'M',
          additions: 1,
          deletions: 0,
          patch: '@@ -1 +1 @@\n+const error = "error"',
          touchedBySession: true,
        },
        {
          path: 'error-only.ts',
          status: 'A',
          additions: 1,
          deletions: 0,
          patch: '+export const ok = true',
          touchedBySession: true,
        },
      ],
    },
    artifacts: [
      {
        id: 'art-1',
        name: 'error_report.md',
        kind: 'report',
        summary: 'Summary of errors',
        userFacing: true,
        requestFeedback: false,
        path: '/tmp/error_report.md',
        createdAt: 1000,
        updatedAt: 1000,
      },
    ],
    terminals: [
      {
        terminalId: 't1',
        title: 'bash-1',
        status: 'exited',
        lines: ['ok', '\x1B[31mERROR: failed\x1B[0m', 'second error here'],
        truncatedLines: 10,
        updatedAt: 1000,
      },
      {
        terminalId: 't2',
        title: 'error-watcher',
        command: 'watch',
        status: 'running',
        lines: ['watching...'],
        truncatedLines: 0,
        updatedAt: 1000,
      },
    ],
  }

  // Progress: 1 step + 1 subagent
  assert.equal(search.countTabSearchMatches(snap, 'progress', 'error'), 2)

  // Files: 2 occurrences on line 1 of a.ts + 1 filename-only match on error-only.ts
  const fileMatches = search.collectFileMatches(snap.files.entries, 'error')
  assert.equal(fileMatches.length, 3)
  assert.equal(fileMatches[0].lineIndex, 1)
  assert.equal(fileMatches[0].occurrenceInLine, 0)
  assert.equal(fileMatches[1].occurrenceInLine, 1)
  assert.equal(fileMatches[2].entryPath, 'error-only.ts')
  assert.equal(fileMatches[2].lineIndex, null)
  assert.equal(search.countTabSearchMatches(snap, 'files', 'error'), 3)

  // Artifacts: 1 matching artifact
  assert.equal(search.countTabSearchMatches(snap, 'artifacts', 'error'), 1)

  // Terminals: 2 ANSI-stripped line matches in t1 + 1 title-only fallback match in t2
  const termMatches = search.collectTerminalMatches(snap.terminals, 'error')
  assert.equal(termMatches.length, 3)
  assert.deepEqual(
    termMatches.map((m) => ({ id: m.terminalId, lineNumber: m.lineNumber, idx: m.globalIndex })),
    [
      { id: 't1', lineNumber: 12, idx: 0 },
      { id: 't1', lineNumber: 13, idx: 1 },
      { id: 't2', lineNumber: null, idx: 2 },
    ],
  )
  assert.equal(search.countTabSearchMatches(snap, 'terminals', 'error'), 3)
})

test('applyDeltaToSnapshot handles terminal.command.upserted with in-place update and 80-entry cap', () => {
  let snap = makeEmptySnapshot('s-term-delta', 0)

  snap = api.applyDeltaToSnapshot(snap, {
    sessionId: 's-term-delta',
    seq: 1,
    type: 'terminal.command.upserted',
    payload: {
      terminalId: 'shell-main',
      title: 'ops_bash',
      command: 'echo 1',
      status: 'running',
      truncatedEntries: 0,
      updatedAt: 1000,
      entry: {
        id: 'c1',
        terminalId: 'shell-main',
        toolName: 'ops_bash',
        command: 'echo 1',
        status: 'running',
        stdout: [],
        stderr: [],
        truncatedStdoutLines: 0,
        truncatedStderrLines: 0,
        startedAt: 1000,
      },
    },
  })
  assert.equal(snap.terminals.length, 1)
  assert.equal(snap.terminals[0].entries.length, 1)
  assert.equal(snap.terminals[0].status, 'running')

  // In-place update
  snap = api.applyDeltaToSnapshot(snap, {
    sessionId: 's-term-delta',
    seq: 2,
    type: 'terminal.command.upserted',
    payload: {
      terminalId: 'shell-main',
      title: 'ops_bash',
      command: 'echo 1',
      status: 'exited',
      exitCode: 0,
      truncatedEntries: 0,
      updatedAt: 1100,
      entry: {
        id: 'c1',
        terminalId: 'shell-main',
        toolName: 'ops_bash',
        command: 'echo 1',
        status: 'completed',
        exitCode: 0,
        stdout: ['1'],
        stderr: [],
        truncatedStdoutLines: 0,
        truncatedStderrLines: 0,
        startedAt: 1000,
        endedAt: 1100,
        durationMs: 100,
      },
    },
  })
  assert.equal(snap.terminals[0].entries.length, 1)
  assert.equal(snap.terminals[0].entries[0].status, 'completed')
  assert.deepEqual(snap.terminals[0].entries[0].stdout, ['1'])

  // Cap at 80 entries
  for (let i = 2; i <= 85; i++) {
    snap = api.applyDeltaToSnapshot(snap, {
      sessionId: 's-term-delta',
      seq: i + 1,
      type: 'terminal.command.upserted',
      payload: {
        terminalId: 'shell-main',
        title: 'ops_bash',
        command: `echo ${i}`,
        status: 'exited',
        truncatedEntries: i > 80 ? i - 80 : 0,
        updatedAt: 1100 + i,
        entry: {
          id: `c${i}`,
          terminalId: 'shell-main',
          toolName: 'ops_bash',
          command: `echo ${i}`,
          status: 'completed',
          stdout: [String(i)],
          stderr: [],
          truncatedStdoutLines: 0,
          truncatedStderrLines: 0,
          startedAt: 1100 + i,
        },
      },
    })
  }
  assert.equal(snap.terminals[0].entries.length, 80)
  assert.equal(snap.terminals[0].entries[0].id, 'c6')
  assert.equal(snap.terminals[0].entries.at(-1).id, 'c85')
})

test('getTerminalEntries splits legacy flat lines and collectTerminalMatches orders structured entries newest-first', () => {
  const legacyEntries = search.getTerminalEntries({
    terminalId: 'shell-main',
    title: 'ops_bash',
    status: 'exited',
    exitCode: 0,
    lines: ['$ echo first', 'out 1', '$ echo second', 'out 2'],
    truncatedLines: 0,
    updatedAt: 1000,
  })
  assert.equal(legacyEntries.length, 2)
  assert.equal(legacyEntries[0].command, 'echo first')
  assert.deepEqual(legacyEntries[0].stdout, ['out 1'])
  assert.equal(legacyEntries[1].command, 'echo second')
  assert.deepEqual(legacyEntries[1].stdout, ['out 2'])
  assert.equal(legacyEntries[1].exitCode, 0)

  const structuredMatches = search.collectTerminalMatches(
    [
      {
        terminalId: 'shell-main',
        title: 'ops_bash',
        status: 'exited',
        lines: [],
        truncatedLines: 0,
        updatedAt: 2000,
        entries: [
          {
            id: 'old',
            terminalId: 'shell-main',
            toolName: 'ops_bash',
            description: 'AUDIT_TOKEN older header',
            command: 'echo old',
            status: 'completed',
            stdout: [],
            stderr: [],
            truncatedStdoutLines: 0,
            truncatedStderrLines: 0,
            startedAt: 1000,
          },
          {
            id: 'new',
            terminalId: 'shell-main',
            toolName: 'ops_bash',
            command: 'echo new',
            status: 'failed',
            stdout: ['ok line', '\x1B[32mAUDIT_TOKEN stdout\x1B[0m'],
            stderr: ['AUDIT_TOKEN stderr'],
            truncatedStdoutLines: 0,
            truncatedStderrLines: 0,
            startedAt: 2000,
          },
        ],
      },
    ],
    'audit_token',
  )
  assert.deepEqual(
    structuredMatches.map((m) => ({ entryId: m.entryId, stream: m.stream, lineIndex: m.lineIndex })),
    [
      { entryId: 'new', stream: 'stdout', lineIndex: 1 },
      { entryId: 'new', stream: 'stderr', lineIndex: 0 },
      { entryId: 'old', stream: 'header', lineIndex: null },
    ],
  )
})

test('markdown parser supports common blocks and rejects unsafe URL schemes', () => {
  assert.equal(md.isSafeMarkdownUrl('https://example.com'), true)
  assert.equal(md.isSafeMarkdownUrl('http://localhost:3000'), true)
  assert.equal(md.isSafeMarkdownUrl('mailto:dev@example.com'), true)
  assert.equal(md.isSafeMarkdownUrl('javascript:alert(1)'), false)
  assert.equal(md.isSafeMarkdownUrl('data:text/html,<script>alert(1)</script>'), false)

  const tokens = md.parseInlineMarkdown(
    'Use **bold**, *em*, `code`, [ok](https://example.com) and [bad](javascript:alert(1))',
  )
  assert.ok(tokens.some((t) => t.type === 'bold' && t.text === 'bold'))
  assert.ok(tokens.some((t) => t.type === 'italic' && t.text === 'em'))
  assert.ok(tokens.some((t) => t.type === 'code' && t.text === 'code'))
  assert.ok(tokens.some((t) => t.type === 'link' && t.href === 'https://example.com'))
  assert.equal(tokens.some((t) => t.type === 'link' && t.href.startsWith('javascript:')), false)

  const sample = [
    '# Plan Title',
    '',
    '> Quote line',
    '',
    '- [x] Done task',
    '- [ ] Pending task',
    '',
    '| Col A | Col B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '```ts',
    'const x = 1',
    '```',
  ].join('\n')
  const blocks = md.parseMarkdownBlocks(sample)
  assert.deepEqual(
    blocks.map((b) => b.type),
    ['heading', 'blockquote', 'list', 'table', 'code'],
  )
  assert.equal(blocks[0].level, 1)
  assert.equal(blocks[2].items[0].checked, true)
  assert.equal(blocks[2].items[1].checked, false)
  assert.equal(blocks[3].rows[0][1], '2')
  assert.equal(blocks[4].lang, 'ts')
})

test('parseDiffLines computes accurate old and new line numbers across hunks', () => {
  const patch = [
    'diff --git a/demo.ts b/demo.ts',
    '--- a/demo.ts',
    '+++ b/demo.ts',
    '@@ -10,3 +10,4 @@',
    ' keep',
    '-old',
    '+new1',
    '+new2',
    ' tail',
  ].join('\n')
  const lines = diffLines.parseDiffLines(patch)
  assert.deepEqual(
    lines.map((l) => [l.kind, l.oldLine, l.newLine]),
    [
      ['meta', null, null],
      ['meta', null, null],
      ['meta', null, null],
      ['hunk', null, null],
      ['context', 10, 10],
      ['del', 11, null],
      ['add', null, 11],
      ['add', null, 12],
      ['context', 12, 13],
    ],
  )
})

test('client mirrors runtime terminal pruning without mutating prior snapshots', () => {
  const old = {
    id: 'old', stdout: ['one', 'two'], stderr: ['warn'],
    truncatedStdoutLines: 1, truncatedStderrLines: 0,
  }
  const before = {
    ...makeEmptySnapshot(),
    terminals: [
      { terminalId: 'stale' },
      { terminalId: 'live', lines: ['legacy'], entries: [{ id: 'evicted' }, old] },
    ],
  }
  const next = api.applyDeltaToSnapshot(before, {
    type: 'terminal.command.upserted', seq: 2,
    payload: {
      terminalId: 'live', entry: { id: 'new', stdout: ['ok'], stderr: [] },
      removedTerminalIds: ['stale'], removedEntryIds: ['evicted'], clearedOutputIds: ['old'],
      lines: [], truncatedLines: 1,
    },
  })
  assert.equal(next.terminals.length, 1)
  assert.deepEqual(next.terminals[0].lines, [])
  assert.deepEqual(next.terminals[0].entries.map(e => e.id), ['old', 'new'])
  assert.deepEqual(next.terminals[0].entries[0].stdout, [])
  assert.equal(next.terminals[0].entries[0].truncatedStdoutLines, 3)
  assert.equal(next.terminals[0].entries[0].truncatedStderrLines, 1)
  assert.deepEqual(old.stdout, ['one', 'two'])
})

test('tree is parent-first even after reordering, and split view aligns replacements', () => {
  const parent = { parentSessionId: 's', childSessionId: 'child' }
  const child = { parentSessionId: 'child', childSessionId: 'leaf' }
  const rows = api.agentTree([child, parent])
  assert.deepEqual(rows.map(r => r.depth), [0, 1])
  assert.equal(rows[0].node, parent)
  const pairs = api.splitRows('@@ -1,2 +1,3 @@\n-a\n+b\n+c\n unchanged')
  assert.equal(pairs[1][0].raw, '-a')
  assert.equal(pairs[1][1].raw, '+b')
  assert.equal(pairs[2][0], undefined)
  assert.equal(pairs[2][1].newLine, 2)
})

test('file summary counts partial reviews as pending and excludes incomplete line totals', () => {
  const file = { path: 'src/index.ts', status: 'M', revision: 'r1', additions: 2, deletions: 1,
    patch: '@@ -1 +1 @@\n-left\n+right\n@@ -99 +99 @@\n+end' }
  const { counts, items } = api.summarizeFiles([
    { ...file, accepted: [0] }, { ...file, accepted: [0, 1] }, { ...file, status: 'R', conflict: true },
    { ...file, status: 'U', revision: undefined }, { ...file, status: 'D', truncated: true },
    { ...file, status: 'A', binary: true }, { ...file, status: 'M' },
  ])
  assert.deepEqual(counts, { all: 7, accepted: 1, conflict: 1, readonly: 3, pending: 2,
    modified: 4, added: 2, deleted: 1 })
  const { additions, deletions, incomplete } = api.filterFileItems(items, 'all')
  assert.equal(api.filterFileItems(items, 'conflict').additions, 2)
  assert.equal(additions, 10)
  assert.equal(deletions, 5)
  assert.equal(incomplete, true)
  assert.deepEqual(api.filterFileItems(items, 'pending').visible.map(row => row.state), ['partial', 'pending'])
  assert.equal(api.filterFileItems(items, 'added').visible.length, 2)
})

test('folder groups keep duplicate basenames separate and skip patch access for pending files', () => {
  const entries = ['src/ui/main.ts', 'main.ts', 'test/main.ts', 'src/ui/a.ts'].map(path => ({
    path, revision: 'r', status: 'A', additions: 1, deletions: 0,
    get patch() { throw new Error('unnecessary patch read') },
  }))
  const { items } = api.summarizeFiles(entries)
  assert.equal(api.fileRows(items), items)
  const rows = api.fileRows(items, new Set(['src/ui/']))
  assert.deepEqual(rows.map(row => row.entry?.path ?? row), [
    { directory: 'src/ui/', count: 2 }, { directory: '', count: 1 }, 'main.ts',
    { directory: 'test/', count: 1 }, 'test/main.ts',
  ])
  assert.deepEqual(api.fileRows(api.filterFileItems(items, 'accepted').visible, new Set()), [])
})

test('search returns the full file list even when navigation is capped', () => {
  const entries = [{ path: 'a.ts', patch: 'x'.repeat(2000) }, { path: 'x.ts', patch: '' }]
  const result = api.searchFiles(entries, 'x')
  assert.equal(result.matches.length, api.FILE_MATCH_LIMIT)
  assert.deepEqual(result.visible, entries)
  assert.equal(api.searchFiles(entries, '').visible, entries)
})

test('reverse navigation to the last hit only mounts one extra file', () => {
  const rows = Array.from({ length: 1000 }, (_, i) => ({ entry: { path: String(i) } }))
  const page = api.limitFileRows(rows, 25, '999')
  assert.equal(page.length, 26)
  assert.equal(page.at(-1), rows[999])
  assert.equal(api.limitFileRows(rows, 25, '5').length, 25)
  assert.equal(api.limitFileRows(rows, 25).length, 25)
})

test('passive subscriptions skip transient chats, share a delayed socket and yield to an open panel', async () => {
  const previous = globalThis.WebSocket
  const sockets = []
  const subscriptions = []
  const subscribe = (id, options = {}) => {
    const sub = api.subscribeSessionViz(id, {
      view: 'summary', defer: true, onDelta() {}, onSnapshot() {}, ...options,
    })
    subscriptions.push(sub)
    return sub
  }
  try {
    globalThis.WebSocket = class {
      constructor(url) { this.url = new URL(url); sockets.push(this) }
      close() { this.closed = true }
    }
    for (let i = 0; i < 50; i++) subscribe('transient-' + i).dispose()
    const watch = subscribe('active')
    const badge = subscribe('active')
    subscribe('panel')
    assert.equal(sockets.length, 0)
    subscribe('panel', { defer: false, view: 'files' })
    assert.equal(sockets.length, 1)
    assert.equal(sockets[0].url.searchParams.get('view'), 'files')
    await new Promise(resolve => setTimeout(resolve, 240))
    assert.equal(sockets.length, 2)
    assert.equal(sockets[1].url.searchParams.get('sessionId'), 'active')
    assert.equal(sockets[1].url.searchParams.get('view'), 'summary')
    watch.dispose()
    assert.ok(!sockets[1].closed)
    badge.dispose()
    assert.ok(sockets[1].closed)
  } finally {
    for (const sub of subscriptions) sub.dispose()
    globalThis.WebSocket = previous
  }
})
