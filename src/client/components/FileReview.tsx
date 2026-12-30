import { useMemo, useState } from 'react'
import type { FileDiffEntry } from '../../shared/types.js'
import { canReview, hunkHeaders } from '../file-list.js'
import { callTaskVizApi } from '../api.js'
import { parseDiffLines, type ParsedDiffLine } from '../diff-lines.js'
import { buttonStyle, theme } from '../theme.js'

export function splitRows(patch: string) {
  const rows: Array<[ParsedDiffLine | undefined, ParsedDiffLine | undefined]> = []
  const lines = parseDiffLines(patch)
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    if (line.kind === 'del' || line.kind === 'add') {
      const left = i
      while (lines[i]?.kind === 'del') i++
      const right = i
      while (lines[i]?.kind === 'add') i++
      for (let j = 0; j < Math.max(right - left, i - right); j++) {
        rows.push([left + j < right ? lines[left + j] : undefined, right + j < i ? lines[right + j] : undefined])
      }
    } else {
      if (line.kind !== 'meta') rows.push([line, line])
      i++
    }
  }
  return rows
}

function SideBySide({ patch }: { patch: string }) {
  const rows = useMemo(() => splitRows(patch), [patch])
  const [limit, setLimit] = useState(250)
  return (
    <div style={{ fontFamily: theme.mono, fontSize: 11, borderTop: '1px solid ' + theme.border }}>
      <div style={{ display: 'flex', padding: 7, color: theme.textSecondary }}>
        <span style={{ flex: 1 }}>修改前</span><span style={{ flex: 1 }}>修改后</span>
      </div>
      {rows.slice(0, limit).map((row, i) => (
        <div key={i} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
          {row.map((line, side) => (
            <div key={side} style={{
              minWidth: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', padding: '2px 5px',
              borderLeft: side ? '1px solid ' + theme.border : undefined,
              color: line?.kind === 'hunk' ? theme.accent : theme.textPrimary,
              background: line?.kind === 'add' ? 'rgba(36,171,109,.14)'
                : line?.kind === 'del' ? 'rgba(230,70,70,.12)' : undefined,
            }}>
              <span style={{ color: theme.textSecondary, marginRight: 6 }}>
                {side ? line?.newLine : line?.oldLine}
              </span>
              {line?.kind === 'hunk' ? line.raw : line?.raw.slice(1)}
            </div>
          ))}
        </div>
      ))}
      {limit < rows.length && <button style={buttonStyle()} onClick={() => setLimit(n => n + 250)}>更多行</button>}
    </div>
  )
}

export function FileReview({ sessionId, entry, children, searching }: {
  sessionId: string
  entry: FileDiffEntry
  children: React.ReactNode
  searching: boolean
}) {
  const [view, setView] = useState<'diff' | 'split' | 'file'>('diff')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState<number | 'all' | null>(null)
  const reviewable = canReview(entry)
  const hunks = useMemo(() => reviewable ? hunkHeaders(entry.patch) : [], [entry.patch, reviewable])
  const accepted = entry.accepted ?? []
  const run = async (action: 'accept' | 'undo' | 'read', hunk?: number) => {
    setBusy(true)
    setError('')
    setConfirm(null)
    try {
      const res = await callTaskVizApi<{ text?: string }>('files.review', {
        sessionId, path: entry.path, revision: entry.revision, action, hunk,
      })
      if (action === 'read') {
        setText(res.text ?? '')
        setView('file')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  const controls = (index?: number) => {
    const all = index === undefined
    const done = all ? accepted.length >= Math.max(hunks.length, 1) : accepted.includes(index)
    return done ? <span style={{ color: theme.success }}>已接受</span> : <>
      <button disabled={busy} style={buttonStyle()} onClick={() => void run('accept', index)}>
        {all ? '接受全部' : '接受'}
      </button>
      {(!all || !accepted.length) && <button disabled={busy} style={{ ...buttonStyle(), color: theme.error }}
        onClick={() => setConfirm(index ?? 'all')}>{all ? '撤销文件改动' : '撤销'}</button>}
    </>
  }
  const bar = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 5, padding: '5px 8px', fontSize: 11 } as const
  return <>
    {!searching && <div style={bar}>
      <button style={buttonStyle(view === 'diff')} onClick={() => setView('diff')}>统一</button>
      {!entry.binary && !entry.truncated &&
        <button style={buttonStyle(view === 'split')} onClick={() => setView('split')}>分栏</button>}
      {!entry.binary && entry.status !== 'D' &&
        <button disabled={busy} style={buttonStyle(view === 'file')} onClick={() => void run('read')}>打开文件</button>}
      {reviewable && controls()}
    </div>}
    {entry.conflict && <div style={{ ...bar, color: theme.warning }}>检测到其他修改，已禁用撤销。</div>}
    {reviewable && hunks.length > 1 && !searching && hunks.map((h, i) => (
      <div style={bar} key={i}><code style={{ flex: 1 }}>{h}</code>{controls(i)}</div>
    ))}
    {reviewable && confirm !== null && <div style={{ ...bar, background: theme.warningSoft }}>
      <span>确认{entry.status === 'A' ? '移除本次新增的文件' : confirm === 'all' ? '还原整个文件' : '还原所选变更块'}？会先备份当前内容。</span>
      <button style={buttonStyle()} onClick={() => setConfirm(null)}>取消</button>
      <button style={buttonStyle()} onClick={() => void run('undo', confirm === 'all' ? undefined : confirm)}>确认撤销</button>
    </div>}
    {error && <div role="alert" style={{ ...bar, color: theme.error }}>{error}</div>}
    {searching || view === 'diff' ? children : view === 'split' ? <SideBySide patch={entry.patch} />
      : <pre style={{ overflow: 'auto', maxHeight: 480, padding: 8, fontSize: 11 }}>{text}</pre>}
  </>
}
