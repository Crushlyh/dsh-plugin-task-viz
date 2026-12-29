import type {
  ArtifactKind,
  DshDefineTool,
  DshHostContext,
  DshToolExec,
  ResolvedTaskVizConfig,
  TaskStep,
  UpdateFocusInput,
  UpdateStepsInput,
  WriteArtifactInput,
  WriteArtifactResult,
} from '../shared/types.js'
import { resolveSessionId } from './collectors/subagent-terminal.js'
import { resolveSessionCwd } from './session-cwd.js'
import type { CliReviewPrompt, ReviewGateController } from './gate.js'
import { extractStepTitle, normalizeStepStatus } from './step-utils.js'
import type { TaskVizStore } from './store.js'

const VALID_ARTIFACT_KINDS = new Set<ArtifactKind>([
  'plan',
  'walkthrough',
  'report',
  'diagram',
  'html',
])

function inferArtifactKind(name: string): ArtifactKind {
  if (/\.html?$/i.test(name)) return 'html'
  if (/plan|spec|design|rfc|proposal/i.test(name)) return 'plan'
  if (/walkthrough|guide|demo/i.test(name)) return 'walkthrough'
  if (/diagram|arch|flow|mermaid|\.mmd$/i.test(name)) return 'diagram'
  return 'report'
}

function inferArtifactSummary(name: string, kind: ArtifactKind, content: string): string {
  const clip = (s: string): string => {
    const single = s.replace(/\s+/g, ' ').trim()
    if (!single) return ''
    return single.length <= 120 ? single : `${single.slice(0, 119)}…`
  }

  if (kind === 'html') {
    const titleMatch = content.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
    const fromTitle = titleMatch?.[1] ? clip(titleMatch[1].replace(/<[^>]+>/g, '')) : ''
    if (fromTitle) return fromTitle
    const h1Match = content.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)
    const fromH1 = h1Match?.[1] ? clip(h1Match[1].replace(/<[^>]+>/g, '')) : ''
    if (fromH1) return fromH1
  }

  for (const rawLine of content.split(/\r?\n/)) {
    const cleaned = rawLine
      .trim()
      .replace(/^#{1,6}\s+/, '')
      .replace(/^>\s*/, '')
      .replace(/^[-*]\s+/, '')
      .replace(/[`*_]+/g, '')
    const text = clip(cleaned)
    if (text) return text
  }

  return name
}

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
        isConcurrencySafe: () => true,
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
          await store.ensureHydrated(sessionId, workspaceRoot)
          store.setFocusExplicit(sessionId, text, exec?.turnId, workspaceRoot)
          return { ok: true, focus: text }
        },
      }),
    )

    const offSteps = ctx.tools.register(
      defineTool<UpdateStepsInput, { ok: boolean; count: number }>({
        name: 'update_steps',
        host: 'independent',
        isConcurrencySafe: () => true,
        description:
          'Publish or update the full ordered live checklist (max 12 steps) for multi-step tasks (>= 3 steps). Call again when advancing to each next step (mark finished items "done" and the current item "in_progress"), and mark all completed items "done" before your final reply.',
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
            const rawStep = s as unknown as Record<string, unknown>
            const title = extractStepTitle(rawStep)
            if (!title) {
              throw new Error(`Step at index ${index} requires a non-empty title`)
            }
            const status = normalizeStepStatus(rawStep['status'])
            if (!status) {
              throw new Error(`Invalid step status "${String(rawStep['status'])}" at index ${index}`)
            }
            return { title, status }
          })

          const sessionId = resolveSessionId(exec)
          const workspaceRoot = await resolveSessionCwd(ctx, sessionId, exec)
          await store.ensureHydrated(sessionId, workspaceRoot)
          store.setSteps(sessionId, normalized, 'update_steps', workspaceRoot, exec?.turnId)
          return { ok: true, count: normalized.length }
        },
      }),
    )

    const offArtifact = ctx.tools.register(
      defineTool<WriteArtifactInput, WriteArtifactResult>({
        name: 'write_artifact',
        host: 'independent',
        description:
          'Publish a structured deliverable (plan, walkthrough, report, diagram, or interactive html preview) to the Task Viz Artifacts panel (~/.dsh/artifacts) without cluttering the project Git workspace. Non-blocking by default (requestFeedback: false); set requestFeedback: true only when explicit user sign-off is needed.',
        parameters: {
          name: {
            type: 'string',
            required: true,
            description: 'Safe relative filename, e.g. "implementation_plan.md" or "preview.html".',
          },
          kind: {
            type: 'string',
            enum: ['plan', 'walkthrough', 'report', 'diagram', 'html'],
            description: 'Optional artifact category (auto-inferred from filename when omitted).',
          },
          content: {
            type: 'string',
            required: true,
            description: 'Full artifact content.',
          },
          summary: {
            type: 'string',
            description: 'Optional 1-3 sentence summary shown in the UI (auto-inferred from content heading/title when omitted).',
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
          if (args.kind !== undefined && !VALID_ARTIFACT_KINDS.has(args.kind)) {
            throw new Error(`Invalid artifact kind: ${String(args.kind)}`)
          }
          if (typeof args.content !== 'string') {
            throw new Error('write_artifact requires `content` string')
          }

          const kind: ArtifactKind = args.kind ?? inferArtifactKind(args.name)
          const summary =
            typeof args.summary === 'string' && args.summary.trim()
              ? args.summary.trim()
              : inferArtifactSummary(args.name, kind, args.content)

          const sessionId = resolveSessionId(exec)
          const workspaceRoot = await resolveSessionCwd(ctx, sessionId, exec)
          await store.ensureHydrated(sessionId, workspaceRoot)

          const meta = await store.writeArtifactFile(sessionId, {
            ...args,
            kind,
            summary,
          })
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
