import { useState } from 'react'
import type { DshClientContext, InlineSlotProps } from '../../shared/types.js'
import { ErrorBoundary } from '../components/ErrorBoundary.js'
import { useTaskViz } from '../hooks/useTaskViz.js'
import { theme } from '../theme.js'

export interface InlineDockProps extends InlineSlotProps {
  ctx: DshClientContext
  onOpenOverview: (tab?: 'artifacts') => void
}

function InlineDockBody(props: InlineDockProps) {
  const sessionId = props.sessionId ?? props.session?.id ?? props.session?.sessionId
  const { snapshot } = useTaskViz(sessionId)
  const [expanded, setExpanded] = useState(false)

  if (!snapshot) return null

  const hasFocus = Boolean(snapshot.focus.text)
  const hasSteps = snapshot.steps.length > 0
  const hasPending = Boolean(snapshot.pendingReview)
  const isActive = snapshot.focus.source !== 'idle' || snapshot.focus.activeToolCount > 0
  const hasActiveSubagent = snapshot.subagents.some(
    (s) => s.status === 'running' || s.status === 'waiting',
  )

  if (!hasPending && !isActive && !hasActiveSubagent) {
    return null
  }
  if (!hasFocus && !hasSteps && !hasPending && !hasActiveSubagent) {
    return null
  }

  const doneCount = snapshot.steps.filter((s) => s.status === 'done').length

  return (
    <div
      style={{
        position: 'relative',
        zIndex: 2,
        overflow: 'visible',
        boxSizing: 'border-box',
        width: 'calc(100% - var(--dsh-composer-side-clearance, 16px) * 2)',
        maxWidth: 'var(--dsh-composer-card-max-width, 912px)',
        margin: '0 auto 6px',
        padding: '7px 12px',
        borderRadius: '10px',
        border: `1px solid ${hasPending ? theme.warning : theme.border}`,
        backgroundColor: theme.bgLayer1,
        color: theme.textPrimary,
        fontSize: '12px',
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: 1 }}>
          <span
            style={{
              width: '8px',
              height: '8px',
              borderRadius: '50%',
              flexShrink: 0,
              backgroundColor: hasPending
                ? theme.warning
                : isActive
                  ? theme.accent
                  : theme.success,
            }}
          />
          <span
            style={{
              fontWeight: 500,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {hasPending
              ? `待审阅确认：${snapshot.pendingReview!.artifactName}`
              : snapshot.focus.text || '任务执行进度'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
          {hasSteps && (
            <button
              type="button"
              aria-expanded={expanded}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.stopPropagation()
                setExpanded((v) => !v)
              }}
              style={{
                background: 'transparent',
                border: 'none',
                color: theme.textSecondary,
                cursor: 'pointer',
                fontSize: '11px',
                padding: '2px 4px',
              }}
            >
              步骤 {doneCount}/{snapshot.steps.length} {expanded ? '▲' : '▼'}
            </button>
          )}
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation()
              props.onOpenOverview?.(hasPending ? 'artifacts' : undefined)
            }}
            style={{
              backgroundColor: hasPending ? theme.warningSoft : 'transparent',
              border: `1px solid ${hasPending ? theme.warning : theme.border}`,
              color: hasPending ? theme.warning : theme.textPrimary,
              borderRadius: '6px',
              padding: '3px 9px',
              fontSize: '11px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {hasPending ? '去审阅' : '总览面板'}
          </button>
        </div>
      </div>

      {expanded && hasSteps && (
        <ul
          style={{
            listStyle: 'none',
            margin: 0,
            padding: '4px 0 2px 16px',
            borderTop: `1px solid ${theme.border}`,
            display: 'flex',
            flexDirection: 'column',
            gap: '4px',
          }}
        >
          {snapshot.steps.map((s, idx) => (
            <li
              key={`${idx}-${s.title}`}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                fontSize: '11px',
                color:
                  s.status === 'done' || s.status === 'skipped'
                    ? theme.textSecondary
                    : theme.textPrimary,
              }}
            >
              <span
                style={{
                  color:
                    s.status === 'done'
                      ? theme.success
                      : s.status === 'in_progress'
                        ? theme.accent
                        : s.status === 'failed'
                          ? theme.error
                          : theme.textSecondary,
                }}
              >
                {s.status === 'done'
                  ? '✓'
                  : s.status === 'in_progress'
                    ? '●'
                    : s.status === 'failed'
                      ? '✕'
                      : '○'}
              </span>
              <span>{s.title}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function InlineDock(props: InlineDockProps) {
  return (
    <ErrorBoundary label="InlineDock">
      <InlineDockBody {...props} />
    </ErrorBoundary>
  )
}
