// Per-file limits alone allow a large worktree to retain hundreds of MiB.
export const MAX_BASELINE_BYTES = 4 * 1024 * 1024
const MAX_DIFF_BYTES = 2 * 1024 * 1024

export function createPatchBudget(maxPatchBytes: number) {
  let remaining = MAX_DIFF_BYTES
  return (patch: string) => {
    const limit = Math.min(remaining, maxPatchBytes)
    if (!limit) return { patch: '[Session diff preview limit reached]', truncated: true }
    const bytes = Buffer.byteLength(patch)
    if (bytes <= limit) {
      remaining -= bytes
      return { patch, truncated: false }
    }
    const prefix = Buffer.allocUnsafe(limit)
    const length = prefix.write(patch, 'utf8')
    remaining -= limit
    return {
      patch: prefix.toString('utf8', 0, length) + '\n... [diff truncated at ' + length + ' bytes]',
      truncated: true,
    }
  }
}
