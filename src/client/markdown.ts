export function isSafeMarkdownUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  return /^(https?:\/\/|mailto:)/i.test(trimmed)
}

export type MarkdownInlineToken =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'bold'; text: string }
  | { type: 'italic'; text: string }
  | { type: 'link'; label: string; href: string }

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | { type: 'code'; lang: string; code: string }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'hr' }
  | { type: 'list'; ordered: boolean; items: Array<{ text: string; checked?: boolean }> }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'paragraph'; text: string }

const INLINE_RE = /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|\[[^\]]+\]\([^)]+\)|(?<!\*)\*[^*\n]+\*(?!\*))/g

export function parseInlineMarkdown(line: string): MarkdownInlineToken[] {
  if (!line) return []
  const tokens: MarkdownInlineToken[] = []
  let lastIndex = 0
  INLINE_RE.lastIndex = 0

  let match: RegExpExecArray | null
  while ((match = INLINE_RE.exec(line)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'text', text: line.slice(lastIndex, match.index) })
    }
    const raw = match[0]
    if (raw.startsWith('`') && raw.endsWith('`') && raw.length >= 2) {
      tokens.push({ type: 'code', text: raw.slice(1, -1) })
    } else if (
      ((raw.startsWith('**') && raw.endsWith('**')) ||
        (raw.startsWith('__') && raw.endsWith('__'))) &&
      raw.length >= 4
    ) {
      tokens.push({ type: 'bold', text: raw.slice(2, -2) })
    } else if (raw.startsWith('*') && raw.endsWith('*') && raw.length >= 2) {
      tokens.push({ type: 'italic', text: raw.slice(1, -1) })
    } else if (raw.startsWith('[')) {
      const linkMatch = raw.match(/^\[([^\]]+)\]\(([^)]+)\)$/)
      const label = linkMatch?.[1] ?? ''
      const href = (linkMatch?.[2] ?? '').trim()
      if (label && isSafeMarkdownUrl(href)) {
        tokens.push({ type: 'link', label, href })
      } else {
        tokens.push({ type: 'text', text: label || raw })
      }
    } else {
      tokens.push({ type: 'text', text: raw })
    }
    lastIndex = match.index + raw.length
  }

  if (lastIndex < line.length) {
    tokens.push({ type: 'text', text: line.slice(lastIndex) })
  }
  return tokens
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split('|').map((cell) => cell.trim())
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false
  return /^\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(trimmed)
}

export function parseMarkdownBlocks(content: string): MarkdownBlock[] {
  if (!content) return []
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const blocks: MarkdownBlock[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i] ?? ''
    const trimmed = line.trim()

    if (!trimmed) {
      i++
      continue
    }

    // Fenced code block
    const fenceMatch = trimmed.match(/^```([\w.+-]*)/)
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? ''
      const codeLines: string[] = []
      i++
      while (i < lines.length) {
        const cur = lines[i] ?? ''
        if (cur.trim().startsWith('```')) {
          i++
          break
        }
        codeLines.push(cur)
        i++
      }
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') })
      continue
    }

    // Heading
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.*)$/)
    if (headingMatch) {
      const rawLevel = (headingMatch[1] ?? '#').length
      const level = Math.min(4, Math.max(1, rawLevel)) as 1 | 2 | 3 | 4
      blocks.push({ type: 'heading', level, text: (headingMatch[2] ?? '').trim() })
      i++
      continue
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' })
      i++
      continue
    }

    // Table
    const nextLine = lines[i + 1]
    if (trimmed.includes('|') && nextLine !== undefined && isTableSeparator(nextLine)) {
      const headers = splitTableRow(trimmed)
      const rows: string[][] = []
      i += 2
      while (i < lines.length) {
        const rowLine = (lines[i] ?? '').trim()
        if (!rowLine || !rowLine.includes('|')) break
        rows.push(splitTableRow(rowLine))
        i++
      }
      blocks.push({ type: 'table', headers, rows })
      continue
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = []
      while (i < lines.length) {
        const ql = (lines[i] ?? '').trim()
        if (!ql.startsWith('>')) break
        quoteLines.push(ql.replace(/^>\s?/, ''))
        i++
      }
      blocks.push({ type: 'blockquote', lines: quoteLines })
      continue
    }

    // Unordered / Task list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: Array<{ text: string; checked?: boolean }> = []
      while (i < lines.length) {
        const li = (lines[i] ?? '').trim()
        const m = li.match(/^[-*+]\s+(.*)$/)
        if (!m) break
        const body = m[1] ?? ''
        const taskMatch = body.match(/^\[([ xX])\]\s+(.*)$/)
        if (taskMatch) {
          items.push({
            checked: (taskMatch[1] ?? '').toLowerCase() === 'x',
            text: taskMatch[2] ?? '',
          })
        } else {
          items.push({ text: body })
        }
        i++
      }
      blocks.push({ type: 'list', ordered: false, items })
      continue
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: Array<{ text: string }> = []
      while (i < lines.length) {
        const li = (lines[i] ?? '').trim()
        const m = li.match(/^\d+\.\s+(.*)$/)
        if (!m) break
        items.push({ text: m[1] ?? '' })
        i++
      }
      blocks.push({ type: 'list', ordered: true, items })
      continue
    }

    // Paragraph
    const paraLines: string[] = [trimmed]
    i++
    while (i < lines.length) {
      const pl = (lines[i] ?? '').trim()
      if (
        !pl ||
        pl.startsWith('```') ||
        /^#{1,6}\s+/.test(pl) ||
        pl.startsWith('>') ||
        /^[-*+]\s+/.test(pl) ||
        /^\d+\.\s+/.test(pl) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(pl)
      ) {
        break
      }
      paraLines.push(pl)
      i++
    }
    blocks.push({ type: 'paragraph', text: paraLines.join(' ') })
  }

  return blocks
}
