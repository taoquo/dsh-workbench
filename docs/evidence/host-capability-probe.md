# 宿主能力探针（Phase 0）

- 宿主：`@deepseek-ai/dsh@0.2.2-rc.5`（`<dsh-cli-install>`），profile `web`，2026-12-05。
- 方法两条：
  - **源码结论**：读 `<dsh-cli-install>/node_modules/@deepseek-ai/*/src`。
  - **实测**：未执行（§4）。探针脚本 `tests/probes/host-probe.js` 与临时路由 `GET /workbench/api/queries/host-probe` 已在 Phase 6 收尾时移除，没有留下任何未使用的诊断入口；宿主的写路径改由 Phase 6 的端到端验收（真实宿主 + 临时 git 仓库）验证。
- 状态：**源码结论已定；实测尚未执行** —— 权限分类器拒绝了触发探针的请求（§4）。

## 1. 八项结论

| # | 探针 | 源码结论（位置） | 实测 | 对计划的决定 |
|---|---|---|---|---|
| 1 | 写 / 命令类工具名 | 写类 `write` `edit` `apply_patch` `str_replace_editor`；命令类 `bash`；读类 `read` `read_image` `glob` `grep`；其他 `web_search` `web_fetch` `working_directory`（`dsh-tool-fs/src/{write,edit,apply-patch,read,read-image}.ts`、`dsh-tool-bash/src/index.ts:393`、`dsh-tool-fs-search/src/{glob,grep}.ts`、`dsh-tool-web/src/{search,fetch}.ts`、`dsh-tool-working-directory/src/index.ts:21`） | 待测：默认 preset 是否全部挂载 | `writableTools = [write, edit, apply_patch, str_replace_editor]`、`shellTools = [bash]` |
| 2 | 是否需要审批 | 常规调用不问审批：写 / 命令工具只在「请求比当前更宽的沙箱模式」时才走 `ctx.approval`（`dsh-tool-fs/src/sandbox.ts:89-114`、`dsh-sandbox/src/escalation.ts:209-263`）。真正的闸门是会话的沙箱模式：部署默认 `read-only`（`dsh-sandbox-policy/src/index.ts:96,138`），会话可用 `sandbox/mode` 事件覆盖（`dsh-sandbox-policy/src/session-mode.ts:53`），边界 = 会话 `header.cwd`（`dsh-sandbox-policy/src/index.ts:208-230`）。审批策略 `ask` / `never` 可用 `approval/policy` 事件按会话覆盖（`dsh-user-approval/src/index.ts:117`）；`never` 是「无人值守的确定性立场」（同文件 `:156`） | 待测：web profile 的部署默认；fs / shell 后端是否 confining；升级请求是否挂起 | 可写阶段的会话在建 agent 时追加 `sandbox/mode = workspace-write` + `approval/policy = never`；只读 run 保持 `read-only` |
| 3 | cwd | `agents.create({ meta: { cwd } })` 写入 `session.header.cwd`（`dsh-agent/src/index.ts:66-75`）；fs 工具按 `ctx.workingDirectory.ensure(agent)` 解析路径（`dsh-tool-fs/src/session-cwd.ts`）；沙箱根 = `session.header.cwd` | 待测：文件是否落在 `meta.cwd` | 阶段 `cwd = worktree` |
| 4 | 环境继承 | 宿主 bash 的本地执行器把普通 env 原样透传，再叠加 `dshEnv` 快照（`dsh-bash-local/src/index.ts:137-172`） | 待测：白名单内的变量名是否可见 | 已知限制：最小环境只约束 workbench 自己启动的脚本进程 |
| 5 | 事件订阅 | 可订阅：`agentCtx.on('session/event', (session, event) => …)`（`dsh-session/src/index.ts:79`，append 之后发布，监听器异常被隔离）；状态 `agentCtx.on('agent/status', (payload) => …)`（`dsh-agent-loop/src/agent.ts:167`）。`agent` / `session` 对象本身没有 `on` | 待测：订阅计数与轮询一致 | 活动流以订阅为主、`session.seq` 轮询兜底 |
| 6 | 事件种类 | 宿主已知事件表（`dsh-session/src/known-event-types.ts`）：`turn/start` `turn/end` `step/start` `step/end` `assistant/message` `assistant/attempt` `tool/call` `tool/result` `user/message` `approval/asked` `approval/decided` `approval/policy` `sandbox/mode` `working-directory/change` `workspace/changes` `command/run` `command/done` `todo/write` 等 | 待测：各事件 `data` 的形状 | 归一化映射表在实测后补 |
| 7 | 中断 | `cancel(cause)` 中止当前活动并清空收件箱；之后的 `followup` 开启下一 turn（`dsh-agent-loop/src/agent.ts:171-202, 235-257`）。`cause` 必须是 `{ kind: 'user' \| 'parent' \| 'disposed' \| 'hook' }`，未知 kind 走 `assertNever` 抛错（`agent.ts:94-109`）。`agents.resume({ resumeSessionId })` 存在（`dsh-agent/src/index.ts:127-133, 429`） | 待测：中断后同一会话能否继续 | 中断 = `cancel({ kind: 'user' })` → `whenIdle()` → `followup` |
| 8 | 作用域内注册工具 | `restrict({ allow })` 是按作用域的可见性过滤（`dsh-tools/src/contracts.ts:395-400`）；`agentCtx.tools` 与全局 `ctx.tools` 是同一服务 | 待测：`agentCtx.tools.register` 是否存在 | 自建工具可行性的最后一项 |

## 2. 已确认并修掉的缺陷

`src/runtime/dsh.js` 的 `cancel` 传字符串 `'canceled'`。宿主读取中止原因时对未知 kind 调用 `assertNever`，所以取消一个正在跑的阶段会在宿主里抛错。已改为 `{ kind: 'user' }`，`tests/dsh-runtime.test.js` 断言 cause 的形状。

## 3. 探针脚本做什么（已移除）

`tests/probes/host-probe.js`，四步：

1. 默认策略下让 agent 创建 `probe-default.txt`（验证默认是否 `read-only`、是否挂起）。
2. 追加 `sandbox/mode = workspace-write` + `approval/policy = never`，再创建 `probe.txt` 并执行 `pwd && cat probe.txt` + 打印白名单内的变量名（只有名字，没有任何值）。
3. 长输出中 `cancel({ kind: 'user' })` → `whenIdle()` → `followup` → 看会话是否仍可用。
4. `agents.resume({ resumeSessionId })`、订阅计数与事件 dump。

它不写 workbench 库；只创建一个宿主会话 `wb-probe-<时间戳>` 和一个临时目录（结束时删除）。它一次也没有运行过，Phase 6 收尾时已删除；上面四步保留在这里，是为了让「当时打算验证什么」仍然可查。

## 4. 实测为什么还没跑

触发探针的 `curl …/workbench/api/queries/host-probe` 被权限分类器拒绝，理由是 Credential Materialization。已做过的调整：探针不再让 agent 执行 `env`（改成只输出固定白名单里的变量名，不产生任何值），输出改写到项目目录。仍被拒绝。同一宿主上的 `GET /workbench/api/health` 是允许的。

所以实测这一步需要人执行，或需要一条放行规则。

## 5. 原始输出

无：探针未执行。宿主是否真能写，见 Phase 6 的端到端验收记录。
