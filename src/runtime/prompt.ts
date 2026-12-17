import type { DshHostContext, ResolvedTaskVizConfig } from '../shared/types.js'
import { resolveSessionId } from './collectors/subagent-terminal.js'
import type { ReviewGateController } from './gate.js'

const TASK_VIZ_RULES = `## Task Progress Visualization Rules
- **Parallel calls only**: Always call \`update_focus\` / \`update_steps\` in parallel with your first business tool call of a phase—never emit a turn that only updates UI state.
- **When to use \`update_steps\`**: Use for tasks with >= 3 distinct steps. Skip for simple Q&A or 1-2 step edits. Always send the full ordered list (<= 12 items), keeping active items \`in_progress\`. Mark all \`done\` before your final reply.
- **When to use \`update_focus\`**: Use a concise 3-8 word phrase describing the current phase goal whenever starting a multi-tool phase or switching phases.
- **Artifacts & Review Gate**: For major architectural plans or risky multi-file refactors, call \`write_artifact\` (\`kind: "plan"\`, \`requestFeedback: true\`) and wait for user approval before editing code.
- **PTC / dsh-ops compatibility**: If \`update_focus\`, \`update_steps\`, or \`write_artifact\` are not directly listed in your active tool schemas (e.g. under \`dsh-ops\` PTC mode), reveal them first via \`ops_discover_tool\` / \`ops_discover_tools\` or invoke \`await tools.update_focus(...)\` / \`await tools.update_steps(...)\` / \`await tools.write_artifact(...)\` inside \`run_code\`.`

export function registerPromptSection(
  ctx: DshHostContext,
  config: ResolvedTaskVizConfig,
  gate: ReviewGateController,
): void {
  if (!config.enablePromptHook || !ctx.systemPrompt) return

  const baseOrder =
    typeof ctx.systemPrompt.getSectionOrder === 'function'
      ? ctx.systemPrompt.getSectionOrder('PLAN_POLICY')
      : 500

  ctx.effect(
    () =>
      ctx.systemPrompt!.section({
        name: 'task-viz:rules',
        order: baseOrder + 5,
        text: (context: unknown) => {
          const sessionId = resolveSessionId(context)
          const notices = gate.drainDeferredNotices(sessionId)
          if (notices.length === 0) return TASK_VIZ_RULES
          return `${TASK_VIZ_RULES}\n\n## Deferred Artifact Review Decisions\n${notices.map((n) => `- ${n}`).join('\n')}`
        },
      }),
    'dsh-plugin-task-viz: system prompt section',
  )
}
