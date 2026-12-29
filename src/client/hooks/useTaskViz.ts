import { useCallback, useEffect, useState } from 'react'
import type { ArtifactMeta, SessionVizSnapshot } from '../../shared/types.js'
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

export function useTaskViz(sessionId: string | undefined): UseTaskVizResult {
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
    const flush = () => {
      frame = undefined
      if (pending) setSnapshot(pending)
      pending = null
    }
    const sub = subscribeSessionViz(sessionId, {
      onSnapshot: (snap) => {
        pending = null
        setSnapshot(snap)
      },
      onDelta: (_, latest) => {
        pending = latest
        if (frame !== undefined) return
        if (typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(flush)
        else flush()
      },
      onConnectionChange: setConnected,
    })

    return () => {
      pending = null
      if (frame !== undefined) cancelAnimationFrame(frame)
      sub.dispose()
    }
  }, [sessionId])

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
        prev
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
      prev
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
    snapshot,
    connected,
    resolveReview,
    setFilesMode,
    refreshFiles,
    readArtifact,
  }
}
