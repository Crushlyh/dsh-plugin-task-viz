import { useEffect, useMemo, useState } from 'react'
import type { DshClientContext } from '../../shared/types.js'
import { ArtifactsTab } from '../components/ArtifactsTab.js'
import { ErrorBoundary } from '../components/ErrorBoundary.js'
import { FilesTab } from '../components/FilesTab.js'
import { ProgressTab } from '../components/ProgressTab.js'
import { TerminalsTab } from '../components/TerminalsTab.js'
import { useTaskViz } from '../hooks/useTaskViz.js'
import {
  collectFileMatches,
  collectTerminalMatches,
  countTabSearchMatches,
  filterArtifacts,
  filterFiles,
  filterSteps,
  filterSubagents,
} from '../search.js'
import { theme } from '../theme.js'

type TabKey = 'progress' | 'files' | 'artifacts' | 'terminals'

export interface OverviewTabInfo {
  tab?: {
    navigation?: {
      params?: {
        sessionId?: string
        initialTab?: TabKey
      }
    }
  }
}

export interface OverviewPanelProps {
  ctx: DshClientContext
  useTabInfo?: () => OverviewTabInfo
  hooks?: {
    tabInfo?: () => OverviewTabInfo
  }
  sessionId?: string
}

function readTabInfoSafely(props: OverviewPanelProps): OverviewTabInfo | undefined {
  try {
    return props.useTabInfo?.() ?? props.hooks?.tabInfo?.()
  } catch {
    return undefined
  }
}

function OverviewPanelBody(props: OverviewPanelProps) {
  const tabInfo = readTabInfoSafely(props)
  const navParams = tabInfo?.tab?.navigation?.params
  let mountedSession: string | undefined
  try {
    mountedSession = props.ctx.sidebarRight?.mounted?.getSnapshot()
  } catch {
    mountedSession = undefined
  }
  const sessionId = navParams?.sessionId ?? props.sessionId ?? mountedSession

  const {
    snapshot,
    connected,
    resolveReview,
    setFilesMode,
    refreshFiles,
    readArtifact,
  } = useTaskViz(sessionId)

  const [tab, setTab] = useState<TabKey>(navParams?.initialTab ?? 'progress')
  const [query, setQuery] = useState('')
  const [matchIndex, setMatchIndex] = useState(0)
  const normalizedQuery = query.trim().toLowerCase()

  useEffect(() => {
    setMatchIndex(0)
  }, [normalizedQuery, tab])

  useEffect(() => {
    if (navParams?.initialTab) {
      setTab(navParams.initialTab)
    }
  }, [navParams?.initialTab])

  useEffect(() => {
    if (snapshot?.pendingReview && snapshot.autoOpenOnReview !== false) {
      setTab('artifacts')
    }
  }, [snapshot?.pendingReview?.reviewId, snapshot?.autoOpenOnReview])

  const {
    progressCount,
    filesCount,
    artifactsCount,
    terminalsCount,
    activeTabMatchCount,
  } = useMemo(() => {
    if (!snapshot) {
      return {
        progressCount: undefined as number | undefined,
        filesCount: undefined as number | undefined,
        artifactsCount: undefined as number | undefined,
        terminalsCount: undefined as number | undefined,
        activeTabMatchCount: 0,
      }
    }
    const pCount = normalizedQuery
      ? filterSteps(snapshot.steps, normalizedQuery).length +
        filterSubagents(snapshot.subagents, normalizedQuery).length
      : snapshot.steps.length || undefined
    const fCount = normalizedQuery
      ? filterFiles(snapshot.files.entries, normalizedQuery).length
      : snapshot.files.entries.length || undefined
    const aCount = normalizedQuery
      ? filterArtifacts(snapshot.artifacts, normalizedQuery).length
      : snapshot.artifacts.length || undefined
    const totalEntries = snapshot.terminals.reduce(
      (sum, t) => sum + (t.entries?.length ?? 0),
      0,
    )
    const tCount = normalizedQuery
      ? collectTerminalMatches(snapshot.terminals, normalizedQuery).length
      : (totalEntries > 0 ? totalEntries : snapshot.terminals.length) || undefined
    const activeCount = normalizedQuery
      ? tab === 'files'
        ? collectFileMatches(snapshot.files.entries, normalizedQuery).length
        : countTabSearchMatches(snapshot, tab, normalizedQuery)
      : 0
    return {
      progressCount: pCount,
      filesCount: fCount,
      artifactsCount: aCount,
      terminalsCount: tCount,
      activeTabMatchCount: activeCount,
    }
  }, [snapshot, normalizedQuery, tab])

  if (!sessionId || !snapshot) {
    return (
      <div
        style={{
          padding: '16px',
          color: theme.textSecondary,
          fontSize: '12px',
          backgroundColor: theme.bgBase,
          height: '100%',
          minHeight: 0,
          boxSizing: 'border-box',
        }}
      >
        {sessionId ? '正在连接 Task Viz 会话状态...' : '请先选择一个会话以查看任务执行总览。'}
      </div>
    )
  }

  const safeMatchIndex =
    activeTabMatchCount > 0
      ? ((matchIndex % activeTabMatchCount) + activeTabMatchCount) % activeTabMatchCount
      : 0

  const stepMatch = (delta: 1 | -1): void => {
    if (activeTabMatchCount <= 0) return
    setMatchIndex((prev) => ((prev + delta) % activeTabMatchCount + activeTabMatchCount) % activeTabMatchCount)
  }

  const tabs: Array<{ key: TabKey; label: string; count?: number; alert?: boolean }> = [
    { key: 'progress', label: '进度', count: progressCount },
    { key: 'files', label: '文件变更', count: filesCount },
    {
      key: 'artifacts',
      label: 'Artifacts',
      count: artifactsCount,
      alert: Boolean(snapshot.pendingReview),
    },
    { key: 'terminals', label: '终端', count: terminalsCount },
  ]

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minHeight: 0,
        backgroundColor: theme.bgBase,
        color: theme.textPrimary,
        fontFamily: 'system-ui, -apple-system, sans-serif',
      }}
    >
      {/* Header Tabs */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 10px',
          borderBottom: `1px solid ${theme.border}`,
          backgroundColor: theme.bgLayer1,
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
          {tabs.map((item) => {
            const active = tab === item.key
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setTab(item.key)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  padding: '5px 9px',
                  borderRadius: '6px',
                  border: active ? `1px solid ${theme.accentBorder}` : '1px solid transparent',
                  backgroundColor: active ? theme.accentSoft : 'transparent',
                  color: active ? theme.accent : theme.textSecondary,
                  fontSize: '12px',
                  fontWeight: active ? 600 : 500,
                  cursor: 'pointer',
                  transition: 'background-color 150ms ease, color 150ms ease',
                }}
              >
                <span>{item.label}</span>
                {item.count !== undefined && (
                  <span style={{ fontSize: '11px', opacity: 0.8 }}>({item.count})</span>
                )}
                {item.alert && (
                  <span
                    style={{
                      width: '7px',
                      height: '7px',
                      borderRadius: '50%',
                      backgroundColor: theme.warning,
                    }}
                  />
                )}
              </button>
            )
          })}
        </div>

        <span
          title={connected ? '实时增量已连接' : '重连中'}
          style={{
            width: '8px',
            height: '8px',
            borderRadius: '50%',
            flexShrink: 0,
            backgroundColor: connected ? theme.success : theme.warning,
          }}
        />
      </div>

      {/* Search Bar */}
      <div
        style={{
          padding: '6px 10px',
          borderBottom: `1px solid ${theme.borderSubtle}`,
          backgroundColor: theme.bgBase,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            padding: '4px 8px',
            borderRadius: '6px',
            border: `1px solid ${normalizedQuery ? theme.accentBorder : theme.border}`,
            backgroundColor: theme.bgLayer1,
          }}
        >
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query) {
                e.stopPropagation()
                setQuery('')
              } else if (e.key === 'Enter' && normalizedQuery && activeTabMatchCount > 0) {
                e.preventDefault()
                stepMatch(e.shiftKey ? -1 : 1)
              }
            }}
            placeholder="搜索步骤、子代理、文件/Diff、Artifacts 或终端日志..."
            style={{
              flex: 1,
              minWidth: 0,
              border: 'none',
              outline: 'none',
              backgroundColor: 'transparent',
              color: theme.textPrimary,
              fontSize: '12px',
            }}
          />
          {normalizedQuery && (
            <>
              <span
                style={{
                  fontSize: '11px',
                  fontFamily: theme.mono,
                  color: activeTabMatchCount > 0 ? theme.textSecondary : theme.error,
                  flexShrink: 0,
                }}
              >
                {activeTabMatchCount > 0 ? `${safeMatchIndex + 1}/${activeTabMatchCount}` : '0/0'}
              </span>
              <button
                type="button"
                title="上一个命中 (Shift+Enter)"
                disabled={activeTabMatchCount === 0}
                onClick={() => stepMatch(-1)}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: activeTabMatchCount > 0 ? theme.textPrimary : theme.textSecondary,
                  opacity: activeTabMatchCount > 0 ? 1 : 0.4,
                  cursor: activeTabMatchCount > 0 ? 'pointer' : 'default',
                  fontSize: '12px',
                  padding: '0 3px',
                  lineHeight: 1,
                }}
              >
                ↑
              </button>
              <button
                type="button"
                title="下一个命中 (Enter)"
                disabled={activeTabMatchCount === 0}
                onClick={() => stepMatch(1)}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: activeTabMatchCount > 0 ? theme.textPrimary : theme.textSecondary,
                  opacity: activeTabMatchCount > 0 ? 1 : 0.4,
                  cursor: activeTabMatchCount > 0 ? 'pointer' : 'default',
                  fontSize: '12px',
                  padding: '0 3px',
                  lineHeight: 1,
                }}
              >
                ↓
              </button>
            </>
          )}
          {query && (
            <button
              type="button"
              title="清空搜索 (Esc)"
              onClick={() => setQuery('')}
              style={{
                border: 'none',
                background: 'transparent',
                color: theme.textSecondary,
                cursor: 'pointer',
                fontSize: '12px',
                padding: '0 4px',
                lineHeight: 1,
              }}
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {/* Tab Body */}
      <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '12px' }}>
        {tab === 'progress' && (
          <ProgressTab
            activity={snapshot.activity}
            focus={snapshot.focus}
            steps={snapshot.steps}
            subagents={snapshot.subagents}
            searchQuery={normalizedQuery}
            activeMatchIndex={safeMatchIndex}
          />
        )}
        {tab === 'files' && (
          <FilesTab
            sessionId={sessionId}
            files={snapshot.files}
            isGitRepo={snapshot.isGitRepo}
            searchQuery={normalizedQuery}
            activeMatchIndex={safeMatchIndex}
            onModeChange={setFilesMode}
            onRefresh={refreshFiles}
          />
        )}
        {tab === 'artifacts' && (
          <ArtifactsTab
            artifacts={snapshot.artifacts}
            pendingReview={snapshot.pendingReview}
            searchQuery={normalizedQuery}
            activeMatchIndex={safeMatchIndex}
            readArtifact={readArtifact}
            onResolveReview={resolveReview}
          />
        )}
        {tab === 'terminals' && (
          <TerminalsTab
            terminals={snapshot.terminals}
            searchQuery={normalizedQuery}
            activeMatchIndex={safeMatchIndex}
          />
        )}
      </div>
    </div>
  )
}

export function OverviewPanel(props: OverviewPanelProps) {
  return (
    <ErrorBoundary label="OverviewPanel">
      <OverviewPanelBody {...props} />
    </ErrorBoundary>
  )
}
