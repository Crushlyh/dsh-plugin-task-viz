import { useEffect, useMemo, useRef, useState } from 'react'
import type { SessionVizSnapshot } from '../../shared/types.js'
import { filterTerminals, matchTerminalLines } from '../search.js'
import { buttonStyle, theme } from '../theme.js'
import { HighlightText } from './HighlightText.js'

export function TerminalsTab({
  snapshot,
  searchQuery = '',
  activeMatchIndex = 0,
}: {
  snapshot: SessionVizSnapshot
  searchQuery?: string
  activeMatchIndex?: number
}) {
  const { terminals } = snapshot
  const visibleTerminals = useMemo(
    () => filterTerminals(terminals, searchQuery),
    [terminals, searchQuery],
  )
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!selectedId && visibleTerminals.length > 0) {
      setSelectedId(visibleTerminals[0]?.terminalId)
    }
  }, [visibleTerminals, selectedId])

  const active =
    visibleTerminals.find((t) => t.terminalId === selectedId) ?? visibleTerminals[0]

  const matchedLines = useMemo(
    () => (active ? matchTerminalLines(active, searchQuery) : []),
    [active, searchQuery],
  )

  const clampedIdx =
    searchQuery && matchedLines.length > 0
      ? ((activeMatchIndex % matchedLines.length) + matchedLines.length) % matchedLines.length
      : -1

  useEffect(() => {
    if (!searchQuery || clampedIdx < 0) return
    const raf = requestAnimationFrame(() => {
      const row = containerRef.current?.querySelector<HTMLElement>(
        `[data-term-match-idx="${clampedIdx}"]`,
      )
      const target = row?.querySelector<HTMLElement>('mark') ?? row
      if (!target) return
      target.scrollIntoView({ behavior: 'auto', block: 'center', inline: 'center' })
      const pre = target.closest('pre')
      if (pre && pre.scrollWidth > pre.clientWidth) {
        const preRect = pre.getBoundingClientRect()
        const markRect = target.getBoundingClientRect()
        const deltaX = markRect.left - preRect.left - pre.clientWidth / 2 + markRect.width / 2
        pre.scrollLeft = Math.max(0, pre.scrollLeft + deltaX)
      }
    })
    return () => cancelAnimationFrame(raf)
  }, [searchQuery, clampedIdx, active?.terminalId])

  if (terminals.length === 0) {
    return (
      <div
        style={{
          padding: '16px 12px',
          borderRadius: '8px',
          backgroundColor: theme.bgLayer1,
          border: `1px solid ${theme.border}`,
          fontSize: '12px',
          color: theme.textSecondary,
        }}
      >
        暂无终端命令执行记录。
      </div>
    )
  }

  if (visibleTerminals.length === 0 || !active) {
    return (
      <div
        style={{
          padding: '16px 12px',
          borderRadius: '8px',
          backgroundColor: theme.bgLayer1,
          border: `1px solid ${theme.border}`,
          fontSize: '12px',
          color: theme.textSecondary,
        }}
      >
        无匹配的终端记录
      </div>
    )
  }

  return (
    <div ref={containerRef} style={{ display: 'flex', flexDirection: 'column', gap: '8px', height: '100%' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
        {visibleTerminals.map((term) => (
          <button
            key={term.terminalId}
            type="button"
            onClick={() => setSelectedId(term.terminalId)}
            style={buttonStyle(active.terminalId === term.terminalId)}
          >
            {term.title}
            {term.exitCode !== undefined && (
              <span style={{ color: term.exitCode === 0 ? theme.success : theme.error }}>
                ({term.exitCode})
              </span>
            )}
          </button>
        ))}
      </div>

      {searchQuery ? (
        <div style={{ fontSize: '11px', color: theme.textSecondary }}>
          {matchedLines.length > 0
            ? `匹配 ${matchedLines.length} 行`
            : '该终端无匹配日志'}
        </div>
      ) : (
        active.truncatedLines > 0 && (
          <div style={{ fontSize: '11px', color: theme.textSecondary }}>
            已折叠早先 {active.truncatedLines} 行输出（环形缓冲上限 500 行 / 200 KB）
          </div>
        )
      )}

      <pre
        style={{
          margin: 0,
          padding: '10px',
          flex: 1,
          minHeight: '220px',
          overflow: 'auto',
          borderRadius: '8px',
          border: `1px solid ${theme.border}`,
          backgroundColor: theme.bgBase,
          fontFamily: theme.mono,
          fontSize: '11px',
          lineHeight: 1.45,
          color: theme.textPrimary,
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-all',
        }}
      >
        {matchedLines.map((item, i) => {
          const isActive = searchQuery !== '' && i === clampedIdx
          return (
            <div
              key={`${item.lineNumber}-${i}`}
              data-term-match-idx={searchQuery ? i : undefined}
              style={{
                backgroundColor: isActive ? 'rgba(245, 165, 36, 0.2)' : undefined,
                boxShadow: isActive ? `inset 3px 0 0 ${theme.warning}` : undefined,
                paddingLeft: isActive ? '4px' : undefined,
              }}
            >
              {searchQuery ? (
                <>
                  <span style={{ color: theme.textSecondary }}>{`L${item.lineNumber}: `}</span>
                  <HighlightText text={item.text} query={searchQuery} active={isActive} />
                </>
              ) : (
                item.text
              )}
            </div>
          )
        })}
      </pre>
    </div>
  )
}
