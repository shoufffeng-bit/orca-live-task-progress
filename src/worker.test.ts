import { afterEach, assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

const hooks = ['agent.tool.before', 'agent.tool.after', 'agent.prompt.before'] as const
const stopWorkers: (() => Promise<void>)[] = []

afterEach(async () => {
  while (stopWorkers.length > 0) await stopWorkers.pop()!()
})

async function start(host: ReturnType<typeof mockHost>) {
  const worker = await mountWorker(main, { host, hooks: [...hooks] })
  stopWorkers.push(() => worker.deactivate())
  return worker
}

test('tracks a shell call from before to after and updates the status bar', async () => {
  const host = mockHost({ settings: { appearAfterMs: 0 } })
  const worker = await start(host)
  const before = {
    agent: 'claude',
    workspaceId: 'workspace-1',
    terminalId: 'terminal-1',
    tool: 'Bash',
    callId: 'call-1',
    input: {
      command: 'npm run build',
      description: '构建项目（预计约 2 分钟）',
      timeoutMs: 120000
    }
  }
  await worker.hooks.fire('agent.tool.before', before)
  let snapshot = await worker.request('tasks.list')
  assert.equal(snapshot.tasks.length, 1)
  assert.equal(snapshot.tasks[0].title, '构建项目（预计约 2 分钟）')
  assert.equal(snapshot.tasks[0].estimateSeconds, 120)
  assert.equal(snapshot.tasks[0].status, 'running')
  assert.ok(host.callsOf('statusBar.update').some(call => (call as { visible?: boolean }).visible === true))

  await worker.hooks.fire('agent.tool.after', before)
  snapshot = await worker.request('tasks.list')
  assert.equal(snapshot.tasks.length, 0)
  assert.deepEqual(worker.refusals, [])
})

test('strict mode denies long shell calls without an ETA and allows short or estimated ones', async () => {
  const host = mockHost({ settings: { appearAfterMs: 10000, requireEstimate: true } })
  const worker = await start(host)

  const denied = await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: 'workspace-1',
    terminalId: 'terminal-1',
    tool: 'Bash',
    callId: 'long-1',
    input: { command: 'npm run build', timeoutMs: 60000 }
  })
  assert.equal(denied.kind, 'deny')

  const allowed = await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: 'workspace-1',
    terminalId: 'terminal-1',
    tool: 'Bash',
    callId: 'long-2',
    input: {
      command: 'npm run build',
      description: 'Build (ETA ~90s)',
      timeoutMs: 60000
    }
  })
  assert.equal(allowed.kind, 'continue')

  const short = await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: 'workspace-1',
    terminalId: 'terminal-1',
    tool: 'Bash',
    callId: 'short-1',
    input: { command: 'echo hello', timeoutMs: 5000 }
  })
  assert.equal(short.kind, 'continue')
  assert.deepEqual(worker.refusals, [])
})

test('reads wait and download progress, returns output and sends Ctrl+C to stop', async () => {
  const host = mockHost({
    settings: { appearAfterMs: 0 },
    results: {
      'terminal.read': {
        lines: ['model.bin 62% 12.4 MB/s est. total 1:12'],
        truncated: false
      },
      'terminal.sendText': { accepted: true }
    }
  })
  const worker = await start(host)

  await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: 'workspace-1',
    terminalId: 'terminal-2',
    tool: 'download_file',
    callId: 'download-1',
    input: { url: 'https://example.org/model.bin', path: 'models/model.bin' }
  })
  let snapshot = await worker.request('tasks.list')
  assert.equal(snapshot.tasks[0].kind, 'download')
  assert.equal(snapshot.tasks[0].title, 'model.bin')
  assert.equal(snapshot.tasks[0].variant, 'measured')
  assert.equal(snapshot.tasks[0].percent, 62)

  const output = await worker.request('tasks.output', { taskId: snapshot.tasks[0].id })
  assert.match(output.text, /model\.bin 62%/)
  assert.equal(output.truncated, false)

  const stopped = await worker.request('tasks.stop', { taskId: snapshot.tasks[0].id })
  assert.equal(stopped.ok, true)
  const send = host.callsOf('terminal.sendText').at(-1) as {
    terminalId: string
    text: string
    enter: boolean
  }
  assert.deepEqual(send, { terminalId: 'terminal-2', text: '\u0003', enter: false })

  await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: 'workspace-1',
    terminalId: 'terminal-3',
    tool: 'Bash',
    callId: 'wait-1',
    input: { command: 'Start-Sleep -Seconds 30' }
  })
  snapshot = await worker.request('tasks.list')
  const wait = snapshot.tasks.find(item => item.kind === 'wait')
  assert.ok(wait)
  assert.equal(wait.estimateSeconds, 30)
  assert.deepEqual(worker.refusals, [])
})

test('refreshes every concurrent download across bounded batches', async () => {
  const host = mockHost({
    settings: { appearAfterMs: 0 },
    results: { 'terminal.read': { lines: ['model.bin 40%'], truncated: false } }
  })
  const worker = await start(host)
  const realNow = Date.now
  let now = realNow()
  Date.now = () => now
  try {
    for (let index = 0; index < 12; index++) {
      await worker.hooks.fire('agent.tool.before', {
        agent: 'claude',
        workspaceId: 'workspace-1',
        terminalId: `download-terminal-${index}`,
        tool: 'download_file',
        callId: `download-${index}`,
        input: { url: `https://example.org/model-${index}.bin`, path: `model-${index}.bin` }
      })
    }

    await worker.request('tasks.list')
    now += 1001
    await worker.request('tasks.list')
  } finally {
    Date.now = realNow
  }

  const terminalIds = host.callsOf('terminal.read').map(call =>
    (call as { terminalId: string }).terminalId
  )
  assert.equal(new Set(terminalIds).size, 12)
  assert.deepEqual(worker.refusals, [])
})

test('shows working Codex Chat agents when terminal tool hooks are unavailable', async () => {
  const now = Date.now()
  const host = mockHost({
    settings: { appearAfterMs: 0 },
    results: {
      'agents.list': {
        agents: [
          {
            terminalId: null,
            title: '然',
            agent: 'codex',
            state: 'working',
            stateStartedAt: now - 12000,
            sessionId: 'chat-1',
            task: null
          },
          {
            terminalId: 'terminal-1',
            title: 'Terminal agent',
            agent: 'claude',
            state: 'working',
            stateStartedAt: now - 5000,
            sessionId: 'terminal-session-1',
            task: null
          }
        ]
      }
    }
  })
  const worker = await start(host)

  let snapshot = await worker.request('tasks.list')
  assert.equal(snapshot.tasks.length, 1)
  assert.equal(snapshot.tasks[0].id, 'chat:chat-1')
  assert.equal(snapshot.tasks[0].title, 'Codex Chat · 然')
  assert.equal(snapshot.tasks[0].chat, true)
  assert.equal(snapshot.tasks[0].canStop, false)
  assert.equal(snapshot.tasks[0].canShowOutput, false)
  assert.ok(snapshot.tasks[0].elapsedSeconds >= 11)

  const status = host.callsOf('statusBar.update').at(-1) as {
    text?: string
    visible?: boolean
  }
  assert.equal(status.visible, true)
  assert.match(status.text ?? '', /Codex Chat · 然/)

  host.respond('agents.list', { agents: [] })
  snapshot = await worker.request('tasks.list')
  assert.equal(snapshot.tasks.length, 0)
  assert.deepEqual(worker.refusals, [])
})

test('keeps dismissed Chat tasks hidden until the chat stops working', async () => {
  const now = Date.now()
  const active = {
    agents: [
      {
        terminalId: null,
        title: 'Long chat',
        agent: 'codex',
        state: 'working',
        stateStartedAt: now - 5000,
        sessionId: 'chat-dismiss',
        task: null
      }
    ]
  }
  const host = mockHost({
    settings: { appearAfterMs: 0 },
    results: { 'agents.list': active }
  })
  const worker = await start(host)

  let snapshot = await worker.request('tasks.list')
  assert.equal(snapshot.tasks.length, 1)
  const dismissed = await worker.request('tasks.dismiss', { taskId: 'chat:chat-dismiss' })
  assert.equal(dismissed.ok, true)
  snapshot = await worker.request('tasks.list')
  assert.equal(snapshot.tasks.length, 0)

  host.respond('agents.list', { agents: [] })
  await worker.request('tasks.list')
  host.respond('agents.list', active)
  snapshot = await worker.request('tasks.list')
  assert.equal(snapshot.tasks.length, 1)
  assert.deepEqual(worker.refusals, [])
})

test('keeps background tasks after the tool returns, allows dismiss, and cleans foreground orphans', async () => {
  const host = mockHost({ settings: { appearAfterMs: 0 } })
  const worker = await start(host)
  const background = {
    agent: 'claude',
    workspaceId: 'workspace-1',
    terminalId: 'terminal-1',
    tool: 'Bash',
    callId: 'bg-1',
    input: { command: 'npm run dev', description: 'Dev server', run_in_background: true }
  }
  await worker.hooks.fire('agent.tool.before', background)
  await worker.hooks.fire('agent.tool.after', background)
  let snapshot = await worker.request('tasks.list')
  assert.equal(snapshot.tasks.length, 1)
  assert.equal(snapshot.tasks[0].background, true)

  await worker.request('tasks.dismiss', { taskId: snapshot.tasks[0].id })
  snapshot = await worker.request('tasks.list')
  assert.equal(snapshot.tasks.length, 0)

  await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: 'workspace-1',
    terminalId: 'terminal-9',
    tool: 'Bash',
    callId: 'orphan-1',
    input: { command: 'npm test' }
  })
  await worker.emit('agent.status.changed', {
    workspaceId: 'workspace-1',
    paneKey: 'pane-1',
    terminalId: 'terminal-9',
    state: 'done',
    receivedAt: Date.now()
  })
  snapshot = await worker.request('tasks.list')
  assert.equal(snapshot.tasks.length, 0)
})

test('adds ETA guidance to Orca-submitted prompts only when enabled', async () => {
  const host = mockHost({ settings: { appearAfterMs: 10000, suggestEstimate: true } })
  const worker = await start(host)
  const decision = await worker.hooks.fire('agent.prompt.before', {
    agent: 'claude',
    terminalId: 'terminal-1',
    prompt: 'Fix the build',
    inputKind: 'launch'
  })
  assert.equal(decision.kind, 'continue')
  assert.match(decision.event.prompt, /\[Live Task Progress\]/)
  assert.match(decision.event.prompt, /ETA ~90s/)
  const disabledHost = mockHost({ settings: { suggestEstimate: false } })
  const disabledWorker = await start(disabledHost)
  const unchanged = await disabledWorker.hooks.fire('agent.prompt.before', {
    agent: 'claude',
    terminalId: 'terminal-1',
    prompt: 'Fix the build',
    inputKind: 'launch'
  })
  assert.equal(unchanged.kind, 'continue')
  assert.equal(unchanged.event.prompt, 'Fix the build')
})

test('restores active tasks saved in storage', async () => {
  const host = mockHost({
    settings: { appearAfterMs: 0 },
    storage: {
      activeTasks: [
        {
          id: 'saved-1',
          agent: 'claude',
          workspaceId: 'workspace-1',
          tool: 'Bash',
          kind: 'command',
          title: 'Saved task',
          fullTitle: 'Saved task',
          command: 'sleep 30',
          description: 'Saved task',
          startedAt: Date.now() - 15000,
          estimateSeconds: 30,
          background: false,
          detached: false,
          status: 'running',
          output: ''
        }
      ]
    }
  })
  const worker = await start(host)
  const snapshot = await worker.request('tasks.list')
  assert.equal(snapshot.tasks.length, 1)
  assert.equal(snapshot.tasks[0].title, 'Saved task')
  assert.deepEqual(worker.refusals, [])
})

test('keeps concurrent tasks without callId and matches each after event by input', async () => {
  const host = mockHost({ settings: { appearAfterMs: 0 } })
  const worker = await start(host)
  const base = {
    agent: 'codex',
    workspaceId: 'workspace-1',
    terminalId: 'terminal-1',
    tool: 'Bash'
  }
  const first = { ...base, input: { command: 'Start-Sleep -Seconds 30' } }
  const second = { ...base, input: { command: 'Start-Sleep -Seconds 60' } }

  await worker.hooks.fire('agent.tool.before', first)
  await worker.hooks.fire('agent.tool.before', second)
  let snapshot = await worker.request('tasks.list')
  assert.equal(snapshot.tasks.length, 2)
  const status = host.callsOf('statusBar.update').at(-1) as {
    text?: string
    tooltip?: string
    visible?: boolean
  }
  assert.equal(status.visible, true)
  assert.match(status.text ?? '', /^任务 2 · /)
  assert.match(status.text ?? '', /nds 30 0% · 剩余 0:30/)
  assert.match(status.text ?? '', /nds 60 0% · 剩余 1:00/)
  assert.match(status.text ?? '', /剩余 \d+:\d{2} · Start-S/);
  assert.match(status.tooltip ?? '', /Start-Sleep -Seconds 30 · 0% · 剩余/)
  assert.match(status.tooltip ?? '', /Start-Sleep -Seconds 60 · 0% · 剩余/)

  await worker.hooks.fire('agent.tool.after', first)
  snapshot = await worker.request('tasks.list')
  assert.equal(snapshot.tasks.length, 1)
  assert.equal(snapshot.tasks[0].title, 'Start-Sleep -Seconds 60')

  const third = { ...base, input: { command: 'Start-Sleep -Seconds 90' } }
  await worker.hooks.fire('agent.tool.before', third)
  await worker.hooks.fire('agent.tool.after', second)
  snapshot = await worker.request('tasks.list')
  assert.equal(snapshot.tasks.length, 1)
  assert.equal(snapshot.tasks[0].title, 'Start-Sleep -Seconds 90')

  await worker.hooks.fire('agent.tool.after', third)
  snapshot = await worker.request('tasks.list')
  assert.equal(snapshot.tasks.length, 0)
  assert.deepEqual(worker.refusals, [])
})

test('adopts a pending callId into a stable task key and keeps each task status in the status bar', async () => {
  const host = mockHost({ settings: { appearAfterMs: 0 } })
  const worker = await start(host)
  const base = { agent: 'codex', workspaceId: 'workspace-1', terminalId: 'terminal-1', tool: 'shell' }
  const long = { ...base, input: { command: 'Start-Sleep -Seconds 55', run_in_background: true } }
  const short = { ...base, input: { command: 'Start-Sleep -Seconds 20', run_in_background: true } }

  await worker.hooks.fire('agent.tool.before', long)
  await worker.hooks.fire('agent.tool.before', short)
  await worker.hooks.fire('agent.tool.after', { ...long, callId: 'call-long' })
  await worker.hooks.fire('agent.tool.after', { ...short, callId: 'call-short' })

  const snapshot = await worker.request('tasks.list')
  assert.equal(snapshot.tasks.length, 2)
  assert.ok(snapshot.tasks.every(task => !task.id.startsWith('pending:')))

  const status = host.callsOf('statusBar.update').at(-1) as { text?: string; tooltip?: string }
  assert.match(status.text ?? '', /nds 20 0% · 剩余 \d+:\d{2}/)
  assert.match(status.text ?? '', /nds 55 0% · 剩余 \d+:\d{2}/)
  assert.match(status.tooltip ?? '', /Start-Sleep -Seconds 55 · \d+% · 剩余/)
  assert.match(status.tooltip ?? '', /Start-Sleep -Seconds 20 · \d+% · 剩余/)
  assert.deepEqual(worker.refusals, [])
})
