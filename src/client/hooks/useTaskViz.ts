import { useCallback, useEffect, useRef, useState } from 'react'
import type { ArtifactMeta, SessionVizSnapshot, VizDeltaEvent } from '../../shared/types.js'
import {
  applyDeltaToSnapshot,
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
  const pendingDeltasRef = useRef<VizDeltaEvent[]>([])
  const rafRef = useRef<number | null>(null)
  const microScheduledRef = useRef(false)

  useEffect(() => {
    pendingDeltasRef.current = []
    const cancelFlush = (): void => {
      if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafRef.current)
      }
      rafRef.current = null
      microScheduledRef.current = false
    }

    if (!sessionId) {
      cancelFlush()
      setSnapshot(null)
      setConnected(false)
      return
    }

    const flushPending = (): void => {
      rafRef.current = null
      microScheduledRef.current = false
      const batch = pendingDeltasRef.current
      if (batch.length === 0) return
      pendingDeltasRef.current = []
      setSnapshot((prev) => {
        if (!prev) return prev
        let next = prev
        for (const event of batch) {
          next = applyDeltaToSnapshot(next, event)
        }
        return next
      })
    }

    const scheduleFlush = (): void => {
      if (rafRef.current !== null || microScheduledRef.current) return
      if (typeof requestAnimationFrame === 'function') {
        rafRef.current = requestAnimationFrame(flushPending)
      } else {
        microScheduledRef.current = true
        queueMicrotask(flushPending)
      }
    }

    const sub = subscribeSessionViz(sessionId, {
      onSnapshot: (snap) => {
        pendingDeltasRef.current = []
        cancelFlush()
        setSnapshot(snap)
      },
      onDelta: (event) => {
        pendingDeltasRef.current.push(event)
        scheduleFlush()
      },
      onConnectionChange: setConnected,
    })

    return () => {
      pendingDeltasRef.current = []
      cancelFlush()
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
