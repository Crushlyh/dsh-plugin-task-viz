import { basename } from 'node:path'

function pickPath(args?: Record<string, unknown>): string | undefined {
  if (!args) return undefined
  for (const key of ['path', 'file_path', 'filePath', 'target', 'Path', 'cwd']) {
    const val = args[key]
    if (typeof val === 'string' && val.trim() !== '') {
      return basename(val.trim())
    }
  }
  return undefined
}

export function deriveFallbackFocus(toolName: string, args?: Record<string, unknown>): string {
  const lower = toolName.toLowerCase()
  const file = pickPath(args)

  if (lower === 'ops_list_dir' || lower === 'list_dir') {
    return file ? `正在浏览目录 ${file}` : '正在浏览目录结构'
  }
  if (lower === 'ops_status' || lower === 'git_status') {
    return '正在检查工作区状态'
  }
  if (lower === 'ops_read_files') {
    return '正在批量读取文件'
  }
  if (lower === 'ops_batch') {
    return '正在执行批量文件操作'
  }
  if (lower === 'run_code') {
    return '正在执行脚本工具'
  }
  if (lower.includes('read') || lower === 'view_file' || lower === 'cat') {
    return file ? `正在读取 ${file}` : '正在读取项目文件'
  }
  if (lower.includes('todo')) {
    return '正在更新任务步骤'
  }
  if (
    lower.includes('edit') ||
    lower.includes('write') ||
    lower.includes('patch') ||
    lower.includes('replace')
  ) {
    return file ? `正在修改 ${file}` : '正在编辑代码文件'
  }
  if (lower.includes('grep') || lower.includes('search') || lower.includes('glob') || lower.includes('find')) {
    return '正在检索代码库'
  }
  if (
    lower.includes('bash') ||
    lower.includes('pwsh') ||
    lower.includes('shell') ||
    lower.includes('terminal') ||
    lower.includes('command')
  ) {
    return '正在执行终端命令'
  }
  if (lower.includes('web') || lower.includes('browser') || lower.includes('fetch')) {
    return '正在查询外部资料'
  }
  if (lower === 'subagent' || lower.startsWith('subagent_')) {
    return '正在调度子代理任务'
  }
  return `正在执行 ${toolName}`
}
