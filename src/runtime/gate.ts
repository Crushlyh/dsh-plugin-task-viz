import { randomUUID } from 'node:crypto'
import type {
  ArtifactMeta,
  HeadlessReviewPolicy,
  PendingReviewState,
} from '../shared/types.js'
import type { TaskVizStore } from './store.js'

export interface ReviewResolution {
  approved: boolean
  feedback?: string
  resolvedBy: 'ui' | 'cli' | 'headless_policy'
}

export type CliReviewPrompt = (review: PendingReviewState) => Promise<{
  approved: boolean
  feedback?: string
}>

interface ParkedReview {
  sessionId: string
  artifactId: string
  resolve: (result: ReviewResolution) => void
  reject: (err: Error) => void
  cleanupAbort?: () => void
}

export class ReviewGateController {
  private readonly store: TaskVizStore
  private readonly policy: HeadlessReviewPolicy
  private readonly parked = new Map<string, ParkedReview>()
  private readonly deferredNotices = new Map<string, string[]>()

  constructor(store: TaskVizStore, policy: HeadlessReviewPolicy) {
    this.store = store
    this.policy = policy
  }

  async requestReview(params: {
    sessionId: string
    artifact: ArtifactMeta
    isInteractiveUiAvailable: boolean
    cliPrompt?: CliReviewPrompt
    signal?: AbortSignal
  }): Promise<ReviewResolution> {
    const { sessionId, artifact, isInteractiveUiAvailable, cliPrompt, signal } = params
    const review: PendingReviewState = {
      reviewId: randomUUID(),
      artifactId: artifact.id,
      artifactName: artifact.name,
      kind: artifact.kind,
      summary: artifact.summary,
      createdAt: Date.now(),
    }

    this.store.setPendingReview(sessionId, review)

    if (isInteractiveUiAvailable) {
      if (signal?.aborted) {
        this.store.setPendingReview(sessionId, null)
        this.store.recordArtifactResolution(sessionId, artifact.id, false, 'Aborted before review', 'ui')
        return { approved: false, feedback: 'Aborted before review', resolvedBy: 'ui' }
      }

      return new Promise<ReviewResolution>((resolve, reject) => {
        const onAbort = (): void => {
          const entry = this.parked.get(review.reviewId)
          if (!entry) return
          this.parked.delete(review.reviewId)
          this.store.setPendingReview(sessionId, null)
          this.store.recordArtifactResolution(sessionId, artifact.id, false, 'Review cancelled', 'ui')
          resolve({ approved: false, feedback: 'Review cancelled', resolvedBy: 'ui' })
        }

        signal?.addEventListener('abort', onAbort, { once: true })
        this.parked.set(review.reviewId, {
          sessionId,
          artifactId: artifact.id,
          resolve,
          reject,
          cleanupAbort: () => signal?.removeEventListener('abort', onAbort),
        })
      })
    }

    if (cliPrompt) {
      try {
        const answer = await cliPrompt(review)
        const res: ReviewResolution = {
          approved: answer.approved,
          ...(answer.feedback ? { feedback: answer.feedback } : {}),
          resolvedBy: 'cli',
        }
        this.store.setPendingReview(sessionId, null)
        this.store.recordArtifactResolution(
          sessionId,
          artifact.id,
          res.approved,
          res.feedback,
          'cli',
        )
        return res
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        this.store.setPendingReview(sessionId, null)
        this.store.recordArtifactResolution(sessionId, artifact.id, false, msg, 'cli')
        return { approved: false, feedback: msg, resolvedBy: 'cli' }
      }
    }

    // Headless policy fallback
    const approved = this.policy === 'auto-approve'
    const feedback = approved
      ? 'Auto-approved by headlessReviewPolicy'
      : 'Headless mode cannot approve interactive review gate'
    this.store.setPendingReview(sessionId, null)
    this.store.recordArtifactResolution(sessionId, artifact.id, approved, feedback, 'headless_policy')
    return { approved, feedback, resolvedBy: 'headless_policy' }
  }

  resolveReview(
    sessionId: string,
    reviewId: string,
    approved: boolean,
    feedback?: string,
    resolvedBy: 'ui' | 'cli' = 'ui',
  ): { ok: boolean; deferred: boolean } {
    const cleanFeedback = feedback?.trim() || undefined
    const pending = this.store.getPendingReview(sessionId)
    const entry = this.parked.get(reviewId)

    if (!pending || pending.reviewId !== reviewId || (entry && entry.sessionId !== sessionId)) {
      return { ok: false, deferred: false }
    }

    const artifactId = entry?.artifactId ?? pending!.artifactId
    const artifactName = pending?.artifactName ?? artifactId

    this.store.setPendingReview(sessionId, null)
    this.store.recordArtifactResolution(sessionId, artifactId, approved, cleanFeedback, resolvedBy)

    if (entry) {
      this.parked.delete(reviewId)
      entry.cleanupAbort?.()
      entry.resolve({
        approved,
        ...(cleanFeedback ? { feedback: cleanFeedback } : {}),
        resolvedBy,
      })
      return { ok: true, deferred: false }
    }

    // Process restarted between persist and resolve: queue notice for next agent step.
    const list = this.deferredNotices.get(sessionId) ?? []
    list.push(
      `User ${approved ? 'APPROVED' : 'REQUESTED CHANGES ON'} artifact "${artifactName}"${
        cleanFeedback ? ` with feedback: ${cleanFeedback}` : ''
      }.`,
    )
    this.deferredNotices.set(sessionId, list)
    return { ok: true, deferred: true }
  }

  drainDeferredNotices(sessionId: string): string[] {
    const list = this.deferredNotices.get(sessionId) ?? []
    this.deferredNotices.delete(sessionId)
    return list
  }

  dispose(): void {
    for (const [id, entry] of this.parked) {
      entry.cleanupAbort?.()
      entry.reject(new Error('TaskViz plugin disposed while awaiting review'))
      this.parked.delete(id)
    }
    this.deferredNotices.clear()
  }
}
