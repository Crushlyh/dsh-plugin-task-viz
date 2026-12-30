import { createElement } from 'react'
import type { DshClientContext } from '../shared/types.js'
import { subscribeSessionViz } from './api.js'
import { useTaskViz } from './hooks/useTaskViz.js'
import { HeaderUtility } from './slots/HeaderUtility.js'
import { InlineDock } from './slots/InlineDock.js'
import { OverviewPanel } from './slots/OverviewPanel.js'
import { theme } from './theme.js'

export const name = 'dsh-plugin-task-viz-client'
export const inject = ['slots']

const PLUGIN_REGISTRANT = 'dsh-plugin-task-viz'
const OVERVIEW_TAB_ID = 'dsh-plugin-task-viz:overview'
const OVERVIEW_KIND = 'task-viz'

function OverviewTabTitle(props: { sessionId?: string }) {
  const { snapshot } = useTaskViz(props.sessionId, 'summary', 'badge')
  const hasPending = Boolean(snapshot?.pendingReview)
  return createElement(
    'span',
    { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
    'Task Viz',
    hasPending
      ? createElement('span', {
          style: {
            display: 'inline-block',
            width: '6px',
            height: '6px',
            borderRadius: '50%',
            backgroundColor: theme.warning,
          },
        })
      : null,
  )
}

export function apply(ctx: DshClientContext): void {
  let activeSidebarRight: DshClientContext['sidebarRight'] | undefined

  const openOverview = (initialTab?: 'artifacts', sessionId?: string): void => {
    const right = activeSidebarRight ?? (ctx.get?.('sidebarRight') as DshClientContext['sidebarRight'] | undefined)
    if (!right) return
    right.openTab(OVERVIEW_KIND, {
      ...(initialTab || sessionId
        ? {
            params: {
              ...(sessionId ? { sessionId } : {}),
              ...(initialTab ? { initialTab } : {}),
            },
          }
        : {}),
      revealIfOpened: true,
    })
  }

  // 1. Inline live focus + checklist above composer
  ctx.effect(
    () =>
      ctx.slots.inject('conversation.input.dock', () =>
        ctx.slots.register(
          {
            name: 'conversation.input.dock',
            id: 'dsh-plugin-task-viz:dock',
            order: 10,
            registrant: PLUGIN_REGISTRANT,
            inject: (sessionId: string) => ({
              sessionId,
              ctx,
              onOpenOverview: (tab?: 'artifacts') => openOverview(tab, sessionId),
            }),
          },
          InlineDock,
        ),
      ),
    'dsh-plugin-task-viz: inline dock',
  )

  // 2. Session header utility button
  ctx.effect(
    () =>
      ctx.slots.inject('conversation.session.header.utilities', () =>
        ctx.slots.register(
          {
            name: 'conversation.session.header.utilities',
            id: 'dsh-plugin-task-viz:header',
            order: 90,
            registrant: PLUGIN_REGISTRANT,
            inject: (sessionId: string) => ({
              sessionId,
              onOpenOverview: () => openOverview(undefined, sessionId),
            }),
          },
          HeaderUtility,
        ),
      ),
    'dsh-plugin-task-viz: header utility',
  )

  // 3. Native Right Sidebar tab + title + auto-open on pending review
  const rightHandle = ctx.inject(['sidebarRightTabs', 'sidebarRight'], (scoped) => {
    const tabs = scoped.sidebarRightTabs
    const right = scoped.sidebarRight
    if (!tabs || !right) return

    activeSidebarRight = right

    const offTabType = tabs.register({
      id: OVERVIEW_TAB_ID,
      kind: OVERVIEW_KIND,
      keepMounted: false,
      priority: 'extension',
      title: () => 'Task Viz',
      guide: [
        {
          id: 'task-viz',
          order: 20,
          title: () => 'Task Viz',
          description: () => '任务进度、变更 Diff、交付物审阅与终端监控',
        },
      ],
    })

    const offTabBody = scoped.slots.inject('sidebar.right.pane.tab', () =>
      scoped.slots.register(
        {
          name: 'sidebar.right.pane.tab',
          key: OVERVIEW_TAB_ID,
          registrant: PLUGIN_REGISTRANT,
          inject: (sessionId: string) => ({
            sessionId,
            ctx: scoped,
          }),
        },
        OverviewPanel,
      ),
    )

    const offTabTitle = scoped.slots.inject('sidebar.right.pane.tab.title', () =>
      scoped.slots.register(
        {
          name: 'sidebar.right.pane.tab.title',
          key: OVERVIEW_TAB_ID,
          registrant: PLUGIN_REGISTRANT,
          inject: (sessionId: string) => ({
            sessionId,
          }),
        },
        OverviewTabTitle,
      ),
    )

    let activeReviewId: string | undefined
    let watchedSession: string | undefined
    let currentSub: { dispose(): void } | undefined
    let offMounted: (() => void) | undefined

    const watchSession = (sid: string | undefined): void => {
      if (sid === watchedSession) return
      watchedSession = sid
      activeReviewId = undefined
      currentSub?.dispose()
      currentSub = undefined
      if (!sid) return
      let shouldAutoOpen = true
      currentSub = subscribeSessionViz(sid, {
        view: 'summary',
        defer: true,
        onSnapshot: (snap) => {
          shouldAutoOpen = snap.autoOpenOnReview ?? true
          const nextReviewId = snap.pendingReview?.reviewId
          if (nextReviewId && nextReviewId !== activeReviewId) {
            activeReviewId = nextReviewId
            if (shouldAutoOpen) {
              right.openTab(OVERVIEW_KIND, {
                params: { sessionId: sid, initialTab: 'artifacts' },
                revealIfOpened: true,
              })
            }
          }
        },
        onDelta: (event) => {
          if (event.type === 'review.changed' && event.payload) {
            if (event.payload.reviewId !== activeReviewId) {
              activeReviewId = event.payload.reviewId
              if (shouldAutoOpen) {
                right.openTab(OVERVIEW_KIND, {
                  params: { sessionId: sid, initialTab: 'artifacts' },
                  revealIfOpened: true,
                })
              }
            }
          }
        },
      })
    }

    if (right.mounted) {
      watchSession(right.mounted.getSnapshot())
      offMounted = right.mounted.subscribe(() => {
        watchSession(right.mounted?.getSnapshot())
      })
    }

    return () => {
      activeSidebarRight = undefined
      offMounted?.()
      currentSub?.dispose()
      offTabTitle()
      offTabBody()
      offTabType()
    }
  })

  ctx.effect(() => () => {
    void rightHandle.dispose()
  }, 'dsh-plugin-task-viz: right sidebar handle')
}

export default {
  name,
  inject,
  apply,
}
