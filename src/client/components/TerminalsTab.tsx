import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  TerminalCommandEntry,
  TerminalCommandStatus,
  TerminalSnapshot,
} from '../../shared/types.js'
import {
  type TerminalMatchItem,
  entryMatchesQuery,
  filterTerminals,
  getTerminalEntries,
  stripAnsi,
} from '../search.js'
import { badgeStyle, buttonStyle, theme } from '../theme.js'
import { HighlightText } from './HighlightText.js'

type StatusFilter = 'all' | 'running' | 'failed'

const DEFAULT_VISIBLE_CARDS = 25
const VISIBLE_CARDS_STEP = 25

function isFailureStatus(status: TerminalCommandStatus): boolean {
  return status === 'failed' || status === 'timed_out' || status === 'aborted'
}

function formatDuration(ms: number): string {
  const safe = Math.max(0, Math.round(ms))
  if (safe < 1000) return `${safe}ms`
  const sec = Math.floor(safe / 1000)
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  return `${min}m ${rem}s`
}

function LiveDuration({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [startedAt])
  return <span>{formatDuration(now - startedAt)}</span>
}

function settledDurationText(entry: TerminalCommandEntry): string {
  if (typeof entry.durationMs === 'number') {
    return formatDuration(entry.durationMs)
  }
  if (typeof entry.endedAt === 'number') {
    return formatDuration(entry.endedAt - entry.startedAt)
  }
  return ''
}

function deriveCardTitle(entry: TerminalCommandEntry): string {
  if (entry.description && entry.description.trim()) {
    return entry.description.trim()
  }
  const lines = entry.command
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const meaningful =
    lines.find((l) => !/^set\s+-[a-z]+$/i.test(l) && !l.startsWith('#')) ?? lines[0]
  return meaningful || entry.toolName
}

function compactCwd(raw?: string): string | undefined {
  if (!raw) return undefined
  const norm = raw.replaceAll('\\', '/').replace(/\/+$/, '')
  const parts = norm.split('/').filter(Boolean)
  if (parts.length <= 2) return raw
  return `…/${parts.slice(-2).join('/')}`
}

function statusMeta(entry: TerminalCommandEntry): {
  label: string
  color: string
  icon: string
} {
  switch (entry.status) {
    case 'running':
      return { label: '运行中', color: theme.accent, icon: '●' }
    case 'timed_out':
      return { label: '超时', color: theme.warning, icon: '⏱' }
    case 'aborted':
      return { label: '已中止', color: theme.textSecondary, icon: '■' }
    case 'failed':
      return {
        label:
          typeof entry.exitCode === 'number'
            ? `退出码 ${entry.exitCode}`
            : '失败',
        color: theme.error,
        icon: '✕',
      }
    case 'completed':
      return {
        label: typeof entry.exitCode === 'number' ? String(entry.exitCode) : '完成',
        color: theme.success,
        icon: '✓',
      }
  }
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Ignore clipboard restrictions in sandboxed/headless environments
  }
  return false
}

function CopyButton({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  const onClick = (e: React.MouseEvent): void => {
    e.stopPropagation()
    void copyText(text).then((ok) => {
      if (!ok) return
      setCopied(true)
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => setCopied(false), 1500)
    })
  }

  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        border: `1px solid ${copied ? theme.success : theme.borderSubtle}`,
        background: 'transparent',
        color: copied ? theme.success : theme.textSecondary,
        borderRadius: '4px',
        padding: '2px 6px',
        fontSize: '10px',
        cursor: 'pointer',
        lineHeight: 1.3,
        flexShrink: 0,
      }}
    >
      {copied ? '已复制' : label}
    </button>
  )
}

const StreamBlock = memo(function StreamBlock({
  lines,
  stream,
  entryId,
  terminalId,
  truncatedLines,
  wrap,
  searchQuery,
  lineGlobalIndexMap,
  activeGlobalIndex,
}: {
  lines: string[]
  stream: 'stdout' | 'stderr'
  entryId: string
  terminalId: string
  truncatedLines: number
  wrap: boolean
  searchQuery: string
  lineGlobalIndexMap: Map<string, number> | null
  activeGlobalIndex: number | undefined
}) {
  const isStderr = stream === 'stderr'
  const plainText = useMemo(
    () => (searchQuery ? '' : lines.map(stripAnsi).join('\n')),
    [lines, searchQuery],
  )

  return (
    <div
      style={{
        borderRadius: '6px',
        border: `1px solid ${isStderr ? 'rgba(243, 108, 108, 0.35)' : theme.borderSubtle}`,
        backgroundColor: isStderr ? 'rgba(243, 108, 108, 0.08)' : theme.bgBase,
        boxShadow: isStderr ? `inset 3px 0 0 ${theme.error}` : undefined,
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '3px 8px',
          fontSize: '10px',
          color: isStderr ? theme.error : theme.textSecondary,
          borderBottom: `1px solid ${isStderr ? 'rgba(243, 108, 108, 0.2)' : theme.borderSubtle}`,
          fontFamily: theme.mono,
        }}
      >
        <span>{isStderr ? 'stderr' : 'stdout'}</span>
        <span>
          {truncatedLines > 0
            ? `已截断前 ${truncatedLines} 行 · 显示 ${lines.length} 行`
            : `${lines.length} 行`}
        </span>
      </div>
      <pre
        style={{
          margin: 0,
          padding: '6px 8px',
          maxHeight: '280px',
          overflowY: 'auto',
          overflowX: wrap ? 'hidden' : 'auto',
          fontFamily: theme.mono,
          fontSize: '11px',
          lineHeight: 1.48,
          color: isStderr ? '#ffd6d6' : theme.textPrimary,
          whiteSpace: wrap ? 'pre-wrap' : 'pre',
          overflowWrap: wrap ? 'anywhere' : 'normal',
        }}
      >
        {!searchQuery ? (
          plainText
        ) : (
          lines.map((rawLine, i) => {
            const clean = stripAnsi(rawLine)
            const lineGlobalIdx = lineGlobalIndexMap?.get(
              `${terminalId}:${entryId}:${stream}:${i}`,
            )
            const isActive = lineGlobalIdx !== undefined && lineGlobalIdx === activeGlobalIndex
            const hasMatch = lineGlobalIdx !== undefined
            return (
              <div
                key={i}
                data-term-match-idx={lineGlobalIdx}
                style={{
                  minHeight: '1.48em',
                  backgroundColor: isActive
                    ? 'rgba(245, 165, 36, 0.22)'
                    : hasMatch
                      ? 'rgba(245, 165, 36, 0.08)'
                      : undefined,
                  boxShadow: isActive ? `inset 3px 0 0 ${theme.warning}` : undefined,
                  paddingLeft: isActive ? '4px' : undefined,
                }}
              >
                {hasMatch ? (
                  <HighlightText text={clean} query={searchQuery} active={isActive} />
                ) : (
                  clean
                )}
              </div>
            )
          })
        )}
      </pre>
    </div>
  )
})

const CommandCard = memo(function CommandCard({
  entry,
  terminalId,
  expanded,
  onToggle,
  wrap,
  searchQuery,
  headerGlobalIdx,
  activeGlobalIndex,
  lineGlobalIndexMap,
  hasActiveMatchInside,
}: {
  entry: TerminalCommandEntry
  terminalId: string
  expanded: boolean
  onToggle: (entryId: string, currentlyExpanded: boolean) => void
  wrap: boolean
  searchQuery: string
  headerGlobalIdx: number | undefined
  activeGlobalIndex: number | undefined
  lineGlobalIndexMap: Map<string, number> | null
  hasActiveMatchInside: boolean
}) {
  const [cmdExpanded, setCmdExpanded] = useState(false)
  const meta = statusMeta(entry)
  const title = deriveCardTitle(entry)
  const cmdLines = entry.command.split(/\r?\n/)
  const isLongCmd = cmdLines.length > 2
  const displayedCmd =
    isLongCmd && !cmdExpanded ? cmdLines.slice(0, 2).join('\n') : entry.command
  const hasStdout = entry.stdout.length > 0
  const hasStderr = entry.stderr.length > 0
  const combinedOutput = useMemo(() => {
    if (!expanded) return ''
    const parts: string[] = []
    if (hasStdout) parts.push(entry.stdout.map(stripAnsi).join('\n'))
    if (hasStderr) {
      parts.push(
        hasStdout
          ? `--- stderr ---\n${entry.stderr.map(stripAnsi).join('\n')}`
          : entry.stderr.map(stripAnsi).join('\n'),
      )
    }
    return parts.join('\n')
  }, [expanded, entry.stdout, entry.stderr, hasStdout, hasStderr])
  const totalLines = entry.stdout.length + entry.stderr.length
  const expired = !totalLines && (entry.truncatedStdoutLines > 0 || entry.truncatedStderrLines > 0)
  const showErrorBanner =
    Boolean(entry.error) && !entry.stderr.some((l) => l.includes(entry.error!))

  const isHeaderActive =
    headerGlobalIdx !== undefined && headerGlobalIdx === activeGlobalIndex

  const durationLabel = entry.status !== 'running' ? settledDurationText(entry) : ''

  return (
    <div
      data-term-card-id={entry.id}
      style={{
        borderRadius: '12px',
        contentVisibility: expanded || hasActiveMatchInside ? 'visible' : 'auto',
        containIntrinsicSize: 'auto 38px',
        border: `1px solid ${
          hasActiveMatchInside
            ? theme.warning
            : isFailureStatus(entry.status)
              ? 'rgba(243, 108, 108, 0.4)'
              : entry.status === 'running'
                ? theme.accentBorder
                : theme.border
        }`,
        backgroundColor: theme.bgLayer1,
        overflow: 'hidden',
      }}
    >
      {/* Card Header */}
      <button
        type="button"
        data-term-match-idx={headerGlobalIdx}
        aria-expanded={expanded}
        onClick={() => onToggle(entry.id, expanded)}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px',
          padding: '8px 10px',
          border: 'none',
          backgroundColor: isHeaderActive ? 'rgba(245, 165, 36, 0.16)' : 'transparent',
          color: theme.textPrimary,
          cursor: 'pointer',
          textAlign: 'left',
          fontSize: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '7px', minWidth: 0, flex: 1 }}>
          <span
            style={{
              ...badgeStyle(meta.color),
              padding: '1px 6px',
              fontSize: '10px',
              gap: '3px',
              flexShrink: 0,
              fontFamily: theme.mono,
            }}
          >
            <span>{meta.icon}</span>
            <span>{meta.label}</span>
          </span>
          <span
            title={title}
            style={{
              fontWeight: 500,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              minWidth: 0,
              flex: 1,
            }}
          >
            {searchQuery ? (
              <HighlightText text={title} query={searchQuery} active={isHeaderActive} />
            ) : (
              title
            )}
          </span>
        </div>

        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            flexShrink: 0,
            fontSize: '11px',
            fontFamily: theme.mono,
            color: theme.textSecondary,
          }}
        >
          {entry.status === 'running' ? (
            <LiveDuration startedAt={entry.startedAt} />
          ) : (
            durationLabel && <span>{durationLabel}</span>
          )}
          <span style={{ fontSize: '10px' }}>{expanded ? '▾' : '▸'}</span>
        </div>
      </button>

      {/* Card Body */}
      {expanded && (
        <div
          style={{
            borderTop: `1px solid ${theme.borderSubtle}`,
            padding: '8px 10px',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
          }}
        >
          {/* Meta & Quick Actions */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              flexWrap: 'wrap',
            }}
          >
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                fontSize: '10px',
                color: theme.textSecondary,
                minWidth: 0,
                flexWrap: 'wrap',
              }}
            >
              <span
                style={{
                  fontFamily: theme.mono,
                  padding: '1px 5px',
                  borderRadius: '4px',
                  backgroundColor: theme.bgLayer2,
                  border: `1px solid ${theme.borderSubtle}`,
                }}
              >
                {entry.toolName}
              </span>
              {entry.cwd && (
                <span
                  title={entry.cwd}
                  style={{
                    fontFamily: theme.mono,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    maxWidth: '180px',
                  }}
                >
                  {compactCwd(entry.cwd)}
                </span>
              )}
              <span>
                {totalLines > 0
                  ? `${totalLines} 行输出`
                  : entry.status === 'running'
                    ? '等待输出…'
                    : expired ? '输出已清理' : '无输出'}
              </span>
            </div>

            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
              {entry.commandTruncated
                ? <span>命令过长，已截断</span>
                : <CopyButton label="复制命令" text={entry.command} />}
              {combinedOutput && <CopyButton label="复制输出" text={combinedOutput} />}
            </div>
          </div>

          {/* Command Box */}
          <div
            style={{
              borderRadius: '6px',
              backgroundColor: theme.bgBase,
              border: `1px solid ${theme.borderSubtle}`,
              boxShadow: `inset 3px 0 0 ${theme.accentBorder}`,
              overflow: 'hidden',
            }}
          >
            <pre
              style={{
                margin: 0,
                padding: '6px 8px',
                overflowX: wrap ? 'hidden' : 'auto',
                fontFamily: theme.mono,
                fontSize: '11px',
                lineHeight: 1.45,
                color: theme.textPrimary,
                whiteSpace: wrap ? 'pre-wrap' : 'pre',
                overflowWrap: wrap ? 'anywhere' : 'normal',
              }}
            >
              <span style={{ color: theme.accent, userSelect: 'none' }}>$ </span>
              {searchQuery ? (
                <HighlightText text={displayedCmd} query={searchQuery} active={isHeaderActive} />
              ) : (
                displayedCmd
              )}
            </pre>
            {isLongCmd && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  setCmdExpanded((v) => !v)
                }}
                style={{
                  width: '100%',
                  border: 'none',
                  borderTop: `1px solid ${theme.borderSubtle}`,
                  backgroundColor: 'transparent',
                  color: theme.textSecondary,
                  fontSize: '10px',
                  padding: '3px 8px',
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                {cmdExpanded ? '收起命令 ▲' : `展开完整命令（共 ${cmdLines.length} 行）▼`}
              </button>
            )}
          </div>

          {/* Error Banner */}
          {showErrorBanner && (
            <div
              style={{
                padding: '6px 8px',
                borderRadius: '6px',
                backgroundColor: 'rgba(243, 108, 108, 0.12)',
                border: '1px solid rgba(243, 108, 108, 0.4)',
                color: theme.error,
                fontSize: '11px',
                fontFamily: theme.mono,
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
              }}
            >
              {searchQuery ? (
                <HighlightText text={entry.error!} query={searchQuery} active={hasActiveMatchInside} />
              ) : (
                entry.error
              )}
            </div>
          )}

          {/* Output Streams */}
          {hasStdout && (
            <StreamBlock
              lines={entry.stdout}
              stream="stdout"
              entryId={entry.id}
              terminalId={terminalId}
              truncatedLines={entry.truncatedStdoutLines}
              wrap={wrap}
              searchQuery={searchQuery}
              lineGlobalIndexMap={lineGlobalIndexMap}
              activeGlobalIndex={activeGlobalIndex}
            />
          )}

          {hasStderr && (
            <StreamBlock
              lines={entry.stderr}
              stream="stderr"
              entryId={entry.id}
              terminalId={terminalId}
              truncatedLines={entry.truncatedStderrLines}
              wrap={wrap}
              searchQuery={searchQuery}
              lineGlobalIndexMap={lineGlobalIndexMap}
              activeGlobalIndex={activeGlobalIndex}
            />
          )}

          {!hasStdout && !hasStderr && !showErrorBanner && (
            <div style={{ fontSize: '11px', color: theme.textSecondary, fontStyle: 'italic' }}>
              {entry.status === 'running' ? '命令执行中，结束后将显示输出…' : expired ? '已达到终端输出容量上限，历史输出已清理。' : '该命令无标准输出。'}
            </div>
          )}
        </div>
      )}
    </div>
  )
})

export const TerminalsTab = memo(function TerminalsTab({
  terminals,
  matches,
  searchQuery = '',
  activeMatchIndex = 0,
}: {
  terminals: TerminalSnapshot[]
  matches: TerminalMatchItem[]
  searchQuery?: string
  activeMatchIndex?: number
}) {
  const visibleTerminals = useMemo(
    () => filterTerminals(terminals, searchQuery),
    [terminals, searchQuery],
  )

  const { lineGlobalIndexMap, entryHeaderIndexMap, termHeaderIndexMap } = useMemo(() => {
    if (!searchQuery || matches.length === 0) {
      return {
        lineGlobalIndexMap: null as Map<string, number> | null,
        entryHeaderIndexMap: null as Map<string, number> | null,
        termHeaderIndexMap: null as Map<string, number> | null,
      }
    }
    const lineMap = new Map<string, number>()
    const entryMap = new Map<string, number>()
    const termMap = new Map<string, number>()
    for (const m of matches) {
      if (m.entryId && m.stream && m.stream !== 'header' && m.lineIndex !== null) {
        lineMap.set(`${m.terminalId}:${m.entryId}:${m.stream}:${m.lineIndex}`, m.globalIndex)
      } else if (m.entryId && m.stream === 'header') {
        entryMap.set(`${m.terminalId}:${m.entryId}`, m.globalIndex)
      } else if (!m.entryId) {
        termMap.set(m.terminalId, m.globalIndex)
      }
    }
    return {
      lineGlobalIndexMap: lineMap,
      entryHeaderIndexMap: entryMap,
      termHeaderIndexMap: termMap,
    }
  }, [searchQuery, matches])

  const activeMatch =
    searchQuery && matches.length > 0
      ? matches[((activeMatchIndex % matches.length) + matches.length) % matches.length]
      : undefined

  const [selectedId, setSelectedId] = useState<string | undefined>(undefined)
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [wrapLines, setWrapLines] = useState(false)
  const [bulkExpand, setBulkExpand] = useState<'auto' | 'all' | 'none'>('auto')
  const [manualOverrides, setManualOverrides] = useState<Record<string, boolean>>({})
  const [visibleLimit, setVisibleLimit] = useState(DEFAULT_VISIBLE_CARDS)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!selectedId && visibleTerminals.length > 0) {
      setSelectedId(visibleTerminals[0]?.terminalId)
    }
  }, [visibleTerminals, selectedId])

  useEffect(() => {
    if (searchQuery && activeMatch && activeMatch.terminalId !== selectedId) {
      setSelectedId(activeMatch.terminalId)
    }
  }, [searchQuery, activeMatch?.globalIndex, activeMatch?.terminalId, selectedId])

  const active =
    visibleTerminals.find((t) => t.terminalId === selectedId) ?? visibleTerminals[0]

  const isLegacy = Boolean(
    active && (!active.entries || active.entries.length === 0) && active.lines.length > 0,
  )

  const orderedEntries = useMemo(() => {
    if (!active) return []
    return [...getTerminalEntries(active)].reverse()
  }, [active])

  const counts = useMemo(() => {
    let running = 0
    let failed = 0
    for (const e of orderedEntries) {
      if (e.status === 'running') running++
      else if (isFailureStatus(e.status)) failed++
    }
    return { all: orderedEntries.length, running, failed }
  }, [orderedEntries])

  const filteredEntries = useMemo(() => {
    return orderedEntries.filter((entry) => {
      if (statusFilter === 'running' && entry.status !== 'running') return false
      if (statusFilter === 'failed' && !isFailureStatus(entry.status)) return false
      if (searchQuery && !entryMatchesQuery(entry, searchQuery)) return false
      return true
    })
  }, [orderedEntries, statusFilter, searchQuery])

  // Auto-expand card and grow visible window when active search match falls beyond current limit
  useEffect(() => {
    if (!searchQuery || !activeMatch?.entryId) return
    const targetId = activeMatch.entryId
    setManualOverrides((prev) => {
      if (prev[targetId] === true) return prev
      return { ...prev, [targetId]: true }
    })
    const idx = filteredEntries.findIndex((e) => e.id === targetId)
    if (idx >= 0 && idx >= visibleLimit) {
      setVisibleLimit(idx + VISIBLE_CARDS_STEP)
    }
  }, [searchQuery, activeMatch?.globalIndex, activeMatch?.entryId, filteredEntries, visibleLimit])

  useEffect(() => {
    if (!searchQuery || !activeMatch || active?.terminalId !== activeMatch.terminalId) return
    const idx = activeMatch.globalIndex
    const raf = requestAnimationFrame(() => {
      const el = containerRef.current?.querySelector<HTMLElement>(
        `[data-term-match-idx="${idx}"]`,
      )
      const target = el?.querySelector<HTMLElement>('mark') ?? el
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
  }, [
    searchQuery,
    activeMatch?.globalIndex,
    activeMatch?.terminalId,
    active?.terminalId,
    filteredEntries.length,
    visibleLimit,
  ])

  const resolveExpanded = (entry: TerminalCommandEntry, idx: number): boolean => {
    if (manualOverrides[entry.id] !== undefined) {
      return manualOverrides[entry.id]!
    }
    if (bulkExpand === 'all') return true
    if (bulkExpand === 'none') return false
    if (searchQuery) return activeMatch?.entryId === entry.id
    return (
      idx === 0 ||
      entry.status === 'running' ||
      entry.status === 'failed' ||
      entry.status === 'timed_out'
    )
  }

  const toggleCard = useCallback((entryId: string, currentlyExpanded: boolean): void => {
    setManualOverrides((prev) => ({ ...prev, [entryId]: !currentlyExpanded }))
  }, [])

  const displayedEntries = useMemo(
    () => filteredEntries.slice(0, visibleLimit),
    [filteredEntries, visibleLimit],
  )
  const hiddenCount = Math.max(0, filteredEntries.length - displayedEntries.length)

  const toggleBulkExpand = (): void => {
    const anyCollapsed = displayedEntries.some((e, i) => !resolveExpanded(e, i))
    setManualOverrides({})
    setBulkExpand(anyCollapsed ? 'all' : 'none')
  }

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

  const allExpanded =
    displayedEntries.length > 0 && displayedEntries.every((e, i) => resolveExpanded(e, i))

  return (
    <div ref={containerRef} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      {/* Multi-terminal switcher (only when > 1 terminal) */}
      {visibleTerminals.length > 1 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
          {visibleTerminals.map((term) => {
            const termHeaderIdx = termHeaderIndexMap?.get(term.terminalId)
            const isHeaderActive =
              termHeaderIdx !== undefined && termHeaderIdx === activeMatch?.globalIndex
            const count = term.entries?.length ?? 0
            return (
              <button
                key={term.terminalId}
                type="button"
                data-term-match-idx={termHeaderIdx}
                onClick={() => {
                  setSelectedId(term.terminalId)
                  setVisibleLimit(DEFAULT_VISIBLE_CARDS)
                }}
                style={{
                  ...buttonStyle(active.terminalId === term.terminalId),
                  padding: '4px 9px',
                  fontSize: '11px',
                  ...(isHeaderActive
                    ? { borderColor: theme.warning, boxShadow: `0 0 0 1px ${theme.warning}` }
                    : {}),
                }}
              >
                {term.status === 'running' && (
                  <span style={{ color: theme.accent }}>●</span>
                )}
                {searchQuery ? (
                  <HighlightText text={term.title} query={searchQuery} active={isHeaderActive} />
                ) : (
                  term.title
                )}
                {count > 0 && <span style={{ opacity: 0.75 }}>({count})</span>}
              </button>
            )
          })}
        </div>
      )}

      {/* Filter & View Toolbar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '6px',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => setStatusFilter('all')}
            style={{ ...buttonStyle(statusFilter === 'all'), padding: '3px 8px', fontSize: '11px' }}
          >
            全部 ({counts.all})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('running')}
            style={{
              ...buttonStyle(statusFilter === 'running'),
              padding: '3px 8px',
              fontSize: '11px',
            }}
          >
            运行中 ({counts.running})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('failed')}
            style={{
              ...buttonStyle(statusFilter === 'failed'),
              padding: '3px 8px',
              fontSize: '11px',
            }}
          >
            失败 ({counts.failed})
          </button>
        </div>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
          <button
            type="button"
            title={wrapLines ? '切换为横向滚动' : '切换为自动换行'}
            onClick={() => setWrapLines((v) => !v)}
            style={{ ...buttonStyle(wrapLines), padding: '3px 8px', fontSize: '11px' }}
          >
            自动换行
          </button>
          {displayedEntries.length > 0 && (
            <button
              type="button"
              onClick={toggleBulkExpand}
              style={{ ...buttonStyle(false), padding: '3px 8px', fontSize: '11px' }}
            >
              {allExpanded ? '全部折叠' : '全部展开'}
            </button>
          )}
        </div>
      </div>

      {isLegacy && (
        <div
          style={{
            fontSize: '11px',
            color: theme.textSecondary,
            padding: '5px 8px',
            borderRadius: '6px',
            backgroundColor: theme.bgLayer1,
            border: `1px dashed ${theme.border}`,
          }}
        >
          当前为旧版扁平日志快照，已自动拆分为只读命令卡片；新执行的命令将完整展示退出码、耗时与 stdout/stderr 输出。
        </div>
      )}

      {/* Command Cards Stream */}
      {displayedEntries.length === 0 ? (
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
          {searchQuery
            ? '当前筛选条件下无匹配命令'
            : statusFilter === 'running'
              ? '当前无运行中命令'
              : statusFilter === 'failed'
                ? '当前无失败命令'
                : '暂无命令记录'}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {displayedEntries.map((entry, idx) => {
            const expanded = resolveExpanded(entry, idx)
            const hasActiveMatchInside = Boolean(
              activeMatch &&
                activeMatch.terminalId === active.terminalId &&
                activeMatch.entryId === entry.id,
            )
            return (
              <CommandCard
                key={entry.id}
                entry={entry}
                terminalId={active.terminalId}
                expanded={expanded}
                onToggle={toggleCard}
                wrap={wrapLines}
                searchQuery={searchQuery}
                headerGlobalIdx={entryHeaderIndexMap?.get(`${active.terminalId}:${entry.id}`)}
                activeGlobalIndex={activeMatch?.globalIndex}
                lineGlobalIndexMap={lineGlobalIndexMap}
                hasActiveMatchInside={hasActiveMatchInside}
              />
            )
          })}
        </div>
      )}

      {hiddenCount > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', padding: '4px 0' }}>
          <button
            type="button"
            onClick={() => setVisibleLimit((n) => n + VISIBLE_CARDS_STEP)}
            style={{ ...buttonStyle(false), padding: '4px 10px', fontSize: '11px' }}
          >
            显示更早的命令（还有 {hiddenCount} 条）
          </button>
          <button
            type="button"
            onClick={() => setVisibleLimit(filteredEntries.length)}
            style={{ ...buttonStyle(false), padding: '4px 10px', fontSize: '11px' }}
          >
            显示全部
          </button>
        </div>
      )}

      {(active.truncatedEntries ?? 0) > 0 && (
        <div style={{ fontSize: '11px', color: theme.textSecondary, textAlign: 'center', padding: '4px 0' }}>
          已清理 {active.truncatedEntries} 条历史命令（达到条数或输出容量上限）
        </div>
      )}
    </div>
  )
})
