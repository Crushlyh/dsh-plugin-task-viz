import { Fragment, type ReactNode } from 'react'
import { theme } from '../theme.js'

export function HighlightText({
  text,
  query,
  active = false,
  baseMatchIndex,
  activeMatchIndex,
  matchAttr = 'data-viz-match-idx',
}: {
  text: string
  query: string
  active?: boolean
  baseMatchIndex?: number
  activeMatchIndex?: number
  matchAttr?: string
}) {
  if (!query) return <>{text}</>

  const hay = text.toLowerCase()
  const needle = query.toLowerCase()
  if (!needle) return <>{text}</>

  const nodes: ReactNode[] = []
  let pos = 0
  let occ = 0
  // Keep long repetitive lines intact while limiting the number of React nodes.
  const selected = activeMatchIndex !== undefined && baseMatchIndex !== undefined
    ? activeMatchIndex - baseMatchIndex : 0
  const skip = Math.max(0, selected - 24)
  while (occ < skip) {
    const idx = hay.indexOf(needle, pos)
    if (idx < 0) { pos = occ = 0; break }
    pos = idx + needle.length
    occ++
  }
  if (pos > 0) nodes.push(<Fragment key="prefix">{text.slice(0, pos)}</Fragment>)
  const stop = occ + 48

  while (pos < text.length) {
    if (occ >= stop) {
      nodes.push(<Fragment key="suffix">{text.slice(pos)}</Fragment>)
      break
    }
    const idx = hay.indexOf(needle, pos)
    if (idx < 0) {
      nodes.push(<Fragment key={`t-${pos}`}>{text.slice(pos)}</Fragment>)
      break
    }
    if (idx > pos) {
      nodes.push(<Fragment key={`t-${pos}`}>{text.slice(pos, idx)}</Fragment>)
    }
    const matchedText = text.slice(idx, idx + needle.length)
    const currentGlobal = baseMatchIndex !== undefined ? baseMatchIndex + occ : undefined
    const isCurrentActive =
      currentGlobal !== undefined && activeMatchIndex !== undefined
        ? currentGlobal === activeMatchIndex
        : active

    const extraAttr =
      currentGlobal !== undefined ? { [matchAttr]: currentGlobal } : {}

    nodes.push(
      <mark
        key={`m-${idx}`}
        {...extraAttr}
        style={{
          backgroundColor: isCurrentActive ? theme.warning : 'rgba(245, 165, 36, 0.34)',
          color: isCurrentActive ? '#111111' : 'inherit',
          fontWeight: isCurrentActive ? 700 : 600,
          borderRadius: '2px',
          padding: isCurrentActive ? '0 2px' : '0 1px',
          outline: isCurrentActive ? '1px solid rgba(255, 255, 255, 0.55)' : undefined,
        }}
      >
        {matchedText}
      </mark>,
    )
    occ++
    pos = idx + needle.length
  }

  return <>{nodes}</>
}
