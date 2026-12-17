import type {
  ArtifactMeta,
  FileDiffEntry,
  SessionVizSnapshot,
  SubagentNode,
  TaskStep,
  TerminalSnapshot,
} from '../shared/types.js'

const ANSI_ESCAPE_RE = /\x1B\[[0-9;]*[A-Za-z]/g

export function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, '')
}

export function includesQuery(haystack: string | undefined, query: string): boolean {
  if (!query) return true
  if (!haystack) return false
  return haystack.toLowerCase().includes(query)
}

export function filterSteps(steps: TaskStep[], query: string): TaskStep[] {
  if (!query) return steps
  return steps.filter((s) => includesQuery(s.title, query) || includesQuery(s.status, query))
}

export function filterSubagents(subagents: SubagentNode[], query: string): SubagentNode[] {
  if (!query) return subagents
  return subagents.filter(
    (sub) =>
      includesQuery(sub.role, query) ||
      includesQuery(sub.focus, query) ||
      includesQuery(sub.status, query) ||
      includesQuery(sub.error, query) ||
      includesQuery(sub.taskId, query),
  )
}

export function filterFiles(entries: FileDiffEntry[], query: string): FileDiffEntry[] {
  if (!query) return entries
  return entries.filter(
    (entry) => includesQuery(entry.path, query) || includesQuery(entry.patch, query),
  )
}

export interface FileMatchItem {
  entryPath: string
  lineIndex: number | null
  occurrenceInLine: number
  globalIndex: number
}

export function countOccurrences(text: string, query: string): number {
  if (!query || !text) return 0
  const hay = text.toLowerCase()
  const needle = query.toLowerCase()
  let count = 0
  let pos = 0
  while (pos <= hay.length - needle.length) {
    const idx = hay.indexOf(needle, pos)
    if (idx < 0) break
    count++
    pos = idx + needle.length
  }
  return count
}

export function collectFileMatches(
  entries: FileDiffEntry[],
  query: string,
): FileMatchItem[] {
  if (!query) return []
  const visible = filterFiles(entries, query)
  const matches: FileMatchItem[] = []
  let globalIndex = 0

  for (const entry of visible) {
    const lines = entry.patch.split('\n')
    let lineHitCount = 0
    for (let i = 0; i < lines.length; i++) {
      const occ = countOccurrences(lines[i] ?? '', query)
      for (let k = 0; k < occ; k++) {
        matches.push({
          entryPath: entry.path,
          lineIndex: i,
          occurrenceInLine: k,
          globalIndex,
        })
        globalIndex++
        lineHitCount++
      }
    }
    if (lineHitCount === 0) {
      matches.push({
        entryPath: entry.path,
        lineIndex: null,
        occurrenceInLine: 0,
        globalIndex,
      })
      globalIndex++
    }
  }
  return matches
}

export function filterArtifacts(artifacts: ArtifactMeta[], query: string): ArtifactMeta[] {
  if (!query) return artifacts
  return artifacts.filter(
    (art) =>
      includesQuery(art.name, query) ||
      includesQuery(art.summary, query) ||
      includesQuery(art.kind, query) ||
      includesQuery(art.reviewFeedback, query),
  )
}

export interface TerminalMatchLine {
  lineNumber: number
  text: string
}

export function matchTerminalLines(
  term: TerminalSnapshot,
  query: string,
): TerminalMatchLine[] {
  const out: TerminalMatchLine[] = []
  for (let i = 0; i < term.lines.length; i++) {
    const clean = stripAnsi(term.lines[i] ?? '')
    if (!query || includesQuery(clean, query)) {
      out.push({ lineNumber: term.truncatedLines + i + 1, text: clean })
    }
  }
  return out
}

export function filterTerminals(
  terminals: TerminalSnapshot[],
  query: string,
): TerminalSnapshot[] {
  if (!query) return terminals
  return terminals.filter(
    (term) =>
      includesQuery(term.title, query) ||
      includesQuery(term.command, query) ||
      matchTerminalLines(term, query).length > 0,
  )
}

export function countTabSearchMatches(
  snapshot: SessionVizSnapshot,
  tab: 'progress' | 'files' | 'artifacts' | 'terminals',
  query: string,
): number {
  if (!query) return 0
  switch (tab) {
    case 'progress':
      return (
        filterSteps(snapshot.steps, query).length +
        filterSubagents(snapshot.subagents, query).length
      )
    case 'files':
      return collectFileMatches(snapshot.files.entries, query).length
    case 'artifacts':
      return filterArtifacts(snapshot.artifacts, query).length
    case 'terminals': {
      const lineHits = snapshot.terminals.reduce(
        (sum, t) => sum + matchTerminalLines(t, query).length,
        0,
      )
      return lineHits > 0 ? lineHits : filterTerminals(snapshot.terminals, query).length
    }
  }
}
