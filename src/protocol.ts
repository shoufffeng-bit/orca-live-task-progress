export type TaskKind = 'command' | 'wait' | 'download'
export type TaskVariant = 'measured' | 'estimated' | 'indeterminate'
export type TaskTone = 'normal' | 'warning'
export type TaskStatus = 'running' | 'stopping'

export interface PluginSettings {
  appearAfterMs: number
  requireEstimate: boolean
  suggestEstimate: boolean
}

export interface TaskView {
  id: string
  kind: TaskKind
  title: string
  fullTitle: string
  startedAt: number
  elapsedSeconds: number
  estimateSeconds?: number
  remainingSeconds?: number
  overrunSeconds?: number
  percent?: number
  fill: number
  variant: TaskVariant
  tone: TaskTone
  estimated: boolean
  progressText?: string
  stalledSeconds?: number
  status: TaskStatus
  terminalId?: string
  tool: string
  agent: string
  background: boolean
  canStop: boolean
  canShowOutput: boolean
  chat?: boolean
}

export interface TasksSnapshot {
  tasks: TaskView[]
  totalActive: number
  hiddenCount: number
  appearAfterMs: number
  now: number
}

export interface TaskOutput {
  text: string
  truncated: boolean
  error?: string
}

export interface TaskActionResult {
  ok: boolean
  message?: string
}

export {}

declare module 'orca' {
  interface PluginRequests {
    'tasks.list': { output: TasksSnapshot }
    'tasks.output': { input: { taskId: string }; output: TaskOutput }
    'tasks.stop': { input: { taskId: string }; output: TaskActionResult }
    'tasks.dismiss': { input: { taskId: string }; output: { ok: boolean } }
  }

  interface PluginPanelEvents {
    'tasks.changed': TasksSnapshot
  }
}
