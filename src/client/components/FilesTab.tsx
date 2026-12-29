import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FileDiffEntry, FileDiffStatus, FilesSnapshot } from '../../shared/types.js'
import { parseDiffLines } from '../diff-lines.js'
import { collectFileMatches, filterFiles, includesQuery } from '../search.js'
import { buttonStyle, theme } from '../theme.js'
import { FileReview } from './FileReview.js'
import { HighlightText } from './HighlightText.js'

type FileStatusFilter = 'all' | 'added' | 'modified' | 'deleted'

const DEFAULT_PATCH_LINES = 250
const DEFAULT_VISIBLE_FILES = 25
const VISIBLE_FILES_STEP = 25

function matchesStatusFilter(status: FileDiffStatus, filter: FileStatusFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'added') return status === 'A' || status === 'U'
  if (filter === 'modified') return status === 'M' || status === 'R'
  return status === 'D'
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Ignore clipboard restrictions
  }
  return false
}

function SmallCopyAction({ label, text }: { label: string; text: string }) {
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
        padding: '1px 6px',
        fontSize: '10px',
        cursor: 'pointer',
        lineHeight: 1.35,
        flexShrink: 0,
      }}
    >
      {copied ? '已复制' : label}
    </button>
  )
}

const PatchView = memo(function PatchView({
  entry,
  searchQuery,
  lineBaseIndexMap,
  activeLineKey,
  activeGlobalIndex,
  activeLineIndexForEntry,
}: {
  entry: FileDiffEntry
  searchQuery: string
  lineBaseIndexMap: Map<string, number>
  activeLineKey: string | undefined
  activeGlobalIndex: number | undefined
  activeLineIndexForEntry: number | null
}) {
  const [showAllLines, setShowAllLines] = useState(false)
  const parsed = useMemo(() => parseDiffLines(entry.patch), [entry.patch])

  const shouldExpandAll =
    showAllLines ||
    (activeLineIndexForEntry !== null && activeLineIndexForEntry >= DEFAULT_PATCH_LINES)

  const displayed = shouldExpandAll ? parsed : parsed.slice(0, DEFAULT_PATCH_LINES)
  const hiddenLineCount = Math.max(0, parsed.length - displayed.length)

  return (
    <div style={{ borderTop: `1px solid ${theme.border}`, backgroundColor: theme.bgBase }}>
      <pre
        style={{
          margin: 0,
          padding: '6px 0',
          overflowX: 'auto',
          fontFamily: theme.mono,
          fontSize: '11px',
          lineHeight: 1.48,
        }}
      >
        {displayed.map((pl) => {
          const lineKey = `${entry.path}:${pl.index}`
          const lineBaseIdx = lineBaseIndexMap.get(lineKey)
          const isMatched = lineBaseIdx !== undefined
          const isActiveLine = lineKey === activeLineKey

          let color: string = theme.textPrimary
          let bg = 'transparent'
          if (pl.kind === 'add') {
            color = theme.success
            bg = 'rgba(62, 207, 142, 0.08)'
          } else if (pl.kind === 'del') {
            color = theme.error
            bg = 'rgba(243, 108, 108, 0.08)'
          } else if (pl.kind === 'hunk') {
            color = theme.accent
            bg = 'rgba(77, 141, 255, 0.06)'
          } else if (pl.kind === 'meta') {
            color = theme.textSecondary
          }

          if (isActiveLine) {
            bg = 'rgba(245, 165, 36, 0.22)'
          } else if (isMatched) {
            bg = 'rgba(245, 165, 36, 0.09)'
          }

          return (
            <div
              key={pl.index}
              style={{
                display: 'flex',
                alignItems: 'baseline',
                color,
                backgroundColor: bg,
                whiteSpace: 'pre',
                boxShadow: isActiveLine ? `inset 3px 0 0 ${theme.warning}` : undefined,
                paddingRight: '10px',
              }}
            >
              <span
                style={{
                  width: '34px',
                  flexShrink: 0,
                  textAlign: 'right',
                  paddingRight: '6px',
                  fontSize: '10px',
                  color: theme.textSecondary,
                  opacity: 0.65,
                  userSelect: 'none',
                }}
              >
                {pl.oldLine ?? ''}
              </span>
              <span
                style={{
                  width: '34px',
                  flexShrink: 0,
                  textAlign: 'right',
                  paddingRight: '8px',
                  marginRight: '6px',
                  fontSize: '10px',
                  color: theme.textSecondary,
                  opacity: 0.65,
                  borderRight: `1px solid ${theme.borderSubtle}`,
                  userSelect: 'none',
                }}
              >
                {pl.newLine ?? ''}
              </span>
              <span>
                {isMatched ? (
                  <HighlightText
                    text={pl.raw}
                    query={searchQuery}
                    baseMatchIndex={lineBaseIdx}
                    activeMatchIndex={activeGlobalIndex}
                  />
                ) : (
                  pl.raw
                )}
              </span>
            </div>
          )
        })}
      </pre>
      {hiddenLineCount > 0 && (
        <button
          type="button"
          onClick={() => setShowAllLines(true)}
          style={{
            width: '100%',
            border: 'none',
            borderTop: `1px solid ${theme.borderSubtle}`,
            backgroundColor: theme.bgLayer1,
            color: theme.textSecondary,
            fontSize: '11px',
            padding: '5px 10px',
            cursor: 'pointer',
            textAlign: 'center',
          }}
        >
          展开剩余 {hiddenLineCount} 行（共 {parsed.length} 行）
        </button>
      )}
    </div>
  )
})

export const FilesTab = memo(function FilesTab({
  sessionId,
  files,
  isGitRepo,
  searchQuery = '',
  activeMatchIndex = 0,
  onModeChange,
  onRefresh,
}: {
  sessionId: string
  files: FilesSnapshot
  isGitRepo: boolean
  searchQuery?: string
  activeMatchIndex?: number
  onModeChange: (mode: 'session' | 'workspace') => Promise<void>
  onRefresh: () => Promise<void>
}) {
  const [manualState, setManualState] = useState<{
    query: string
    map: Record<string, boolean>
  }>({ query: '', map: {} })
  const [statusFilter, setStatusFilter] = useState<FileStatusFilter>('all')
  const [visibleLimit, setVisibleLimit] = useState(DEFAULT_VISIBLE_FILES)
  const [busy, setBusy] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  const expandedMap = useMemo(
    () => (manualState.query === searchQuery ? manualState.map : {}),
    [manualState, searchQuery],
  )

  const searchFilteredEntries = useMemo(
    () => filterFiles(files.entries, searchQuery),
    [files.entries, searchQuery],
  )

  const statusCounts = useMemo(() => {
    let added = 0
    let modified = 0
    let deleted = 0
    for (const e of searchFilteredEntries) {
      if (e.status === 'A' || e.status === 'U') added++
      else if (e.status === 'D') deleted++
      else modified++
    }
    return { all: searchFilteredEntries.length, added, modified, deleted }
  }, [searchFilteredEntries])

  const visibleEntries = useMemo(
    () => searchFilteredEntries.filter((e) => matchesStatusFilter(e.status, statusFilter)),
    [searchFilteredEntries, statusFilter],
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
    const idx = visibleEntries.findIndex((e) => e.path === targetPath)
    if (idx >= 0 && idx >= visibleLimit) {
      setVisibleLimit(idx + VISIBLE_FILES_STEP)
    }
  }, [searchQuery, activeMatch?.globalIndex, activeMatch?.entryPath, visibleEntries, visibleLimit])

  const isActiveFileOpen = activeMatch
    ? (expandedMap[activeMatch.entryPath] ?? true)
    : false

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
  }, [searchQuery, activeMatch?.globalIndex, isActiveFileOpen, visibleEntries.length, visibleLimit])

  const toggleMode = useCallback(
    async (mode: 'session' | 'workspace'): Promise<void> => {
      if (busy || files.mode === mode) return
      setBusy(true)
      try {
        await onModeChange(mode)
      } finally {
        setBusy(false)
      }
    },
    [busy, files.mode, onModeChange],
  )

  const handleRefresh = useCallback(async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await onRefresh()
    } finally {
      setBusy(false)
    }
  }, [busy, onRefresh])

  const displayedEntries = useMemo(
    () => visibleEntries.slice(0, visibleLimit),
    [visibleEntries, visibleLimit],
  )
  const hiddenFilesCount = Math.max(0, visibleEntries.length - displayedEntries.length)

  return (
    <div ref={containerRef} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      {/* Scope & Refresh Toolbar */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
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

      {/* Status Filter Pills */}
      {files.entries.length > 0 && (
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => setStatusFilter('all')}
            style={{ ...buttonStyle(statusFilter === 'all'), padding: '3px 8px', fontSize: '11px' }}
          >
            全部 ({statusCounts.all})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('added')}
            style={{ ...buttonStyle(statusFilter === 'added'), padding: '3px 8px', fontSize: '11px' }}
          >
            新增 ({statusCounts.added})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('modified')}
            style={{ ...buttonStyle(statusFilter === 'modified'), padding: '3px 8px', fontSize: '11px' }}
          >
            修改 ({statusCounts.modified})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('deleted')}
            style={{ ...buttonStyle(statusFilter === 'deleted'), padding: '3px 8px', fontSize: '11px' }}
          >
            删除 ({statusCounts.deleted})
          </button>
        </div>
      )}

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
      ) : displayedEntries.length === 0 ? (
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
          {displayedEntries.map((entry) => {
            const patchHit = Boolean(searchQuery && includesQuery(entry.patch, searchQuery))
            const isOpen = expandedMap[entry.path] ?? (patchHit || displayedEntries.length <= 3)
            const headerMatchIdx = headerIndexMap.get(entry.path)
            const isHeaderActive =
              headerMatchIdx !== undefined && headerMatchIdx === activeMatch?.globalIndex
            const hits = fileHitCounts.get(entry.path) ?? 0
            const activeLineIndexForEntry =
              activeMatch && activeMatch.entryPath === entry.path ? activeMatch.lineIndex : null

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
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() =>
                    setManualState({
                      query: searchQuery,
                      map: { ...expandedMap, [entry.path]: !isOpen },
                    })
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setManualState({
                        query: searchQuery,
                        map: { ...expandedMap, [entry.path]: !isOpen },
                      })
                    }
                  }}
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '4px',
                    padding: '7px 10px',
                    background: isHeaderActive ? 'rgba(245, 165, 36, 0.16)' : 'transparent',
                    color: theme.textPrimary,
                    cursor: 'pointer',
                    textAlign: 'left',
                    fontSize: '12px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                    <span style={{ fontFamily: theme.mono, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0, flex: 1 }}>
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
                      <span style={{ fontSize: '10px', color: theme.textSecondary }}>{isOpen ? '▾' : '▸'}</span>
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '4px' }}>
                    <SmallCopyAction label="复制路径" text={entry.path} />
                    {entry.patch && <SmallCopyAction label="复制 Patch" text={entry.patch} />}
                  </div>
                </div>
                {isOpen && (
                  <FileReview key={sessionId + ':' + (entry.revision ?? files.updatedAt)}
                    sessionId={sessionId} entry={entry} searching={!!searchQuery}>
                  <PatchView
                    entry={entry}
                    searchQuery={searchQuery}
                    lineBaseIndexMap={lineBaseIndexMap}
                    activeLineKey={activeLineKey}
                    activeGlobalIndex={activeMatch?.globalIndex}
                    activeLineIndexForEntry={activeLineIndexForEntry}
                  />
                  </FileReview>
                )}
              </div>
            )
          })}
        </div>
      )}

      {hiddenFilesCount > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', padding: '4px 0' }}>
          <button
            type="button"
            onClick={() => setVisibleLimit((n) => n + VISIBLE_FILES_STEP)}
            style={{ ...buttonStyle(false), padding: '4px 10px', fontSize: '11px' }}
          >
            显示更多文件（还有 {hiddenFilesCount} 个）
          </button>
          <button
            type="button"
            onClick={() => setVisibleLimit(visibleEntries.length)}
            style={{ ...buttonStyle(false), padding: '4px 10px', fontSize: '11px' }}
          >
            显示全部
          </button>
        </div>
      )}
    </div>
  )
})
