import { assert, test } from 'orca/testing'
import {
  buildTaskView,
  classifyCall,
  DEFAULT_SETTINGS,
  estimateGuard,
  formatClock,
  formatDurationLabel,
  parseDownloadProgress,
  parseEstimateSeconds,
  parseWaitSeconds,
  type TaskRecord
} from './logic'

test('shows tasks immediately by default', () => {
  assert.equal(DEFAULT_SETTINGS.appearAfterMs, 0)
})

test('parses Chinese and English ETA formats', () => {
  assert.equal(parseEstimateSeconds('构建项目（预计约 2 分钟）'), 120)
  assert.equal(parseEstimateSeconds('Build (ETA ~90s)'), 90)
  assert.equal(parseEstimateSeconds('Install (estimate 1m 30s)'), 90)
  assert.equal(parseEstimateSeconds('没有预计耗时'), undefined)
})

test('parses waits and shell sleep commands', () => {
  assert.equal(parseWaitSeconds('等待 30 秒'), 30)
  assert.equal(parseWaitSeconds('wait 1 minute'), 60)
  assert.equal(parseWaitSeconds('Start-Sleep -Seconds 30'), 30)
  assert.equal(parseWaitSeconds('Start-Sleep -Milliseconds 1500'), 1.5)
  assert.equal(parseWaitSeconds('sleep 1.5'), 1.5)
  assert.equal(parseWaitSeconds('timeout /t 15 /nobreak'), 15)
  assert.equal(parseWaitSeconds('npm run build'), undefined)
})

test('parses download percentages, byte ratios and stall notices', () => {
  assert.deepEqual(parseDownloadProgress('model.bin 62% 12.4 MB/s'), {
    percent: 62,
    progressText: 'model.bin 62% 12.4 MB/s'
  })
  assert.equal(parseDownloadProgress('12.4MB / 40MB').percent, 31)
  assert.deepEqual(parseDownloadProgress('archive.zip 47%\nno data 22s'), {
    percent: 47,
    stalled: 22,
    progressText: 'archive.zip 47%'
  })
})

test('classifies shell, wait and download tool calls', () => {
  const build = classifyCall('Bash', {
    command: 'npm run build',
    description: '构建项目（预计约 2 分钟）',
    timeout: 120000
  })
  assert.equal(build?.kind, 'command')
  assert.equal(build?.title, '构建项目（预计约 2 分钟）')
  assert.equal(build?.estimateSeconds, 120)
  assert.equal(build?.timeoutMs, 120000)

  const wait = classifyCall('Bash', { command: 'Start-Sleep -Seconds 30' })
  assert.equal(wait?.kind, 'wait')
  assert.equal(wait?.estimateSeconds, 30)

  const curl = classifyCall('Bash', { command: 'curl -o model.bin https://example.org/model.bin' })
  assert.equal(curl?.kind, 'download')
  assert.equal(curl?.title, 'model.bin')

  const download = classifyCall('download_file', { url: 'https://example.org/model.bin', path: 'models/model.bin' })
  assert.equal(download?.kind, 'download')
  assert.equal(download?.title, 'model.bin')

  const codexShell = classifyCall('shell', {
    command: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -Command $& Start-Sleep -Seconds 55; $env:MyVar = 1'
  })
  assert.equal(codexShell?.kind, 'wait')
  assert.equal(codexShell?.title, 'Start-Sleep -Seconds 55')
  assert.equal(codexShell?.estimateSeconds, 55)

  const longDescription = '长标题换行验证：实时任务进度面板中非常长的中文任务标题需要自动换行完整显示，不能被截断，预计约 2 分钟。'.repeat(3)
  const longTitle = classifyCall('Bash', { command: 'npm run build', description: longDescription, timeout: 120000 })
  assert.equal(longTitle?.title, longDescription)

  assert.equal(classifyCall('Read', { path: 'README.md' }), undefined)
})

test('strict mode only rejects long shell commands without an ETA', () => {
  const long = classifyCall('Bash', { command: 'npm run build', timeoutMs: 60000 })
  assert.ok(estimateGuard(long!, 10000))

  const estimated = classifyCall('Bash', { command: 'npm run build', description: 'Build (ETA ~90s)', timeoutMs: 60000 })
  assert.equal(estimateGuard(estimated!, 10000), undefined)

  const short = classifyCall('Bash', { command: 'npm run build', timeoutMs: 5000 })
  assert.equal(estimateGuard(short!, 10000), undefined)

  const background = classifyCall('Bash', { command: 'npm run build', run_in_background: true })
  assert.ok(estimateGuard(background!, 10000))

  const wait = classifyCall('Bash', { command: 'Start-Sleep -Seconds 30', run_in_background: true })
  assert.equal(estimateGuard(wait!, 10000), undefined)
})

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: 'task-1',
    agent: 'claude',
    workspaceId: 'workspace-1',
    terminalId: 'terminal-1',
    tool: 'Bash',
    kind: 'command',
    title: '构建项目',
    fullTitle: '构建项目\nnpm run build',
    command: 'npm run build',
    description: '构建项目',
    startedAt: Date.now() - 95000,
    estimateSeconds: 30,
    background: false,
    detached: false,
    status: 'running',
    output: '',
    ...overrides
  }
}

test('builds measured and estimated progress views', () => {
  const now = Date.now()
  const overrun = buildTaskView(task({ startedAt: now - 95000, estimateSeconds: 30 }), now)
  assert.equal(overrun.variant, 'estimated')
  assert.equal(overrun.tone, 'warning')
  assert.equal(overrun.overrunSeconds, 65)
  assert.equal(overrun.fill, 0.95)
  assert.equal(overrun.estimated, true)

  const download = buildTaskView(task({
    kind: 'download',
    title: 'model.bin',
    startedAt: now - 20000,
    estimateSeconds: undefined,
    output: 'model.bin 62% 12.4 MB/s'
  }), now)
  assert.equal(download.variant, 'measured')
  assert.equal(download.percent, 62)
  assert.equal(download.fill, 0.62)
  assert.equal(download.estimateSeconds, undefined)

  const wait = buildTaskView(task({
    kind: 'wait',
    title: '等待 60 秒',
    startedAt: now - 10000,
    estimateSeconds: 30
  }), now)
  assert.equal(wait.variant, 'estimated')
  assert.equal(wait.remainingSeconds, 20)

  const chat = buildTaskView(task({ chat: true, terminalId: undefined, estimateSeconds: undefined }), now)
  assert.equal(chat.chat, true)
  assert.equal(chat.canStop, false)
  assert.equal(chat.canShowOutput, false)
  assert.equal(chat.variant, 'indeterminate')
  assert.ok(chat.fill > 0, 'indeterminate tasks keep a visible fill')
  assert.ok(chat.fill <= 0.9)
})

test('formats clocks and duration labels', () => {
  assert.equal(formatClock(65), '1:05')
  assert.equal(formatClock(3661), '1:01:01')
  assert.equal(formatDurationLabel(120, true), '2 分钟')
  assert.equal(formatDurationLabel(90, true), '1 分 30 秒')
  assert.equal(formatDurationLabel(90, false), '1m 30s')
})
