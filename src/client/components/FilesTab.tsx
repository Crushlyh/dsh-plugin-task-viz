import { memo, useCallback, useLayoutEffect, useEffect, useMemo, useRef, useState } from 'react'
import type { FileDiffEntry, FilesSnapshot } from '../../shared/types.js'
import { fileFilters, fileRows, filterFileItems, limitFileRows, summarizeFiles, type FileFilter } from '../file-list.js'
import { parseDiffLines } from '../diff-lines.js'
import { type FileMatchItem, FILE_MATCH_LIMIT } from '../search.js'
import { buttonStyle, theme } from '../theme.js'
import { FileReview } from './FileReview.js'
import { HighlightText } from './HighlightText.js'

const ROW_HEIGHT = 18
const VIEW_ROWS = 18
const OVERSCAN = 8
const DEFAULT_VISIBLE_FILES = 25
const VISIBLE_FILES_STEP = 25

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
  const parsed = useMemo(() => parseDiffLines(entry.patch), [entry.patch])
  const viewport = useRef<HTMLPreElement>(null)
  const [top, setTop] = useState(0)
  const virtual = parsed.length > VIEW_ROWS + OVERSCAN * 2
  const start = virtual ? Math.max(0, Math.min(parsed.length - VIEW_ROWS, top) - OVERSCAN) : 0
  const end = virtual ? Math.min(start + VIEW_ROWS + 2 * OVERSCAN, parsed.length) : parsed.length
  useLayoutEffect(() => {
    if (!viewport.current || !virtual || activeLineIndexForEntry === null) return
    const row = Math.max(0, Math.min(parsed.length - VIEW_ROWS, activeLineIndexForEntry - VIEW_ROWS / 2))
    viewport.current.scrollTop = row * ROW_HEIGHT
    setTop(row)
  }, [virtual, parsed, activeLineIndexForEntry, searchQuery])

  return (
    <div style={{ borderTop: `1px solid ${theme.border}`, backgroundColor: theme.bgBase }}>
      <pre ref={viewport} tabIndex={virtual ? 0 : undefined} aria-label="差异预览"
        onScroll={virtual ? e => setTop(Math.floor(e.currentTarget.scrollTop / ROW_HEIGHT)) : undefined}
        style={{
          margin: 0,
          maxHeight: virtual ? VIEW_ROWS * ROW_HEIGHT : undefined,
          overflowAnchor: 'none',
          paddingBlock: virtual ? 0 : 6,
          overflowX: 'auto',
          fontFamily: theme.mono,
          fontSize: '11px',
          lineHeight: ROW_HEIGHT + 'px',
        }}
      >
        {start > 0 && <div aria-hidden="true" style={{ height: start * ROW_HEIGHT }} />}
        {parsed.slice(start, end).map((pl) => {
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
                height: ROW_HEIGHT,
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
        {end < parsed.length && <div aria-hidden="true" style={{ height: (parsed.length - end) * ROW_HEIGHT }} />}
      </pre>
    </div>
  )
})

export const FilesTab = memo(function FilesTab({
  sessionId,
  files,
  entries,
  matches,
  isGitRepo,
  searchQuery = '',
  activeMatchIndex = 0,
  onModeChange,
  onRefresh,
}: {
  sessionId: string
  files: FilesSnapshot
  entries: FileDiffEntry[]
  matches: FileMatchItem[]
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
  const [statusFilter, setStatusFilter] = useState<FileFilter>('all')
  const [grouped, setGrouped] = useState(false)
  const [collapsed, setCollapsed] = useState(new Set<string>())
  const [visibleLimit, setVisibleLimit] = useState(DEFAULT_VISIBLE_FILES)
  useEffect(() => { setVisibleLimit(DEFAULT_VISIBLE_FILES) }, [searchQuery, files.mode, grouped, statusFilter])
  const [busy, setBusy] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  const expandedMap = useMemo(
    () => (manualState.query === searchQuery ? manualState.map : {}),
    [manualState, searchQuery],
  )

  // Search navigation covers every file. Restore filters and folded directories when cleared.
  const { items, counts } = useMemo(() => summarizeFiles(entries), [entries])
  const reviewable = counts.accepted + counts.pending
  const folders = grouped && !searchQuery ? collapsed : undefined
  const filter = searchQuery ? 'all' : statusFilter
  const { visible, additions, deletions, incomplete } = useMemo(() => filterFileItems(items, filter), [items, filter])
  const visibleEntries = useMemo(() => fileRows(visible, folders), [visible, folders])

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
  }, [searchQuery, activeMatch?.globalIndex, activeMatch?.entryPath])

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
  }, [searchQuery, activeMatch?.globalIndex, activeMatch?.entryPath, isActiveFileOpen, visibleEntries.length, visibleLimit])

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
    () => limitFileRows(visibleEntries, visibleLimit, activeMatch?.entryPath),
    [visibleEntries, visibleLimit, activeMatch?.entryPath],
  )
  const hiddenFilesCount = Math.max(0, visibleEntries.length - displayedEntries.length)

  return (
    <div ref={containerRef} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      <div className="tv-tools">
        <div className="tv-tabs tv-scope" role="group" aria-label="变更范围">
          <button type="button" disabled={busy} aria-pressed={files.mode === 'session'}
            title={`本会话触及 ${files.touchedPaths.length} 个路径`}
            onClick={() => void toggleMode('session')}>本会话</button>
          <button type="button" disabled={busy || !isGitRepo} aria-pressed={files.mode === 'workspace'}
            title={isGitRepo ? '工作区未提交的变更' : '非 Git 目录仅支持会话内变更'}
            onClick={() => void toggleMode('workspace')}>工作区</button>
        </div>
        <div style={{ flex: 1 }} />
        {!searchQuery && <button type="button" className="tv-action" title="按目录分组" aria-label="按目录分组"
          aria-pressed={grouped} onClick={() => setGrouped(!grouped)}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.65" strokeLinejoin="round" aria-hidden="true">
            <path d="M2.5 7V6a2 2 0 0 1 2-2H10l2.6 3h6.9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2V7ZM2.5 10h19"/>
          </svg>
        </button>}
        <button type="button" className="tv-action" disabled={busy} title="刷新文件" aria-label="刷新文件"
          onClick={() => void handleRefresh()}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M20 10a8 8 0 1 0 0 5M20 4v6h-6"/>
          </svg>
        </button>
      </div>

      {files.entries.length > 0 && <div className="tv-file-summary">
        {searchQuery ? <span>匹配 {counts.all} 个文件</span> : (
          <select aria-label="筛选文件" value={statusFilter}
            onChange={e => setStatusFilter(e.target.value as FileFilter)}>
            {Object.entries(fileFilters).map(([key, name]) => (
              <option key={key} value={key}>{name} ({counts[key as FileFilter]})</option>
            ))}
          </select>
        )}
        <span title={incomplete ? '不含二进制及预览不完整的文件' : '当前筛选结果的增删行总数'}>
          <span style={{ color: theme.success }}>+{additions}</span>{' '}
          <span style={{ color: theme.error }}>−{deletions}</span>{incomplete && ' *'}
        </span>
        {reviewable > 0 && <span style={{ marginLeft: 'auto' }} title="当前范围所有可审阅的文件，不受状态筛选影响">
          已接受 {counts.accepted}/{reviewable}
        </span>}
      </div>}
      {matches.length === FILE_MATCH_LIMIT && <div className="tv-note">最多定位前 {FILE_MATCH_LIMIT} 个匹配，缩小搜索范围可查看更多。</div>}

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
        <div className={folders ? 'tv-folders' : 'tv-files'}>
          {displayedEntries.map(row => {
            if ('directory' in row) {
              const { directory, count } = row
              const folded = collapsed.has(directory)
              return <button type="button" key={'dir:' + directory} className="tv-directory"
                aria-expanded={!folded} onClick={() => {
                  const next = new Set(collapsed)
                  if (folded) next.delete(directory)
                  else next.add(directory)
                  setCollapsed(next)
                }}>
                <span aria-hidden="true">{folded ? '▸' : '▾'}</span>
                <span title={directory}>{directory || '根目录'}</span>
                <span>{count}</span>
              </button>
            }
            const { entry, state } = row
            const patchHit = activeMatch?.entryPath === entry.path
            const isOpen = expandedMap[entry.path] ?? (patchHit || (!searchQuery && !folders && filter === 'all' && entries.length <= 3))
            const headerMatchIdx = headerIndexMap.get(entry.path)
            const isHeaderActive =
              headerMatchIdx !== undefined && headerMatchIdx === activeMatch?.globalIndex
            const hits = fileHitCounts.get(entry.path) ?? 0
            const activeLineIndexForEntry =
              activeMatch && activeMatch.entryPath === entry.path ? activeMatch.lineIndex : null

            return (
              <div
                key={'file:' + entry.path}
                style={{
                  borderRadius: folders && !isOpen ? 0 : '12px',
                  overflow: 'hidden',
                  contentVisibility: isOpen ? 'visible' : 'auto',
                  containIntrinsicSize: 'auto 48px',
                  border: folders && !isOpen ? undefined : `1px solid ${activeMatch?.entryPath === entry.path ? theme.warning : theme.border}`,
                  backgroundColor: folders && !isOpen ? undefined : theme.bgLayer1,
                }}
              >
                <div
                  role="button"
                  aria-expanded={isOpen}
                  title={entry.path}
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
                        text={folders ? entry.path.slice(entry.path.lastIndexOf('/') + 1) : entry.path}
                        query={searchQuery}
                        baseMatchIndex={headerMatchIdx}
                        activeMatchIndex={activeMatch?.globalIndex}
                      />
                    </span>
                    <span style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: '11px', fontFamily: theme.mono }}>
                      {state === 'accepted' && <span style={{ color: theme.success }} title="已接受" aria-label="已接受">✓</span>}
                      {state === 'partial' && <span style={{ color: theme.accent }}>部分</span>}
                      {state === 'conflict' && <span style={{ color: theme.warning }}>冲突</span>}
                      {searchQuery && hits > 0 && (
                        <span style={{ color: theme.warning }}>{hits} 处</span>
                      )}
                      <span style={{ color: entry.additions ? theme.success : theme.textSecondary }}>+{entry.additions}</span>
                      <span style={{ color: entry.deletions ? theme.error : theme.textSecondary }}>−{entry.deletions}</span>
                      <span style={{ fontSize: '10px', color: theme.textSecondary }}>{isOpen ? '▾' : '▸'}</span>
                    </span>
                  </div>
                </div>
                {isOpen && <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 9px 4px' }}>
                  <SmallCopyAction label="复制路径" text={entry.path} />
                  {entry.patch && <SmallCopyAction label="复制 Patch" text={entry.patch} />}
                </div>}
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
            显示更多（剩余 {hiddenFilesCount} 项）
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
