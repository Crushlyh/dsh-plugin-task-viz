import type {
  ArtifactMeta,
  FileDiffEntry,
  SessionVizSnapshot,
  SubagentNode,
  TaskStep,
  TerminalCommandEntry,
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

export function countOccurrences(text: string, query: string, limit = Infinity): number {
  if (!query || !text) return 0
  const hay = text.toLowerCase()
  const needle = query.toLowerCase()
  let count = 0
  let pos = 0
  while (pos <= hay.length - needle.length && count < limit) {
    const idx = hay.indexOf(needle, pos)
    if (idx < 0) break
    count++
    pos = idx + needle.length
  }
  return count
}

// A single-character search in a generated file can have millions of hits.
export const FILE_MATCH_LIMIT = 1000

export function collectFileMatches(
  entries: FileDiffEntry[],
  query: string,
): FileMatchItem[] {
  return searchFiles(entries, query).matches
}

export function searchFiles(entries: FileDiffEntry[], query: string) {
  const visible = filterFiles(entries, query)
  return { visible, matches: query ? collectVisibleFileMatches(visible, query) : [] }
}

function collectVisibleFileMatches(visible: FileDiffEntry[], query: string) {
  const matches: FileMatchItem[] = []
  let globalIndex = 0

  for (const entry of visible) {
    const lines = entry.patch.split('\n')
    let lineHitCount = 0
    for (let i = 0; i < lines.length; i++) {
      const occ = countOccurrences(lines[i] ?? '', query, FILE_MATCH_LIMIT - globalIndex)
      for (let k = 0; k < occ; k++) {
        matches.push({
          entryPath: entry.path,
          lineIndex: i,
          occurrenceInLine: k,
          globalIndex,
        })
        globalIndex++
        lineHitCount++
        if (globalIndex === FILE_MATCH_LIMIT) return matches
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
      if (globalIndex === FILE_MATCH_LIMIT) return matches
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

export interface TerminalMatchItem {
  terminalId: string
  entryId?: string
  stream?: 'header' | 'stdout' | 'stderr'
  lineIndex: number | null
  lineNumber: number | null
  globalIndex: number
}

export function getTerminalEntries(term: TerminalSnapshot): TerminalCommandEntry[] {
  if (term.entries && term.entries.length > 0) {
    return term.entries
  }
  if (!term.lines || term.lines.length === 0) {
    return []
  }

  const legacy: TerminalCommandEntry[] = []
  let currentCmd: string[] = []
  let currentOut: string[] = []

  const flush = (): void => {
    if (currentCmd.length === 0 && currentOut.length === 0) return
    const cmdText = currentCmd.join('\n').trim() || term.command || term.title
    const index = legacy.length
    legacy.push({
      id: `${term.terminalId}:legacy-${index}`,
      terminalId: term.terminalId,
      toolName: term.title,
      command: cmdText,
      status: index === 0 ? (term.status === 'running' ? 'running' : 'completed') : 'completed',
      stdout: currentOut,
      stderr: [],
      truncatedStdoutLines: 0,
      truncatedStderrLines: 0,
      startedAt: term.updatedAt,
      endedAt: term.updatedAt,
    })
    currentCmd = []
    currentOut = []
  }

  for (const rawLine of term.lines) {
    if (rawLine.startsWith('$ ')) {
      flush()
      currentCmd.push(rawLine.slice(2))
    } else if (currentCmd.length === 0 && legacy.length === 0) {
      currentOut.push(rawLine)
    } else {
      // Preserve multi-line command fragments only when there's no leading "$ " split yet
      currentOut.push(rawLine)
    }
  }
  flush()

  if (legacy.length > 0) {
    const last = legacy[legacy.length - 1]!
    if (term.exitCode !== undefined) {
      last.exitCode = term.exitCode
      last.status = term.status === 'running' ? 'running' : term.exitCode === 0 ? 'completed' : 'failed'
    } else if (term.status === 'running') {
      last.status = 'running'
    }
  }
  return legacy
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

export function entryMatchesQuery(entry: TerminalCommandEntry, query: string): boolean {
  if (!query) return true
  if (
    includesQuery(entry.description, query) ||
    includesQuery(entry.command, query) ||
    includesQuery(entry.error, query) ||
    includesQuery(entry.cwd, query) ||
    includesQuery(entry.toolName, query)
  ) {
    return true
  }
  for (const line of entry.stdout) {
    if (includesQuery(stripAnsi(line), query)) return true
  }
  for (const line of entry.stderr) {
    if (includesQuery(stripAnsi(line), query)) return true
  }
  return false
}

export function filterTerminals(
  terminals: TerminalSnapshot[],
  query: string,
): TerminalSnapshot[] {
  if (!query) return terminals
  return terminals.filter((term) => {
    if (includesQuery(term.title, query) || includesQuery(term.command, query)) {
      return true
    }
    if (term.entries && term.entries.length > 0) {
      return term.entries.some((entry) => entryMatchesQuery(entry, query))
    }
    return matchTerminalLines(term, query).length > 0
  })
}

export function collectTerminalMatches(
  terminals: TerminalSnapshot[],
  query: string,
): TerminalMatchItem[] {
  if (!query) return []
  const visible = filterTerminals(terminals, query)
  const matches: TerminalMatchItem[] = []
  let globalIndex = 0

  for (const term of visible) {
    if (term.entries && term.entries.length > 0) {
      const ordered = [...term.entries].reverse()
      let terminalEntryHits = 0

      for (const entry of ordered) {
        let entryLineHits = 0

        for (let i = 0; i < entry.stdout.length; i++) {
          const clean = stripAnsi(entry.stdout[i] ?? '')
          if (includesQuery(clean, query)) {
            matches.push({
              terminalId: term.terminalId,
              entryId: entry.id,
              stream: 'stdout',
              lineIndex: i,
              lineNumber: entry.truncatedStdoutLines + i + 1,
              globalIndex,
            })
            globalIndex++
            entryLineHits++
            terminalEntryHits++
          }
        }

        for (let i = 0; i < entry.stderr.length; i++) {
          const clean = stripAnsi(entry.stderr[i] ?? '')
          if (includesQuery(clean, query)) {
            matches.push({
              terminalId: term.terminalId,
              entryId: entry.id,
              stream: 'stderr',
              lineIndex: i,
              lineNumber: entry.truncatedStderrLines + i + 1,
              globalIndex,
            })
            globalIndex++
            entryLineHits++
            terminalEntryHits++
          }
        }

        if (
          entryLineHits === 0 &&
          (includesQuery(entry.description, query) ||
            includesQuery(entry.command, query) ||
            includesQuery(entry.error, query) ||
            includesQuery(entry.cwd, query) ||
            includesQuery(entry.toolName, query))
        ) {
          matches.push({
            terminalId: term.terminalId,
            entryId: entry.id,
            stream: 'header',
            lineIndex: null,
            lineNumber: null,
            globalIndex,
          })
          globalIndex++
          terminalEntryHits++
        }
      }

      if (terminalEntryHits === 0) {
        matches.push({
          terminalId: term.terminalId,
          stream: 'header',
          lineIndex: null,
          lineNumber: null,
          globalIndex,
        })
        globalIndex++
      }
      continue
    }

    const hits = matchTerminalLines(term, query)
    if (hits.length > 0) {
      for (const hit of hits) {
        matches.push({
          terminalId: term.terminalId,
          lineIndex: hit.lineNumber - term.truncatedLines - 1,
          lineNumber: hit.lineNumber,
          globalIndex,
        })
        globalIndex++
      }
    } else {
      matches.push({
        terminalId: term.terminalId,
        lineIndex: null,
        lineNumber: null,
        globalIndex,
      })
      globalIndex++
    }
  }

  return matches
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
    case 'terminals':
      return collectTerminalMatches(snapshot.terminals, query).length
  }
}
