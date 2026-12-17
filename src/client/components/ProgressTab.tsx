import type { SessionVizSnapshot, StepStatus, SubagentStatus } from '../../shared/types.js'
import { filterSteps, filterSubagents } from '../search.js'
import { badgeStyle, theme } from '../theme.js'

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

function formatDuration(startedAt: number, endedAt?: number): string {
  const ms = Math.max(0, (endedAt ?? Date.now()) - startedAt)
  if (ms < 1000) return `${ms}ms`
  const sec = Math.floor(ms / 1000)
  if (sec < 60) return `${sec}s`
  return `${Math.floor(sec / 60)}m ${sec % 60}s`
}

export function ProgressTab({
  snapshot,
  searchQuery = '',
}: {
  snapshot: SessionVizSnapshot
  searchQuery?: string
}) {
  const { focus, steps, subagents } = snapshot
  const visibleSteps = filterSteps(steps, searchQuery)
  const visibleSubagents = filterSubagents(subagents, searchQuery)
  const doneCount = steps.filter((s) => s.status === 'done').length
  const isIdle = focus.source === 'idle' && focus.activeToolCount === 0
  const allStepsDone =
    steps.length > 0 && steps.every((s) => s.status === 'done' || s.status === 'skipped')

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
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
              return (
                <li
                  key={`${idx}-${step.title}`}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '8px',
                    fontSize: '12px',
                    color: step.status === 'done' || step.status === 'skipped' ? theme.textSecondary : theme.textPrimary,
                  }}
                >
                  <span style={{ color: glyph.color, fontWeight: 700, width: '14px', flexShrink: 0 }}>
                    {glyph.icon}
                  </span>
                  <span style={{ flex: 1, lineHeight: 1.4 }}>{step.title}</span>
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
            {visibleSubagents.map((sub) => (
              <div
                key={sub.taskId}
                style={{
                  padding: '8px 10px',
                  borderRadius: '6px',
                  backgroundColor: theme.bgLayer2,
                  border: `1px solid ${theme.border}`,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                  <span style={{ fontSize: '12px', fontWeight: 600 }}>{sub.role}</span>
                  <span style={badgeStyle(SUBAGENT_COLOR[sub.status])}>
                    {sub.status} · {formatDuration(sub.startedAt, sub.endedAt)}
                  </span>
                </div>
                {sub.focus && (
                  <div style={{ marginTop: '4px', fontSize: '11px', color: theme.textSecondary }}>
                    {sub.focus}
                  </div>
                )}
                {sub.error && (
                  <div style={{ marginTop: '4px', fontSize: '11px', color: theme.error }}>
                    {sub.error}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
