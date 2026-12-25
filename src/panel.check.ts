import { defineCheck } from 'orca/testing'

const now = Date.now()

export default defineCheck({
  empty: { settings: { appearAfterMs: 0 } },
  running: {
    settings: { appearAfterMs: 0 },
    results: {
      'terminal.read': {
        lines: ['model.bin 62% 12.4 MB/s est. total 1:12'],
        truncated: false
      }
    },
    storage: {
      activeTasks: [
        {
          id: 'cmd-1',
          agent: 'claude',
          workspaceId: 'workspace-1',
          terminalId: 'terminal-1',
          tool: 'Bash',
          kind: 'command',
          title: '构建项目',
          fullTitle: '构建项目\nnpm run build',
          command: 'npm run build',
          description: '构建项目',
          startedAt: now - 45000,
          estimateSeconds: 90,
          background: false,
          detached: false,
          status: 'running',
          output: ''
        },
        {
          id: 'download-1',
          agent: 'claude',
          workspaceId: 'workspace-1',
          terminalId: 'terminal-2',
          tool: 'download_file',
          kind: 'download',
          title: 'model.bin',
          fullTitle: 'https://example.org/model.bin',
          command: '',
          description: 'Download model.bin',
          startedAt: now - 30000,
          background: false,
          detached: false,
          status: 'running',
          output: '',
          estimateSeconds: 120
        },
        {
          id: 'wait-1',
          agent: 'claude',
          workspaceId: 'workspace-1',
          terminalId: 'terminal-3',
          tool: 'Bash',
          kind: 'wait',
          title: '等待 60 秒',
          fullTitle: '等待 60 秒',
          command: 'Start-Sleep -Seconds 60',
          description: '等待 60 秒',
          startedAt: now - 12000,
          estimateSeconds: 60,
          background: false,
          detached: false,
          status: 'running',
          output: ''
        }
      ]
    }
  },
  warning: {
    settings: { appearAfterMs: 0 },
    results: {
      'terminal.read': {
        lines: ['archive.zip 47% no data 22s'],
        truncated: false
      }
    },
    storage: {
      activeTasks: [
        {
          id: 'cmd-overrun',
          agent: 'claude',
          workspaceId: 'workspace-1',
          terminalId: 'terminal-4',
          tool: 'Bash',
          kind: 'command',
          title: '安装依赖',
          fullTitle: '安装依赖\npnpm install',
          command: 'pnpm install',
          description: '安装依赖',
          startedAt: now - 150000,
          estimateSeconds: 60,
          background: false,
          detached: false,
          status: 'running',
          output: ''
        }
      ]
    }
  }
})
