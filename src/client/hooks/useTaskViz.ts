import { useCallback, useEffect, useRef, useState } from 'react'
import type { ArtifactMeta, SessionVizSnapshot, SnapshotView } from '../../shared/types.js'
import {
  readArtifactContent,
  refreshFilesDiff,
  resolveReviewRequest,
  subscribeSessionViz,
  switchFilesDiffMode,
} from '../api.js'

export interface UseTaskVizResult {
  snapshot: SessionVizSnapshot | null
  connected: boolean
  resolveReview: (reviewId: string, approved: boolean, feedback?: string) => Promise<void>
  setFilesMode: (mode: 'session' | 'workspace') => Promise<void>
  refreshFiles: () => Promise<void>
  readArtifact: (artifactId: string) => Promise<{ meta: ArtifactMeta; content: string }>
}

export function useTaskViz(
  sessionId: string | undefined, view: SnapshotView = 'summary', scope: 'panel' | 'dock' | 'badge' = 'panel',
): UseTaskVizResult {
  const subscription = useRef<ReturnType<typeof subscribeSessionViz>>()
  const [snapshot, setSnapshot] = useState<SessionVizSnapshot | null>(null)
  const [connected, setConnected] = useState(false)
  useEffect(() => {
    setSnapshot(null)
    setConnected(false)
    if (!sessionId) return

    // The shared channel already applied every delta. Keep only its latest state,
    // even when a hidden tab suspends animation frames indefinitely.
    let pending: SessionVizSnapshot | null = null
    let frame: number | undefined
    let fallback: ReturnType<typeof setTimeout> | undefined
    const cancel = () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      if (fallback !== undefined) clearTimeout(fallback)
      frame = fallback = undefined
    }
    const flush = () => {
      cancel()
      if (pending) setSnapshot(pending)
      pending = null
    }
    const sub = subscribeSessionViz(sessionId, {
      view,
      defer: scope !== 'panel',
      onSnapshot: (snap) => {
        cancel()
        pending = null
        setSnapshot(snap)
      },
      onDelta: (event, latest) => {
        if (scope !== 'panel' && event.type !== 'review.changed' &&
            (scope === 'badge' || !['focus.updated', 'steps.updated', 'subagent.upserted'].includes(event.type))) return
        pending = latest
        if (frame !== undefined) return
        if (typeof requestAnimationFrame === 'function') {
          frame = requestAnimationFrame(flush)
          // A hidden Electron window can pause animation frames after an action.
          fallback = setTimeout(flush, 1000)
        } else flush()
      },
      onConnectionChange: scope === 'panel' ? setConnected : undefined,
    })
    subscription.current = sub

    return () => {
      pending = null
      cancel()
      subscription.current = undefined
      sub.dispose()
    }
  }, [sessionId, scope])
  useEffect(() => { subscription.current?.setView(view) }, [view])

  const resolveReview = useCallback(
    async (reviewId: string, approved: boolean, feedback?: string) => {
      if (!sessionId) return
      await resolveReviewRequest(sessionId, reviewId, approved, feedback)
    },
    [sessionId],
  )

  const setFilesMode = useCallback(
    async (mode: 'session' | 'workspace') => {
      if (!sessionId) return
      const res = await switchFilesDiffMode(sessionId, mode)
      setSnapshot((prev) =>
        prev?.sessionId === sessionId && prev.fileCount === undefined
          ? {
              ...prev,
              files: {
                ...prev.files,
                mode: res.mode,
                entries: res.entries,
                updatedAt: res.updatedAt,
              },
            }
          : prev,
      )
    },
    [sessionId],
  )

  const refreshFiles = useCallback(async () => {
    if (!sessionId) return
    const entries = await refreshFilesDiff(sessionId)
    setSnapshot((prev) =>
      prev?.sessionId === sessionId && prev.fileCount === undefined
        ? {
            ...prev,
            files: {
              ...prev.files,
              entries,
              updatedAt: Date.now(),
            },
          }
        : prev,
    )
  }, [sessionId])

  const readArtifact = useCallback(
    async (artifactId: string) => {
      if (!sessionId) throw new Error('No active sessionId')
      return readArtifactContent(sessionId, artifactId)
    },
    [sessionId],
  )

  return {
    snapshot: snapshot?.sessionId === sessionId ? snapshot : null,
    connected: connected && snapshot?.sessionId === sessionId,
    resolveReview,
    setFilesMode,
    refreshFiles,
    readArtifact,
  }
}
