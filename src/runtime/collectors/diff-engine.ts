import { randomUUID } from 'node:crypto'
import { structuredPatch, formatPatch, FILE_HEADERS_ONLY } from 'diff'
import { reviewChange } from '../review-files.js'
import { FileJournal, digest, readLocal } from '../file-journal.js'
import { execFile } from 'node:child_process'
import { isAbsolute, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { createPatchBudget } from '../diff-budget.js'
import type { FileDiffEntry, FileDiffStatus, ResolvedTaskVizConfig } from '../../shared/types.js'
import type { TaskVizStore } from '../store.js'

const execFileAsync = promisify(execFile)

export function createUnifiedDiff(
  relPath: string,
  beforeText: string | null,
  afterText: string | null,
): { patch: string; additions: number; deletions: number; truncated?: boolean } {
  const normPath = relPath.replaceAll('\\', '/')
  const before = beforeText ?? ''
  const after = afterText ?? ''
  if (beforeText === afterText) return { patch: '', additions: 0, deletions: 0 }
  if (!before || !after) {
    const lines = (before || after).replace(/\r\n/g, '\n').split('\n')
    const newline = lines.at(-1) === ''
    if (newline) lines.pop()
    const count = lines.length
    const patch = [
      '--- ' + (beforeText === null ? '/dev/null' : 'a/' + normPath),
      '+++ ' + (afterText === null ? '/dev/null' : 'b/' + normPath),
      before ? '@@ -1,' + count + ' +0,0 @@' : '@@ -0,0 +1,' + count + ' @@',
      ...lines.map(line => (before ? '-' : '+') + line),
      ...(!newline ? ['\\ No newline at end of file'] : []),
    ].join('\n')
    return { patch, additions: before ? 0 : count, deletions: before ? count : 0 }
  }
  const patch = structuredPatch(
    beforeText === null ? '/dev/null' : 'a/' + normPath,
    afterText === null ? '/dev/null' : 'b/' + normPath,
    before, after, undefined, undefined,
    { context: 3, timeout: 180, maxEditLength: 4096 },
  )
  if (!patch) {
    return { patch: '[Diff complexity limit reached]', additions: 0, deletions: 0, truncated: true }
  }
  let additions = 0
  let deletions = 0
  for (const hunk of patch.hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith('+')) additions++
      else if (line.startsWith('-')) deletions++
    }
  }
  return { patch: formatPatch(patch, FILE_HEADERS_ONLY).replace(/\n$/, '').replace(/\r\n/g, '\n'), additions, deletions }
}

function countPatchStats(patch: string): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const line of patch.split('\n')) {
    if (line.startsWith('+++ ') || line.startsWith('--- ') || line.startsWith('@@')) continue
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
  readonly journal: FileJournal
  private readonly gitRepoCache = new Map<string, boolean>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly inflightRefresh = new Map<string, Promise<FileDiffEntry[]>>()
  private readonly pendingRefresh = new Map<string, string | undefined>()

  constructor(store: TaskVizStore, config: ResolvedTaskVizConfig) {
    this.store = store
    this.config = config
    this.journal = new FileJournal(config.baseDir)
  }

  private normalizeRelPath(workspaceRoot: string, rawPath: string): string | null {
    const abs = isAbsolute(rawPath) ? resolve(rawPath) : resolve(workspaceRoot, rawPath)
    const rel = relative(resolve(workspaceRoot), abs).replaceAll('\\', '/')
    if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel.split('/').includes('.git')) {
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
    const key = this.journal.key(sessionId, workspaceRoot, rel)
    await this.journal.update(key, async (record) => {
      const before = await readLocal(workspaceRoot, rel, this.config.maxSnapshotBytes)
      this.store.setBaselineOnce(sessionId, rel, record ? record.before : before)
      // A failed or interrupted first attempt has no confirmed post-write state.
      if (!record?.afterHash) return { before }
      // A later manual edit must never be silently absorbed into an undo operation.
      if (before?.omitted || before?.binary || record.afterHash !== digest(before?.text ?? null)) {
        return { ...record, conflict: true }
      }
      return undefined
    })
  }

  async recordWrite(sessionId: string, root: string, rawPath: string) {
    const rel = this.normalizeRelPath(root, rawPath)
    if (!rel) return
    await this.journal.update(this.journal.key(sessionId, root, rel), async record => {
      if (!record) return undefined
      const current = await readLocal(root, rel, this.config.maxSnapshotBytes)
      const afterHash = digest(current?.text ?? null)
      if (record.afterHash === afterHash && !current?.binary && !current?.omitted) return undefined
      return {
        before: record.before,
        // Hunk indices may shift on a later write. Never silently undo accepted edits.
        conflict: record.conflict || current?.binary || current?.omitted || !!record.accepted?.length,
        revision: randomUUID(),
        afterHash,
      }
    })
    this.markFileTouched(sessionId, root, rel)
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
      void this.refreshDiff(sessionId, workspaceRoot).catch(() => undefined)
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
    const truncate = createPatchBudget(this.config.maxPatchBytes)
    const entries = isGit && snap.mode === 'workspace'
      ? await this.computeGitDiff(workspaceRoot, snap.mode, touchedSet, truncate)
      : await this.computeSnapshotDiff(sessionId, workspaceRoot, touchedSet, isGit, truncate)

    this.store.updateFilesEntries(sessionId, entries)
    return entries
  }

  private async computeGitDiff(
    workspaceRoot: string,
    mode: 'session' | 'workspace',
    touchedSet: Set<string>,
    truncatePatch: ReturnType<typeof createPatchBudget>,
  ): Promise<FileDiffEntry[]> {
    if (mode === 'session' && touchedSet.size === 0) {
      return []
    }

    let statusOut = ''
    let prefix = ''
    try {
      const res = await execFileAsync(
        'git',
        ['-c', 'core.quotepath=false', 'status', '--porcelain', '-z', '-uall', '--', '.'],
        {
          cwd: workspaceRoot,
          timeout: 6000,
          maxBuffer: 4 * 1024 * 1024,
        },
      )
      statusOut = res.stdout
      prefix = (await execFileAsync('git', ['rev-parse', '--show-prefix'], {
        cwd: workspaceRoot, timeout: 4000,
      })).stdout.trimEnd()
    } catch {
      return []
    }

    const statusMap = new Map<string, FileDiffStatus>()
    const rows = statusOut.split('\0')
    for (let i = 0; i < rows.length; i++) {
      const line = rows[i]!
      if (line.length < 4) continue
      const xy = line.slice(0, 2)
      const filePath = line.slice(3 + prefix.length)
      if (/[RC]/.test(xy)) i++ // -z lists the destination first, then the source.
      if (!line.slice(3).startsWith(prefix)) continue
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
            ? ['-c', 'core.quotepath=false', 'diff', '--relative', 'HEAD', '--', ...trackedPaths]
            : ['-c', 'core.quotepath=false', 'diff', '--relative', 'HEAD']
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
            ['-c', 'core.quotepath=false', 'diff', '--relative', '--cached'],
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
    for (const [relPath, status] of statusMap) {
      if (status === 'U' || !diffByFile.has(relPath)) {
        const current = await readLocal(workspaceRoot, relPath, this.config.maxSnapshotBytes)
        const common = { path: relPath, status, touchedBySession: touchedSet.has(relPath) }
        if (!current || current.binary || current.omitted || status !== 'U') {
          entries.push({
            ...common, additions: 0, deletions: 0,
            patch: current?.binary ? '[Binary file]' : '[Diff unavailable]',
            binary: current?.binary, truncated: true,
          })
        } else {
          const diff = createUnifiedDiff(relPath, null, current.text)
          const preview = truncatePatch(diff.patch)
          entries.push({ ...common, additions: diff.additions, deletions: 0, patch: preview.patch,
            ...(preview.truncated || diff.truncated ? { truncated: true } : {}) })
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
    isGit: boolean,
    truncatePatch: ReturnType<typeof createPatchBudget>,
  ): Promise<FileDiffEntry[]> {
    const entries: FileDiffEntry[] = []
    const legacyGit = new Set<string>()
    for (const relPath of touchedSet) {
      const key = this.journal.key(sessionId, workspaceRoot, relPath)
      const record = await this.journal.read(key)
      const baseline = record ? record.before : this.store.getBaseline(sessionId, relPath)
      if (isGit && baseline === undefined) {
        legacyGit.add(relPath)
        continue
      }
      const current = await readLocal(workspaceRoot, relPath, this.config.maxSnapshotBytes)
      const before = baseline?.text ?? null
      const after = current?.text ?? null
      const status = baseline == null ? 'A' : current === null ? 'D' : 'M'
      const common = { path: relPath, status, touchedBySession: true } as const
      if (baseline?.omitted || current?.omitted || baseline?.binary || current?.binary) {
        const binary = Boolean(baseline?.binary || current?.binary)
        entries.push({ ...common, additions: 0, deletions: 0, truncated: true, binary,
          patch: binary ? '[Binary file]' : '[File or baseline memory limit reached. Diff unavailable.]' })
        continue
      }
      if (before === after) continue
      const diff = createUnifiedDiff(relPath, before, after)
      const preview = truncatePatch(diff.patch)
      const conflict = record?.conflict || (record?.afterHash && record.afterHash !== digest(after))
      entries.push({
        ...(conflict ? { conflict: true } : record?.revision && !preview.truncated && !diff.truncated
          ? { revision: record.revision, accepted: record.accepted ?? [] } : {}),
        ...common, additions: diff.additions, deletions: diff.deletions, patch: preview.patch,
        ...(preview.truncated || diff.truncated ? { truncated: true } : {}),
      })
    }
    if (legacyGit.size) {
      entries.push(...await this.computeGitDiff(workspaceRoot, 'session', legacyGit, truncatePatch))
    }

    return entries.sort((a, b) => a.path.localeCompare(b.path))
  }

  async fileAction(session: string, body: Record<string, unknown>) {
    const path = body.path
    const action = body.action
    const { workspaceRoot: root, mode, touchedPaths } = this.store.getDiffContext(session)
    if (typeof path !== 'string' || !this.store.hasFileEntry(session, path)) {
      throw new Error('文件不在当前变更列表中')
    }
    if (action === 'read') {
      const current = await readLocal(root, path, this.config.maxSnapshotBytes)
      if (!current || current.omitted || current.binary) throw new Error('无法预览此文件')
      return { text: current.text }
    }
    if (mode !== 'session' || !touchedPaths.has(path) || typeof body.revision !== 'string' ||
        (action !== 'accept' && action !== 'undo') ||
        (body.hunk !== undefined && typeof body.hunk !== 'number')) throw new Error('无法审阅此变更')
    await reviewChange(this.journal, this.config.maxSnapshotBytes, {
      session, root, path, revision: body.revision, action, hunk: body.hunk,
    })
    await this.refreshDiff(session, root)
    return { ok: true }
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
