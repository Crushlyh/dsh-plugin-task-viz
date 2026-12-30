import type { SubagentNode, VizDeltaEvent } from './types.js'

export interface ActivityItem {
  seq: number
  at: number
  text: string
  failed?: boolean
}

export interface RunActivity {
  startedAt: number
  endedAt?: number
  commands: number
  failures: number
  timeline: ActivityItem[]
}

export function updateActivity(
  prev: RunActivity | undefined, event: VizDeltaEvent, at: number,
): RunActivity | undefined {
  let text = ''
  let failed = false
  let command = false
  let ended = false
  let started = false
  switch (event.type) {
    case 'focus.updated':
      ended = event.payload.source === 'idle'
      if (ended && (!prev || prev.endedAt)) return prev
      started = !ended
      text = ended ? '本轮结束' : event.payload.text
      break
    case 'counts.updated':
    case 'terminal.command.upserted': {
      if (event.type === 'counts.updated' && event.payload.fileCount !== undefined) {
        text = '变更列表 · ' + event.payload.fileCount + ' 个文件'
        break
      }
      const e = event.type === 'counts.updated' ? event.payload.command : event.payload.entry
      if (!e) return prev
      command = e.status !== 'running'
      failed = command && e.status !== 'completed'
      text = (failed ? '命令失败' : command ? '命令完成' : '执行命令') + ' · ' + e.toolName
      break
    }
    case 'steps.updated': {
      const steps = event.payload.steps
      if (!steps.length) return prev
      started = true
      text = '已完成 ' + steps.filter(s => s.status === 'done').length + '/' + steps.length + ' 步'
      break
    }
    case 'artifact.upserted':
      text = '产物 · ' + event.payload.name
      break
    case 'review.changed':
      text = event.payload ? '等待审阅' : '审阅结束'
      break
    case 'subagent.upserted':
      failed = event.payload.status === 'failed'
      text = event.payload.role + ' · ' + event.payload.status
      break
    case 'files.updated':
      text = '变更列表 · ' + event.payload.entries.length + ' 个文件'
      break
    default: return prev
  }
  if (!text) return prev
  const run: RunActivity = !prev || (started && prev.endedAt)
    ? { startedAt: at, commands: 0, failures: 0, timeline: [] } : prev
  const label = text.slice(0, 140)
  if (event.type === 'focus.updated' && !ended && run.timeline.at(-1)?.text === label) return run
  return {
    ...run,
    ...(ended ? { endedAt: at } : {}),
    commands: run.commands + Number(command),
    failures: run.failures + Number(command && failed),
    timeline: [...run.timeline.slice(-99), { seq: event.seq, at, text: label, failed }],
  }
}

export function pruneAgents(nodes: SubagentNode[]) {
  while (nodes.length > 100) {
    const index = nodes.findIndex(a => a.status !== 'running' && a.status !== 'waiting')
    if (index < 0) break
    nodes.splice(index, 1)
  }
  return nodes
}

export function agentTree(nodes: SubagentNode[]) {
  const seen = new Set<SubagentNode>()
  const rows: { node: SubagentNode; depth: number }[] = []
  const children = new Map<string, SubagentNode[]>()
  const parents = new Set(nodes.map(n => n.childSessionId).filter(Boolean))
  for (const n of nodes) {
    const group = children.get(n.parentSessionId) ?? []
    group.push(n)
    children.set(n.parentSessionId, group)
  }
  function visit(node: SubagentNode, depth: number) {
    if (seen.has(node)) return
    seen.add(node)
    rows.push({ node, depth })
    if (node.childSessionId) {
      for (const child of children.get(node.childSessionId) ?? []) visit(child, depth + 1)
    }
  }
  for (const n of nodes) if (!parents.has(n.parentSessionId)) visit(n, 0)
  for (const n of nodes) visit(n, 0)
  return rows
}
