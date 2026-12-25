import type { OrcaWorkerApi } from 'orca/worker'
import {
  buildTaskView,
  classifyCall,
  estimateGuard,
  formatClock,
  normalizeSettings,
  type TaskRecord
} from './logic'
import type { PluginSettings, TaskOutput, TasksSnapshot } from './protocol'

const TASKS_KEY = 'activeTasks'
const STATUS_BAR_ID = 'live-task-progress'
const TICK_MS = 1000
const MAX_TASK_AGE_MS = 24 * 60 * 60 * 1000
const STOP_GRACE_MS = 5000
const MAX_OUTPUT_BYTES = 12 * 1024
const MAX_CACHED_OUTPUT_BYTES = 8 * 1024
const MAX_REFRESHED_TASKS = 8
const DOWNLOAD_REFRESH_MS = 1000

const activeCleanups = new Set<() => void>()

export function deactivate(): void {
  for (const cleanup of [...activeCleanups]) {
    try {
      cleanup()
    } catch {
      // Best-effort cleanup while Orca is reloading or stopping the worker.
    }
  }
  activeCleanups.clear()
}

interface DisposableLike {
  dispose?: () => void
}

type CleanupItem = (() => void) | DisposableLike

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function truncateMiddle(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= max) return flat
  if (max <= 1) return flat.slice(0, max)
  const head = Math.ceil((max - 1) / 2)
  const tail = max - 1 - head
  return `${flat.slice(0, head)}…${tail > 0 ? flat.slice(-tail) : ''}`
}

function tailByBytes(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const encoder = new TextEncoder()
  const bytes = encoder.encode(text)
  if (bytes.length <= maxBytes) return { text, truncated: false }
  const decoder = new TextDecoder()
  return {
    text: decoder.decode(bytes.slice(bytes.length - maxBytes)).replace(/^\uFFFD+/, ''),
    truncated: true
  }
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record)
    .filter(key => record[key] !== undefined)
    .sort()
    .map(key => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(',')}}`
}

function isTaskRecord(value: unknown): value is TaskRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return typeof record.id === 'string'
    && typeof record.agent === 'string'
    && (record.workspaceId === null || typeof record.workspaceId === 'string')
    && typeof record.tool === 'string'
    && (record.kind === 'command' || record.kind === 'wait' || record.kind === 'download')
    && typeof record.title === 'string'
    && typeof record.fullTitle === 'string'
    && typeof record.startedAt === 'number'
    && typeof record.background === 'boolean'
    && typeof record.detached === 'boolean'
    && (record.status === 'running' || record.status === 'stopping')
    && typeof record.output === 'string'
    && typeof record.command === 'string'
    && typeof record.description === 'string'
}

function normalizeLoadedTask(value: unknown): TaskRecord | undefined {
  if (!isTaskRecord(value)) return undefined
  return {
    id: value.id,
    callId: value.callId,
    inputKey: typeof value.inputKey === 'string' ? value.inputKey : undefined,
    agent: value.agent,
    workspaceId: value.workspaceId,
    terminalId: typeof value.terminalId === 'string' && value.terminalId !== '' ? value.terminalId : undefined,
    tool: value.tool,
    kind: value.kind,
    title: value.title,
    fullTitle: value.fullTitle,
    command: value.command,
    description: value.description,
    startedAt: value.startedAt,
    estimateSeconds: typeof value.estimateSeconds === 'number' ? value.estimateSeconds : undefined,
    timeoutMs: typeof value.timeoutMs === 'number' ? value.timeoutMs : undefined,
    background: value.background,
    detached: value.detached,
    status: value.status,
    statusChangedAt: typeof value.statusChangedAt === 'number' ? value.statusChangedAt : undefined,
    output: value.output
  }
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const tasks = new Map<string, TaskRecord>()
  const cleanups: CleanupItem[] = []
  let settings: PluginSettings = normalizeSettings(undefined)
  let stopped = false
  let ticking = false
  let lastPublishedEmpty = true
  let lastDownloadRefresh = 0
  let lastRefreshedDownloadId: string | undefined
  let sequence = 0

  const cleanup = (item: CleanupItem): void => {
    cleanups.push(item)
  }

  const readSettings = async (): Promise<PluginSettings> => {
    try {
      return normalizeSettings(await orca.settings.get())
    } catch {
      return normalizeSettings(undefined)
    }
  }

  const persist = async (): Promise<void> => {
    try {
      const value = JSON.parse(JSON.stringify([...tasks.values()]))
      await orca.storage.set(TASKS_KEY, value)
    } catch (error) {
      orca.log(`Live Task Progress: could not save tasks: ${errorMessage(error)}`)
    }
  }

  const readTerminalText = async (task: TaskRecord, maxLines: number): Promise<TaskOutput> => {
    if (task.terminalId === undefined || task.terminalId === '') {
      return { text: '', truncated: false, error: '该任务没有关联终端，无法读取输出' }
    }
    try {
      const answer = await orca.host.call('terminal.read', { terminalId: task.terminalId, maxLines })
      const joined = answer.lines.join('\n')
      const tail = tailByBytes(joined, MAX_OUTPUT_BYTES)
      return { text: tail.text, truncated: tail.truncated || answer.truncated }
    } catch (error) {
      return { text: '', truncated: false, error: errorMessage(error) }
    }
  }

  const refreshDownloadOutputs = async (): Promise<void> => {
    const now = Date.now()
    if (now - lastDownloadRefresh < DOWNLOAD_REFRESH_MS) return
    lastDownloadRefresh = now
    const candidates = [...tasks.values()]
      .filter(task => task.kind === 'download' && task.terminalId !== undefined && task.terminalId !== '')
      .sort((left, right) => left.startedAt - right.startedAt)
    const previousIndex = candidates.findIndex(task => task.id === lastRefreshedDownloadId)
    const startIndex = previousIndex < 0 ? 0 : (previousIndex + 1) % candidates.length
    const refreshCount = Math.min(MAX_REFRESHED_TASKS, candidates.length)
    const selected = Array.from({ length: refreshCount }, (_, index) =>
      candidates[(startIndex + index) % candidates.length]
    )
    lastRefreshedDownloadId = selected.at(-1)?.id
    await Promise.all(selected.map(async (task) => {
      if (task.terminalId === undefined) return
      try {
        const answer = await orca.host.call('terminal.read', { terminalId: task.terminalId, maxLines: 60 })
        task.output = tailByBytes(answer.lines.join('\n'), MAX_CACHED_OUTPUT_BYTES).text
      } catch {
        // The terminal may be gone or may live on a host that is temporarily unreachable.
      }
    }))
  }

  const buildSnapshot = (): TasksSnapshot => {
    const now = Date.now()
    const views = [...tasks.values()]
      .map(task => buildTaskView(task, now))
      .sort((left, right) => right.startedAt - left.startedAt)
    const visible = views
      .filter(view => now - view.startedAt >= settings.appearAfterMs)
      .slice(0, 20)
    return {
      tasks: visible,
      totalActive: views.length,
      hiddenCount: Math.max(0, views.length - visible.length),
      appearAfterMs: settings.appearAfterMs,
      now
    }
  }

  const taskLabel = (task: TasksSnapshot['tasks'][number]): string => {
    if (task.kind === 'download') return `下载 ${task.title}`
    return task.title
  }

  const taskProgress = (task: TasksSnapshot['tasks'][number]): string => {
    if (task.percent !== undefined) return ` ${Math.round(task.percent)}%`
    if (task.variant === 'estimated') return ` ${Math.round(task.fill * 100)}%`
    return ''
  }

  const taskDetail = (task: TasksSnapshot['tasks'][number]): string => {
    const parts: string[] = []
    if (task.percent !== undefined) parts.push(`${Math.round(task.percent)}%`)
    else if (task.variant === 'estimated') parts.push(`${Math.round(task.fill * 100)}%`)
    if (task.overrunSeconds !== undefined) parts.push(`超时 ${formatClock(task.overrunSeconds)}`)
    else if (task.remainingSeconds !== undefined) parts.push(`剩余 ${formatClock(task.remainingSeconds)}`)
    else parts.push(`已用 ${formatClock(task.elapsedSeconds)}`)
    return parts.join(' · ')
  }

  const statusSuffix = (task: TasksSnapshot['tasks'][number]): string => {
    if (task.overrunSeconds !== undefined) return ` · 超时 ${formatClock(task.overrunSeconds)}`
    if (task.remainingSeconds !== undefined) return ` · 剩余 ${formatClock(task.remainingSeconds)}`
    return ` · 已用 ${formatClock(task.elapsedSeconds)}`
  }

  const statusText = (snapshot: TasksSnapshot): string | undefined => {
    const first = snapshot.tasks[0]
    if (first === undefined) return undefined
    if (snapshot.tasks.length === 1) {
      const progress = taskProgress(first)
      const suffix = statusSuffix(first)
      return `${truncateMiddle(taskLabel(first), Math.max(8, 64 - progress.length - suffix.length))}${progress}${suffix}`
    }
    const prefix = `任务 ${snapshot.tasks.length} · `
    const separator = ' · '
    const picked = snapshot.tasks.slice(0, 2)
    const titles = picked.map(taskLabel)
    const progressTexts = picked.map(taskProgress)
    const suffixes = picked.map(statusSuffix)
    const available = Math.max(
      12,
      64 - prefix.length - separator.length - progressTexts.reduce((sum, value) => sum + value.length, 0)
        - suffixes.reduce((sum, value) => sum + value.length, 0)
    )
    const budgets = titles.map(() => Math.max(4, Math.floor(available / picked.length)))
    let leftover = available - budgets.reduce((sum, value, index) => sum + Math.min(value, titles[index].length), 0)
    for (let index = 0; index < budgets.length && leftover > 0; index++) {
      const need = Math.max(0, titles[index].length - budgets[index])
      const add = Math.min(need, leftover)
      budgets[index] += add
      leftover -= add
    }
    const items = picked.map((task, index) =>
      `${truncateMiddle(titles[index], budgets[index])}${progressTexts[index]}${suffixes[index]}`
    )
    return `${prefix}${items.join(separator)}`
  }

  const updateStatusBar = async (snapshot: TasksSnapshot): Promise<void> => {
    try {
      if (snapshot.tasks.length === 0) {
        await orca.host.call('statusBar.update', { id: STATUS_BAR_ID, visible: false })
        return
      }
      const lines = snapshot.tasks.slice(0, 5).map(task =>
        truncateMiddle(`${taskLabel(task)} · ${taskDetail(task)}`, 48)
      )
      if (snapshot.tasks.length > 5) lines.push(`…另有 ${snapshot.tasks.length - 5} 个任务`)
      const tooltip = lines.join('\n').slice(0, 256)
      await orca.host.call('statusBar.update', {
        id: STATUS_BAR_ID,
        text: statusText(snapshot),
        tone: snapshot.tasks.some(task => task.tone === 'warning') ? 'warning' : 'accent',
        tooltip,
        visible: true
      })
    } catch {
      // A status bar update is a convenience; never let it break task tracking.
    }
  }

  const publish = async (): Promise<void> => {
    const snapshot = buildSnapshot()
    try {
      orca.panels.post('tasks.changed', snapshot)
    } catch (error) {
      orca.log(`Live Task Progress: could not notify panels: ${errorMessage(error)}`)
    }
    await updateStatusBar(snapshot)
    lastPublishedEmpty = snapshot.totalActive === 0
  }

  const idForCall = (event: { agent: string; workspaceId: string | null; terminalId?: string; tool: string; callId?: string }): string => {
    if (event.callId !== undefined && event.callId !== '') {
      return `${event.terminalId ?? event.workspaceId ?? 'global'}:${event.tool}:${event.callId}`
    }
    sequence += 1
    return `pending:${Date.now()}-${sequence}`
  }

  const findTaskForAfter = (event: {
    tool: string
    terminalId?: string
    callId?: string
    agent: string
    workspaceId: string | null
    input?: unknown
  }): TaskRecord | undefined => {
    if (event.callId !== undefined && event.callId !== '') {
      const exact = tasks.get(idForCall(event))
      if (exact !== undefined) return exact
    }
    const afterKey = event.input === undefined ? undefined : stableStringify(event.input)
    let matched: TaskRecord | undefined
    let fallback: TaskRecord | undefined
    for (const task of tasks.values()) {
      if (task.tool !== event.tool) continue
      if ((task.terminalId ?? '') !== (event.terminalId ?? '')) continue
      if (task.agent !== event.agent && task.agent !== '') continue
      if (afterKey !== undefined && task.inputKey === afterKey) {
        if (matched === undefined || task.startedAt < matched.startedAt) matched = task
      }
      if (fallback === undefined || task.startedAt < fallback.startedAt) fallback = task
    }
    const found = matched ?? fallback
    if (found !== undefined && event.callId !== undefined && event.callId !== ''
      && (found.callId === undefined || found.callId === '')) {
      const previousId = found.id
      const nextId = idForCall(event)
      found.id = nextId
      found.callId = event.callId
      if (nextId !== previousId) {
        tasks.delete(previousId)
        tasks.set(nextId, found)
      }
    }
    return found
  }

  const guidance = (): string => {
    const seconds = Math.round(settings.appearAfterMs / 100) / 10
    if (settings.requireEstimate) {
      return `\n\n[Live Task Progress] Shell commands expected to run longer than ${seconds}s (or run in the background) are blocked unless their description includes an ETA like "Build (ETA ~90s)" or a timed wait.`
    }
    return `\n\n[Live Task Progress] For shell commands likely to take longer than ${seconds}s, include a realistic ETA in the description, e.g. "Build (ETA ~90s)", or use a timed wait.`
  }

  settings = await readSettings()

  const stored = await orca.storage.get(TASKS_KEY).catch(() => null)
  if (Array.isArray(stored)) {
    const now = Date.now()
    for (const item of stored) {
      const task = normalizeLoadedTask(item)
      if (task === undefined) continue
      if (now - task.startedAt > MAX_TASK_AGE_MS) continue
      if (task.status === 'stopping' && task.statusChangedAt !== undefined && now - task.statusChangedAt > STOP_GRACE_MS) continue
      tasks.set(task.id, task)
    }
  }

  cleanup(orca.events.on('agent.status.changed', async (event) => {
    if (event.terminalId === undefined || event.terminalId === '') return
    let changed = false
    for (const [id, task] of tasks) {
      if (task.terminalId !== event.terminalId) continue
      if (event.state === 'done' && !task.background) {
        tasks.delete(id)
        changed = true
      }
    }
    if (changed) {
      await persist()
      await publish()
    }
  }))

  cleanup(orca.hooks.on('agent.tool.before', async (event) => {
    const info = classifyCall(event.tool, event.input)
    if (info === undefined) return

    const denied = settings.requireEstimate ? estimateGuard(info, settings.appearAfterMs) : undefined
    if (denied !== undefined) return { deny: denied }

    const id = idForCall(event)
    if (tasks.has(id)) return
    const record: TaskRecord = {
      id,
      callId: event.callId,
      inputKey: stableStringify(event.input),
      agent: event.agent,
      workspaceId: event.workspaceId,
      terminalId: event.terminalId,
      tool: event.tool,
      kind: info.kind,
      title: info.title,
      fullTitle: info.fullTitle,
      command: info.command,
      description: info.description,
      startedAt: Date.now(),
      estimateSeconds: info.estimateSeconds,
      timeoutMs: info.timeoutMs,
      background: info.runInBackground,
      detached: false,
      status: 'running',
      output: ''
    }
    tasks.set(id, record)
    await persist()
    await publish()
  }))

  cleanup(orca.hooks.on('agent.tool.after', async (event) => {
    const task = findTaskForAfter(event)
    if (task === undefined) return
    if (task.background) {
      task.detached = true
      await persist()
    } else {
      tasks.delete(task.id)
      await persist()
    }
    await publish()
  }))

  cleanup(orca.hooks.on('agent.prompt.before', (event, next) => {
    if (!settings.suggestEstimate) return
    if (event.prompt.trim() === '' || event.prompt.includes('[Live Task Progress]')) return
    return next({ ...event, prompt: event.prompt + guidance() })
  }))

  cleanup(orca.settings.onDidChange(() => {
    void (async () => {
      settings = await readSettings()
      await publish()
    })()
  }))

  orca.panels.handle('tasks.list', async () => {
    await refreshDownloadOutputs()
    return buildSnapshot()
  })

  orca.panels.handle('tasks.output', async ({ taskId }) => {
    const task = tasks.get(taskId)
    if (task === undefined) return { text: '', truncated: false, error: '任务已结束或不存在' }
    const output = await readTerminalText(task, 200)
    if (task.kind === 'download' && output.text !== '') {
      task.output = tailByBytes(output.text, MAX_CACHED_OUTPUT_BYTES).text
    }
    return output
  })

  orca.panels.handle('tasks.stop', async ({ taskId }) => {
    const task = tasks.get(taskId)
    if (task === undefined) return { ok: false, message: '任务已结束或不存在' }
    if (task.terminalId === undefined || task.terminalId === '') {
      return { ok: false, message: '该任务没有关联终端，无法发送停止信号' }
    }
    try {
      const answer = await orca.host.call('terminal.sendText', {
        terminalId: task.terminalId,
        text: '\u0003',
        enter: false
      })
      if (!answer.accepted) return { ok: false, message: '终端没有接受停止请求' }
      task.status = 'stopping'
      task.statusChangedAt = Date.now()
      await persist()
      await publish()
      return { ok: true }
    } catch (error) {
      return { ok: false, message: errorMessage(error) }
    }
  })

  orca.panels.handle('tasks.dismiss', async ({ taskId }) => {
    const removed = tasks.delete(taskId)
    if (removed) {
      await persist()
      await publish()
    }
    return { ok: removed }
  })

  const tick = async (): Promise<void> => {
    if (stopped || ticking) return
    ticking = true
    try {
      const now = Date.now()
      let changed = false
      for (const [id, task] of tasks) {
        if (now - task.startedAt > MAX_TASK_AGE_MS) {
          tasks.delete(id)
          changed = true
          continue
        }
        if (task.status === 'stopping' && task.statusChangedAt !== undefined && now - task.statusChangedAt > STOP_GRACE_MS) {
          tasks.delete(id)
          changed = true
        }
      }
      await refreshDownloadOutputs()
      if (changed) await persist()
      if (tasks.size > 0 || !lastPublishedEmpty) await publish()
    } finally {
      ticking = false
    }
  }

  const timer = setInterval(() => {
    void tick()
  }, TICK_MS)
  cleanup(() => clearInterval(timer))

  const workerCleanup = (): void => {
    stopped = true
    for (const item of cleanups) {
      try {
        if (typeof item === 'function') item()
        else item.dispose?.()
      } catch {
        // Best-effort cleanup while Orca is reloading or stopping the worker.
      }
    }
  }
  activeCleanups.add(workerCleanup)

  await updateStatusBar(buildSnapshot())
}
