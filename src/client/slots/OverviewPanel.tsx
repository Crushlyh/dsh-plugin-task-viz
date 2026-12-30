import { useDeferredValue, useEffect, useMemo, useState } from 'react'
import type { DshClientContext } from '../../shared/types.js'
import { ArtifactsTab } from '../components/ArtifactsTab.js'
import { ErrorBoundary } from '../components/ErrorBoundary.js'
import { FilesTab } from '../components/FilesTab.js'
import { ProgressTab } from '../components/ProgressTab.js'
import { TerminalsTab } from '../components/TerminalsTab.js'
import { useTaskViz } from '../hooks/useTaskViz.js'
import {
  searchFiles,
  collectTerminalMatches,
  filterArtifacts,
  filterSteps,
  filterSubagents,
} from '../search.js'
import { PanelSettings, readPreferences } from '../components/PanelSettings.js'
import { panelStyle } from '../panel-style.js'

const paths = {
  search: 'M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0',
  settings: 'M3 7h3m6 0h9M3 17h9m6 0h3M12 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0M18 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  prev: 'm6 15 6-6 6 6', next: 'm6 9 6 6 6-6', clear: 'M6 6l12 12M6 18 18 6',
}
function Icon({ name }: { name: keyof typeof paths }) {
  return <svg width={name === 'settings' ? 18 : 15} height={name === 'settings' ? 18 : 15}
    viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>
}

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

  return <SessionPanel key={sessionId} sessionId={sessionId} initialTab={navParams?.initialTab} />
}

function SessionPanel({ sessionId, initialTab }: { sessionId?: string; initialTab?: TabKey }) {
  const [tab, setTab] = useState<TabKey>(initialTab ?? 'progress')
  const [preferences, setPreferences] = useState(readPreferences)
  const [settings, setSettings] = useState(false)
  const [query, setQuery] = useState('')
  const [matchIndex, setMatchIndex] = useState(0)
  const normalizedQuery = useDeferredValue(query.trim().toLowerCase())
  const view = !preferences.lazy || normalizedQuery ? 'full'
    : tab === 'files' || tab === 'terminals' ? tab : 'summary'
  const { snapshot, connected, resolveReview, setFilesMode, refreshFiles, readArtifact } = useTaskViz(sessionId, view)
  const pending = snapshot?.pendingReview
  const loading = !!snapshot?.view && view !== 'summary' && snapshot.view !== 'full' && snapshot.view !== view

  // A files-only snapshot can already answer a file search while other tabs load.
  const waitingForTab = loading && (tab === 'files' || tab === 'terminals') && snapshot?.view !== tab

  useEffect(() => { setMatchIndex(0) }, [normalizedQuery, tab])
  useEffect(() => { if (initialTab) setTab(initialTab) }, [initialTab])
  useEffect(() => {
    if (pending && snapshot?.autoOpenOnReview !== false) {
      setSettings(false)
      setQuery('')
      setTab('artifacts')
    }
  }, [pending?.reviewId, snapshot?.autoOpenOnReview])

  // Never scan patch bodies or terminal output on an unrelated focus/clock update.
  const files = snapshot?.files.entries
  const terminals = snapshot?.terminals
  const steps = snapshot?.steps
  const agents = snapshot?.subagents
  const artifacts = snapshot?.artifacts
  const { visible: visibleFiles, matches: fileMatches } = useMemo(() => searchFiles(files ?? [], normalizedQuery), [files, normalizedQuery])
  const terminalMatches = useMemo(() => collectTerminalMatches(terminals ?? [], normalizedQuery), [terminals, normalizedQuery])
  const matches = normalizedQuery && steps && agents && artifacts ? {
    progress: filterSteps(steps, normalizedQuery).length + filterSubagents(agents, normalizedQuery).length,
    files: fileMatches.length,
    terminals: terminalMatches.length,
    artifacts: filterArtifacts(artifacts, normalizedQuery).length,
  } : null
  if (!sessionId || !snapshot) {
    return <div role="status" style={{ padding: 16, opacity: .65, fontSize: 12 }}>
      {sessionId ? '正在连接会话…' : '选择一个会话以查看进度'}
    </div>
  }
  const total = matches?.[tab] ?? 0
  const safeMatchIndex = total ? ((matchIndex % total) + total) % total : 0
  const stepMatch = (n: number) => setMatchIndex(safeMatchIndex + n)
  const counts = {
    progress: snapshot.steps.length,
    files: snapshot.fileCount ?? snapshot.files.entries.length,
    artifacts: snapshot.artifacts.length,
    terminals: snapshot.commandCount ?? (snapshot.terminals.reduce((n,t) => n + (t.entries?.length ?? 0), 0) || snapshot.terminals.length),
  }
  const tabs = [['progress', '进度'], ['files', '文件'], ['artifacts', '产物'], ['terminals', '终端']] as const
  return (
    <div className="tv-shell" data-compact={preferences.compact}>
      <style>{panelStyle}</style>
      <div className="tv-top">
        {settings ? <div className="tv-tools" style={{ justifyContent: 'space-between', height: 33 }}>
          <strong>Task Viz 设置</strong>
          <button type="button" className="tv-link" onClick={() => setSettings(false)}>完成</button>
        </div> : <>
          <div className="tv-tools">
            <div className="tv-tabs" role="group" aria-label="任务总览">
              {tabs.map(([key, title]) => {
                const count = matches ? matches[key] : counts[key]
                return <button key={key} type="button" aria-pressed={key === tab} onClick={() => setTab(key)}
                  title={title + ' · ' + count}>
                  {title}
                  {(matches || (preferences.showCounts && count > 0)) && <small>{count > 99 ? '99+' : count}</small>}
                  {key === 'artifacts' && pending && <i aria-label="待审阅" />}
                </button>
              })}
            </div>
            <button type="button" className="tv-action" title="设置与性能诊断" aria-label="设置与性能诊断" onClick={() => setSettings(true)}>
              <Icon name="settings" />
              {!connected && <i className="tv-dot" aria-label="重连中" />}
            </button>
          </div>
          <div className="tv-search">
            <Icon name="search" />
            <input aria-label="搜索所有面板" placeholder="搜索任务、文件、产物和日志" value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery('') }
                if (e.nativeEvent.isComposing || !total) return
                if (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault()
                  stepMatch(e.key === 'ArrowUp' || (e.key === 'Enter' && e.shiftKey) ? -1 : 1)
                }
              }} />
            {query && <>
              <span aria-live="polite">{loading ? '…' : total ? (safeMatchIndex + 1) + '/' + total : '0/0'}</span>
              <button type="button" className="tv-action" aria-label="上一个匹配" disabled={!total} onClick={() => stepMatch(-1)}><Icon name="prev" /></button>
              <button type="button" className="tv-action" aria-label="下一个匹配" disabled={!total} onClick={() => stepMatch(1)}><Icon name="next" /></button>
              <button type="button" className="tv-action" aria-label="清空搜索" onClick={() => setQuery('')}><Icon name="clear" /></button>
            </>}
          </div>
        </>}
      </div>
      <div className="tv-body" key={settings ? 'settings' : tab}>
        {settings ? <PanelSettings sessionId={sessionId} preferences={preferences} onChange={setPreferences} connected={connected} />
          : waitingForTab ? <p className="tv-note" role="status">正在加载详情…</p> : <>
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
                entries={visibleFiles}
                matches={fileMatches}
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
                matches={terminalMatches}
                searchQuery={normalizedQuery}
                activeMatchIndex={safeMatchIndex}
              />
            )}
          </>}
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
