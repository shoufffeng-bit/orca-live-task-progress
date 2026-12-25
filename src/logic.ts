import type { TaskKind, TaskStatus, TaskVariant, TaskView, PluginSettings } from './protocol'

export const DEFAULT_SETTINGS: PluginSettings = {
  appearAfterMs: 0,
  requireEstimate: false,
  suggestEstimate: true
}

export interface CallInfo {
  kind: TaskKind
  title: string
  fullTitle: string
  command: string
  description: string
  estimateSeconds?: number
  timeoutMs?: number
  runInBackground: boolean
}

export interface TaskRecord {
  id: string
  callId?: string
  inputKey?: string
  agent: string
  workspaceId: string | null
  terminalId?: string
  tool: string
  kind: TaskKind
  title: string
  fullTitle: string
  command: string
  description: string
  startedAt: number
  estimateSeconds?: number
  timeoutMs?: number
  background: boolean
  detached: boolean
  status: TaskStatus
  statusChangedAt?: number
  output: string
  chat?: boolean
}

export interface DownloadProgress {
  percent?: number
  estimateTotal?: number
  stalled?: number
  progressText?: string
}

const UNITS = '小时|分钟|分|秒钟|秒|hours?|minutes?|mins?|min|seconds?|secs?|sec|hrs?|h|m|s'
const CHINESE_ETA = new RegExp(
  `(?:预计|预估|估计)(?:耗时|时间|需要)?\\s*[约大概大约~≈:]?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:(?:-|–|—|~|到|至)\\s*(\\d+(?:\\.\\d+)?)\\s*)?(${UNITS})(?![a-z])`,
  'i'
)
const ENGLISH_ETA = new RegExp(
  `(?:^|[^a-z])(?:eta|est\\.?|estimate)\\s*[~≈:]?\\s*(?:about\\s+|around\\s+)?(\\d+(?:\\.\\d+)?)\\s*(?:(?:-|–|—|~|to)\\s*(\\d+(?:\\.\\d+)?)\\s*)?(${UNITS})(?![a-z])`,
  'i'
)
const TAIL_SECONDS = /^\s*(\d+(?:\.\d+)?)\s*(秒钟|秒|seconds?|secs?|sec|s)(?![a-z])/i
const TAIL_MINUTES = /^\s*(\d+(?:\.\d+)?)\s*(分钟|分|minutes?|mins?|m)(?![a-z])/i

function unitSeconds(unit: string): number | undefined {
  const value = unit.toLowerCase()
  if (value === '小时' || value === 'h' || value === 'hr' || value === 'hrs' || value === 'hour' || value === 'hours') return 3600
  if (value === '分钟' || value === '分' || value === 'm' || value === 'min' || value === 'mins' || value === 'minute' || value === 'minutes') return 60
  if (value === '秒钟' || value === '秒' || value === 's' || value === 'sec' || value === 'secs' || value === 'second' || value === 'seconds') return 1
  return undefined
}

export function parseEstimateSeconds(text: unknown): number | undefined {
  if (typeof text !== 'string' || text === '') return undefined
  let match = CHINESE_ETA.exec(text)
  if (match === null) match = ENGLISH_ETA.exec(text)
  if (match === null) return undefined
  const multiplier = unitSeconds(match[3])
  if (multiplier === undefined) return undefined
  const first = Number(match[1])
  const second = match[2] !== undefined ? Number(match[2]) : first
  if (!Number.isFinite(first) || !Number.isFinite(second)) return undefined
  let seconds = Math.max(first, second) * multiplier
  let rest = text.slice(match.index + match[0].length)
  const minutes = multiplier === 3600 ? TAIL_MINUTES.exec(rest) : null
  if (minutes !== null) {
    seconds += Number(minutes[1]) * 60
    rest = rest.slice(minutes[0].length)
  }
  const tail = TAIL_SECONDS.exec(rest)
  if (tail !== null) {
    const extra = Number(tail[1])
    if (Number.isFinite(extra)) seconds += extra
  }
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined
  return seconds
}

function waitSeconds(amount: string, unit: string): number | undefined {
  const value = Number(amount)
  if (!Number.isFinite(value) || value <= 0) return undefined
  const key = unit.toLowerCase()
  if (key === 'ms' || key === '毫秒' || key === 'millisecond' || key === 'milliseconds') return value / 1000
  if (key === 's' || key === 'sec' || key === 'secs' || key === 'second' || key === 'seconds' || key === '秒' || key === '秒钟') return value
  if (key === 'm' || key === 'min' || key === 'mins' || key === 'minute' || key === 'minutes' || key === '分钟' || key === '分') return value * 60
  return undefined
}

export function parseWaitSeconds(text: unknown): number | undefined {
  if (typeof text !== 'string') return undefined
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  const sleep = /^sleep\s+(\d+(?:\.\d+)?)$/i.exec(trimmed)
  if (sleep !== null) return waitSeconds(sleep[1], 's')
  let match = /^(?:wait|等待|sleep)(?:\s+for)?[\s:：]*(\d+(?:\.\d+)?)\s*(milliseconds?|毫秒|ms|seconds?|secs?|sec|s|minutes?|mins?|min|m|秒|秒钟|分钟|分)\s*[。.!！]?$/i.exec(trimmed)
  if (match !== null) {
    const seconds = waitSeconds(match[1], match[2])
    if (seconds !== undefined) return seconds
  }
  match = /^Start-Sleep(?:\s+-(milliseconds?|ms|seconds?|sec|s))?\s+(\d+(?:\.\d+)?)\s*$/i.exec(trimmed)
  if (match !== null) {
    const seconds = waitSeconds(match[2], match[1] ?? 's')
    if (seconds !== undefined) return seconds
  }
  match = /^timeout\s+(?:\/t\s+)?(\d+)(?:\s+\/nobreak)?\s*$/i.exec(trimmed)
  if (match !== null) return waitSeconds(match[1], 's')
  return undefined
}

function bytesValue(amount: string, unit: string): number | undefined {
  const value = Number(amount)
  if (!Number.isFinite(value) || value <= 0) return undefined
  const key = unit.toLowerCase()
  if (key === 'b') return value
  if (key === 'kb' || key === 'kib') return value * 1024
  if (key === 'mb' || key === 'mib') return value * 1024 * 1024
  if (key === 'gb' || key === 'gib') return value * 1024 * 1024 * 1024
  if (key === 'tb' || key === 'tib') return value * 1024 * 1024 * 1024 * 1024
  return undefined
}

function shortLine(line: string): string {
  const flat = line.replace(/\s+/g, ' ').trim()
  return flat.length > 120 ? `${flat.slice(0, 119)}…` : flat
}

export function parseDownloadProgress(text: unknown): DownloadProgress {
  const result: DownloadProgress = {}
  if (typeof text !== 'string' || text.trim() === '') return result
  const lines = text.split(/[\r\n]+/).map(line => line.trim()).filter(line => line !== '')
  for (const line of lines) {
    const percentMatches = [...line.matchAll(/(?:^|[^\d])(\d{1,3})%/g)]
    if (percentMatches.length > 0) {
      const value = Number(percentMatches[percentMatches.length - 1][1])
      if (Number.isFinite(value)) {
        result.percent = Math.max(0, Math.min(100, value))
        result.progressText = shortLine(line)
      }
    }
    const clock = /est\. total (\d+):(\d{2})(?::(\d{2}))?/i.exec(line)
    if (clock !== null) {
      result.estimateTotal = clock[3] !== undefined
        ? Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3])
        : Number(clock[1]) * 60 + Number(clock[2])
      result.progressText = shortLine(line)
    }
    const stalled = /no data (\d+)s/i.exec(line)
    if (stalled !== null) {
      result.stalled = Number(stalled[1])
      if (result.progressText === undefined) result.progressText = shortLine(line)
    }
    const ratio = /(\d+(?:\.\d+)?)\s*([KMGTPE]?i?B)\s*\/\s*(\d+(?:\.\d+)?)\s*([KMGTPE]?i?B)/i.exec(line)
    if (ratio !== null) {
      const current = bytesValue(ratio[1], ratio[2])
      const total = bytesValue(ratio[3], ratio[4])
      if (current !== undefined && total !== undefined && total > 0) {
        result.percent = Math.max(0, Math.min(100, Math.round((current / total) * 100)))
        result.progressText = shortLine(line)
      }
    }
  }
  return result
}

export function formatClock(seconds: unknown): string {
  const value = Number(seconds)
  const total = Math.max(0, Math.floor(Number.isFinite(value) ? value : 0))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  return `${minutes}:${String(secs).padStart(2, '0')}`
}

export function formatDurationLabel(seconds: unknown, zh: boolean): string {
  const total = Math.max(1, Math.round(Number(seconds) || 0))
  if (total < 60) return zh ? `${total} 秒` : `${total}s`
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  if (hours > 0) return zh ? `${hours} 小时 ${minutes} 分钟` : `${hours}h ${minutes}m`
  if (secs > 0) return zh ? `${minutes} 分 ${secs} 秒` : `${minutes}m ${secs}s`
  return zh ? `${minutes} 分钟` : `${minutes}m`
}

type ObjectRecord = Record<string, unknown>

function asRecord(value: unknown): ObjectRecord | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as ObjectRecord : undefined
}

function recordsOf(input: unknown): ObjectRecord[] {
  const root = asRecord(input)
  if (root === undefined) return []
  const records = [root]
  for (const key of ['args', 'arguments', 'input', 'params', 'parameters']) {
    const nested = asRecord(root[key])
    if (nested !== undefined) records.push(nested)
  }
  return records
}

function firstString(input: unknown, keys: readonly string[]): string | undefined {
  if (typeof input === 'string' && keys.includes('command')) return input
  for (const record of recordsOf(input)) {
    for (const key of keys) {
      const value = record[key]
      if (typeof value === 'string' && value.trim() !== '') return value.trim()
    }
  }
  return undefined
}

function firstNumber(input: unknown, keys: readonly string[]): number | undefined {
  for (const record of recordsOf(input)) {
    for (const key of keys) {
      const value = record[key]
      if (typeof value === 'number' && Number.isFinite(value)) return value
      if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value)
    }
  }
  return undefined
}

function firstBoolean(input: unknown, keys: readonly string[]): boolean | undefined {
  for (const record of recordsOf(input)) {
    for (const key of keys) {
      const value = record[key]
      if (typeof value === 'boolean') return value
    }
  }
  return undefined
}

function fileNameFrom(value: string | undefined): string | undefined {
  if (value === undefined || value === '') return undefined
  const noQuery = value.split(/[?#]/)[0]
  const parts = noQuery.split(/[\\/]/).filter(part => part !== '')
  const last = parts.length > 0 ? parts[parts.length - 1] : undefined
  if (last === undefined) return undefined
  try {
    return decodeURIComponent(last)
  } catch {
    return last
  }
}

function firstCommandLine(command: string): string {
  const line = command.split(/\r?\n/).map(item => item.trim()).find(item => item !== '') ?? command.trim()
  return line.length > 80 ? `${line.slice(0, 79)}…` : line
}

function commandTitle(command: string): string {
  const line = command.split(/\r?\n/).map(item => item.trim()).find(item => item !== '') ?? command.trim()
  const firstToken = /^[A-Za-z0-9_.:\\/-]+/.exec(line)?.[0]?.split(/[\\/]/).pop() ?? ''
  const lowered = firstToken.toLowerCase()
  let candidate = line
  if (firstToken === '' || lowered === 'cmd.exe' || lowered === 'cmd'
    || lowered.endsWith('powershell.exe') || lowered === 'powershell'
    || lowered === 'pwsh.exe' || lowered === 'pwsh') {
    const match = /(?:^|\s)(?:-Command|-c)\s+["']?([^"']+)["']?/i.exec(line)
    if (match !== null) {
      candidate = match[1].trim()
    }
  }
  candidate = candidate.replace(/^["']|["']$/g, '').trim()
  candidate = candidate.replace(/^(?:[$])?&\s*/, '').trim()
  if (candidate.startsWith('{') && candidate.endsWith('}')) {
    candidate = candidate.slice(1, -1).trim()
  }
  const firstSegment = candidate.split(/\s*(?:;|&&|\|\|)\s*/)[0]?.trim() ?? ''
  return firstCommandLine(firstSegment !== '' ? firstSegment : candidate !== '' ? candidate : line)
}

function downloadNameFromCommand(command: string): string | undefined {
  if (command === '') return undefined
  const output = /(?:^|\s)(?:-o|--output|-OutFile|-Destination)\s+["']?([^\s"']+)/i.exec(command)
  if (output !== null) {
    const name = fileNameFrom(output[1])
    if (name !== undefined) return name
  }
  const url = /https?:\/\/[^\s"'<>]+/i.exec(command)
  return url === null ? undefined : fileNameFrom(url[0])
}

function bareToolName(tool: string): string {
  const last = tool.split(/__|[.:/]/).filter(part => part !== '').pop() ?? tool
  return last.toLowerCase()
}

export function isShellTool(tool: string): boolean {
  const name = bareToolName(tool)
  return /^(bash|pwsh|powershell|shell|sh|zsh|cmd|terminal|exec|exec_command|run_command|execute_command|bash_command|pwsh_command|powershell_command|run_shell)$/.test(name)
    || /(?:shell|bash|pwsh|run_command|execute_command)/.test(name)
}

export function isDownloadTool(tool: string): boolean {
  return /download/.test(bareToolName(tool))
}

function looksLikeDownloadCommand(command: string): boolean {
  return /(?:^|[\s;&|()])(?:curl|wget|aria2c|start-bitstransfer|invoke-webrequest|iwr|download_file)(?:\s|$)/i.test(command)
}

export function classifyCall(tool: string, input: unknown): CallInfo | undefined {
  const shell = isShellTool(tool)
  const downloadTool = isDownloadTool(tool)
  const waitTool = /^(wait|sleep|delay|timer)$/.test(bareToolName(tool))
  if (!shell && !downloadTool && !waitTool) return undefined

  const command = firstString(input, ['command', 'cmd', 'script', 'shell']) ?? ''
  const effectiveCommand = commandTitle(command)
  const description = firstString(input, ['description', 'title', 'label', 'reason']) ?? ''
  const url = firstString(input, ['url', 'uri', 'href'])
  const path = firstString(input, ['path', 'file', 'filePath', 'file_path', 'dest', 'destination', 'output'])
  const runInBackground = firstBoolean(input, ['run_in_background', 'runInBackground', 'background']) === true

  let timeoutMs = firstNumber(input, ['timeoutMs', 'timeout_ms'])
  const timeout = firstNumber(input, ['timeout'])
  if (timeoutMs === undefined && timeout !== undefined) timeoutMs = timeout >= 1000 ? timeout : timeout * 1000
  const explicitEstimate = firstNumber(input, ['estimate_seconds', 'estimateSeconds'])

  const download = downloadTool || (shell && command !== '' && looksLikeDownloadCommand(command))
  const waitCommand = effectiveCommand !== '' ? parseWaitSeconds(effectiveCommand) : undefined
  const waitDescription = description !== '' ? parseWaitSeconds(description) : undefined
  const wait = waitTool || waitCommand !== undefined || waitDescription !== undefined

  let kind: TaskKind = 'command'
  if (download) kind = 'download'
  else if (wait) kind = 'wait'

  const descriptionEstimate = parseEstimateSeconds(description)
  const estimateSeconds = explicitEstimate !== undefined && explicitEstimate > 0
    ? explicitEstimate
    : kind === 'download'
      ? descriptionEstimate
      : descriptionEstimate ?? waitDescription ?? waitCommand

  let title = ''
  let fullTitle = ''
  if (kind === 'download') {
    title = fileNameFrom(path) ?? fileNameFrom(url) ?? downloadNameFromCommand(command) ?? description ?? (tool !== '' ? tool : 'file')
    fullTitle = [description, url, command].filter(item => item !== undefined && item !== '').join('\n') || title
  } else {
    const cleanDescription = description.replace(/\s+/g, ' ').trim()
    const base = cleanDescription !== '' ? cleanDescription : effectiveCommand !== '' ? effectiveCommand : (tool !== '' ? tool : 'task')
    title = cleanDescription !== '' ? cleanDescription : base.length > 120 ? `${base.slice(0, 119)}…` : base
    fullTitle = [description, command].filter(part => part !== '').join('\n') || title
  }

  return { kind, title, fullTitle, command, description, estimateSeconds, timeoutMs, runInBackground }
}

export function isLongRunning(info: CallInfo, appearAfterMs: number): boolean {
  return info.runInBackground || (info.timeoutMs !== undefined && info.timeoutMs > appearAfterMs)
}

export function estimateGuard(info: CallInfo, appearAfterMs: number): string | undefined {
  if (info.kind !== 'command' || !isLongRunning(info, appearAfterMs)) return undefined
  if (info.estimateSeconds !== undefined && info.estimateSeconds > 0) return undefined
  const seconds = Math.round(appearAfterMs / 100) / 10
  return `Live Task Progress 严格模式：预计运行超过 ${seconds} 秒或后台运行的 shell 命令需要在 description 中写预计耗时（如“构建（预计约 2 分钟）”或 "Build (ETA ~90s)"），或使用可识别的等待命令。`
}

export function progressUpdate(input: unknown): Partial<PluginSettings> {
  const record = asRecord(input)
  if (record === undefined) return {}
  const update: Partial<PluginSettings> = {}
  if (typeof record.appearAfterMs === 'number' && Number.isFinite(record.appearAfterMs)) {
    update.appearAfterMs = Math.max(0, Math.min(24 * 60 * 60 * 1000, Math.floor(record.appearAfterMs)))
  }
  if (typeof record.requireEstimate === 'boolean') update.requireEstimate = record.requireEstimate
  if (typeof record.suggestEstimate === 'boolean') update.suggestEstimate = record.suggestEstimate
  return update
}

export function normalizeSettings(input: unknown): PluginSettings {
  return { ...DEFAULT_SETTINGS, ...progressUpdate(input) }
}

export function buildTaskView(task: TaskRecord, now: number): TaskView {
  const elapsedSeconds = Math.max(0, (now - task.startedAt) / 1000)
  let variant: TaskVariant = 'indeterminate'
  let fill = 0
  let tone: TaskView['tone'] = 'normal'
  let estimated = false
  let estimateSeconds: number | undefined
  let remainingSeconds: number | undefined
  let overrunSeconds: number | undefined
  let percent: number | undefined
  let progressText: string | undefined
  let stalledSeconds: number | undefined

  if (task.kind === 'download') {
    const parsed = parseDownloadProgress(task.output)
    percent = parsed.percent
    progressText = parsed.progressText
    stalledSeconds = parsed.stalled
    estimateSeconds = task.estimateSeconds !== undefined && task.estimateSeconds > 0 ? task.estimateSeconds : parsed.estimateTotal
    if (percent !== undefined) {
      variant = 'measured'
      fill = Math.min(0.99, percent / 100)
    } else if (estimateSeconds !== undefined && estimateSeconds > 0) {
      variant = 'estimated'
      estimated = true
      fill = Math.min(0.95, elapsedSeconds / estimateSeconds)
      if (elapsedSeconds > estimateSeconds) {
        tone = 'warning'
        overrunSeconds = elapsedSeconds - estimateSeconds
        fill = 0.95
      } else {
        remainingSeconds = Math.max(0, Math.ceil(estimateSeconds - elapsedSeconds))
      }
    }
    if (stalledSeconds !== undefined) tone = 'warning'
  } else {
    estimateSeconds = task.estimateSeconds
    if (estimateSeconds !== undefined && estimateSeconds > 0) {
      variant = 'estimated'
      estimated = true
      fill = Math.min(0.95, elapsedSeconds / estimateSeconds)
      if (elapsedSeconds > estimateSeconds) {
        tone = 'warning'
        overrunSeconds = elapsedSeconds - estimateSeconds
        fill = 0.95
      } else {
        remainingSeconds = Math.max(0, Math.ceil(estimateSeconds - elapsedSeconds))
      }
    } else {
      // Keep indeterminate bars visible: creep from 8% toward 90% as the task runs.
      fill = Math.min(0.9, 0.08 + (elapsedSeconds / 600) * 0.82)
    }
  }

  const view: TaskView = {
    id: task.id,
    kind: task.kind,
    title: task.title,
    fullTitle: task.fullTitle,
    startedAt: task.startedAt,
    elapsedSeconds,
    fill,
    variant,
    tone,
    estimated,
    status: task.status,
    tool: task.tool,
    agent: task.agent,
    background: task.background,
    canStop: task.status === 'running' && task.terminalId !== undefined && task.terminalId !== '',
    canShowOutput: task.terminalId !== undefined && task.terminalId !== ''
  }
  if (task.chat === true) view.chat = true
  if (estimateSeconds !== undefined) view.estimateSeconds = estimateSeconds
  if (remainingSeconds !== undefined) view.remainingSeconds = remainingSeconds
  if (overrunSeconds !== undefined) view.overrunSeconds = overrunSeconds
  if (percent !== undefined) view.percent = percent
  if (progressText !== undefined) view.progressText = progressText
  if (stalledSeconds !== undefined) view.stalledSeconds = stalledSeconds
  if (task.terminalId !== undefined) view.terminalId = task.terminalId
  return view
}
