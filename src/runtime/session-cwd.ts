import { isAbsolute } from 'node:path'
import type { DshHostContext } from '../shared/types.js'

function pickNonEmptyAbsolute(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined
  const trimmed = val.trim()
  if (!trimmed || !isAbsolute(trimmed)) return undefined
  return trimmed
}

export function extractHintCwd(execOrPayload: unknown): string | undefined {
  const obj = execOrPayload as Record<string, unknown> | undefined
  if (!obj) return undefined

  const agent = obj['agent'] as Record<string, unknown> | undefined
  const session = (obj['session'] ?? agent?.['session']) as Record<string, unknown> | undefined
  const header = session?.['header'] as Record<string, unknown> | undefined
  const ws = session?.['workspace'] as Record<string, unknown> | undefined

  const candidates = [
    obj['cwd'],
    session?.['workspaceRoot'],
    session?.['cwd'],
    header?.['cwd'],
    ws?.['root'],
    ws?.['path'],
    ws?.['cwd'],
    agent?.['workspaceRoot'],
    agent?.['cwd'],
  ]

  for (const c of candidates) {
    const abs = pickNonEmptyAbsolute(c)
    if (abs) return abs
  }
  return undefined
}

export async function resolveSessionCwd(
  ctx: DshHostContext,
  sessionId: string,
  execOrPayload?: unknown,
): Promise<string> {
  const hint = extractHintCwd(execOrPayload)
  const procCwd = process.cwd()

  const wdService = ctx.get?.('workingDirectory') as
    | { get?(session: unknown): string | undefined; defaultDirectory?: string }
    | undefined

  const sessionsService = ctx.get?.('sessions') as
    | { get?(id: string): { header?: { cwd?: string } } | undefined }
    | undefined

  const liveSession = sessionsService?.get?.(sessionId)
  if (liveSession) {
    const liveCwd =
      pickNonEmptyAbsolute(wdService?.get?.(liveSession)) ??
      pickNonEmptyAbsolute(liveSession.header?.cwd)
    if (liveCwd) return liveCwd
  }

  if (hint && hint !== procCwd) {
    return hint
  }

  const persistence = ctx.get?.('sessionPersistence') as
    | { stat?(id: string): Promise<{ header?: { cwd?: string } } | undefined> }
    | undefined

  if (persistence?.stat) {
    try {
      const statRes = await persistence.stat(sessionId)
      const storedCwd = pickNonEmptyAbsolute(statRes?.header?.cwd)
      if (storedCwd) return storedCwd
    } catch {
      // Ignore header read failures
    }
  }

  const defaultDir = pickNonEmptyAbsolute(wdService?.defaultDirectory)
  if (defaultDir) return defaultDir

  return hint ?? procCwd
}
