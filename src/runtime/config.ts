import { homedir } from 'node:os'
import { resolve } from 'node:path'
import type { ResolvedTaskVizConfig, TaskVizConfig } from '../shared/types.js'

export const DEFAULT_CONFIG: ResolvedTaskVizConfig = Object.freeze({
  baseDir: process.env.DSH_HOME ? resolve(process.env.DSH_HOME) : resolve(homedir(), '.dsh'),
  maxSteps: 12,
  diffDebounceMs: 300,
  snapshotDebounceMs: 600,
  maxPatchBytes: 200 * 1024,
  maxSnapshotBytes: 512 * 1024,
  terminalMaxLines: 500,
  terminalMaxBytes: 200 * 1024,
  headlessReviewPolicy: 'fail-fast',
  autoOpenOnReview: true,
  enablePromptHook: true,
})

function positiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : fallback
}

function nonNegativeInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : fallback
}

export function normalizeConfig(raw?: TaskVizConfig): ResolvedTaskVizConfig {
  const cfg = raw && typeof raw === 'object' ? raw : {}
  return {
    baseDir:
      typeof cfg.baseDir === 'string' && cfg.baseDir.trim() !== ''
        ? resolve(cfg.baseDir.trim())
        : DEFAULT_CONFIG.baseDir,
    maxSteps: positiveInt(cfg.maxSteps, DEFAULT_CONFIG.maxSteps),
    diffDebounceMs: nonNegativeInt(cfg.diffDebounceMs, DEFAULT_CONFIG.diffDebounceMs),
    snapshotDebounceMs: nonNegativeInt(cfg.snapshotDebounceMs, DEFAULT_CONFIG.snapshotDebounceMs),
    maxPatchBytes: positiveInt(cfg.maxPatchBytes, DEFAULT_CONFIG.maxPatchBytes),
    maxSnapshotBytes: positiveInt(cfg.maxSnapshotBytes, DEFAULT_CONFIG.maxSnapshotBytes),
    terminalMaxLines: positiveInt(cfg.terminalMaxLines, DEFAULT_CONFIG.terminalMaxLines),
    terminalMaxBytes: positiveInt(cfg.terminalMaxBytes, DEFAULT_CONFIG.terminalMaxBytes),
    headlessReviewPolicy:
      cfg.headlessReviewPolicy === 'auto-approve' ? 'auto-approve' : DEFAULT_CONFIG.headlessReviewPolicy,
    autoOpenOnReview: cfg.autoOpenOnReview ?? DEFAULT_CONFIG.autoOpenOnReview,
    enablePromptHook: cfg.enablePromptHook ?? DEFAULT_CONFIG.enablePromptHook,
  }
}
