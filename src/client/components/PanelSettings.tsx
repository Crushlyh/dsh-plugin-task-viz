import { useEffect, useState } from 'react'
import { callTaskVizApi, firstSnapshotMs } from '../api.js'

const storageKey = 'task-viz.display.v1'
const defaults = { lazy: true, showCounts: true, compact: false }
type Preferences = typeof defaults

export function readPreferences(): Preferences {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey) || '{}')
    return { lazy: data.lazy !== false, showCounts: data.showCounts !== false, compact: data.compact === true }
  } catch { return defaults }
}

interface Stats {
  resident: number
  limit: number
  released: number
  terminalBytes: number
  previewBytes: number
  baselineBytes: number
}

function bytes(value: number) {
  if (value < 1024) return value + ' B'
  return value < 1048576 ? (value / 1024).toFixed(1) + ' KiB' : (value / 1048576).toFixed(2) + ' MiB'
}

function Diagnostics({ sessionId, connected }: { sessionId: string; connected: boolean }) {
  const [stats, setStats] = useState<Stats>()
  const [busy, setBusy] = useState(true)
  const [status, setStatus] = useState('')
  const elapsed = firstSnapshotMs(sessionId)
  async function load(releaseIdle = false, signal?: AbortSignal) {
    setBusy(true)
    setStatus('')
    try {
      const result = await callTaskVizApi<Stats>('diagnostics', { sessionId, releaseIdle }, signal)
      if (signal?.aborted) return
      setStats(result)
      if (releaseIdle) setStatus(result.released ? '已释放 ' + result.released + ' 个空闲会话' : '暂无可释放的会话')
    } catch {
      if (!signal?.aborted) setStatus('无法获取数据，请重试。')
    } finally {
      if (!signal?.aborted) setBusy(false)
    }
  }
  useEffect(() => {
    const request = new AbortController()
    void load(false, request.signal)
    return () => request.abort()
  }, [sessionId])
  return <>
    <div className="tv-heading"><span>性能诊断</span>
      <button type="button" className="tv-link" disabled={busy} onClick={() => void load()}>{busy ? '读取中…' : '刷新'}</button>
    </div>
    <dl className="tv-group tv-stats">
      <div><dt>实时连接</dt><dd>{connected ? '已连接' : '重连中'}</dd></div>
      <div><dt>首个快照耗时</dt><dd>{elapsed === undefined ? '—' : Math.round(elapsed) + ' ms'}</dd></div>
      {stats && <>
        <div><dt>常驻会话 / 目标上限</dt><dd>{stats.resident} / {stats.limit}</dd></div>
        <div><dt>终端输出</dt><dd>{bytes(stats.terminalBytes)}</dd></div>
        <div><dt>文件预览</dt><dd>{bytes(stats.previewBytes)}</dd></div>
        <div><dt>写前原文缓存</dt><dd>{bytes(stats.baselineBytes)}</dd></div>
      </>}
    </dl>
    <p className="tv-note">耗时从订阅到收到首个快照。大小按当前会话的 UTF-8 文本计算，不代表整个 DSH 的内存占用。</p>
    <button type="button" className="tv-link tv-release" disabled={busy || !stats} onClick={() => void load(true)}>释放空闲会话缓存</button>
    <p className="tv-note" role="status">{status || '保留活动会话和所有磁盘记录。'}</p>
  </>
}

export function PanelSettings({ sessionId, preferences, onChange, connected }: {
  sessionId: string
  preferences: Preferences
  onChange: (next: Preferences) => void
  connected: boolean
}) {
  const [temporary, setTemporary] = useState(false)
  const toggle = (key: keyof Preferences) => {
    const next = { ...preferences, [key]: !preferences[key] }
    onChange(next)
    try { localStorage.setItem(storageKey, JSON.stringify(next)) } catch { setTemporary(true) }
  }
  const options = [
    ['lazy', '按需加载', '查看文件、终端或搜索时再获取详细内容。'],
    ['showCounts', '显示标签数量', ''],
    ['compact', '紧凑布局', ''],
  ] as const
  return <>
    <h3 className="tv-heading">显示与加载</h3>
    <div className="tv-group">{options.map(([key, label, tip]) =>
      <label key={key}><span>{label}{tip && <small>{tip}</small>}</span>
        <input className="tv-switch" type="checkbox" role="switch" aria-label={label} checked={preferences[key]} onChange={() => toggle(key)} />
      </label>
    )}</div>
    {temporary && <p className="tv-note">当前环境无法保存偏好，设置仅在本次打开时有效。</p>}
    <Diagnostics sessionId={sessionId} connected={connected} />
  </>
}
