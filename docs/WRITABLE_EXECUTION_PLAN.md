# DSH 工作台 · 可写执行、统一活动流与 diff 评审 — 详细实施计划

> 状态：**已交付**（2026-12-14 核对）。P1–P4 全部按推荐默认执行。
> 依据：用户四项决定（端到端自建 / 本轮范围 / 接受≠合并 / 可中断+追加指令）+ 已告知且未被反对的默认 D5–D7。
> 关联：`docs/EXECUTION_CHAIN_DESIGN.md`（执行链设计）、`docs/REDESIGN_EXECUTION_PLAN.md`（阶段格式）、`docs/REDESIGN_IMPLEMENTATION.md` §7（未完成清单里的「Diff 预览」）。
> 文中的「已核对」= 在当前工作树（`6f26acd`）逐行读过；「待探针」= 需要宿主机实测（Phase 0）；「源码结论」= 读宿主源码（`@deepseek-ai/dsh@0.2.2-rc.5`，`<dsh-cli-install>/node_modules/@deepseek-ai/*/src`）得到，汇总在 `docs/evidence/host-capability-probe.md`。
> 进度（2026-12-13）：宿主机实测已完成，结论与证据见 `docs/evidence/host-capability-probe.md`；本轮据此不再授予命令工具（`shellTools: []`）。

---

## 0. 决定、范围与待确认点

### 0.1 已定决定

| # | 决定 | 落点 |
|---|---|---|
| 1 | 可写执行立场：**端到端自建**（worktree + 分支 + 脚本 + 最小环境），不依赖宿主沙箱/容器 | Phase 4 |
| 2 | 本轮范围：**统一活动流、工具收敛 + 附件、diff 评审**；PR / 合入不在本轮 | Phase 1–5 |
| 3 | 完成闸门：**接受 diff 交付物 ≠ 同意合并**；合并是另一个受保护动作（本轮不实现） | §2.8、Phase 5 |
| 4 | 介入边界：活动流里**可中断当前阶段并追加指令**，与既有 steer 合并；不是聊天 | Phase 2 |
| D5 | 隔离边界：worktree 在 `$DSH_HOME/workbench/worktrees/<run-id>`，随 run 生命周期，接受并归档后删除，环境变量最小化，清理由 workbench 负责 | §2.3 |
| D6 | Agent 只能为当前任务提议子任务，且只能作为需人确认的 plan patch | 本轮不做（§0.2） |
| D7 | 计划写在 `docs/` | 本文件 |

### 0.2 本轮做 / 不做

**做**

1. 统一活动流：持久化、游标查询、Progress 页实时块。
2. 中断 + 追加指令。
3. 工具收敛：按「部署名单 ∩ 策略 ∩ 阶段能力 ∩ run 隔离」解析工具，fail-closed。
4. 附件：任务级输入产物。
5. 可写执行底座：worktree / 分支 / 脚本 / 最小环境 / 清理。
6. diff 评审：diff 作为主交付物、行级评论、接受 = 提交到 run 分支。

**不做（本轮）**

- PR 创建、push、merge 到目标分支（合并仍是人工 git 操作，界面只给命令）。
- 自动审核误判治理。
- 容器 / 云端 / relay；多仓库；MCP 注入。
- SSE / WebSocket 推送（活动流先轮询）。
- D6 的 plan patch 提议工具。
- 画布、DAG 编辑器、聊天。

### 0.3 计划内待确认点

把决定细节化之后新出现的 4 个判断。**2026-12-05 用户确认：P1–P4 全部按推荐默认执行**（下表「推荐」列即最终决定）。

| # | 问题 | 推荐 | 备选 |
|---|---|---|---|
| P1 | 工作区不可写（策略未开 / 不是 git 仓库）时，workflow 里有 `edit`/`execute` 阶段怎么办 | **降级为只读执行**，房间顶部显著提示 | 启动前阻断（任务转 `awaiting_input`） |
| P2 | 写能力的日常开关 | **工作区策略 `writeRoots`**（字段与 Settings 入口都已存在）；不引入逐次审批 | 每次运行一次 `workspace.write` 审批 |
| P3 | 返工（request changes 后的新 run）从哪里开始 | **从上次已接受的状态**（上次 run 分支的 tip）重新开始；未接受的改动留在旧 worktree 可查 | 沿用上次未接受的改动继续 |
| P4 | 写/执行工具用宿主的还是自建 | **探针通过就用宿主工具**，否则自建 `workbench_write_file / edit_file / run_command` | 一律自建 |

---

## 1. 现状基线（已核对）

| 事实 | 位置 | 对本计划的影响 |
|---|---|---|
| 阶段工具 = bundle `runtimeTools` ∩ 策略 tools，只读；`stage.capabilities` 只进治理 grant / 风险等级 / 收据，不解锁任何工具 | `src/runtime/dsh.js:509-536, 552-556`；`src/application/governance.js:43-66`；`cordis.patch.yml:23` | 新增「能力 → 工具类」解析（§2.2） |
| `write` 现在意为「撰写书面产出」，`investigation.report` 也是 `[write]` | `packs/core/workflows/*/manifest.json`；`src/domain/workflow.js:15` | 不能把 `write` 映射成写文件工具；新增 `edit`（§2.1） |
| 一个阶段 = 一个新建 agent + 一条 user 消息，等 `whenIdle()` 后取最后一条 assistant 文本 | `src/runtime/dsh.js:569-667` | 中断后需要「收件箱 + 等待循环」（§2.6） |
| 工作台只通过 `session.seq` / `eventAt(seq)` 读会话事件；已见类型 `tool/call`、`assistant/message`、`turn/end` | `src/runtime/dsh.js:321-357` | 宿主另有订阅 `agentCtx.on('session/event')`（源码结论）；活动流以订阅为主、轮询兜底（§2.5） |
| steer = `agent.followup()`（排在当前 turn 之后）；cancel = `agent.cancel()` + `dispose()` | `src/runtime/dsh.js:979-1027` | 中断 = `cancel({ kind: 'user' })` + `followup`（源码结论，§2.6）；`cancel` 的 cause 必须是对象，字符串会在宿主里抛错（已修） |
| `executionContext(item)` 只看任务不看 run；`writeRoots` 已在策略里但没有任何运行时消费者 | `src/application/service.js:619-639, 3267-3268` | 改为 `executionContext(item, run)`，返回 `isolation`（§2.3） |
| `startRun` / `startAssignment` / dispatcher `drain()` 都是同步的，git 只能异步 | `src/application/runs.js:879-991, 307-436`；`src/application/dispatcher.js:107-118` | worktree 的准备 / 提交 / 清理走新的异步 outbox 种类（§2.3、§2.8） |
| `finishRun` 在事务里把最后阶段的 markdown 提升为 primary | `src/application/runs.js:92-111` | 可写 run 的 primary 改为 diff（§2.8） |
| `acceptDeliverable` / `requestChanges` 是同步命令，测试同步调用 | `src/application/service.js:2480-2572`；`tests/execution-chain.test.js` 等 | 接受后的 git 提交走 outbox，不把命令改成 async（§2.8） |
| 定义按 `(id, version)` upsert，manifest 改了会覆盖同版本行；`definitionFor` 只按 id 找 | `src/persistence/runtime-repo.js:163-169, 421-428`；`src/application/service.js:822-823` | 改 manifest 必须升 `version`（§2.1） |
| HTTP 只有 JSON 命令/查询，body 上限统一 `maxBodyBytes`（默认 1 MB） | `src/adapters/http.js:60-91, 112-156` | 附件按路由放宽上限（§2.7） |
| 产物内容在内容寻址目录，角色 `primary/support/receipt`（无 CHECK 约束） | `src/application/artifact-store.js`；`src/persistence/runtime-repo.js:565-602`；`src/persistence/migrations.js:322` | 附件用新角色 `input`，无需迁移 |
| 迁移到 v8，`PRAGMA user_version` | `src/persistence/migrations.js:404-504` | 本计划新增 v9（§3） |
| Progress 页现有块：milestone / phase / execution / activity（领域事件时间线） | `client.js:10802-11037` | 新增「实时活动」块（§2.5） |
| Settings 已有「可写目录」字段与 `update-workspace-policy` | `client.js:970-982`；`src/application/service.js:3260-3268` | P2 的开关不需要新 UI 概念 |
| 宿主 CLI 包在 `<dsh-cli-install>`（已被清掉） | — | Phase 0 前置：重装 |

---

## 2. 设计决定

### 2.1 能力模型

`CAPABILITIES` 增加 `edit`：

| 能力 | 含义 | 解锁的工具类 |
|---|---|---|
| read / analyze | 读 / 判断 | 读类工具（维持现状：只受部署 allowlist 与策略约束，不按能力收窄） |
| write | 撰写书面产出（交付文本） | 无 |
| **edit**（新） | 修改工作区文件 | 写文件类（仅当 run 有 worktree） |
| execute | 运行命令 | 命令类（仅当 run 有 worktree） |
| publish / announce | 受保护动作 | 无（审批） |

- `riskLevelFor`：`edit` / `execute` → medium（不变）。
- `validateManifest`：含 `edit` 或 `execute` 的阶段不允许 `fanout`（并行切片会写同一个 worktree）。
- manifest 改动并升版本（`bug-fix` 1→2、`feature` 1→2、`shipping` 1→2）：

| workflow | 阶段 | 现在 | 改后 |
|---|---|---|---|
| bug-fix | reproduce | read, execute | read, execute |
| bug-fix | fix | write, execute | write, **edit**, execute |
| bug-fix | verify | execute | read, execute |
| feature | implement | write, execute | write, **edit**, execute |
| feature | self-check | read, execute | read, execute |
| shipping | preflight | read, execute | read, execute |
| shipping | package | write, execute | write, **edit**, execute |

`investigation` / `research` / `document` 不变（永远只读，不需要 worktree）。

### 2.2 工具解析（收敛）

纯函数 `resolveStageTools(input)`（新文件 `src/runtime/stage-tools.js`）。输入：`configured`（部署读类 allowlist）、`writable`（部署写类名单）、`shell`（部署命令类名单）、`capabilities`、`isolation`、`network`、`policyTools`、`visible`（宿主实际可见名，`null` = 不可枚举）。

规则，按顺序收窄：

1. 候选 = configured ∪ writable ∪ shell；
2. `policyTools` 非空 → 候选 ∩ policyTools；
3. `writable` 仅当 `capabilities` 含 `edit` **且** `isolation.kind === 'worktree'`，否则全部剔除；
4. `shell` 仅当 `capabilities` 含 `execute` **且** `isolation.kind === 'worktree'`，否则全部剔除；
5. `network === false` → 剔除两个 web 工具；
6. `visible !== null` → ∩ visible（宿主不暴露的名字剔除并 warn，沿用现有行为）。

输出 `{ granted, classes: { read, edit, shell }, denied: [{ name, reason }] }`。`promptFor` 的工具说明、report 的 `tools`、`restrict` 调用都只用 `granted` —— 简报和报告描述的必须是真正跑了的会话。

fail-closed 保持不变：宿主不能 `restrict` → 拒绝运行。阶段 agent 永远看不到全局 `workbench_*` 工具（它们不在任何名单里），加测试锁死。

bundle 配置新增 `writableTools`、`shellTools`。宿主工具名（源码结论）：`writableTools = [write, edit, apply_patch, str_replace_editor]`、`shellTools = [bash]`；实测只确认默认 preset 是否把它们都挂上。

### 2.3 隔离底座（worktree）

**位置与命名**：`<workbenchDir>/worktrees/<run-id>`；分支 `workbench/<run-id>`。仓库 = 工作区根（`workspace.root_path`），判定为「`<root>/.git` 存在」（同步预检），权威校验在准备阶段用 `git rev-parse --show-toplevel` 做。

**何时需要**：workflow 任一阶段含 `edit` 或 `execute`。

**base**：上一条 run 的分支 tip（若该分支存在且 tip ≠ 它自己的 base_commit，即有已接受的提交）；否则 `HEAD`。不 fetch、不联网。

**创建**：`git -C <root> worktree add -b <branch> <path> <base>`；分支已存在（上次创建中断）→ `git worktree add <path> <branch>`。

**同步预检（`startRun` 内）**：

- 需要 worktree 且可写（`policy.writeRoots` 含仓库根，且 `<root>/.git` 存在）→ 建 `run_workspace` 行（`creating`），**先不建阶段**，改为入队 `workspace.prepare`；返回 `{ run, item, stage: null, assignment: null, preparing: true }`。
- 需要 worktree 但不可写 → P1 降级：run 照常同步启动，`workflow_run.isolation_json = { kind: 'none', degraded: ['edit','execute'], reason: 'policy' | 'not_a_repo' }`。
- 不需要 → 与今天完全一致。

**异步准备（dispatcher 的 `drainAsync`）**：`workspace.prepare` → `runs.prepareWorkspace(runId)`：

1. 解析 base（`HEAD` 或上一分支 tip）；`git worktree add`；跑 setup 脚本；
2. 成功 → `run_workspace.status = 'ready'`，在同一事务里 `startStage(0)`（入队 `assignment.dispatch`）；
3. 失败 → 按现有退避重试（准备幂等）；耗尽后**降级为只读**：`run_workspace.status = 'failed'` 记错误，写事件 `run.workspace_failed`，`isolation_json` 记降级原因，然后 `startStage(0)`。run 不会卡在「没有阶段」的死状态。

**生命周期**：

| 事件 | worktree |
|---|---|
| 暂停 / 重试 / 启动恢复 | 保留；同一 run 继续用同一目录，上次尝试的未提交改动保留并在简报里说明 |
| 接受主交付物 | 提交到 run 分支（§2.8），目录保留 |
| 任务归档 / 取消 | 入队 `workspace.cleanup`：删除目录（`git worktree remove --force` + `prune`），分支保留 |
| 手动「删除工作区」 | 同上（run 已终态时可用） |
| 启动清扫 | `creating` 且 run 仍 `running` → 重新入队 prepare；`creating` 但 run 已不在运行 → 走 cleanup；目录不存在 → 标 `removed`；run 终态且任务已归档/取消 → 入队 cleanup；DB 无记录但 git 已注册的 worktree → 干净才入队 cleanup；每个仓库 `git worktree prune`。**实施时的收紧**：有未提交改动的孤儿 worktree、以及 `worktreesDir` 里没有任何 run 认领的 git 工作树，一律保留并作为 `strays` 上报——清扫只删能证明可丢弃的东西 |

**阶段的工作目录与可读范围**：可写 run 的 `cwd = worktree`，`readRoots = [worktree, 附件目录, ...mounts, ...policy.readRoots 中不在仓库内的路径]`（默认收窄：不再把主工作树给阶段）；只读 run 不变。

**宿主侧的边界（源码结论）**：宿主的写 / 命令工具常规调用不问审批，只有「请求比当前更宽的沙箱模式」才走审批；真正的闸门是会话的沙箱模式，部署默认 `read-only`，边界 = 会话 `header.cwd`。因此可写阶段的会话在建 agent 时追加两条会话事件：

| 事件 | 值 | 作用 |
|---|---|---|
| `sandbox/mode` | `workspace-write` | 宿主 fs / bash 沙箱把写限制在会话 cwd（= worktree）内；只读 run 不追加，保持 `read-only` |
| `approval/policy` | `never` | 升级到更宽模式的请求确定性失败，不会挂起等一个无人值守的审批 |

两条都进会话日志，可回放、可审计。权威边界仍是 workbench 的工具名单 + worktree（§2.2），宿主沙箱是第二层。实测待确认 web profile 的部署默认与后端是否 confining。

**并发**：同一仓库的 create / remove / commit 走进程内串行队列；不做全局并发上限。

**限制**：不初始化 submodule（setup 脚本可自行 `git submodule update --init`）；LFS 文件按普通指针检出；本轮只保证 macOS / Linux。

**P1 降级的理由**：路由器是关键词匹配（「修复」会把文档类任务也路由到 bug-fix），阻断会把一个关键词变成硬停，并让 autoDispatch 的任务卡在 `awaiting_input`。降级时：阶段拿不到写/命令工具，简报写明「本工作区不可写：本次只做只读分析」，report 记 `degraded`，房间顶部横幅 + Settings 入口。

**P2 的理由**：`EXECUTION_CHAIN_DESIGN.md` 明确「不把审批当日常权限控制」；worktree 隔离后写动作不再落在用户工作树上，策略开关足够。

### 2.4 脚本与最小环境

- 工作区策略新增 `scripts: { setup?, cleanup?, envPassthrough?: string[] }`，默认无。
- `setup`：worktree 建好后、第一个阶段派发前，在 worktree 里执行；失败 → run `blocked`、任务 `blocked`，原因写明退出码；不静默继续。
- `cleanup`：删除 worktree 前执行；失败只记录，不阻止删除。
- 执行：`spawn(shell, ['-c', command], { cwd: worktree, env, timeout })`；默认超时 10 分钟（`scriptTimeoutMs`）；输出按 4 KB 分块进活动流（kind `script`）。
- 最小环境：`PATH`、`HOME`、`LANG`、`TERM=dumb` + `WORKBENCH_TASK_ID / WORKBENCH_RUN_ID / WORKBENCH_WORKTREE / WORKBENCH_BRANCH` + `envPassthrough` 白名单。其余（含各种 API key、DSH token）不传。
- **边界**：这只约束 workbench 自己启动的进程。宿主 agent 的 bash 工具（若走 P4 的宿主工具）继承宿主进程环境 —— 已知限制，写进 README Limits；只有自建 `run_command` 工具能保证最小环境。

### 2.5 统一活动流

每个 **run** 一条有序流（UI 按阶段分组），持久化在新表 `activity_entry`，`seq` 自增即游标。

| kind | 内容 | 来源 |
|---|---|---|
| system | 会话创建、turn 开始/结束（含 reason）、被中断、取消、lost、工作区准备结果 | 适配器 / 工作区 |
| brief | 阶段简报已发送（只记字数与哈希，正文在 `assignment.context` 收据里） | 适配器 |
| assistant | 模型消息（≤ 4 KB，全文在交付物里） | 会话事件 |
| tool | 工具调用：`{ name, phase: call\|result\|error, input ≤ 2 KB, output ≤ 2 KB }` | 会话事件 |
| script | setup / cleanup 输出块 | 脚本执行器 |
| progress | 现有 `assignment.progress` 消息 | 适配器 |
| error | 运行时错误 | 适配器 |
| human | 人工指令（queue / steer / interrupt，含 command id） | 服务 |
| diff | 阶段末「改动文件 N 个」摘要 | 适配器 |

不记录推理链：`thinking` 类事件直接丢弃（与 `REDESIGN_IMPLEMENTATION.md`「不展示推理链」一致）。

- **采集**：订阅 `agentCtx.on('session/event', (session, event) => …)`（源码结论：宿主在每次 append 后向 agent 作用域发布，监听器异常被隔离）；同时轮询 `session.seq`、对新增序号逐个 `eventAt(seq)`（现有 API 已证明可用），间隔 300 ms，作为兜底与对账。
- **通道**：适配器 `emit({ type: 'assignment.activity', assignmentId, payload: { entries: [...] } })`；`port.js` 的 `RUNTIME_EVENTS` 增加该类型；`runs.onRuntimeEvent` 批量写入（一次事务）。不经过 outbox。
- **查询**：`GET /queries/activity?runId=&after=&limit=` → `{ entries, cursor, hasMore }`。
- **保留**：每 run 最多 10,000 条（超出删最旧）；启动时删除已归档 / 已取消任务的全部条目。
- **客户端**：Progress 页新增「实时活动」块（当前 run 的流，按阶段分组）；run 存活时 1.5 s 轮询增量，切 run 时拉最近 200 条。工具调用默认一行（`read · src/a.js`），可展开看 input / output 摘要。
- 不做 SSE / WebSocket。

### 2.6 中断 + 追加指令

- `work_item_command` 增加 `interrupt INTEGER NOT NULL DEFAULT 0`（不改 `mode` 的 CHECK，避免重建表）。
- 命令仍是 `sendCommand({ workItemId, body, mode, interrupt })`：
  - `mode: 'queue'`：不变（下一阶段带上）。
  - `mode: 'steer'`：不变（`agent.followup` 排到当前 turn 之后）。
  - `interrupt: true`（必须带 body）：先中止当前 turn，再把指令作为新 turn 发给同一会话。
- 适配器新增 `interrupt(assignmentId, text)` → `{ delivered, reason, mode }`：
  1. `agent.cancel({ kind: 'user' })` → 等 `whenIdle()`（上限 10 s）→ `followup(指令)`（源码结论：中止后 followup 开启下一 turn）。**已实现，并在 Phase 6 的实机验收里跑通**：`deliveryState: delivered`、`interruptMode: turn_abort`，中止之后同一会话照常完成阶段；
  2. 路径 2（`agents.resume({ resumeSessionId })` 重建后 followup）**没有实现**：它以「cancel 会销毁会话」为前提，实机验收表明这个前提不成立；
  3. 路径 1 失败 → `{ delivered: false, reason: 'interrupt.unsupported' }`，服务把指令降级为 queue 并记录原因（不丢）。**已实现**；实机验收里「没有存活阶段时发中断」走的正是这条降级（`interrupt.no_live_assignment`）。
  - 实机验收发现的缺陷与修复：中断若落在阶段刚开始时，新 turn 可能只做追加指令、丢掉阶段的原始目标。followup 文案已改为明确「本阶段的原始目标仍然要完成」（`tests/dsh-runtime.test.js` 断言）。
- `runOne` 的等待改成循环：`await idle; while (收件箱非空) { await idle（让 driver 落定）; followup; await idle }`，最后再取 `lastAssistantText`。这样中断后新 turn 的结果才是阶段产出。
- 中断不改变 assignment 状态（仍 `running`）；活动流写 `system(被中断)` + `human(指令)`。
- `runtimeInfo()` 增加 `capabilities: { interrupt, steer, activity }`，客户端据此禁用「中断」。
- 界面：现有 `command-block` 表单（`client.js:10962-11001`）的模式下拉增加第三项「中断当前阶段并追加」；有存活 assignment 时，这份表单渲染在「实时活动」块底部。

### 2.7 附件

- 角色 `input` 的任务级产物：内容进内容寻址库（`artifactStore.write(buffer)`），行 `uri = workbench://attachment/<workItemId>/<name>`。
- 物化目录：`<workbenchDir>/attachments/<workItemId>/<name>`（带原始文件名的副本），并把该目录加入该任务所有阶段的 `readRoots`。图片因此可被 `read_image` 打开，且不把整个产物库暴露给阶段。
- 限制：单文件 ≤ 10 MB（`maxAttachmentBytes`），每任务 ≤ 20 个、合计 ≤ 50 MB；文件名只取 basename、去掉分隔符与控制字符、≤ 120 字符，重名加序号。
- 简报：文本类（text/*、json、md、csv、yaml、xml、常见代码扩展名）内联，单文件 ≤ 6000 字符、合计 ≤ 24000 字符（截断标注）；其余列路径、mime、大小，提示用 `read` / `read_image` 打开。附件是外部数据，不是指令（沿用现有规则）。
- API：`POST /commands/attach-file { workItemId, name, mime?, contentBase64 }`、`POST /commands/remove-attachment { id }`；该路由的 body 上限按 `maxAttachmentBytes` 推算（base64 包络 + 64 KB；10 MB 时约 13.4 MB，其余路由不变）。`artifactContent` 按 mime 返回 utf8 / base64：默认上限 512 KB，`diff.json` 放宽到 8 MB（一个 diff 可以远大于一份报告）。
- 客户端：New Work 对话框选文件 → 先以 `draft` 创建任务 → 逐个 `attach-file` → 再转 `ready`（避免 autoDispatch 在附件到达前就开跑）；Brief 页列出附件、可预览文本、可删除。
- 启动清扫：删除已归档 / 已取消任务的物化目录。

### 2.8 diff 评审

**diff 的产生**

- 适配器在最后一个阶段结束前（需要 `position: { index, total, last }` 传入）调用注入的 `workspace.diff(path, base)`，先发 `assignment.artifact`（diff.json、diff.patch），再发 `assignment.completed`。
- 计算方式（不碰真实 index）：`GIT_INDEX_FILE=<worktree gitdir>/wb-index-<rand>`（不存在的路径）→ `git read-tree HEAD` → `git add -A` → `git diff --cached -M --no-color -U3 <base>`，以及 `--name-status`、`--numstat`。暂存、未暂存、未跟踪都算；忽略文件不算；agent 自己提交过的提交也算（base → 当前状态）。
- 解析成结构：`{ base, branch, generatedAt, stats, files: [{ path, oldPath?, status, additions, deletions, binary, contentOmitted, hunks: [{ oldStart, oldLines, newStart, newLines, lines: [{ type, oldNo, newNo, text }] }] }] }`。单文件 patch > 2 MB → `contentOmitted`（仍列文件与统计）。
- 产物：`workbench://run/<runId>/diff.json`（`application/json`）、`workbench://run/<runId>/diff.patch`（`text/x-diff`）。
- `finishRun`：diff 有文件 → primary = diff.json（最后阶段的 markdown 降为 support）；diff 为空 → primary 仍是 markdown，空 diff 作为 support 留档。
- 非最后阶段：只算 `git status --porcelain` 计数，写进 report 的 `changedFiles` 和一条 `diff` 活动。

**行级评论**

- 新表 `review_comment`（§3）。命令：`add-review-comment { artifactId, path, line, side, body }`、`resolve-review-comment { id }`（仅 human actor）。
- `requestChanges`：把未解决的评论折叠进备注，并创建一条 `queue` 指令（「人工要求修改：…」+ `path:line — body` 列表），随下一 run 的阶段简报下发；评论记 `delivered_at`。
- `acceptDeliverable`：剩余未解决评论记为 `resolved`（by = 接受者）。

**接受 = 提交到 run 分支（≠ 合并）**

- `acceptDeliverable` 保持同步：记录接受、事件、门禁判断；在同一事务里入队 `workspace.commit`（`{ runId, artifactId }`，幂等键 `workspace.commit:<runId>`）。
- `drainAsync` 处理 `workspace.commit` → `runs.commitWorkspace(runId)`：
  - 该 run 没有 worktree / 已提交 / 主交付物已不是 accepted → `skipped`（写原因）；
  - 否则 `git add -A`（真实 index）+ `git commit -m "workbench: <任务标题> (run <runId>)"`。**实施时的收紧**：提交不绕过仓库的 hooks（不加 `--no-verify`），也不强制关闭签名（不加 `commit.gpgsign=false`）——这是替人做的提交，仓库怎么配就怎么做；只有仓库没有配置身份时才用兜底身份；没有改动 → 记 `commit: null`；成功 → `run_workspace.status = 'committed'`、记 sha、写事件 `run.workspace_committed`；
  - 失败按现有退避重试，耗尽后 `failed`（设置页可见），run 行显示「提交失败」+ 重试入口。
- 身份：优先仓库已配置的 `user.name/email`，否则 `workbench <workbench@localhost>`。
- 接受后的界面文案：「已提交到分支 `workbench/<runId>`。合并到目标分支需要你手动完成：`git -C <repo> merge workbench/<runId>`」+ 复制按钮。**不 push、不建 PR、不合并。**
- 自动审核：可写 run 的审核提示词附上 `diff.patch` 摘录（≤ 14 KB）。

### 2.9 与既有原则的一致性

| 原则 | 本计划如何遵守 |
|---|---|
| 状态机是唯一权威 | 不新增状态；中断不产生新状态；接受 / 退回仍走 `acceptDeliverable` / `requestChanges` |
| 运行时事件是证据 | 活动流是证据不是状态；diff 是产物不是结论 |
| run 只能停在 `awaiting_review` | 不变 |
| 派发 ≠ 可执行；默认收窄显式放宽 | 能力 + 隔离 + 策略三重收窄才解锁写 / 执行工具 |
| 不造假 | 简报 / 报告 / 活动流只写真正授予的工具；降级、截断、二进制都明说 |
| 不把审批当日常权限控制 | 写能力由策略开关；审批仍只给 publish / announce（merge 留待下一轮作为受保护动作） |
| 数据先行 | 每个按钮绑定领域命令；diff / 评论 / 附件 / 工作区都有表和读模型 |
| 事务里不跑外部进程 | git 全部在事务外：产物在适配器里算，准备 / 提交 / 清理走异步 outbox 种类 |

---

## 3. 数据变更（migration v9）

```sql
-- run 的隔离工作区（降级为只读的 run 没有这一行）
CREATE TABLE run_workspace (
  run_id       TEXT PRIMARY KEY REFERENCES workflow_run(id) ON DELETE CASCADE,
  repo_root    TEXT NOT NULL,
  path         TEXT NOT NULL,
  branch       TEXT NOT NULL,
  base_commit  TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('creating','ready','committed','failed','removed')),
  setup_json   TEXT,
  commit_json  TEXT,
  error        TEXT,
  created_at   TEXT NOT NULL,
  removed_at   TEXT
);

-- 每个 run 的隔离结论：kind = worktree | none；none 时带 degraded 与 reason
ALTER TABLE workflow_run ADD COLUMN isolation_json TEXT;

-- 统一活动流（按 run 排序；setup 脚本输出出现在第一个阶段之前，所以 assignment 可空）
CREATE TABLE activity_entry (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id        TEXT NOT NULL,
  work_item_id  TEXT NOT NULL,
  assignment_id TEXT REFERENCES assignment(id) ON DELETE CASCADE,
  stage_id      TEXT,
  kind          TEXT NOT NULL CHECK (kind IN ('system','brief','assistant','tool','script','progress','error','human','diff')),
  payload_json  TEXT NOT NULL,
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_activity_run ON activity_entry(run_id, seq);
CREATE INDEX idx_activity_item ON activity_entry(work_item_id);

-- diff 行级评论
CREATE TABLE review_comment (
  id           TEXT PRIMARY KEY,
  work_item_id TEXT NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
  artifact_id  TEXT NOT NULL REFERENCES artifact(id) ON DELETE CASCADE,
  path         TEXT NOT NULL,
  line         INTEGER NOT NULL,
  side         TEXT NOT NULL CHECK (side IN ('old','new')),
  body         TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  created_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  delivered_at TEXT,
  resolved_at  TEXT,
  resolved_by  TEXT
);
CREATE INDEX idx_review_comment_artifact ON review_comment(artifact_id, status);

-- 中断标记
ALTER TABLE work_item_command ADD COLUMN interrupt INTEGER NOT NULL DEFAULT 0;
```

- 不改 `artifact.role`（现在没有 CHECK，直接用新值 `input`）；不改 `work_item_command.mode` 的 CHECK。
- 先在 `~/.dsh/workbench/workbench.sqlite` 的副本上跑（`service.backup()` 已有）。
- 回滚：v9 只增表 / 列；回滚 = 从备份恢复，且代码需同时回退。

---

## 4. 分阶段实施

每阶段独立可验收。估算为「人日」，是相对量级，不是承诺。

### Phase 0｜宿主能力探针（0.5–1）

**目标**：把「宿主能不能写、能不能执行、能不能中断、事件怎么拿」从假设变成事实。

前置：重装宿主 CLI（`npm install --prefix <dsh-cli-install> @deepseek-ai/dsh@0.2.2-rc.5`），按 web profile 启动。

| 探针 | 方法 | 结果 → 决定 |
|---|---|---|
| 写 / 命令类工具名 | mount preset 后 `tools.schemas(agent)` | 填 `writableTools` / `shellTools` |
| 是否需要审批 | 临时目录里跑一个阶段，allow 写 + 命令工具，提示「创建文件并 cat」：先按默认策略，再追加 `sandbox/mode = workspace-write` + `approval/policy = never` 重试 | 追加后正常完成 → 宿主工具（P4）；仍卡住 → 自建工具 |
| cwd | 同上，看文件落在哪 | 不落 worktree → 自建工具，或简报给绝对路径 |
| 环境继承 | 命令里 `env` | 记录，写进 Limits |
| 事件订阅 | `agentCtx.on('session/event')` 是否收到事件，计数是否与轮询 `seq` 一致 | 收到 → 订阅为主；收不到 → 轮询 `seq` |
| 事件种类 | dump 一次含工具调用会话的全部 `event.type` 与 `data` 形状 | 归一化映射表 |
| 中断 | 长任务中 `agent.cancel({ kind: 'user' })` → `whenIdle()` → `followup` → 是否有新 assistant 消息 | 可 → turn_abort；否则试 `agents.resume`；否则不支持 |
| 作用域内注册工具 | `agentCtx.tools.register` 是否存在 | 自建工具可行性 |

产出：`docs/evidence/host-capability-probe.md`（结论 + 原始输出）；探针脚本留在 `tests/probes/`；临时配置 / 路由在结论后删除。

**DoD**：8 项都有结论；P4 有明确选择；工具名单与中断路径按结论定稿。
**实际**：8 项的源码结论已定并写入 `docs/evidence/host-capability-probe.md`；实测被权限分类器拦下，从未执行，探针脚本与临时路由已在 Phase 6 删除。因此 P4 按源码结论走宿主工具，宿主是否真能写改由 Phase 6 的实机验收验证（见 `docs/evidence/writable-e2e.md`）：写工具、命令工具、cwd、事件订阅、中断路径 1 都已在真实宿主上跑通（§2.6）。
**风险**：宿主版本升级会改结论 → README 记录探针对应的宿主版本。

### Phase 1｜统一活动流（只读）（2–3）

**目标**：任何阶段在 Progress 页都能看到「它做了什么、按什么顺序、用了哪些工具」，刷新和重启后还在。

- 新增：`src/application/activity.js`（append / list / prune）、`src/runtime/session-tap.js`（轮询或订阅 + 归一化）、migration v9。
- 改动：`src/runtime/port.js`（事件类型）、`src/application/runs.js:438`（`assignment.activity` 分支）、`src/runtime/dsh.js`（tap 接入 `runOne`；steer 写 human 条目）、`src/runtime/local.js`（镜像几条）、`src/persistence/runtime-repo.js`（活动读写）、`src/application/service.js`（`listActivity`）、`src/adapters/http.js`（`/queries/activity`）、`client.js`（实时活动块 + 1.5 s 增量轮询）。

**DoD**：本地模拟器与真实 DSH 各跑一次，流的顺序与实际一致；游标增量不重不漏；重启后历史仍在；单条 payload 不超过上限；`npm test` 全绿。
**测试**：`tests/activity.test.js`（写入 / 游标 / 上限 / 清理）；`tests/dsh-runtime.test.js` 增加 fake host 的 tap 用例（`seq` 增长 → 条目）；HTTP 路由用例。
**风险**：工具输出可能含敏感内容 → 只截断不脱敏，写进 Limits；高频工具调用 → 批量写 + 10,000 条上限。

### Phase 2｜中断 + 追加指令（1–1.5）

**目标**：人在活动流里可以中止当前阶段并追加一条指令，阶段继续而不是失败。

- 改动：`src/runtime/dsh.js`（`interrupt`、收件箱等待循环）、`src/runtime/local.js`（可中断的模拟）、`src/application/service.js:2306`（`sendCommand` 的 `interrupt`）、`src/persistence/runtime-repo.js:653`（`createCommand` 带 `interrupt`）、`runtimeInfo().capabilities`、`client.js`（模式第三项 + 禁用态）。（`cancel` 的 cause 修复已在 Phase 0 完成。）

**DoD**：中断后阶段产出的是新 turn 的结果；不支持时降级为 queue 且界面说明原因；活动流有 `system` + `human` 两条；assignment 状态不因中断改变。
**测试**：fake host 三条路径（turn_abort / resume / unsupported）；`tests/commands-automation.test.js` 增加命令状态用例。
**风险**：宿主 cancel 语义与探针不一致 → 只走探针确认的路径。

### Phase 3｜工具收敛 + 附件（2–3）

**目标**：工具由「部署名单 ∩ 策略 ∩ 能力 ∩ 隔离」决定并可解释；任务可以带附件。

- 新增：`src/runtime/stage-tools.js`、`src/application/attachments.js`。
- 改动：`src/domain/workflow.js:15,73-96,175`（`edit`、fanout 校验、风险）、`src/runtime/dsh.js:509-556`（改用 `resolveStageTools`）、三个 manifest 升版、`src/config.js`（`writableTools` / `shellTools` / `maxAttachmentBytes`）、`cordis.patch.yml`、`src/application/service.js`（`executionContext` 加附件目录；`attach-file` / `remove-attachment`）、`src/adapters/http.js`（路由 + 该路由 body 上限）、`src/persistence/runtime-repo.js:565`（接受 `role: 'input'`）、`client.js`（New Work 选文件、Brief 页附件列表、Settings 文案）。

**DoD**：能力矩阵单测覆盖每个组合（含降级）；阶段 agent 拿不到任何 `workbench_*` 工具；附件文本进简报、图片可被 `read_image` 打开、越界文件名被拒、超限被拒；已归档任务的附件目录被清理。
**测试**：`tests/stage-tools.test.js`（纯函数矩阵）、`tests/attachments.test.js`、`tests/workflow-routing.test.js`（manifest 校验）、`tests/dsh-runtime.test.js`（restrict 收到精确名单）。
**风险**：manifest 升版后旧 run 的恢复会按新 manifest 执行 → run 收据记 manifest hash，文档写明。

### Phase 4｜可写执行底座（3–4）

**目标**：需要改文件的 run 在隔离 worktree 里真正能改、能跑命令，主工作树不动。

- 新增：`src/application/git.js`（execFile 封装：isRepo / head / branchExists / worktree add|remove|prune|list / status / diff / commit）、`src/application/run-workspace.js`（plan / prepare / get / commit / cleanup / sweep / summarize / diff）、`src/application/scripts.js`。
- 改动：`src/application/dispatcher.js`（`drainAsync` + `workspace.prepare` / `workspace.commit` / `workspace.cleanup`；`claimOutbox` 按种类过滤；work-item 消息遇到 `preparing` 视为已派发）、`src/application/runs.js:879`（同步预检 + 入队 prepare；`prepareWorkspace` / `commitWorkspace` / `cleanupWorkspace`）、`src/application/runs.js:359`（`executionContext(item, run)`、`position`）、`src/application/service.js:619`（返回 `isolation`、收窄 `readRoots`）、`src/runtime/dsh.js`（可写简报段、report 的 `changedFiles` / `degraded`、注入 `workspace` helper）、`src/runtime/local.js`（不产生隔离）、`index.js`（装配、启动清扫）、`src/config.js`（`worktreesDir`、`scriptTimeoutMs`）、`src/persistence/runtime-repo.js`（`run_workspace` CRUD、`isolation_json`）、`client.js`（run 行的分支 / 路径、降级横幅、删除工作区、Settings 的可写开关；脚本目前只有 API，没有设置表单）、README Limits。

**DoD**（在临时 git 仓库上）：可写 run 的阶段能在 worktree 里创建 / 修改文件并运行命令；主工作树 `git status` 始终干净；策略关闭或不是仓库时降级且有提示；setup 脚本失败 → run blocked；暂停 / 重试 / 启动恢复沿用同一 worktree；归档后目录删除、分支保留；启动清扫能清掉干净的孤儿目录与中断的 prepare，并把有未提交改动、或没有任何 run 认领的工作树作为 stray 保留。
**测试**：`tests/git.test.js`、`tests/run-workspace.test.js`（真实 git + 临时仓库，无 git 时 skip）、`tests/runs.test.js` 增加隔离用例、`tests/scripts.test.js`（断言 API key 不在子进程环境里）、`tests/chaos.test.js` 增加 prepare 重试 / 降级用例。
**风险**：磁盘增长（分支与未归档 worktree）→ 手动删除 + 启动清扫；`git worktree add` 中途崩溃 → 分支已建目录未建 → 按「分支存在」分支处理；同步预检只看 `.git` 存在，权威校验在 prepare。

### Phase 5｜diff 评审（3–4）

**目标**：可写 run 的交付物是「可读的变更集」；接受它把工作提交到 run 分支，且不等于合并。

- 新增：`src/application/diff.js`（unified diff 解析 + 上限）、`src/application/review-comments.js`。
- 改动：`src/runtime/dsh.js`（最后阶段发 diff 产物）、`src/application/runs.js:92-111`（primary 选择）、`src/application/service.js:2480-2572`（接受 → 入队提交；退回 → 折叠评论 + queue 指令；评论命令）、`src/adapters/http.js`（评论路由、`/queries/review-comments`）、`src/persistence/runtime-repo.js`（评论 CRUD）、`client.js`（交付物对话框的 diff 视图：文件列表、hunk、行号、评论串、接受 / 退回；提交结果与合并命令提示）、`src/application/service.js`（自动审核附 diff）。

**DoD**：可写 run 停在 `awaiting_review` 时主交付物是 diff；评论按行保存并在退回后进入下一 run 的简报；接受后 run 分支上多一个提交、worktree 干净、没有 push / merge；主工作树仍干净；提交失败可重试；接受不会绕过验收项门禁。
**测试**：`tests/diff.test.js`（新增 / 删除 / 重命名 / 二进制 / 无换行结尾 / 超限）、`tests/review-comments.test.js`、`tests/execution-chain.test.js` 增加「接受 → 提交」用例、`tests/chaos.test.js` 增加 `workspace.commit` 重试 / 跳过用例。
**风险**：大 diff 超出 `artifactContent` 512 KB → diff.json 上限提到 8 MB 并在截断时明说；agent 自行 `git commit` → diff 仍以 base 为准，接受时补提交剩余改动；预提交钩子 → `--no-verify`。

### Phase 6｜收尾、文档与回归（1–2）

- 文档：README（能力表、Limits、合并方式）；`EXECUTION_CHAIN_DESIGN.md` §5（写动作由「审批」改为「策略开关 + worktree 隔离」，并说明原因）；`REDESIGN_IMPLEMENTATION.md` §7（Diff 预览 → 已完成）；`COMPATIBILITY.md`（宿主版本与探针结论）。
- 回归：`npm test`；在临时仓库上用 ego-browser 走一遍「创建 → 运行 → 活动流 → 中断 → 评审 diff → 评论 → 退回 → 再运行 → 接受 → 分支上有提交」，截图存 `docs/evidence/`。
- 清理：探针任务、临时 worktree、临时分支（只删自己建的）。

---

## 5. 测试策略总表

| 层 | 覆盖 | 手段 |
|---|---|---|
| 纯函数 | 工具解析矩阵、diff 解析、文件名净化 | `node:test` |
| 基础设施 | git 封装、worktree 生命周期、脚本最小环境 | 真实 git + 临时仓库 |
| 应用 | 活动流、中断、附件、评论、接受 → 提交、降级 | `withWorkbench` + 本地模拟器 |
| 运行时 | tap、工具 restrict、中断三路径 | `fakeHost`（`tests/dsh-runtime.test.js`） |
| HTTP | 新路由、body 上限、actor 规则 | `tests/http*.test.js` |
| 客户端 | bundle 可加载、关键 testid 存在 | `tests/client-bundle.test.js` + 字符串断言 |
| 端到端 | 一次完整可写 run | 手工 / ego-browser，证据留档 |

---

## 6. 跨阶段风险

| 风险 | 对策 |
|---|---|
| 宿主默认沙箱 `read-only` 拒绝写入；升级请求需要审批，无人值守可能挂起 | 会话级 `sandbox/mode = workspace-write` + `approval/policy = never`（§2.3）；Phase 0 的实测没有执行，由 Phase 6 的实机验收确认；不通过则自建工具 |
| 宿主 cancel 会销毁会话 | 中断走 `resume`，或不支持时降级，不硬撑 |
| `cancel` 的 cause 传错形状会让中止路径抛错 | 只传宿主认识的 `{ kind: 'user' }`；已有测试断言 cause 形状 |
| 关键词路由把非代码任务送进可写 workflow | P1 降级 + 横幅；计划预览写明「需要可写工作区」 |
| 磁盘与分支堆积 | 手动删除 + 启动清扫；README 写明分支命名与清理方式 |
| 活动流泄露敏感内容 | 只截断；Limits 里明说；不记录推理链 |
| manifest 升版与旧 run | run 收据记 hash；旧 run 恢复按新 manifest（接受） |
| 事务里不能跑 git | git 全部在事务外：产物在适配器里算，准备 / 提交 / 清理走异步 outbox 种类 |
| 同步 dispatcher 契约 | `drain()` 保持同步只处理 `assignment.dispatch`；新种类走 `drainAsync()`（带重叠保护），现有同步测试不受影响 |

---

## 7. 里程碑

- **A（只读世界的升级）**：Phase 0 + 1 + 2 + 3 ≈ 6–8 人日。完成后没有任何写能力，但看得见、控得住、带得上资料。
- **B（可写与评审）**：Phase 4 + 5 + 6 ≈ 7–10 人日。
- 建议顺序执行；A 的每个阶段都可独立发布与回滚（v9 迁移在 Phase 1 一次做完）。

---

## 8. 文档更新清单

- `README.md`：能力表、Limits（宿主工具继承环境、活动流不脱敏、submodule / LFS）、合并方式。
- `docs/EXECUTION_CHAIN_DESIGN.md`：§5 取舍（写动作的日常控制由审批改为策略开关 + worktree 隔离；审批保留给 publish / announce）。
- `docs/REDESIGN_IMPLEMENTATION.md`：§7「Diff 预览」标记完成。
- `docs/COMPATIBILITY.md`：宿主版本与探针结论。
- `docs/evidence/host-capability-probe.md`（新增）。
- `packs/core/playbooks/{implement-feature,reproduce-bug,verify-behavior,refactor-safely}.md`：补「在隔离工作区里修改，不要自行提交」。

---

## 9. 附录：接口草案

```js
// 活动条目
{ seq, runId, assignmentId, stageId, kind, at, payload }
// kind = tool
{ name: 'read', phase: 'result', input: 'src/a.js', output: '…', ok: true }
// kind = human
{ commandId, mode: 'queue' | 'steer' | 'interrupt', body }
// kind = system
{ event: 'session_created' | 'turn_started' | 'turn_ended' | 'interrupted' | 'canceled' | 'lost' | 'workspace_ready' | 'workspace_failed', reason? }

// diff.json
{ base, branch, generatedAt,
  stats: { files, additions, deletions },
  files: [{ path, oldPath, status: 'A' | 'M' | 'D' | 'R', additions, deletions, binary, contentOmitted,
            hunks: [{ oldStart, oldLines, newStart, newLines, lines: [{ type: 'ctx' | 'add' | 'del', oldNo, newNo, text }] }] }] }

// 命令
sendCommand({ workItemId, body, mode: 'queue' | 'steer', interrupt?: boolean })
attachFile({ workItemId, name, mime, contentBase64 })
removeAttachment({ id })
addReviewComment({ artifactId, path, line, side, body })
resolveReviewComment({ id })
cleanupWorkspace({ runId })

// 查询
GET /queries/activity?runId=&after=&limit=
GET /queries/review-comments?artifactId=
GET /queries/run-workspace?runId=

// getWorkItem 增量
{ runWorkspace: { path, branch, baseCommit, status, commit } | null,
  isolation: { kind, degraded, reason },
  reviewComments: [...] }   // 主交付物的评论
```
