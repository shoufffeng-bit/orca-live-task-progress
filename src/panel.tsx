import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  CodeView,
  EmptyState,
  env,
  Heading,
  plugin,
  Progress,
  read,
  Row,
  set,
  Spinner,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import { formatClock, formatDurationLabel } from './logic'
import type { TaskOutput, TasksSnapshot, TaskView } from './protocol'

type PanelOutput = TaskOutput & { taskId?: string; loading?: boolean }

const snapshot = atom<TasksSnapshot | null>(null)
const loadError = atom<string | null>(null)
const actionError = atom<string | null>(null)
const expanded = atom<string | null>(null)
const output = atom<PanelOutput | null>(null)
const stopArmed = atom<string | null>(null)
const pendingStop = atom<string | null>(null)

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function refreshTasks(): Promise<void> {
  try {
    const next = await plugin.request('tasks.list')
    set(snapshot, next)
    set(loadError, null)
  } catch (error) {
    set(loadError, errorText(error))
  }
}

async function refreshOutput(taskId: string, showLoading: boolean): Promise<void> {
  if (showLoading) set(output, { taskId, text: '', truncated: false, loading: true })
  try {
    const answer = await plugin.request('tasks.output', { taskId })
    if (read(expanded) === taskId) set(output, { ...answer, taskId })
  } catch (error) {
    if (read(expanded) === taskId) {
      set(output, { taskId, text: '', truncated: false, error: errorText(error) })
    }
  }
}

function toggleOutput(taskId: string): void {
  set(stopArmed, null)
  set(actionError, null)
  if (read(expanded) === taskId) {
    set(expanded, null)
    set(output, null)
    return
  }
  set(expanded, taskId)
  void refreshOutput(taskId, true)
}

function armOrStop(taskId: string): void {
  set(actionError, null)
  if (read(stopArmed) !== taskId) {
    set(stopArmed, taskId)
    return
  }
  set(pendingStop, taskId)
  set(stopArmed, null)
  void (async () => {
    try {
      const result = await plugin.request('tasks.stop', { taskId })
      if (!result.ok) set(actionError, result.message ?? '停止任务失败')
    } catch (error) {
      set(actionError, errorText(error))
    } finally {
      set(pendingStop, null)
      await refreshTasks()
    }
  })()
}

function dismissTask(taskId: string): void {
  set(stopArmed, null)
  set(actionError, null)
  if (read(expanded) === taskId) {
    set(expanded, null)
    set(output, null)
  }
  void (async () => {
    try {
      await plugin.request('tasks.dismiss', { taskId })
    } catch (error) {
      set(actionError, errorText(error))
    } finally {
      await refreshTasks()
    }
  })()
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('tasks.changed', (next) => {
    set(snapshot, next)
    set(loadError, null)
    const current = read(expanded)
    if (current === null) return
    if (next.tasks.some(task => task.id === current)) {
      void refreshOutput(current, false)
    } else {
      set(expanded, null)
      set(output, null)
    }
  }))
  void refreshTasks()
}

function displayTitle(task: TaskView, zh: boolean): string {
  if (task.kind === 'download') return zh ? `下载 ${task.title}` : `Download ${task.title}`
  const title = task.title.replace(/\s+/g, ' ').trim()
  return title === '' ? (task.tool !== '' ? task.tool : (zh ? '未命名任务' : 'Untitled task')) : title
}

function displayDetail(task: TaskView, zh: boolean): string {
  const elapsed = formatClock(task.elapsedSeconds)
  const parts: string[] = []
  if (task.kind === 'download') {
    if (task.progressText !== undefined && task.progressText !== '') parts.push(task.progressText)
    else if (task.percent !== undefined) parts.push(`${Math.round(task.percent)}%`)
    if (task.overrunSeconds !== undefined) {
      parts.push(zh ? `已超预计 ${formatClock(task.overrunSeconds)}` : `${formatClock(task.overrunSeconds)} past estimate`)
    } else {
      parts.push(zh ? `已用 ${elapsed}` : `${elapsed} elapsed`)
    }
    if (task.stalledSeconds !== undefined && !/no data/i.test(task.progressText ?? '')) {
      parts.push(zh ? `无数据 ${task.stalledSeconds}s` : `no data ${task.stalledSeconds}s`)
    }
    return parts.join(' · ')
  }
  const percent = task.variant === 'estimated' ? `${Math.round(task.fill * 100)}%` : undefined
  if (task.estimateSeconds !== undefined) {
    if (task.overrunSeconds !== undefined) {
      const text = zh
        ? `已用 ${elapsed} · 已超预计 ${formatClock(task.overrunSeconds)}`
        : `${elapsed} elapsed · ${formatClock(task.overrunSeconds)} past estimate`
      return percent === undefined ? text : `${percent} · ${text}`
    }
    const estimate = formatDurationLabel(task.estimateSeconds, zh)
    const remaining = formatClock(task.remainingSeconds ?? 0)
    const text = zh
      ? `预计约 ${estimate} · 已用 ${elapsed} · 剩余 ${remaining}`
      : `~${estimate} estimated · ${elapsed} elapsed · ${remaining} left`
    return percent === undefined ? text : `${percent} · ${text}`
  }
  return zh ? `已用 ${elapsed}` : `${elapsed} elapsed`
}

function TaskCard(props: { task: TaskView; zh: boolean }): ReturnType<typeof Box> {
  const { task, zh } = props
  const title = displayTitle(task, zh)
  const detail = displayDetail(task, zh)
  const isExpanded = read(expanded) === task.id
  const currentOutput = read(output)
  const armed = read(stopArmed) === task.id
  const stopping = read(pendingStop) === task.id
  const progressValue = task.variant === 'indeterminate'
    ? Math.max(8, Math.round(task.fill * 100))
    : Math.round(task.fill * 100)

  return (
    <Box border radius="md" padding="sm" background="card" gap="sm">
      <Row gap="xs" align="center" wrap>
        <Box grow>
          <Text weight="semibold">{title}</Text>
        </Box>
        {task.kind === 'wait' ? <Badge tone="neutral">{zh ? '等待' : 'wait'}</Badge> : null}
        {task.kind === 'download' ? <Badge tone="neutral">{zh ? '下载' : 'download'}</Badge> : null}
        {task.chat === true ? <Badge tone="neutral">Chat</Badge> : null}
        {task.background ? <Badge tone="neutral">{zh ? '后台' : 'background'}</Badge> : null}
        {task.estimated ? <Badge tone="neutral">{zh ? '估算' : 'estimated'}</Badge> : null}
        {task.status === 'stopping' ? <Badge tone="warning">{zh ? '停止中' : 'stopping'}</Badge> : null}
        {task.tone === 'warning' ? <Badge tone="warning">{zh ? '注意' : 'warning'}</Badge> : null}
      </Row>
      <Progress label={`${title} · ${detail}`} labelHidden value={progressValue} />
      <Text size="sm" muted>{detail}</Text>
      <Row gap="xs" align="center" wrap>
        {task.canShowOutput ? (
          <Button
            size="sm"
            variant="ghost"
            icon={isExpanded ? 'collapse' : 'expand'}
            onPress={() => toggleOutput(task.id)}
          >
            {isExpanded ? (zh ? '收起' : 'Hide') : (zh ? '查看输出' : 'View output')}
          </Button>
        ) : null}
        {task.canStop ? (
          <Button
            size="sm"
            variant="outline"
            tone="danger"
            icon="stop"
            disabled={stopping || task.status === 'stopping'}
            onPress={() => armOrStop(task.id)}
          >
            {stopping
              ? (zh ? '停止中…' : 'Stopping…')
              : armed
                ? (zh ? '确认停止' : 'Confirm stop')
                : (zh ? '停止' : 'Stop')}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          icon="close"
          tooltip={zh ? '从列表中移除（不终止进程）' : 'Remove from list without killing the process'}
          onPress={() => dismissTask(task.id)}
        >
          {zh ? '移除' : 'Dismiss'}
        </Button>
      </Row>
      {isExpanded ? (
        <Box border radius="sm" padding="sm" background="muted" gap="xs">
          {currentOutput !== null && currentOutput.taskId === task.id ? (
            currentOutput.loading ? (
              <Spinner label={zh ? '正在读取终端输出' : 'Loading terminal output'} />
            ) : currentOutput.error !== undefined ? (
              <Callout tone="danger" title={zh ? '无法读取输出' : 'Could not read output'}>
                <Text size="sm">{currentOutput.error}</Text>
              </Callout>
            ) : (
              <>
                <CodeView
                  code={currentOutput.text !== '' ? currentOutput.text : (zh ? '（暂无输出）' : '(no output yet)')}
                  language="text"
                  label={zh ? `${title} 的终端输出` : `Terminal output for ${title}`}
                  wrap
                  lineNumbers={false}
                  maxHeight="md"
                />
                {currentOutput.truncated ? (
                  <Text size="xs" muted>
                    {zh ? '仅显示最新输出（已截断）' : 'Showing the newest output only (truncated)'}
                  </Text>
                ) : null}
              </>
            )
          ) : (
            <Spinner label={zh ? '正在读取终端输出' : 'Loading terminal output'} />
          )}
        </Box>
      ) : null}
    </Box>
  )
}

export default function Panel() {
  const zh = env.locale.toLowerCase().startsWith('zh')
  const current = read(snapshot)
  const error = read(loadError)
  const stopError = read(actionError)
  const appearSeconds = current === null ? 0 : Math.round(current.appearAfterMs / 100) / 10
  const shown = current === null ? [] : current.tasks

  return (
    <Stack gap="md">
      <Row justify="between" align="center" gap="sm">
        <Heading level={2}>{zh ? '实时任务进度' : 'Live Task Progress'}</Heading>
        <Badge tone={current !== null && current.tasks.length > 0 ? 'accent' : 'neutral'}>
          {current !== null && current.tasks.length > 0
            ? (zh ? `${current.tasks.length} 个运行中` : `${current.tasks.length} running`)
            : (zh ? '空闲' : 'idle')}
        </Badge>
      </Row>
      {error !== null ? (
        <Callout tone="danger" title={zh ? '无法读取任务' : 'Could not load tasks'}>
          <Text size="sm">{error}</Text>
        </Callout>
      ) : null}
      {stopError !== null ? (
        <Callout tone="danger" title={zh ? '操作失败' : 'Action failed'}>
          <Text size="sm">{stopError}</Text>
        </Callout>
      ) : null}
      {current === null ? (
        <Spinner label={zh ? '正在读取任务状态' : 'Loading task status'} />
      ) : current.tasks.length === 0 ? (
        <EmptyState
          icon="activity"
          title={zh ? '暂无运行中的长任务' : 'No long-running tasks'}
          description={zh
            ? `运行满 ${appearSeconds} 秒且带预计耗时、等待时长或下载进度的任务会显示在这里。在命令描述里写“构建（预计约 2 分钟）”或 "Build (ETA ~90s)" 即可显示估算进度。`
            : `Tasks running for at least ${appearSeconds}s with an ETA, a timed wait or download progress appear here. Add "Build (ETA ~90s)" to a command description for an estimated progress bar.`}
        />
      ) : (
        <Stack gap="sm">
          {shown.map((task) => <TaskCard key={task.id} task={task} zh={zh} />)}
          {current.hiddenCount > 0 ? (
            <Text size="xs" muted>
              {zh
                ? `另有 ${current.hiddenCount} 个任务尚未显示（未达到 ${appearSeconds} 秒阈值或超出面板上限）`
                : `${current.hiddenCount} more task${current.hiddenCount === 1 ? '' : 's'} hidden (below the ${appearSeconds}s threshold or over the panel limit)`}
            </Text>
          ) : null}
        </Stack>
      )}
      <Text size="xs" muted>
        {zh
          ? 'ETA 写法：预计约 2 分钟 / ETA ~90s。停止按钮会向关联终端发送 Ctrl+C，需要二次确认；移除只隐藏列表项，不会终止进程。'
          : 'ETA syntax: "预计约 2 分钟" / "ETA ~90s". Stop sends Ctrl+C to the linked terminal and asks for confirmation; Dismiss only hides the row.'}
      </Text>
    </Stack>
  )
}
