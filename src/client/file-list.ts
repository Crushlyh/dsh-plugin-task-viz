import type { FileDiffEntry } from '../shared/types.js'

export const fileFilters = {
  all: '全部', pending: '待审阅', accepted: '已接受', conflict: '冲突', readonly: '只读',
  added: '新增', modified: '修改', deleted: '删除',
}
export type FileFilter = keyof typeof fileFilters

export function hunkHeaders(patch: string) {
  return patch.match(/^@@ -[^\n]+/gm) ?? []
}

export function canReview(entry: FileDiffEntry) {
  return !!entry.revision && !entry.conflict && !entry.truncated && !entry.binary
}

export function reviewState(entry: FileDiffEntry) {
  if (entry.conflict) return 'conflict'
  if (!canReview(entry)) return 'readonly'
  // Untouched files need no patch scan, even in a large workspace.
  if (!entry.accepted?.length) return 'pending'
  return entry.accepted.length >= Math.max(1, hunkHeaders(entry.patch).length) ? 'accepted' : 'partial'
}

export function summarizeFiles(entries: FileDiffEntry[]) {
  const counts = { all: entries.length, pending: 0, accepted: 0, conflict: 0, readonly: 0,
    added: 0, modified: 0, deleted: 0 }
  const items = entries.map(entry => {
    const state = reviewState(entry)
    const review = state === 'partial' ? 'pending' : state
    const change = entry.status === 'D' ? 'deleted'
      : entry.status === 'A' || entry.status === 'U' ? 'added' : 'modified'
    counts[review]++
    counts[change]++
    return { entry, state, review, change }
  })
  return { items, counts }
}

type FileItem = ReturnType<typeof summarizeFiles>['items'][number]
type ListRow = FileItem | { directory: string; count: number }

export function filterFileItems(items: FileItem[], filter: FileFilter) {
  const visible = filter === 'all' ? items : items.filter(i => i.change === filter || i.review === filter)
  let additions = 0
  let deletions = 0
  let incomplete = false
  for (const { entry } of visible) {
    if (entry.truncated || entry.binary) incomplete = true
    else {
      additions += entry.additions
      deletions += entry.deletions
    }
  }
  return { visible, additions, deletions, incomplete }
}

export function fileRows(visible: FileItem[], collapsed?: ReadonlySet<string>): ListRow[] {
  if (!collapsed) return visible
  const groups = new Map<string, FileItem[]>()
  for (const item of visible) {
    const path = item.entry.path
    const folder = path.slice(0, path.lastIndexOf('/') + 1)
    const group = groups.get(folder)
    if (group) group.push(item)
    else groups.set(folder, [item])
  }
  const rows: ListRow[] = []
  for (const [directory, files] of groups) {
    rows.push({ directory, count: files.length })
    if (!collapsed.has(directory)) rows.push(...files)
  }
  return rows
}

// A backwards search can jump directly from the first file to the last.
export function limitFileRows(rows: ListRow[], limit: number, targetPath?: string) {
  if (rows.length <= limit) return rows
  const page = rows.slice(0, limit)
  if (targetPath) {
    const active = rows.find(row => 'entry' in row && row.entry.path === targetPath)
    if (active && !page.includes(active)) page.push(active)
  }
  return page
}
