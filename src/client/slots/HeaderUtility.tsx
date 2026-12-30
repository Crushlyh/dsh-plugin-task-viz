import { useState } from 'react'
import type { InlineSlotProps } from '../../shared/types.js'
import { ErrorBoundary } from '../components/ErrorBoundary.js'
import { useTaskViz } from '../hooks/useTaskViz.js'
import { theme } from '../theme.js'

export interface HeaderUtilityProps extends InlineSlotProps {
  onOpenOverview: () => void
}

function HeaderUtilityBody(props: HeaderUtilityProps) {
  const sessionId = props.sessionId ?? props.session?.id ?? props.session?.sessionId
  const { snapshot } = useTaskViz(sessionId, 'summary', 'badge')
  const hasPending = Boolean(snapshot?.pendingReview)
  const [hovered, setHovered] = useState(false)

  return (
    <button
      type="button"
      title="打开 Task Viz 任务总览面板"
      onClick={() => props.onOpenOverview?.()}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '5px',
        height: '28px',
        padding: '0 8px',
        borderRadius: '6px',
        border: hasPending ? `1px solid ${theme.warning}` : '1px solid transparent',
        backgroundColor: hasPending
          ? theme.warningSoft
          : hovered
            ? theme.interactiveHover
            : 'transparent',
        color: hasPending
          ? theme.warning
          : hovered
            ? theme.textPrimary
            : theme.textSecondary,
        fontSize: '12px',
        fontWeight: 500,
        cursor: 'pointer',
        transition: 'background-color 150ms ease, color 150ms ease',
      }}
    >
      <span>Task Viz</span>
      {hasPending && (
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
}

export function HeaderUtility(props: HeaderUtilityProps) {
  return (
    <ErrorBoundary label="HeaderUtility">
      <HeaderUtilityBody {...props} />
    </ErrorBoundary>
  )
}
