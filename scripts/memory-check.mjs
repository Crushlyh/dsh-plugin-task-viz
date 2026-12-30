// Run after building with node --expose-gc scripts/memory-check.mjs.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TaskVizStore, installLifecycleCollectors, normalizeConfig } from '../lib/runtime.js'

if (!global.gc) throw new Error('Run this check with --expose-gc')
const baseDir = await mkdtemp(join(tmpdir(), 'tv-memory-'))
const config = normalizeConfig({ baseDir, snapshotDebounceMs: 60_000 })
const store = new TaskVizStore(config)
const handlers = new Map()
const ctx = {
  on(name, fn) {
    handlers.set(name, fn)
    return () => handlers.delete(name)
  },
  effect(fn) { fn() },
}
installLifecycleCollectors(ctx, store, { scheduleRefresh() {} })
const heap = () => {
  global.gc()
  return process.memoryUsage().heapUsed
}
const sessionId = 'memory'
async function simulate(i) {
  const exec = { sessionId, name: 'ops_bash', callId: String(i), arguments: { command: 'build' } }
  await handlers.get('tools/pre-execute')(exec, async () => ({}))
  // A large output with short lines can keep the whole backing string alive
  // even if only its tail is displayed. Also exercise long, newline-free logs.
  const text = (i % 4 === 0 ? 'x'.repeat(1024 * 1024) : ('x'.repeat(127) + '\n').repeat(8192)) + i
  const result = { value: { stdout: { text }, exitCode: 0 } }
  await handlers.get('tools/post-execute')(exec, result, async () => result)
}
try {
  await store.hydrate(sessionId)
  const start = heap()
  for (let i = 1; i <= 160; i++) {
    await simulate(i)
    if (i % 40 === 0) {
      const growth = (heap() - start) / (1024 * 1024)
      const size = Buffer.byteLength(JSON.stringify(store.getSnapshot(sessionId)))
      if (growth > 8 || size > 512 * 1024) process.exitCode = 1
      console.log(`${i} commands: retained heap +${growth.toFixed(2)} MiB, snapshot ${size} bytes`)
    }
  }

  // Compare the two transport views of the same warm session. Do not use
  // environment-sensitive timing as a CI gate.
  store.updateFilesEntries(sessionId, Array.from({ length: 250 }, (_, i) => ({
    path: 'src/module-' + i + '.ts', status: 'M', additions: 1, deletions: 1,
    patch: '@@ -1 +1 @@\n-before\n+' + 'x'.repeat(6000), touchedBySession: true,
  })))
  function measure(view) {
    const samples = []
    let size
    for (let i = 0; i < 35; i++) {
      const start = performance.now()
      const data = store.serializeSnapshot(sessionId, 'ws', view)
      const result = JSON.parse(data).snapshot
      if (i >= 5) samples.push(performance.now() - start)
      size ??= Buffer.byteLength(data)
      if (view === 'summary' && (result.files.entries.length || result.terminals.length ||
          result.fileCount !== 250 || result.commandCount !== 80)) throw Error('Invalid summary snapshot')
    }
    samples.sort((a, b) => a - b)
    console.log(view + ': ' + size + ' bytes, median JSON encode/decode ' + samples[15].toFixed(2) + ' ms')
    return size
  }
  const full = measure('full')
  const compact = measure('summary')
  if (compact > 32 * 1024 || compact > full / 25) throw Error('Summary payload over budget')
} finally {
  await store.dispose()
  await rm(baseDir, { recursive: true, force: true })
}
