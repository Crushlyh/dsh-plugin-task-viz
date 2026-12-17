import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { DshDefineTool, DshHostContext } from './shared/types.js'
import { DEFAULT_CONFIG, PLUGIN_NAME, createTaskVizApply } from './runtime/plugin.js'

export * from './shared/types.js'
export { PLUGIN_NAME, DEFAULT_CONFIG, createTaskVizApply }

export const name = PLUGIN_NAME
export const inject = ['tools', 'systemPrompt']

export const Config = z.object({
  baseDir: z.string().default(DEFAULT_CONFIG.baseDir),
  maxSteps: z.number().default(DEFAULT_CONFIG.maxSteps),
  diffDebounceMs: z.number().default(DEFAULT_CONFIG.diffDebounceMs),
  snapshotDebounceMs: z.number().default(DEFAULT_CONFIG.snapshotDebounceMs),
  maxPatchBytes: z.number().default(DEFAULT_CONFIG.maxPatchBytes),
  maxSnapshotBytes: z.number().default(DEFAULT_CONFIG.maxSnapshotBytes),
  terminalMaxLines: z.number().default(DEFAULT_CONFIG.terminalMaxLines),
  terminalMaxBytes: z.number().default(DEFAULT_CONFIG.terminalMaxBytes),
  headlessReviewPolicy: z.union(['fail-fast', 'auto-approve']).default(DEFAULT_CONFIG.headlessReviewPolicy),
  autoOpenOnReview: z.boolean().default(DEFAULT_CONFIG.autoOpenOnReview),
  enablePromptHook: z.boolean().default(DEFAULT_CONFIG.enablePromptHook),
})

const rawApply = createTaskVizApply({ defineTool: defineTool as unknown as DshDefineTool })

export function apply(ctx: DshHostContext, config?: Record<string, unknown>): void {
  rawApply(ctx, config)
}

export default {
  name,
  inject,
  Config,
  apply,
}
