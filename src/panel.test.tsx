import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panel from './panel'
import type { TasksSnapshot, TaskView } from './protocol'

let view: TestPanel | undefined

afterEach(async () => {
  await view?.unmount()
  view = undefined
})

function task(): TaskView {
  return {
    id: 'cmd-1',
    kind: 'command',
    title: '构建项目',
    fullTitle: '构建项目\nnpm run build',
    startedAt: Date.now() - 45000,
    elapsedSeconds: 45,
    estimateSeconds: 90,
    remainingSeconds: 45,
    fill: 0.5,
    variant: 'estimated',
    tone: 'normal',
    estimated: true,
    status: 'running',
    terminalId: 'terminal-1',
    tool: 'Bash',
    agent: 'claude',
    background: false,
    canStop: true,
    canShowOutput: true
  }
}

function emptySnapshot(): TasksSnapshot {
  return { tasks: [], totalActive: 0, hiddenCount: 0, appearAfterMs: 10000, now: Date.now() }
}

function runningSnapshot(): TasksSnapshot {
  return { tasks: [task()], totalActive: 1, hiddenCount: 0, appearAfterMs: 0, now: Date.now() }
}

test('shows the empty state when no task meets the threshold', async () => {
  const host = mockHost({ requests: { 'tasks.list': () => emptySnapshot() } })
  view = await mount(panel, { host, locale: 'zh-CN' })
  assert.ok(view.find({ text: /暂无运行中的长任务/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('renders a task, expands output and confirms stop', async () => {
  const stops: unknown[] = []
  const host = mockHost({
    requests: {
      'tasks.list': () => runningSnapshot(),
      'tasks.output': () => ({ text: 'line one\nline two', truncated: false }),
      'tasks.stop': (input) => {
        stops.push(input)
        return { ok: true }
      },
      'tasks.dismiss': () => ({ ok: true })
    }
  })
  view = await mount(panel, { host, locale: 'zh-CN' })

  assert.ok(view.find({ text: '构建项目' }))
  assert.ok(view.find({ text: /50% · 预计约 1 分 30 秒/ }))
  assert.ok(view.find({ text: /预计约 1 分 30 秒 · 已用 0:45 · 剩余 0:45/ }))

  await view.press({ text: '查看输出' })
  assert.ok(view.find({ text: '收起' }))
  assert.match(JSON.stringify(view.tree()), /line one/)

  await view.press({ text: '停止' })
  assert.ok(view.find({ text: '确认停止' }))
  assert.equal(stops.length, 0)

  await view.press({ text: '确认停止' })
  assert.deepEqual(stops, [{ taskId: 'cmd-1' }])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('updates from worker posts', async () => {
  const host = mockHost({ requests: { 'tasks.list': () => runningSnapshot() } })
  view = await mount(panel, { host, locale: 'zh-CN' })
  await view.post('tasks.changed', emptySnapshot())
  assert.ok(view.find({ text: /暂无运行中的长任务/ }))
})

test('renders every concurrent task instead of limiting the list', async () => {
  const tasks = Array.from({ length: 5 }, (_, index) => ({
    ...task(),
    id: `cmd-${index + 1}`,
    title: `并发任务 ${index + 1}`
  }))
  const snapshot: TasksSnapshot = {
    tasks,
    totalActive: 5,
    hiddenCount: 0,
    appearAfterMs: 0,
    now: Date.now()
  }
  const host = mockHost({ requests: { 'tasks.list': () => snapshot } })
  view = await mount(panel, { host, locale: 'zh-CN' })

  assert.ok(view.find({ text: '5 个运行中' }))
  for (const item of tasks) {
    assert.ok(view.find({ text: item.title }))
  }
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('renders a Chat agent without terminal output or stop actions', async () => {
  const base = task()
  delete (base as Partial<TaskView>).terminalId
  delete (base as Partial<TaskView>).estimateSeconds
  delete (base as Partial<TaskView>).remainingSeconds
  const chatTask: TaskView = {
    ...base,
    id: 'chat-1',
    title: 'Codex Chat · 然',
    chat: true,
    fill: 0,
    variant: 'indeterminate',
    estimated: false,
    canStop: false,
    canShowOutput: false
  }
  const snapshot: TasksSnapshot = {
    tasks: [chatTask],
    totalActive: 1,
    hiddenCount: 0,
    appearAfterMs: 0,
    now: Date.now()
  }
  const host = mockHost({ requests: { 'tasks.list': () => snapshot } })
  view = await mount(panel, { host, locale: 'zh-CN' })

  assert.ok(view.find({ text: /Codex Chat/ }))
  assert.ok(view.find({ text: 'Chat' }))
  const progress = view.find({ type: 'Progress' })
  assert.ok(progress, 'chat task renders a progress bar')
  assert.ok(typeof progress.props.value === 'number' && progress.props.value > 0, 'chat progress bar has a visible value')
  assert.equal(view.find({ text: '查看输出' }), null)
  assert.equal(view.find({ text: '停止' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})
