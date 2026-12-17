import { createInterface } from 'node:readline/promises'
import type { PendingReviewState, VizDeltaEvent } from '../shared/types.js'
import type { CliReviewPrompt } from '../runtime/gate.js'
import type { TaskVizStore } from '../runtime/store.js'

export function createCliDegrader(
  store: TaskVizStore,
  options?: { isInteractiveUiAvailable?: () => boolean },
): {
  dispose: () => void
  cliPrompt?: CliReviewPrompt
} {
  let lastFocusText = ''
  let lastLogAt = 0

  const unsubscribe = store.subscribeAll((event: VizDeltaEvent) => {
    if (options?.isInteractiveUiAvailable?.()) return

    const now = Date.now()
    if (event.type === 'focus.updated') {
      const text = event.payload.text
      if (!text || text === lastFocusText || now - lastLogAt < 400) return
      lastFocusText = text
      lastLogAt = now
      process.stderr.write(`[task-viz] ${text}\n`)
    } else if (event.type === 'steps.updated') {
      const done = event.payload.steps.filter((s) => s.status === 'done').length
      const total = event.payload.steps.length
      if (total > 0) {
        process.stderr.write(`[task-viz] steps ${done}/${total}\n`)
      }
    } else if (event.type === 'artifact.upserted' && event.payload.userFacing) {
      process.stderr.write(`[task-viz] artifact saved: ${event.payload.path}\n`)
    }
  })

  const canPromptTty = Boolean(process.stdin?.isTTY && process.stdout?.isTTY)
  const cliPrompt: CliReviewPrompt | undefined = canPromptTty
    ? async (review: PendingReviewState) => {
        const rl = createInterface({ input: process.stdin, output: process.stdout })
        try {
          process.stderr.write(
            `\n[task-viz] Artifact "${review.artifactName}" requests review:\n${review.summary}\n`,
          )
          const ans = (await rl.question('Approve and proceed? [y/N]: ')).trim().toLowerCase()
          const approved = ans === 'y' || ans === 'yes'
          const feedback = (await rl.question('Optional feedback (Enter to skip): ')).trim()
          return {
            approved,
            ...(feedback ? { feedback } : {}),
          }
        } finally {
          rl.close()
        }
      }
    : undefined

  return {
    dispose: unsubscribe,
    ...(cliPrompt ? { cliPrompt } : {}),
  }
}
