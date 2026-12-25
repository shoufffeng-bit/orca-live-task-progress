# Live Task Progress for Orca

在 Orca 的右侧栏面板和状态栏（左侧）里查看长任务的实时进度、预计剩余时间和终端输出。

这个插件移植了 [HuanYuOWQ/dsh-live-task-progress](https://github.com/HuanYuOWQ/dsh-live-task-progress) 的核心逻辑：

- 当前默认显示阈值为 `0`，任务一开始就显示；可在设置中调整为 `10000` 等阈值，只显示更长的任务；
- 同时运行多个任务时全部显示：每个任务独立显示进度；状态栏摘要显示任务总数和前两个任务的进度，悬停可查看最多 6 个任务；
- 多任务状态栏摘要会把剩余/超时时长紧跟在各自任务标题后，避免把两个任务的时长看混；
- 长任务标题不会被截断，面板会自动换行完整显示；Codex 在 Windows 下用 `powershell.exe -Command` 包装命令时会自动提取真实命令作为标题；
- 从任务描述解析中英文预计耗时（ETA），例如 `构建项目（预计约 2 分钟）`、`Build (ETA ~90s)`；
- 解析等待时长（`等待 30 秒`、`sleep 30`、`Start-Sleep -Seconds 30`），显示已用、剩余或超时；
- 识别下载类工具调用和 `curl` / `wget` / `Invoke-WebRequest` 等命令，从终端输出解析百分比、字节比、预计总时长和停滞提示；
- 并发下载超过 8 个时按批次轮换刷新终端输出，避免较早启动的下载长期得不到进度更新；
- 无终端的 Codex Chat 等结构化对话通过 `agents.list` 显示运行状态、已用时间和可见进度条，结束后自动移除；Chat 卡片不提供终端输出或停止按钮；
- 任务超出预计时间时显示警告；
- 在面板内展开查看实时终端输出；
- 二次确认后向关联终端发送 Ctrl+C 停止任务；
- 可把任务从列表移除而不终止进程；
- 可选严格模式：长 shell 命令缺少 ETA 时拒绝执行；
- 可选在 Orca 提交的提示词末尾补充 ETA 写法提示；
- 活动任务保存在插件存储中，worker 重载后可恢复。

## 安装与加载

直接从 GitHub 安装：

```powershell
orca plugin install shoufffeng-bit/orca-live-task-progress
```

首次安装会返回 `approval_required`，按 Orca 输出的提示，用同一个命令加上 `--approve <fingerprint>` 重新执行即可。

插件目录：`D:\orca\work\工作\orca-live-task-progress`

开发加载：

```powershell
orca plugin dev load "D:\orca\work\工作\orca-live-task-progress"
```

首次加载会返回 `approval_required`，按 Orca 输出的提示，用同一个命令加上 `--approve <fingerprint>` 重新执行即可。加载后可在右侧栏打开 **Live Task Progress** 面板，或执行：

```powershell
orca plugin open local.live-task-progress --panel tasks
```

也可以作为普通插件安装：

```powershell
orca plugin install "D:\orca\work\工作\orca-live-task-progress"
```

从本地文件夹安装时插件键为 `local.live-task-progress`；从 GitHub 安装时 Orca 会用仓库 owner 作为 publisher。

## 使用

1. 让 agent 执行一个较长的 shell 命令，并在 `description` 里写预计耗时，例如：
   - `构建项目（预计约 2 分钟）`
   - `Install dependencies (ETA ~90s)`
   - `下载模型（预计约 5 分钟）`
2. 运行超过显示阈值后，右侧栏 **Live Task Progress** 面板和左下状态栏会出现进度。
3. 点击 **查看输出** 展开终端最新输出；点击 **停止** 后按钮会变成 **确认停止**，再次点击会向关联终端发送 Ctrl+C。
4. 点击 **移除** 只从列表隐藏任务，不会终止进程。

### 设置

在 Orca 的 **设置 → 插件 → Live Task Progress** 中可以调整：

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| 显示阈值（毫秒） | `0` | 任务运行满该时长后才显示。当前默认为 `0`（立即显示），便于测试；可改为 `10000` 只显示运行满 10 秒的任务。 |
| 严格模式：长命令必须提供预计耗时 | 关闭 | 开启后，`timeoutMs > 显示阈值` 或 `run_in_background: true` 的 shell 命令如果缺少 ETA 或等待时长，会通过 `agent.tool.before` 拒绝执行。只有等待 hook 结果的 agent（如 Claude Code）会真正被拦截。 |
| 在 Orca 提交的提示词中补充 ETA 约定 | 开启 | 在 Orca 发起的启动/编排提示词末尾追加一行 ETA 写法建议；不会修改人在聊天中直接输入的消息。 |

### ETA 与等待识别

- 中文：`预计 2 分钟`、`预计约 90 秒`、`预估 1-2 分钟`
- 英文：`ETA ~90s`、`ETA 2m`、`estimate 1m 30s`
- 等待：`等待 30 秒`、`wait 1 minute`、`sleep 30`、`Start-Sleep -Seconds 30`、`timeout /t 15 /nobreak`

没有 ETA 的 shell 命令和 Chat 任务仍会显示可见进度条与已用时间：进度条按运行时长缓慢推进，不生成估算百分比。

## 与 DSH 原插件的适配差异

Orca 的插件 API 与 DSH 不同，因此做了以下适配：

- **显示位置**：Orca 插件 API 只能把面板放在右侧栏，不能注入聊天输入框上方的 dock；本插件用右侧栏 components 面板展示完整任务列表，并把紧凑摘要放在底部状态栏左侧（`alignment: "left"`，需要 Orca `>= 1.4.300`）。
- **任务来源**：通过 Orca 的 `agent.tool.before` / `agent.tool.after` hook 跟踪 shell、等待和下载调用，而不是读取 DSH 的 job registry。
- **下载能力**：Orca 插件不能向 agent 注册新的 `download_file` 工具，因此不包含原插件的并行分段下载、暂停/继续和 SHA-256 校验实现；本插件识别已有的下载工具或 `curl` / `wget` 等命令，并从 `terminal.read` 的输出解析进度。
- **实时输出**：通过 `terminal.read` 读取关联终端最新输出，在面板里用可滚动 `CodeView` 展示。components 面板没有剪贴板 API，因此没有“复制输出”按钮，可在代码视图中手动选择复制。
- **跳过等待**：Orca 没有向正在运行的 chat agent 注入“跳过等待”消息的插件 API，因此未实现该按钮；仍可停止任务、查看输出或移除列表项。
- **停止任务**：二次确认后通过 `terminal.sendText` 向任务关联的终端发送 Ctrl+C（`\u0003`）。如果任务没有 `terminalId`，则只能查看或移除。
- **后台任务**：`run_in_background: true` 的调用在工具返回后仍保留在列表中，直到手动移除或超过 24 小时自动清理，因为 Orca 不提供后台 job 的完成事件。
- **Hook 覆盖范围**：按 Orca 文档，`agent.tool.*` hook 在 SSH / WSL agent 上尚不可用；Claude Code 会等待 hook 结果，其他 agent 可能只上报调用。普通 shell 输出读取支持本地和 SSH 终端。

## 权限

插件声明以下能力：

- `storage:own`：保存活动任务，支持 worker 重载后恢复；
- `settings:own`：读取和响应插件设置；
- `agent:read`：接收 `agent.status.changed` 事件，清理已结束的前台任务；
- `terminal:read`：读取关联终端的实时输出和下载进度；
- `terminal:send`：停止任务时向关联终端发送 Ctrl+C。

## 开发与验证

```powershell
orca plugin validate .
orca plugin check .
orca plugin test .
```

`src/panel.check.ts` 提供 `empty`、`running`、`warning` 三个界面场景；`orca plugin check .` 会离线渲染它们并验证 worker 与面板的请求链路。

项目地址：<https://github.com/shoufffeng-bit/orca-live-task-progress>

主要文件：

- `src/logic.ts`：ETA/等待/下载进度解析、任务分类、进度视图计算；
- `src/worker.ts`：hooks、事件、终端读取、状态栏、存储与面板请求处理；
- `src/panel.tsx`：右侧栏界面；
- `src/protocol.ts`：面板与 worker 的类型契约；
- `src/*.test.ts(x)`：算法、worker 和面板测试。
