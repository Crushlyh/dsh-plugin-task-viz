import { execFile } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { createPatchBudget } from '../diff-budget.js'
import type { FileDiffEntry, FileDiffStatus, ResolvedTaskVizConfig } from '../../shared/types.js'
import type { TaskVizStore } from '../store.js'

const execFileAsync = promisify(execFile)

function isBinaryBuffer(buf: Buffer): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 4096))
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0) return true
  }
  return false
}

export function createUnifiedDiff(
  relPath: string,
  beforeText: string | null,
  afterText: string | null,
): { patch: string; additions: number; deletions: number } {
  const normPath = relPath.replaceAll('\\', '/')
  const oldLines = beforeText === null ? [] : beforeText.replace(/\r\n/g, '\n').split('\n')
  const newLines = afterText === null ? [] : afterText.replace(/\r\n/g, '\n').split('\n')

  if (oldLines.length > 0 && oldLines[oldLines.length - 1] === '') oldLines.pop()
  if (newLines.length > 0 && newLines[newLines.length - 1] === '') newLines.pop()

  if (beforeText === afterText) {
    return { patch: '', additions: 0, deletions: 0 }
  }

  // Fallback compact summary diff if files are very large for O(N*M) LCS
  if (oldLines.length * newLines.length > 250_000) {
    const header = [
      `--- ${beforeText === null ? '/dev/null' : `a/${normPath}`}`,
      `+++ ${afterText === null ? '/dev/null' : `b/${normPath}`}`,
      `@@ -1,${oldLines.length} +1,${newLines.length} @@`,
      ...oldLines.slice(0, 80).map((l) => `-${l}`),
      ...newLines.slice(0, 80).map((l) => `+${l}`),
    ]
    return {
      patch: header.join('\n'),
      additions: newLines.length,
      deletions: oldLines.length,
    }
  }

  const m = oldLines.length
  const n = newLines.length
  // One allocation, even when deleting a file with thousands of short lines.
  const width = n + 1
  const dp = new Uint32Array((m + 1) * width)

  for (let i = m - 1; i >= 0; i--) {
    const row = i * width
    const nextRow = row + width
    for (let j = n - 1; j >= 0; j--) {
      if (oldLines[i] === newLines[j]) {
        dp[row + j] = dp[nextRow + j + 1]! + 1
      } else {
        dp[row + j] = Math.max(dp[nextRow + j]!, dp[row + j + 1]!)
      }
    }
  }

  const hunks: string[] = [
    `--- ${beforeText === null ? '/dev/null' : `a/${normPath}`}`,
    `+++ ${afterText === null ? '/dev/null' : `b/${normPath}`}`,
    `@@ -${m === 0 ? 0 : 1},${m} +${n === 0 ? 0 : 1},${n} @@`,
  ]

  let i = 0
  let j = 0
  let additions = 0
  let deletions = 0

  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      hunks.push(` ${oldLines[i]}`)
      i++
      j++
    } else if (dp[(i + 1) * width + j]! >= dp[i * width + j + 1]!) {
      hunks.push(`-${oldLines[i]}`)
      deletions++
      i++
    } else {
      hunks.push(`+${newLines[j]}`)
      additions++
      j++
    }
  }
  while (i < m) {
    hunks.push(`-${oldLines[i]}`)
    deletions++
    i++
  }
  while (j < n) {
    hunks.push(`+${newLines[j]}`)
    additions++
    j++
  }

  return { patch: hunks.join('\n'), additions, deletions }
}

function countPatchStats(patch: string): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const line of patch.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) continue
    if (line.startsWith('+')) additions++
    else if (line.startsWith('-')) deletions++
  }
  return { additions, deletions }
}

function unquoteGitPath(raw: string): string {
  let value = raw.trim()
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    value = value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  }
  return value.replaceAll('\\', '/')
}

function splitGitDiffByFile(rawDiff: string): Map<string, string> {
  const map = new Map<string, string>()
  if (!rawDiff.trim()) return map

  const chunks = rawDiff.split(/^diff --git /m).filter(Boolean)
  for (const chunk of chunks) {
    const firstLineEnd = chunk.indexOf('\n')
    const header = (firstLineEnd >= 0 ? chunk.slice(0, firstLineEnd) : chunk).replace(/\r$/, '')

    let extracted = ''
    const plusMatch = chunk.match(/^\+\+\+ (?:"?b\/(.+?)"?)\t?\r?$/m)
    if (plusMatch?.[1]) {
      extracted = plusMatch[1]
    } else {
      const renameMatch = chunk.match(/^rename to (.+?)\r?$/m)
      if (renameMatch?.[1]) {
        extracted = renameMatch[1]
      } else if (/^\+\+\+ \/dev\/null\r?$/m.test(chunk)) {
        const minusMatch = chunk.match(/^--- (?:"?a\/(.+?)"?)\t?\r?$/m)
        if (minusMatch?.[1]) {
          extracted = minusMatch[1]
        }
      }
    }

    if (!extracted) {
      const headerMatch = header.match(/^"?a\/(.+?)"? "?b\/(.+?)"?$/)
      extracted = headerMatch?.[2] ?? headerMatch?.[1] ?? ''
    }

    const path = unquoteGitPath(extracted)
    if (path) {
      map.set(path, `diff --git ${chunk}`.trimEnd())
    }
  }
  return map
}

export class HybridDiffEngine {
  private readonly store: TaskVizStore
  private readonly config: ResolvedTaskVizConfig
  private readonly gitRepoCache = new Map<string, boolean>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly inflightRefresh = new Map<string, Promise<FileDiffEntry[]>>()
  private readonly pendingRefresh = new Map<string, string | undefined>()

  constructor(store: TaskVizStore, config: ResolvedTaskVizConfig) {
    this.store = store
    this.config = config
  }

  private normalizeRelPath(workspaceRoot: string, rawPath: string): string | null {
    const abs = isAbsolute(rawPath) ? resolve(rawPath) : resolve(workspaceRoot, rawPath)
    const rel = relative(resolve(workspaceRoot), abs).replaceAll('\\', '/')
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
      return null
    }
    return rel
  }

  async detectGitRepo(workspaceRoot: string): Promise<boolean> {
    const absRoot = resolve(workspaceRoot)
    if (this.gitRepoCache.get(absRoot) === true) return true

    try {
      const { stdout } = await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], {
        cwd: absRoot,
        timeout: 4000,
      })
      const isRepo = stdout.trim() === 'true'
      if (isRepo) this.gitRepoCache.set(absRoot, true)
      else this.gitRepoCache.delete(absRoot)
      return isRepo
    } catch {
      this.gitRepoCache.delete(absRoot)
      return false
    }
  }

  async capturePreWriteBaseline(
    sessionId: string,
    workspaceRoot: string,
    rawPath: string,
  ): Promise<void> {
    const rel = this.normalizeRelPath(workspaceRoot, rawPath)
    if (!rel) return
    if (this.store.getBaseline(sessionId, rel) !== undefined) return
    if (await this.detectGitRepo(workspaceRoot)) return

    const abs = resolve(workspaceRoot, rel)
    try {
      const info = await stat(abs)
      if (!info.isFile()) {
        this.store.setBaselineOnce(sessionId, rel, null)
        return
      }
      if (info.size > this.config.maxSnapshotBytes) {
        this.store.setBaselineOnce(sessionId, rel, { text: '', binary: true })
        return
      }
      const buf = await readFile(abs)
      if (isBinaryBuffer(buf)) {
        this.store.setBaselineOnce(sessionId, rel, { text: '', binary: true })
        return
      }
      this.store.setBaselineOnce(sessionId, rel, {
        text: buf.toString('utf8'),
        binary: false,
      })
    } catch {
      // File does not exist before write -> baseline is null (new file).
      this.store.setBaselineOnce(sessionId, rel, null)
    }
  }

  markFileTouched(sessionId: string, workspaceRoot: string, rawPath?: string): void {
    if (rawPath) {
      const rel = this.normalizeRelPath(workspaceRoot, rawPath)
      if (rel) {
        this.store.addTouchedPath(sessionId, rel, workspaceRoot)
      }
    }
    this.scheduleRefresh(sessionId, workspaceRoot)
  }

  scheduleRefresh(sessionId: string, workspaceRoot: string): void {
    const existing = this.timers.get(sessionId)
    if (existing) clearTimeout(existing)

    const timer = setTimeout(() => {
      this.timers.delete(sessionId)
      void this.refreshDiff(sessionId, workspaceRoot)
    }, this.config.diffDebounceMs)
    timer.unref?.()
    this.timers.set(sessionId, timer)
  }

  async refreshDiff(sessionId: string, workspaceRootOverride?: string): Promise<FileDiffEntry[]> {
    const active = this.inflightRefresh.get(sessionId)
    if (active) {
      this.pendingRefresh.set(sessionId, workspaceRootOverride)
      return active
    }

    const run = (async (): Promise<FileDiffEntry[]> => {
      let lastEntries: FileDiffEntry[] = []
      let nextOverride = workspaceRootOverride
      while (true) {
        lastEntries = await this.executeRefresh(sessionId, nextOverride)
        if (!this.pendingRefresh.has(sessionId)) {
          return lastEntries
        }
        nextOverride = this.pendingRefresh.get(sessionId)
        this.pendingRefresh.delete(sessionId)
      }
    })()

    this.inflightRefresh.set(sessionId, run)
    try {
      return await run
    } finally {
      if (this.inflightRefresh.get(sessionId) === run) {
        this.inflightRefresh.delete(sessionId)
      }
    }
  }

  private async executeRefresh(
    sessionId: string,
    workspaceRootOverride?: string,
  ): Promise<FileDiffEntry[]> {
    const snap = this.store.getDiffContext(sessionId, workspaceRootOverride)
    const workspaceRoot = workspaceRootOverride || snap.workspaceRoot
    const isGit = await this.detectGitRepo(workspaceRoot)
    this.store.setWorkspaceGitFlag(sessionId, workspaceRoot, isGit)

    const touchedSet = snap.touchedPaths
    const entries = isGit
      ? await this.computeGitDiff(workspaceRoot, snap.mode, touchedSet)
      : await this.computeSnapshotDiff(sessionId, workspaceRoot, touchedSet)

    this.store.updateFilesEntries(sessionId, entries)
    return entries
  }

  private async computeGitDiff(
    workspaceRoot: string,
    mode: 'session' | 'workspace',
    touchedSet: Set<string>,
  ): Promise<FileDiffEntry[]> {
    if (mode === 'session' && touchedSet.size === 0) {
      return []
    }

    let statusOut = ''
    try {
      const res = await execFileAsync(
        'git',
        ['-c', 'core.quotepath=false', 'status', '--porcelain', '-uall'],
        {
          cwd: workspaceRoot,
          timeout: 6000,
          maxBuffer: 4 * 1024 * 1024,
        },
      )
      statusOut = res.stdout
    } catch {
      return []
    }

    const statusMap = new Map<string, FileDiffStatus>()
    for (const rawLine of statusOut.split('\n')) {
      const line = rawLine.replace(/\r$/, '')
      if (line.length < 4) continue
      const xy = line.slice(0, 2)
      let filePath = line.slice(3).trim()
      if (filePath.includes(' -> ')) {
        filePath = filePath.split(' -> ').pop()!.trim()
      }
      filePath = unquoteGitPath(filePath)

      let status: FileDiffStatus = 'M'
      if (xy === '??') status = 'U'
      else if (xy.includes('A')) status = 'A'
      else if (xy.includes('D')) status = 'D'
      else if (xy.includes('R')) status = 'R'

      if (mode === 'session' && !touchedSet.has(filePath)) continue
      statusMap.set(filePath, status)
    }

    if (statusMap.size === 0) return []

    const trackedPaths = [...statusMap.entries()]
      .filter(([, st]) => st !== 'U')
      .map(([p]) => p)

    let diffByFile = new Map<string, string>()
    if (trackedPaths.length > 0) {
      try {
        const diffArgs =
          mode === 'session'
            ? ['-c', 'core.quotepath=false', 'diff', 'HEAD', '--', ...trackedPaths]
            : ['-c', 'core.quotepath=false', 'diff', 'HEAD']
        const { stdout } = await execFileAsync('git', diffArgs, {
          cwd: workspaceRoot,
          timeout: 8000,
          maxBuffer: 8 * 1024 * 1024,
        })
        diffByFile = splitGitDiffByFile(stdout)
      } catch {
        // Repo might not have HEAD yet (initial commit unborn): fallback to staged + unstaged diff
        try {
          const { stdout } = await execFileAsync(
            'git',
            ['-c', 'core.quotepath=false', 'diff', '--cached'],
            {
              cwd: workspaceRoot,
              timeout: 8000,
              maxBuffer: 8 * 1024 * 1024,
            },
          )
          diffByFile = splitGitDiffByFile(stdout)
        } catch {
          diffByFile = new Map()
        }
      }
    }

    const entries: FileDiffEntry[] = []
    const truncatePatch = createPatchBudget(this.config.maxPatchBytes)
    for (const [relPath, status] of statusMap) {
      if (status === 'U' || !diffByFile.has(relPath)) {
        // Untracked or unborn HEAD file: read directly from disk
        const abs = resolve(workspaceRoot, relPath)
        try {
          const info = await stat(abs)
          if (!info.isFile()) continue
          if (info.size > this.config.maxSnapshotBytes) {
            entries.push({
              path: relPath,
              status,
              additions: 0,
              deletions: 0,
              patch: `[File too large for inline diff: ${info.size} bytes]`,
              truncated: true,
              touchedBySession: touchedSet.has(relPath),
            })
            continue
          }
          const buf = await readFile(abs)
          if (isBinaryBuffer(buf)) {
            entries.push({
              path: relPath,
              status,
              additions: 0,
              deletions: 0,
              patch: '[Binary file]',
              binary: true,
              touchedBySession: touchedSet.has(relPath),
            })
            continue
          }
          const diff = createUnifiedDiff(relPath, null, buf.toString('utf8'))
          const { patch, truncated } = truncatePatch(diff.patch)
          entries.push({
            path: relPath,
            status,
            additions: diff.additions,
            deletions: 0,
            patch,
            ...(truncated ? { truncated: true } : {}),
            touchedBySession: touchedSet.has(relPath),
          })
        } catch {
          // Deleted or unreadable
        }
        continue
      }

      const rawPatch = diffByFile.get(relPath) ?? ''
      const binary = /^Binary files /m.test(rawPatch)
      const { additions, deletions } = binary ? { additions: 0, deletions: 0 } : countPatchStats(rawPatch)
      const { patch, truncated } = truncatePatch(rawPatch)
      entries.push({
        path: relPath,
        status,
        additions,
        deletions,
        patch,
        ...(binary ? { binary: true } : {}),
        ...(truncated ? { truncated: true } : {}),
        touchedBySession: touchedSet.has(relPath),
      })
    }

    return entries.sort((a, b) => a.path.localeCompare(b.path))
  }

  private async computeSnapshotDiff(
    sessionId: string,
    workspaceRoot: string,
    touchedSet: Set<string>,
  ): Promise<FileDiffEntry[]> {
    const entries: FileDiffEntry[] = []
    const truncatePatch = createPatchBudget(this.config.maxPatchBytes)

    for (const relPath of touchedSet) {
      const baseline = this.store.getBaseline(sessionId, relPath)
      const abs = resolve(workspaceRoot, relPath)

      let afterText: string | null = null
      let afterBinary = false
      let afterTooLarge = false

      try {
        const info = await stat(abs)
        if (info.isFile()) {
          if (info.size > this.config.maxSnapshotBytes) {
            afterTooLarge = true
          } else {
            const buf = await readFile(abs)
            if (isBinaryBuffer(buf)) {
              afterBinary = true
            } else {
              afterText = buf.toString('utf8')
            }
          }
        }
      } catch {
        afterText = null
      }

      if (baseline?.omitted) {
        entries.push({
          path: relPath,
          status: afterText === null && !afterBinary && !afterTooLarge ? 'D' : 'M',
          additions: 0,
          deletions: 0,
          patch: '[Session baseline memory limit reached. Diff unavailable.]',
          truncated: true, touchedBySession: true,
        })
        continue
      }

      if (baseline?.binary || afterBinary) {
        entries.push({
          path: relPath,
          status: baseline ? 'M' : 'A',
          additions: 0,
          deletions: 0,
          patch: '[Binary file]',
          binary: true,
          touchedBySession: true,
        })
        continue
      }

      if (afterTooLarge) {
        entries.push({
          path: relPath,
          status: baseline ? 'M' : 'A',
          additions: 0,
          deletions: 0,
          patch: '[File exceeds snapshot diff size limit]',
          truncated: true,
          touchedBySession: true,
        })
        continue
      }

      const beforeText = baseline ? baseline.text : null
      if (beforeText === null && afterText === null) continue
      if (beforeText === afterText) continue

      const status: FileDiffStatus =
        beforeText === null ? 'A' : afterText === null ? 'D' : 'M'
      const diff = createUnifiedDiff(relPath, beforeText, afterText)
      const { patch, truncated } = truncatePatch(diff.patch)

      entries.push({
        path: relPath,
        status,
        additions: diff.additions,
        deletions: diff.deletions,
        patch,
        ...(truncated ? { truncated: true } : {}),
        touchedBySession: true,
      })
    }

    return entries.sort((a, b) => a.path.localeCompare(b.path))
  }

  dispose(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer)
    }
    this.timers.clear()
    this.pendingRefresh.clear()
    this.gitRepoCache.clear()
  }
}
