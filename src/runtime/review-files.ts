import { randomUUID } from 'node:crypto'
import { link, lstat, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { structuredPatch } from 'diff'
import { checkedPath, digest, readLocal, type FileJournal } from './file-journal.js'

export interface ReviewInput {
  session: string
  root: string
  path: string
  revision: string
  action: 'accept' | 'undo'
  hunk?: number
}

const changed = '文件已变化，已停止操作。请刷新并检查最新内容。'

// Keep the exact line endings and any final unterminated line.
function lines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? []
}

export async function reviewChange(journal: FileJournal, limit: number, input: ReviewInput) {
  const { session, root, path, revision, action, hunk } = input
  const key = journal.key(session, root, path)
  await journal.update(key, async record => {
    if (!record || !revision || revision !== record.revision || record.conflict ||
        record.before?.omitted || record.before?.binary) throw new Error(changed)
    const current = await readLocal(root, path, limit)
    const after = current?.text ?? null
    const before = record.before?.text ?? null
    if (current?.binary || current?.omitted || digest(after) !== record.afterHash || before === after) {
      throw new Error(changed)
    }
    const patch = before && after
      ? structuredPatch('a', 'b', before, after, undefined, undefined,
          { context: 3, timeout: 180, maxEditLength: 4096 })
      : undefined
    if (before && after && !patch) throw new Error('无法确认变更块，操作已停止。')
    const count = patch?.hunks.length || 1
    if (hunk !== undefined && (!Number.isInteger(hunk) || hunk < 0 || hunk >= count)) {
      throw new Error('无效的变更块')
    }
    const accepted = record.accepted ?? []
    if (action === 'accept') {
      return { ...record, revision: randomUUID(), accepted: hunk === undefined
        ? Array.from({ length: count }, (_, i) => i)
        : [...new Set([...accepted, hunk])] }
    }
    if (action !== 'undo' || (hunk === undefined ? accepted.length : accepted.includes(hunk))) {
      throw new Error('已接受的变更受保护')
    }
    let replacement = before
    if (hunk !== undefined && count > 1) {
      const selected = patch!.hunks[hunk]!
      const old = lines(before!)
      const next = lines(after!)
      const start = selected.oldStart - 1
      next.splice(selected.newStart - 1, selected.newLines, ...old.slice(start, start + selected.oldLines))
      replacement = next.join('')
    }
    const target = checkedPath(root, path)
    const parent = await realpath(dirname(target))
    const realRoot = await realpath(root)
    if (parent !== realRoot) checkedPath(realRoot, parent)
    // Save the version about to be reverted, including its original path.
    await writeFile(key + '.' + revision + '.backup', JSON.stringify({ path, after }),
      { flag: 'wx', mode: 0o600 })
    const swap = target + '.' + randomUUID() + '.task-viz'
    let parked = false
    if (after !== null) {
      const info = await lstat(target)
      if (!info.isFile() || info.nlink !== 1) throw new Error(changed)
      await rename(target, swap)
      parked = true
    }
    try {
      if (parked) {
        const check = await readLocal(root, swap, limit)
        if (!check || check.omitted || check.binary || check.text !== after) throw new Error(changed)
      }
      // Exclusive creation prevents overwriting a concurrent save.
      if (replacement !== null) {
        const mode = parked ? (await lstat(swap)).mode & 0o777 : 0o600
        await writeFile(target, replacement, { flag: 'wx', mode })
      }
    } catch (error) {
      if (parked) {
        try {
          await link(swap, target)
          await unlink(swap)
        } catch {
          throw new Error('操作中止，原文件保留在 ' + swap)
        }
      }
      throw error
    }
    if (parked) await unlink(swap)
    return {
      ...record, revision: randomUUID(), afterHash: digest(replacement),
      accepted: hunk === undefined ? [] : accepted.map(i => i > hunk ? i - 1 : i),
    }
  })
}
