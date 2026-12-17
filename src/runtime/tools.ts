import type {
  ArtifactKind,
  DshDefineTool,
  DshHostContext,
  DshToolExec,
  ResolvedTaskVizConfig,
  StepStatus,
  TaskStep,
  UpdateFocusInput,
  UpdateStepsInput,
  WriteArtifactInput,
  WriteArtifactResult,
} from '../shared/types.js'
import { resolveSessionId } from './collectors/subagent-terminal.js'
import { resolveSessionCwd } from './session-cwd.js'
import type { CliReviewPrompt, ReviewGateController } from './gate.js'
import type { TaskVizStore } from './store.js'

const VALID_STEP_STATUSES = new Set<StepStatus>([
  'pending',
  'in_progress',
  'done',
  'skipped',
  'failed',
])

const VALID_ARTIFACT_KINDS = new Set<ArtifactKind>([
  'plan',
  'walkthrough',
  'report',
  'diagram',
  'html',
])

export function registerTaskVizTools(deps: {
  ctx: DshHostContext
  defineTool: DshDefineTool
  config: ResolvedTaskVizConfig
  store: TaskVizStore
  gate: ReviewGateController
  isInteractiveUiAvailable: () => boolean
  cliPrompt?: CliReviewPrompt
}): void {
  const { ctx, defineTool, config, store, gate, isInteractiveUiAvailable, cliPrompt } = deps

  ctx.effect(() => {
    const offFocus = ctx.tools.register(
      defineTool<UpdateFocusInput, { ok: boolean; focus: string }>({
        name: 'update_focus',
        host: 'independent',
        description:
          'Update the concise live status summary (3-8 words) shown to the user while tool calls are collapsed.',
        parameters: {
          focus: {
            type: 'string',
            required: true,
            description: 'Concise phrase describing the active high-level task phase.',
          },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              ok: { type: 'boolean', required: true },
              focus: { type: 'string', required: true },
            },
          },
          render: (_args, val) => [{ type: 'text', text: `Focus updated: ${val.focus}` }],
        },
        execute: async (args, exec?: DshToolExec) => {
          const text = typeof args?.focus === 'string' ? args.focus.trim() : ''
          if (!text) throw new Error('update_focus requires a non-empty `focus` string')
          const sessionId = resolveSessionId(exec)
          const workspaceRoot = await resolveSessionCwd(ctx, sessionId, exec)
          await store.hydrate(sessionId, workspaceRoot)
          store.setFocusExplicit(sessionId, text, exec?.turnId, workspaceRoot)
          return { ok: true, focus: text }
        },
      }),
    )

    const offSteps = ctx.tools.register(
      defineTool<UpdateStepsInput, { ok: boolean; count: number }>({
        name: 'update_steps',
        host: 'independent',
        description:
          'Publish the full ordered live checklist (max 12 steps) for multi-step tasks (>= 3 steps).',
        parameters: {
          steps: {
            type: 'array',
            required: true,
            description: 'Full ordered list of steps replacing any previous checklist.',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                title: { type: 'string', required: true },
                status: {
                  type: 'string',
                  required: true,
                  enum: ['pending', 'in_progress', 'done', 'skipped', 'failed'],
                },
              },
            },
          },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              ok: { type: 'boolean', required: true },
              count: { type: 'number', required: true },
            },
          },
          render: (_args, val) => [{ type: 'text', text: `Steps updated (${val.count} items).` }],
        },
        execute: async (args, exec?: DshToolExec) => {
          if (!Array.isArray(args?.steps)) {
            throw new Error('update_steps requires a `steps` array')
          }
          if (args.steps.length > config.maxSteps) {
            throw new Error(`update_steps allows at most ${config.maxSteps} steps`)
          }
          const normalized: TaskStep[] = args.steps.map((s, index) => {
            if (!s || typeof s !== 'object') {
              throw new Error(`Invalid step at index ${index}`)
            }
            const title = typeof s.title === 'string' ? s.title.trim() : ''
            if (!title) {
              throw new Error(`Step at index ${index} requires a non-empty title`)
            }
            if (!VALID_STEP_STATUSES.has(s.status)) {
              throw new Error(`Invalid step status "${String(s.status)}" at index ${index}`)
            }
            return { title, status: s.status }
          })

          const sessionId = resolveSessionId(exec)
          const workspaceRoot = await resolveSessionCwd(ctx, sessionId, exec)
          await store.hydrate(sessionId, workspaceRoot)
          store.setSteps(sessionId, normalized, 'update_steps', workspaceRoot)
          return { ok: true, count: normalized.length }
        },
      }),
    )

    const offArtifact = ctx.tools.register(
      defineTool<WriteArtifactInput, WriteArtifactResult>({
        name: 'write_artifact',
        host: 'independent',
        description:
          'Write a structured user-facing deliverable (plan, walkthrough, report, diagram, or html) to ~/.dsh/artifacts and optionally pause for human review.',
        parameters: {
          name: {
            type: 'string',
            required: true,
            description: 'Safe relative filename, e.g. "implementation_plan.md".',
          },
          kind: {
            type: 'string',
            required: true,
            enum: ['plan', 'walkthrough', 'report', 'diagram', 'html'],
            description: 'Artifact category.',
          },
          content: {
            type: 'string',
            required: true,
            description: 'Full artifact content.',
          },
          summary: {
            type: 'string',
            required: true,
            description: '1-3 sentence summary shown in the UI.',
          },
          userFacing: {
            type: 'boolean',
            description: 'Whether to highlight in the UI (default true).',
          },
          requestFeedback: {
            type: 'boolean',
            description: 'Pause and wait for user approval/feedback before proceeding.',
          },
          overwrite: {
            type: 'boolean',
            description: 'Overwrite existing artifact with the same name (default true).',
          },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              artifactId: { type: 'string', required: true },
              path: { type: 'string', required: true },
              approved: { type: 'boolean', required: true },
              feedback: { type: 'string' },
              resolvedBy: { type: 'string' },
            },
          },
          render: (_args, val) => [
            {
              type: 'text',
              text: val.approved
                ? `Artifact saved (${val.path}) and approved.${val.feedback ? ` Feedback: ${val.feedback}` : ''}`
                : `Artifact saved (${val.path}) — user requested changes.${val.feedback ? ` Feedback: ${val.feedback}` : ''}`,
            },
          ],
        },
        execute: async (args, exec?: DshToolExec) => {
          if (!args || typeof args.name !== 'string') {
            throw new Error('write_artifact requires `name`')
          }
          if (!VALID_ARTIFACT_KINDS.has(args.kind)) {
            throw new Error(`Invalid artifact kind: ${String(args.kind)}`)
          }
          if (typeof args.content !== 'string') {
            throw new Error('write_artifact requires `content` string')
          }
          if (typeof args.summary !== 'string' || !args.summary.trim()) {
            throw new Error('write_artifact requires a non-empty `summary`')
          }

          const sessionId = resolveSessionId(exec)
          const workspaceRoot = await resolveSessionCwd(ctx, sessionId, exec)
          await store.hydrate(sessionId, workspaceRoot)

          const meta = await store.writeArtifactFile(sessionId, args)
          if (!meta.requestFeedback) {
            return {
              artifactId: meta.id,
              path: meta.path,
              approved: true,
            }
          }

          const resolution = await gate.requestReview({
            sessionId,
            artifact: meta,
            isInteractiveUiAvailable: isInteractiveUiAvailable(),
            ...(cliPrompt ? { cliPrompt } : {}),
            ...(exec?.signal ? { signal: exec.signal } : {}),
          })

          return {
            artifactId: meta.id,
            path: meta.path,
            approved: resolution.approved,
            ...(resolution.feedback ? { feedback: resolution.feedback } : {}),
            resolvedBy: resolution.resolvedBy,
          }
        },
      }),
    )

    return () => {
      offFocus()
      offSteps()
      offArtifact()
    }
  }, 'dsh-plugin-task-viz: tools')
}
