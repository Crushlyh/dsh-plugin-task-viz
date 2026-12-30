import { memo, useEffect, useRef, useState } from 'react'
import type {
  FocusState,
  StepStatus,
  SubagentNode,
  SubagentStatus,
  TaskStep,
} from '../../shared/types.js'
import { agentTree, type RunActivity } from '../../shared/activity.js'
import { filterSteps, filterSubagents } from '../search.js'
import { theme } from '../theme.js'
import { HighlightText } from './HighlightText.js'

const STEP_GLYPH: Record<StepStatus, string> = {
  done: '✓', in_progress: '●', pending: '', skipped: '–', failed: '✕',
}

const AGENT_LABEL: Record<SubagentStatus, string> = {
  running: '运行中', waiting: '等待中', done: '已完成', failed: '失败', cancelled: '已取消',
}

const SUBAGENT_COLOR: Record<SubagentStatus, string> = {
  running: theme.accent,
  waiting: theme.warning,
  done: theme.success,
  failed: theme.error,
  cancelled: theme.textSecondary,
}

function formatDuration(startedAt: number, endedAt?: number, now = Date.now()): string {
  const ms = Math.max(0, (endedAt ?? now) - startedAt)
  if (ms < 1000) return `${ms}ms`
  const sec = Math.floor(ms / 1000)
  if (sec < 60) return `${sec}s`
  return `${Math.floor(sec / 60)}m ${sec % 60}s`
}

function LiveSubagentDuration({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [startedAt])
  return <>{formatDuration(startedAt, undefined, now)}</>
}

export const ProgressTab = memo(function ProgressTab({
  focus,
  activity,
  steps,
  subagents,
  searchQuery = '',
  activeMatchIndex = 0,
}: {
  focus: FocusState
  activity?: RunActivity
  steps: TaskStep[]
  subagents: SubagentNode[]
  searchQuery?: string
  activeMatchIndex?: number
}) {
  const visibleSteps = filterSteps(steps, searchQuery)
  const visibleSubagents = filterSubagents(subagents, searchQuery)
  const doneCount = steps.filter((s) => s.status === 'done').length
  const isIdle = focus.source === 'idle' && focus.activeToolCount === 0
  const allStepsDone =
    steps.length > 0 && steps.every((s) => s.status === 'done' || s.status === 'skipped')

  const totalMatches = visibleSteps.length + visibleSubagents.length
  const clampedIdx =
    searchQuery && totalMatches > 0
      ? ((activeMatchIndex % totalMatches) + totalMatches) % totalMatches
      : -1
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!searchQuery || clampedIdx < 0) return
    const raf = requestAnimationFrame(() => {
      const target = containerRef.current?.querySelector<HTMLElement>(
        `[data-progress-match-idx="${clampedIdx}"]`,
      )
      target?.scrollIntoView({ behavior: 'auto', block: 'center' })
    })
    return () => cancelAnimationFrame(raf)
  }, [searchQuery, clampedIdx, totalMatches])

  const [showLog, setShowLog] = useState(false)
  const planned = steps.filter(s => s.status !== 'skipped').length
  const percent = planned ? Math.round(doneCount / planned * 100) : 0
  const current = steps.find(s => s.status === 'in_progress')
  const completed = isIdle && allStepsDone && doneCount > 0
  const hasFailure = steps.some(s => s.status === 'failed')
  const status = completed ? '已完成' : isIdle ? hasFailure ? '有步骤失败' : '空闲'
    : focus.activeToolCount ? focus.activeToolCount + ' 个工具运行中' : '执行中'
  const title = isIdle ? completed ? '本轮任务已完成' : focus.text || '等待任务开始'
    : focus.text || current?.title || '任务执行中'
  const ringColor = completed ? 'var(--tv-green)' : hasFailure ? theme.error : 'var(--tv-blue)'
  return (
    <div ref={containerRef}>
      <section className="tv-hero">
        {planned > 0 && <div className="tv-ring" role="progressbar" aria-label="步骤完成率"
          aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
          <svg viewBox="0 0 60 60" fill="none" aria-hidden="true">
            <circle cx="30" cy="30" r="26" stroke="var(--tv-fill)" strokeWidth="5" />
            {percent > 0 && <circle cx="30" cy="30" r="26" stroke={ringColor} strokeWidth="5" pathLength="100"
              strokeDasharray={percent + ' 100'} strokeLinecap="round" transform="rotate(-90 30 30)" />}
          </svg>
          {percent}%
        </div>}
        <div style={{ minWidth: 0 }}>
          <small style={{ color: isIdle && !completed ? undefined : ringColor }}>{status}</small>
          <strong>{title}</strong>
          {activity && <small>
            {activity.commands} 条命令
            {activity.failures > 0 && <span style={{ color: theme.error }}> · {activity.failures} 失败</span>}
            {activity.endedAt && ' · ' + formatDuration(activity.startedAt, activity.endedAt)}
          </small>}
          {!activity && !steps.length && <small>执行任务时，步骤和命令会显示在这里。</small>}
        </div>
      </section>
      {searchQuery && !totalMatches && <p className="tv-note">没有匹配的步骤或子代理</p>}
      {visibleSteps.length > 0 && <section>
        <div className="tv-heading">执行步骤<small>
          {searchQuery ? '匹配 ' + visibleSteps.length : doneCount + ' / ' + planned}
        </small></div>
        <ol className="tv-group tv-steps">
          {visibleSteps.map((step, idx) => (
            <li key={idx} data-status={step.status} data-active={idx === clampedIdx}
              data-progress-match-idx={searchQuery ? idx : undefined}>
              <span className="tv-step" data-status={step.status} aria-label={step.status}>{STEP_GLYPH[step.status]}</span>
              <span>{searchQuery ? <HighlightText text={step.title} query={searchQuery} active={idx === clampedIdx} /> : step.title}</span>
            </li>
          ))}
        </ol>
      </section>}

      {visibleSubagents.length > 0 && <section>
        <div className="tv-heading">子代理<small>{visibleSubagents.length}</small></div>
        <div className="tv-group">
            {agentTree(visibleSubagents).map(({ node: sub, depth }, idx) => {
              const matchIdx = visibleSteps.length + idx
              const isActive = searchQuery !== '' && matchIdx === clampedIdx
              return (
                <div
                  key={sub.parentSessionId + ':' + sub.taskId}
                  data-progress-match-idx={searchQuery ? matchIdx : undefined}
                  style={{
                    marginLeft: Math.min(depth, 6) * 14,
                    padding: '10px 0',
                    minWidth: 0,
                    backgroundColor: isActive ? 'rgba(245, 165, 36, 0.12)' : undefined,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                    <span style={{ fontSize: '12px', fontWeight: 600 }}>
                      {searchQuery ? (
                        <HighlightText text={sub.role} query={searchQuery} active={isActive} />
                      ) : (
                        sub.role
                      )}
                    </span>
                    <span style={{ color: SUBAGENT_COLOR[sub.status], fontSize: 11, flexShrink: 0 }}>
                      {AGENT_LABEL[sub.status]} ·{' '}
                      {sub.endedAt === undefined && (sub.status === 'running' || sub.status === 'waiting') ? (
                        <LiveSubagentDuration startedAt={sub.startedAt} />
                      ) : (
                        formatDuration(sub.startedAt, sub.endedAt)
                      )}
                    </span>
                  </div>
                  {sub.focus && (
                    <div style={{ marginTop: '4px', fontSize: '11px', color: theme.textSecondary }}>
                      {searchQuery ? (
                        <HighlightText text={sub.focus} query={searchQuery} active={isActive} />
                      ) : (
                        sub.focus
                      )}
                    </div>
                  )}
                  {!!sub.files?.length && (
                    <details style={{ fontSize: 11, marginTop: 4 }}>
                      <summary style={{ cursor: 'pointer' }}>最近变更 · {sub.files.length} 个文件</summary>
                      {sub.files.map(file => <div key={file} style={{ fontFamily: theme.mono, overflowWrap: 'anywhere' }}>{file}</div>)}
                    </details>
                  )}
                  {sub.error && (
                    <div style={{ marginTop: '4px', fontSize: '11px', color: theme.error }}>
                      {searchQuery ? (
                        <HighlightText text={sub.error} query={searchQuery} active={isActive} />
                      ) : (
                        sub.error
                      )}
                    </div>
                  )}
                </div>
              )
            })}
        </div>
      </section>}

      {activity && !!activity.timeline.length && <section className="tv-log">
        <button type="button" aria-expanded={showLog} onClick={() => setShowLog(open => !open)}>
          <b>执行时间线</b>
          <span>{activity.timeline.length} 条记录　{showLog ? '收起' : '展开'}</span>
        </button>
        {showLog && <ol>
          {[...activity.timeline].reverse().map(item => (
            <li key={item.seq}>
              <time>{new Date(item.at).toTimeString().slice(0, 8)}</time>
              <span style={{ color: item.failed ? theme.error : undefined }}>{item.text}</span>
            </li>
          ))}
        </ol>}
      </section>}
    </div>
  )
})
