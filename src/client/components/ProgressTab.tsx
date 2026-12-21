import { memo, useEffect, useRef, useState } from 'react'
import type {
  FocusState,
  StepStatus,
  SubagentNode,
  SubagentStatus,
  TaskStep,
} from '../../shared/types.js'
import { filterSteps, filterSubagents } from '../search.js'
import { badgeStyle, theme } from '../theme.js'
import { HighlightText } from './HighlightText.js'

const STEP_GLYPH: Record<StepStatus, { icon: string; color: string }> = {
  done: { icon: '✓', color: theme.success },
  in_progress: { icon: '●', color: theme.accent },
  pending: { icon: '○', color: theme.textSecondary },
  skipped: { icon: '—', color: theme.textSecondary },
  failed: { icon: '✕', color: theme.error },
}

const SUBAGENT_COLOR: Record<SubagentStatus, string> = {
  running: theme.accent,
  waiting: theme.warning,
  done: theme.success,
  failed: theme.error,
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
  steps,
  subagents,
  searchQuery = '',
  activeMatchIndex = 0,
}: {
  focus: FocusState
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

  return (
    <div ref={containerRef} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
      {/* Live Focus Card */}
      <section
        style={{
          padding: '10px 12px',
          borderRadius: '8px',
          backgroundColor: theme.bgLayer1,
          border: `1px solid ${theme.border}`,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: '6px',
            fontSize: '11px',
            color: theme.textSecondary,
          }}
        >
          <span>
            {isIdle
              ? '当前状态'
              : `当前焦点 (${focus.source === 'explicit' ? '主动汇报' : '自动推导'})`}
          </span>
          {isIdle ? (
            <span style={{ color: theme.success }}>● 已空闲</span>
          ) : (
            <span style={{ color: theme.accent }}>
              ● {focus.activeToolCount > 0 ? `${focus.activeToolCount} 个工具运行中` : '执行中'}
            </span>
          )}
        </div>
        <div style={{ fontSize: '13px', fontWeight: 600, color: theme.textPrimary }}>
          {isIdle
            ? allStepsDone
              ? '本轮任务已完成'
              : focus.text
                ? '当前无进行中任务'
                : '等待任务开始'
            : focus.text || '任务执行中'}
        </div>
        {isIdle && focus.text && (
          <div style={{ marginTop: '4px', fontSize: '11px', color: theme.textSecondary }}>
            最近阶段：{focus.text}
          </div>
        )}
      </section>

      {/* Checklist */}
      <section
        style={{
          padding: '10px 12px',
          borderRadius: '8px',
          backgroundColor: theme.bgLayer1,
          border: `1px solid ${theme.border}`,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: '8px',
            fontSize: '12px',
            fontWeight: 600,
          }}
        >
          <span>执行步骤</span>
          <span style={{ color: theme.textSecondary, fontWeight: 400 }}>
            {searchQuery
              ? `匹配 ${visibleSteps.length}/${steps.length}`
              : steps.length > 0
                ? `${doneCount}/${steps.length}`
                : '暂无'}
          </span>
        </div>

        {steps.length === 0 ? (
          <div style={{ fontSize: '12px', color: theme.textSecondary }}>
            多步任务（&ge; 3 步）会自动展示实时 Checklist。
          </div>
        ) : visibleSteps.length === 0 ? (
          <div style={{ fontSize: '12px', color: theme.textSecondary }}>
            无匹配步骤
          </div>
        ) : (
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {visibleSteps.map((step, idx) => {
              const glyph = STEP_GLYPH[step.status]
              const isActive = searchQuery !== '' && idx === clampedIdx
              return (
                <li
                  key={`${idx}-${step.title}`}
                  data-progress-match-idx={searchQuery ? idx : undefined}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '8px',
                    fontSize: '12px',
                    padding: isActive ? '2px 6px' : undefined,
                    borderRadius: '4px',
                    backgroundColor: isActive ? 'rgba(245, 165, 36, 0.16)' : undefined,
                    boxShadow: isActive ? `inset 3px 0 0 ${theme.warning}` : undefined,
                    color: step.status === 'done' || step.status === 'skipped' ? theme.textSecondary : theme.textPrimary,
                  }}
                >
                  <span style={{ color: glyph.color, fontWeight: 700, width: '14px', flexShrink: 0 }}>
                    {glyph.icon}
                  </span>
                  <span style={{ flex: 1, lineHeight: 1.4 }}>
                    {searchQuery ? (
                      <HighlightText text={step.title} query={searchQuery} active={isActive} />
                    ) : (
                      step.title
                    )}
                  </span>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {/* Subagents */}
      <section
        style={{
          padding: '10px 12px',
          borderRadius: '8px',
          backgroundColor: theme.bgLayer1,
          border: `1px solid ${theme.border}`,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: '8px',
            fontSize: '12px',
            fontWeight: 600,
          }}
        >
          <span>子代理任务</span>
          <span style={{ color: theme.textSecondary, fontWeight: 400 }}>
            {searchQuery
              ? `匹配 ${visibleSubagents.length}/${subagents.length}`
              : subagents.length}
          </span>
        </div>
        {subagents.length === 0 ? (
          <div style={{ fontSize: '12px', color: theme.textSecondary }}>
            当前会话尚未派生子代理。
          </div>
        ) : visibleSubagents.length === 0 ? (
          <div style={{ fontSize: '12px', color: theme.textSecondary }}>
            无匹配子代理
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {visibleSubagents.map((sub, idx) => {
              const matchIdx = visibleSteps.length + idx
              const isActive = searchQuery !== '' && matchIdx === clampedIdx
              return (
                <div
                  key={sub.taskId}
                  data-progress-match-idx={searchQuery ? matchIdx : undefined}
                  style={{
                    padding: '8px 10px',
                    borderRadius: '6px',
                    backgroundColor: isActive ? 'rgba(245, 165, 36, 0.12)' : theme.bgLayer2,
                    border: `1px solid ${isActive ? theme.warning : theme.border}`,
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
                    <span style={badgeStyle(SUBAGENT_COLOR[sub.status])}>
                      {sub.status} ·{' '}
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
        )}
      </section>
    </div>
  )
})
