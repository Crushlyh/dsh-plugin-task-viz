import type { StepStatus } from '../shared/types.js'

const STATUS_ALIASES = new Map<string, StepStatus>([
  ['done', 'done'],
  ['completed', 'done'],
  ['complete', 'done'],
  ['finished', 'done'],
  ['success', 'done'],
  ['succeeded', 'done'],
  ['passed', 'done'],
  ['in_progress', 'in_progress'],
  ['inprogress', 'in_progress'],
  ['running', 'in_progress'],
  ['active', 'in_progress'],
  ['working', 'in_progress'],
  ['doing', 'in_progress'],
  ['started', 'in_progress'],
  ['current', 'in_progress'],
  ['pending', 'pending'],
  ['todo', 'pending'],
  ['queued', 'pending'],
  ['waiting', 'pending'],
  ['not_started', 'pending'],
  ['open', 'pending'],
  ['unstarted', 'pending'],
  ['skipped', 'skipped'],
  ['cancelled', 'skipped'],
  ['canceled', 'skipped'],
  ['ignored', 'skipped'],
  ['omitted', 'skipped'],
  ['failed', 'failed'],
  ['fail', 'failed'],
  ['error', 'failed'],
  ['errored', 'failed'],
])

const DEFAULT_TITLE_KEYS: readonly string[] = [
  'title',
  'content',
  'text',
  'subject',
  'label',
  'description',
]

export function normalizeStepStatus(raw: unknown): StepStatus | null {
  if (typeof raw !== 'string') return null
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_')
  if (!key) return null
  return STATUS_ALIASES.get(key) ?? null
}

export function extractStepTitle(
  rec: Record<string, unknown>,
  preferredKeys: readonly string[] = DEFAULT_TITLE_KEYS,
): string {
  for (const key of preferredKeys) {
    const val = rec[key]
    if (typeof val === 'string' && val.trim() !== '') {
      return val.trim()
    }
  }
  return ''
}
