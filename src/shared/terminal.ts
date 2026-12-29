import type { TerminalCommandEntry } from './types.js'

export const MAX_TERMINAL_ENTRIES = 80

export function withoutOutput(entry: TerminalCommandEntry): TerminalCommandEntry {
  return {
    ...entry,
    stdout: [],
    stderr: [],
    truncatedStdoutLines: entry.truncatedStdoutLines + entry.stdout.length,
    truncatedStderrLines: entry.truncatedStderrLines + entry.stderr.length,
  }
}
