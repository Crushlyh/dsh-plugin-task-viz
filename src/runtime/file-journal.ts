import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { sanitizeSessionId } from './store.js'

export interface Baseline {
  text: string
  binary: boolean
  omitted?: boolean
}
export interface FileRecord {
  before: Baseline | null
  revision?: string
  afterHash?: string
  conflict?: boolean
  accepted?: number[]
}

export function digest(text: string | null): string {
  return createHash('sha256').update(text === null ? 'absent' : 'text:' + text).digest('hex')
}

export function checkedPath(root: string, path: string): string {
  const target = resolve(root, path)
  const rel = relative(root, target)
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel.toLowerCase().split(/[\\/]/).includes('.git')) {
    throw new Error('文件不在可审阅的工作区内')
  }
  return target
}

export async function readLocal(root: string, path: string, limit: number): Promise<Baseline | null> {
  const target = checkedPath(root, path)
  try {
    const info = await lstat(target)
    if (!info.isFile() || info.isSymbolicLink() || info.size > limit) {
      return { text: '', binary: false, omitted: true }
    }
    checkedPath(await realpath(root), await realpath(target))
    const bytes = await readFile(target)
    const text = bytes.toString('utf8')
    if (bytes.includes(0) || !Buffer.from(text).equals(bytes)) return { text: '', binary: true }
    return { text, binary: false }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    return { text: '', binary: false, omitted: true }
  }
}

// Keep file bodies outside the socket snapshot. Load only the file currently compared.
export class FileJournal {
  private readonly writers = new Map<string, Promise<void>>()
  constructor(private readonly baseDir: string) {}

  key(session: string, root: string, path: string) {
    return join(this.baseDir, 'task-viz', 'baselines', sanitizeSessionId(session),
      digest(checkedPath(root, path)) + '.json')
  }

  async read(key: string): Promise<FileRecord | undefined> {
    try {
      return JSON.parse(await readFile(key, 'utf8')) as FileRecord
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  }

  async update(key: string, edit: (record?: FileRecord) => Promise<FileRecord | undefined>) {
    const previous = this.writers.get(key)
    const next = (async () => {
      await previous?.catch(() => {})
      const record = await edit(await this.read(key))
      if (!record) return
      await mkdir(resolve(key, '..'), { recursive: true, mode: 0o700 })
      const temp = key + '.' + randomUUID() + '.tmp'
      await writeFile(temp, JSON.stringify(record), { mode: 0o600, flag: 'wx' })
      await rename(temp, key)
    })()
    this.writers.set(key, next)
    try {
      await next
    } finally {
      if (this.writers.get(key) === next) this.writers.delete(key)
    }
  }
}
