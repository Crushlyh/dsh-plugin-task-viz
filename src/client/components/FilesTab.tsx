import { useEffect, useMemo, useRef, useState } from 'react'
import type { FileDiffEntry, SessionVizSnapshot } from '../../shared/types.js'
import { collectFileMatches, filterFiles, includesQuery } from '../search.js'
import { buttonStyle, theme } from '../theme.js'
import { HighlightText } from './HighlightText.js'

function PatchView({
  entry,
  searchQuery,
  lineBaseIndexMap,
  activeLineKey,
  activeGlobalIndex,
}: {
  entry: FileDiffEntry
  searchQuery: string
  lineBaseIndexMap: Map<string, number>
  activeLineKey: string | undefined
  activeGlobalIndex: number | undefined
}) {
  const lines = entry.patch.split('\n')
  return (
    <pre
      style={{
        margin: 0,
        padding: '8px 10px',
        overflowX: 'auto',
        fontFamily: theme.mono,
        fontSize: '11px',
        lineHeight: 1.45,
        backgroundColor: theme.bgBase,
        borderTop: `1px solid ${theme.border}`,
      }}
    >
      {lines.map((line, i) => {
        const lineKey = `${entry.path}:${i}`
        const lineBaseIdx = lineBaseIndexMap.get(lineKey)
        const isMatched = lineBaseIdx !== undefined
        const isActiveLine = lineKey === activeLineKey

        let color: string = theme.textPrimary
        let bg = 'transparent'
        if (line.startsWith('+') && !line.startsWith('+++')) {
          color = theme.success
          bg = 'rgba(62, 207, 142, 0.08)'
        } else if (line.startsWith('-') && !line.startsWith('---')) {
          color = theme.error
          bg = 'rgba(243, 108, 108, 0.08)'
        } else if (line.startsWith('@@')) {
          color = theme.accent
        }

        if (isActiveLine) {
          bg = 'rgba(245, 165, 36, 0.20)'
        } else if (isMatched) {
          bg = 'rgba(245, 165, 36, 0.09)'
        }

        return (
          <div
            key={i}
            style={{
              color,
              backgroundColor: bg,
              whiteSpace: 'pre',
              boxShadow: isActiveLine ? `inset 3px 0 0 ${theme.warning}` : undefined,
              paddingLeft: isActiveLine ? '4px' : undefined,
            }}
          >
            {isMatched ? (
              <HighlightText
                text={line}
                query={searchQuery}
                baseMatchIndex={lineBaseIdx}
                activeMatchIndex={activeGlobalIndex}
              />
            ) : (
              line
            )}
          </div>
        )
      })}
    </pre>
  )
}

export function FilesTab({
  snapshot,
  searchQuery = '',
  activeMatchIndex = 0,
  onModeChange,
  onRefresh,
}: {
  snapshot: SessionVizSnapshot
  searchQuery?: string
  activeMatchIndex?: number
  onModeChange: (mode: 'session' | 'workspace') => Promise<void>
  onRefresh: () => Promise<void>
}) {
  const [manualState, setManualState] = useState<{
    query: string
    map: Record<string, boolean>
  }>({ query: '', map: {} })
  const [busy, setBusy] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const { files, isGitRepo } = snapshot

  const expandedMap = useMemo(
    () => (manualState.query === searchQuery ? manualState.map : {}),
    [manualState, searchQuery],
  )

  const visibleEntries = useMemo(
    () => filterFiles(files.entries, searchQuery),
    [files.entries, searchQuery],
  )

  const matches = useMemo(
    () => collectFileMatches(files.entries, searchQuery),
    [files.entries, searchQuery],
  )

  const { lineBaseIndexMap, headerIndexMap, fileHitCounts } = useMemo(() => {
    const lineBase = new Map<string, number>()
    const headerIdx = new Map<string, number>()
    const counts = new Map<string, number>()

    for (const m of matches) {
      counts.set(m.entryPath, (counts.get(m.entryPath) ?? 0) + 1)
      if (m.lineIndex === null) {
        headerIdx.set(m.entryPath, m.globalIndex)
      } else if (m.occurrenceInLine === 0) {
        lineBase.set(`${m.entryPath}:${m.lineIndex}`, m.globalIndex)
      }
    }
    return { lineBaseIndexMap: lineBase, headerIndexMap: headerIdx, fileHitCounts: counts }
  }, [matches])

  const activeMatch =
    searchQuery && matches.length > 0
      ? matches[((activeMatchIndex % matches.length) + matches.length) % matches.length]
      : undefined

  const activeLineKey =
    activeMatch && activeMatch.lineIndex !== null
      ? `${activeMatch.entryPath}:${activeMatch.lineIndex}`
      : undefined

  // Auto-reopen the target file ONLY when the user searches or navigates to a different match,
  // never fighting manual collapse clicks.
  useEffect(() => {
    if (!searchQuery || !activeMatch) return
    const targetPath = activeMatch.entryPath
    setManualState((prev) => {
      const currentMap = prev.query === searchQuery ? prev.map : {}
      if (currentMap[targetPath] !== false) return prev
      return {
        query: searchQuery,
        map: { ...currentMap, [targetPath]: true },
      }
    })
  }, [searchQuery, activeMatch?.globalIndex, activeMatch?.entryPath])

  const isActiveFileOpen = activeMatch
    ? (expandedMap[activeMatch.entryPath] ?? true)
    : false

  // Scroll both vertically and horizontally directly to the active <mark> element.
  useEffect(() => {
    if (!searchQuery || !activeMatch || !isActiveFileOpen) return
    const idx = activeMatch.globalIndex
    const raf = requestAnimationFrame(() => {
      const target = containerRef.current?.querySelector<HTMLElement>(
        `[data-viz-match-idx="${idx}"]`,
      )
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
  }, [searchQuery, activeMatch?.globalIndex, isActiveFileOpen, visibleEntries.length])

  const toggleMode = async (mode: 'session' | 'workspace'): Promise<void> => {
    if (busy || files.mode === mode) return
    setBusy(true)
    try {
      await onModeChange(mode)
    } finally {
      setBusy(false)
    }
  }

  const handleRefresh = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await onRefresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div ref={containerRef} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <div style={{ display: 'inline-flex', gap: '4px' }}>
          <button
            type="button"
            disabled={busy}
            onClick={() => void toggleMode('session')}
            style={buttonStyle(files.mode === 'session')}
          >
            本会话改动 ({files.touchedPaths.length})
          </button>
          <button
            type="button"
            disabled={busy || !isGitRepo}
            title={isGitRepo ? '显示整个工作区未提交变更' : '非 Git 目录仅支持会话内写前快照 Diff'}
            onClick={() => void toggleMode('workspace')}
            style={buttonStyle(files.mode === 'workspace')}
          >
            全工作区
          </button>
        </div>
        <button type="button" disabled={busy} onClick={() => void handleRefresh()} style={buttonStyle(false)}>
          {busy ? '刷新中...' : '刷新'}
        </button>
      </div>

      {!isGitRepo && (
        <div style={{ fontSize: '11px', color: theme.textSecondary }}>
          当前工作区非 Git 仓库，已自动启用写入前快照 Diff。
        </div>
      )}

      {files.entries.length === 0 ? (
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
          暂无文件变更记录。
        </div>
      ) : visibleEntries.length === 0 ? (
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
          无匹配的文件变更
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {visibleEntries.map((entry) => {
            const patchHit = Boolean(searchQuery && includesQuery(entry.patch, searchQuery))
            const isOpen = expandedMap[entry.path] ?? (patchHit || visibleEntries.length <= 3)
            const headerMatchIdx = headerIndexMap.get(entry.path)
            const isHeaderActive =
              headerMatchIdx !== undefined && headerMatchIdx === activeMatch?.globalIndex
            const hits = fileHitCounts.get(entry.path) ?? 0

            return (
              <div
                key={entry.path}
                style={{
                  borderRadius: '8px',
                  overflow: 'hidden',
                  border: `1px solid ${activeMatch?.entryPath === entry.path ? theme.warning : theme.border}`,
                  backgroundColor: theme.bgLayer1,
                }}
              >
                <button
                  type="button"
                  onClick={() =>
                    setManualState({
                      query: searchQuery,
                      map: { ...expandedMap, [entry.path]: !isOpen },
                    })
                  }
                  style={{
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '8px',
                    padding: '8px 10px',
                    background: isHeaderActive ? 'rgba(245, 165, 36, 0.16)' : 'transparent',
                    border: 'none',
                    color: theme.textPrimary,
                    cursor: 'pointer',
                    textAlign: 'left',
                    fontSize: '12px',
                  }}
                >
                  <span style={{ fontFamily: theme.mono, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    <strong style={{ color: theme.accent, marginRight: '6px' }}>{entry.status}</strong>
                    <HighlightText
                      text={entry.path}
                      query={searchQuery}
                      baseMatchIndex={headerMatchIdx}
                      activeMatchIndex={activeMatch?.globalIndex}
                    />
                  </span>
                  <span style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: '11px', fontFamily: theme.mono }}>
                    {searchQuery && hits > 0 && (
                      <span style={{ color: theme.warning }}>{hits} 处</span>
                    )}
                    <span style={{ color: theme.success }}>+{entry.additions}</span>
                    <span style={{ color: theme.error }}>-{entry.deletions}</span>
                  </span>
                </button>
                {isOpen && (
                  <PatchView
                    entry={entry}
                    searchQuery={searchQuery}
                    lineBaseIndexMap={lineBaseIndexMap}
                    activeLineKey={activeLineKey}
                    activeGlobalIndex={activeMatch?.globalIndex}
                  />
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
