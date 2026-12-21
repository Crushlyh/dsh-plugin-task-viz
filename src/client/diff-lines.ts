export type DiffLineKind = 'meta' | 'hunk' | 'add' | 'del' | 'context'

export interface ParsedDiffLine {
  index: number
  raw: string
  kind: DiffLineKind
  oldLine: number | null
  newLine: number | null
}

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

export function parseDiffLines(patch: string): ParsedDiffLine[] {
  if (!patch) return []
  const rawLines = patch.split('\n')
  const out: ParsedDiffLine[] = []
  let oldNum: number | null = null
  let newNum: number | null = null

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i] ?? ''

    const hunk = raw.match(HUNK_RE)
    if (hunk) {
      oldNum = Number.parseInt(hunk[1] ?? '0', 10)
      newNum = Number.parseInt(hunk[2] ?? '0', 10)
      out.push({ index: i, raw, kind: 'hunk', oldLine: null, newLine: null })
      continue
    }

    if (
      raw.startsWith('diff --git ') ||
      raw.startsWith('index ') ||
      raw.startsWith('--- ') ||
      raw.startsWith('+++ ') ||
      raw.startsWith('new file mode ') ||
      raw.startsWith('deleted file mode ') ||
      raw.startsWith('rename from ') ||
      raw.startsWith('rename to ') ||
      raw.startsWith('similarity index ') ||
      raw.startsWith('Binary files ') ||
      raw.startsWith('\\ No newline at end of file')
    ) {
      out.push({ index: i, raw, kind: 'meta', oldLine: null, newLine: null })
      continue
    }

    if (raw.startsWith('+') && oldNum !== null && newNum !== null) {
      out.push({ index: i, raw, kind: 'add', oldLine: null, newLine: newNum })
      newNum++
      continue
    }

    if (raw.startsWith('-') && oldNum !== null && newNum !== null) {
      out.push({ index: i, raw, kind: 'del', oldLine: oldNum, newLine: null })
      oldNum++
      continue
    }

    if (oldNum !== null && newNum !== null) {
      out.push({ index: i, raw, kind: 'context', oldLine: oldNum, newLine: newNum })
      oldNum++
      newNum++
      continue
    }

    if (raw.startsWith('+')) {
      out.push({ index: i, raw, kind: 'add', oldLine: null, newLine: null })
    } else if (raw.startsWith('-')) {
      out.push({ index: i, raw, kind: 'del', oldLine: null, newLine: null })
    } else {
      out.push({ index: i, raw, kind: 'meta', oldLine: null, newLine: null })
    }
  }

  return out
}
