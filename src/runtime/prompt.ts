import type { DshHostContext, ResolvedTaskVizConfig } from '../shared/types.js'
import { resolveSessionId } from './collectors/subagent-terminal.js'
import type { ReviewGateController } from './gate.js'

const TASK_VIZ_RULES = `## Task Viz (Optional UI Helpers)
- \`update_focus\`, \`update_steps\`, and \`write_artifact\` are **optional** UI progress helpers. Use them only when they are already directly available in your active tool list; if absent, skip them silently.
- **Never** alter your task strategy, add extra tool rounds, search for missing viz tools, or spawn subagents just to report progress.
- When directly available on multi-step tasks (>= 3 steps), you may call \`update_focus\` (3-8 word phrase) or \`update_steps\` (full ordered list, <= 12 items) alongside your normal tool calls. If you start a checklist with \`update_steps\`, update it again as each step completes (mark finished steps \`done\`, current step \`in_progress\`) and mark completed items \`done\` before your final reply.
- **Non-blocking Artifacts (\`requestFeedback: false\`, default)**: When producing a substantial deliverable that reads better in the side panel without cluttering the project Git repo—such as a multi-file implementation \`plan\`, research/audit \`report\`, completed-work \`walkthrough\`, architecture \`diagram\`, or interactive \`html\` preview—prefer calling \`write_artifact\` and keeping your chat reply concise instead of pasting the whole document inline.
- **Review gate (\`requestFeedback: true\`)**: Use only when explicit human sign-off is needed before high-risk changes or when the user asks to review a plan first.`

export function registerPromptSection(
  ctx: DshHostContext,
  config: ResolvedTaskVizConfig,
  gate: ReviewGateController,
): void {
  if (!config.enablePromptHook || !ctx.systemPrompt) return

  // Place late in the prompt (just before UI deliverable hints at 9000) so it does not
  // compete with core planning, tool-selection, or agent-team instructions.
  const sectionOrder = 8900

  ctx.effect(
    () =>
      ctx.systemPrompt!.section({
        name: 'task-viz:rules',
        order: sectionOrder,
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
