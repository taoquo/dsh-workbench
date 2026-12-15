# 重构实施方案（执行版）

> 依据 [REFACTOR_PLAN.md](REFACTOR_PLAN.md)。状态：**已完成**（2026-12-14 核对；进度与验收记在 §12）。
> 用户已授权按推荐选项全部执行，不再逐项询问。本文是执行脚本：每一步写明文件、改动、测试、验收；进度记在 §12。

## 1. 决策结论

| 编号 | 决定 |
|---|---|
| D1 | 六个阶段全部执行。顺序：0 → 1 → 2 → 3 → 4（后端，本会话）；5（前端）与 6（测试、方法包、文档）作为并行轨道 |
| D2 | 人工判定只认宿主验证过的浏览器会话：`ctx.connection.admit({ headers })` 返回 `principal.kind === 'owner'` 的 Peer 时，actor 才是 `human:local`。没有 `ctx.connection` 的宿主退回旧行为并告警 |
| D3 | 模型可以建「就绪」任务（`status` 显式写进 schema），不能设 `mounts`；`workbench_update_status` 只留 `draft` / `ready` / `blocked` / `awaiting_input` |
| D4 | 验收标准的 `passed` 只有人能写；自动审核只写 `inconclusive` 证据 |
| D5 | 支持多进程：outbox 加租约（`claimed_at` / `claimed_by` / `lease_until`） |
| D6 | `workbench_web_fetch` 拒绝私网与回环地址；`workbench_file_info` 从阶段读名单里移除；读类工具默认拒绝未知名字；阶段读根排除库存放处 |
| D7 | local 运行时是测试替身：配置了 `dsh` 而不可用时拒绝启动 run |
| D8 | outbox 已投递 / 已跳过保留 30 天；`domain_event` 不删，只加索引 |
| D9 | 8 个没人引用的 playbook 在 Library 里暴露成方法库（新增 `/queries/playbooks`） |
| D10 | 运维命令留在公开 API，但要求人；`recover` 必须带 `staleMs` |

§5 的默认处理全部照做（返工基线、`commit_failed`、`delete` / `send`、`document/publish` 剧本、`unverified` → `inconclusive`、`autoReviewOnFinish`、策略与 `envPassthrough` 需要人）。

## 2. D2 探测结论（宿主 `@deepseek-ai/dsh@0.2.2-rc.5`）

| 事实 | 来源 |
|---|---|
| `ctx.connection.admit({ headers })` 返回 `{ peer }` 或 `{ rejection: 401 \| 403 }`；403 是 Host/Origin 围栏不过，401 是没有有效凭证 | `dsh-client-connection/src/rpc-host.ts:123-138` |
| 浏览器凭证是签名 cookie `dsh-auth-<hash(authority)>`，`Path=/; HttpOnly; SameSite=Strict` | `dsh-client-connection/src/browser-auth.ts:116-138` |
| `Path=/` 意味着浏览器对同源的 `/workbench/api/…` 自动带 cookie；`curl` 拿不到 | 同上 |
| Peer 的 `principal` 是 `{ kind: 'owner' }`（本机的宿主所有者） | `dsh-typert-protocol/src/types.ts:455-461` |
| 启动令牌只在启动 URL 行里；`DSH_WEB_URL`（bash 可见）是不带令牌的干净 URL | `dsh-web-app/README.md:43,119` |

落地规则：

- 所有 `/workbench/api` 路由（读与写）都要求被 `admit` 的 owner Peer；例外是 `/health` 与 `/hooks/trigger`。
- `/hooks/trigger`：触发器带 `secret` 时校验 `x-workbench-trigger-secret`（定长比较）；没有 `secret` 的触发器只能由被 `admit` 的面板触发。
- `x-workbench-actor` 头不再是人工凭证：非浏览器调用方自称 `human:*` 时降级为 `system:http`。
- 宿主没有 `ctx.connection` 时：启动告警，围栏退回「Host 必须是回环字面量、Origin 缺失或同源」，人工凭证仍按旧的头部规则——并在 `docs/COMPATIBILITY.md` 写明这条边界只在有 `connection` 服务的宿主上成立。

## 3. 执行方式

| 项 | 规则 |
|---|---|
| 轨道 | A 后端（本会话）：阶段 0–4。B 前端（子代理）：阶段 5。C 测试 / 方法包 / 文档（子代理）：阶段 6 |
| 文件归属 | A：`src/**`、`index.js`、`cordis.patch.yml`、`tests/helpers.js`、后端相关测试。B：`client.js`、`client/src/**`、`scripts/build-client.mjs`、`package.json`、`tests/client-*.test.js`。C：`packs/**`、`docs/**`（除本文与 `REFACTOR_PLAN.md`）、`README.md`、`tests/{skills,tools,playbook,property,chaos,release,persistence,http-routes}.test.js` |
| 提交 | 不提交（用户没有要求）。工作树即交付物；需要回退时用 `git show HEAD:<file>` |
| 验证 | 每步跑该步的测试文件；每个阶段结束跑 `npm test` 全量 |
| 测试基线 | 366 / 366。轨道 C 的测试按最终契约写，可能先红，直到轨道 A 落地对应步骤 |

## 4. 阶段 0 · 止血

| 步骤 | 文件 | 改动 | 测试 | 验收 |
|---|---|---|---|---|
| S0-9 | `src/persistence/migrations.js` | `migrate()`：`user_version` 大于 `SCHEMA_VERSION` 时抛错 | `tests/persistence.test.js`（轨道 C） | v99 的库打不开 |
| S0-1 | `src/application/scripts.js` | 排空计时器只在 `exit` 时装一次；`detached: true`，超时杀进程组（`process.kill(-pid)`），失败时退回 `child.kill` | `tests/scripts.test.js`：后台持续输出的脚本能落定；超时后子进程消失 | `runScript` 不会挂住 |
| S0-2 | `src/application/runs.js` | `prepareWorkspace` 的 `previous` 改为「最新的 `status === 'committed'` 的工作区」 | `tests/workspace-runs.test.js`：run1 接受、run2 退回、run3 基线是 run1 的分支 | 符合 P3 |
| S0-3 | `runs.js`、`dispatcher.js`、`service.js` | 提交耗尽重试 → `markCommitFailed`（状态 `commit_failed`，事件 + 活动）；`cleanupWorkspace` 拒绝 `commit_failed` 与「主交付物已接受但未提交」；启动清扫跳过；归档排队跳过；新增 `retry-workspace-commit`；`cleanup-workspace` 的 `force` 需要人 | `tests/workspace-runs.test.js`：接受后提交失败 5 次 → 归档不删 worktree；重试后提交成功 | 已接受的工作不会被删 |
| S0-4 | `service.js`、`state-machine.js` | `normalizeCriteria` 丢弃调用方传入的 `status` / `verifiedAt` / `verifiedBy`（含触发器模板）；完成门禁额外要求 `verifiedBy` 以 `human:` 开头 | `tests/service.test.js`：带 `status: 'passed'` 的更新不能完成任务 | 只有人能标通过 |
| S0-5 | `service.js` | `auto-review { apply: true }` 与 `apply-auto-review` 需要 `human:` actor | `tests/auto-review.test.js`、`tests/service.test.js` | 无 actor 时 403 |
| S0-6 | `governance.js`、`runs.js` | 审批请求校验 `action.type` 属于阶段声明的 `protectedActions`；`PROTECTED` 收窄为 `publish` / `announce` | `tests/governance.test.js` | 不存在永远无法执行的审批 |
| S0-7 | `service.js`、`runs.js` | 有活跃 run 时手动转移：目标不是 `canceled` / `archived` 则 409；是则先取消 run；`finishRun` 只在合法时应用 `awaiting_review`；`startAssignment` 检查任务状态 | `tests/runs.test.js`、`tests/service.test.js` | 不会卡在 `awaiting_review` + `running` |
| S0-8 | `service.js` | `clampLimit(value, def, max)` 用于所有列表查询；`requireId` 用于所有按 id 的查询 | `tests/http.test.js` | `?limit=-1` 返回上限；缺 id 返回 400 |

阶段验收：`npm test` 全绿；实机 e2e 在最终验收（§11）统一做。

## 5. 阶段 1 · 权限边界

| 步骤 | 文件 | 改动 | 测试 | 验收 |
|---|---|---|---|---|
| S1-1 | `src/adapters/http.js`、`index.js` | `resolvePrincipal(req)`：`admit` 成功且 `principal.kind === 'owner'` → `{ actor: 'human:local', human: true }`；403 → 拒绝；401 → 非浏览器。所有路由要求 `human`，例外 `/health` 与 `/hooks/trigger`（带 `secret` 时校验头部）。`/hooks/trigger` 的 `secret` 字段加到触发器创建与更新 | `tests/http.test.js`：无凭证 401；伪造头 401；带 stub connection 的 owner 通过；webhook 带 secret 通过 | `curl -H 'x-workbench-actor: human:local'` 不再是人工 |
| S1-2 | `service.js` | `requireHuman(actor, what)`；用于接受交付、应用自动审核、策略更新、运维命令、`force` 清理、重试提交 | `tests/service.test.js` | 服务层同样拒绝非人 |
| S1-3 | `src/adapters/tools.js`、`service.js` | `workbench_create_task`：schema 显式声明 `status`，`execute` 只透传白名单字段（无 `mounts`）；`workbench_update_status` 枚举收窄；`transition` 对非人 actor 拒绝白名单外的目标 | `tests/tools.test.js`（轨道 C） | agent 不能挂载路径、取消、归档 |
| S1-4 | `service.js` | `updateWorkspacePolicy` 需要人；事件里记录 `scripts.envPassthrough` 的变量名 | `tests/service.test.js` | 非人不能装脚本 |
| S1-5 | `src/adapters/http.js` | 围栏改用宿主的 `admit`（403 即拒绝）；无 `connection` 时退回回环 Host + 同源 Origin | `tests/http.test.js` | `Origin == Host` 且非回环被拒 |
| S1-6 | `tools.js`、`stage-tools.js`、`cordis.patch.yml`、`README.md` | `web_fetch` 拒绝回环、私网、链路本地地址与 `localhost`；`file_info` 移出阶段读名单；`resolveStageTools` 对已知写 / 命令名与未列入读名单的 `workbench_*` 记 `class` 拒绝 | `tests/stage-tools.test.js`、`tests/tools.test.js` | 读类工具不再默认放行 |
| S1-7 | `config.js`、`service.js`、`runtime/dsh.js` | 新增 `workspaceRoot`（缺省 `$DSH_HOME/workspace`）；`executionContext` 的 `base` 与读根排除 `<storeHome>/workbench`；dsh 适配器的 agent cwd 用上下文里的 cwd | `tests/isolation.test.js`、`tests/config.test.js` | 只读阶段读不到库存放处 |
| S1-8 | `runtime/dsh.js` | 起草与审核 agent 在没有 `tools.restrict` 时抛错 | `tests/dsh-runtime.test.js` | 与阶段一致地 fail closed |

## 6. 阶段 2 · 生命周期与并发

| 步骤 | 文件 | 改动 | 测试 | 验收 |
|---|---|---|---|---|
| S2-1 | `application/workspace-state.js`（新）、`runs.js`、`service.js` | 工作区状态机与 `transitionWorkspace`；五个写入点全部走它；隔离只读 `run.isolation` | `tests/workspace-runs.test.js` | 非法工作区转移被拒 |
| S2-2 | `migrations.js`（v10）、`runtime-repo.js`、`dispatcher.js`、`index.js` | `claimOutbox` 改为带租约的 `UPDATE … RETURNING`；心跳续租；启动回收过期租约；去掉全局 `draining`，按仓库分 lane | `tests/dispatcher.test.js`、`tests/persistence.test.js`：两个连接只认领一次 | 重载 / 多进程不重复处理 |
| S2-3 | `service.js` | 15 个变更命令进事务；`fireTriggerNow` 一次事务 | `tests/commands-automation.test.js` | 崩溃注入不留半成品 |
| S2-4 | `service.js`、`runs.js` | 指令下发、暂停、取消：先落账，事务外调用宿主，失败记事件 | `tests/interrupt.test.js`、`tests/runs.test.js` | 事务里没有外部调用 |
| S2-5 | `service.js`、`dispatcher.js` | `expireApprovals` 移到 dispatcher tick | `tests/http.test.js` | GET 不再写库 |
| S2-6 | `index.js`、`run-workspace.js` | 清扫完成后再启动 dispatcher；目录扫描进仓库锁；无行且无注册 worktree 时不删目录 | `tests/run-workspace.test.js` | 清扫与派发不并发 |
| S2-7 | `index.js`、`runs.js` | 卸载：取消 `pending()` 里的全部 assignment、等待进行中的 drain、释放工作区管理器 | `tests/reload.test.js` | 重载后 `pending()` 为空 |
| S2-8 | `runs.js` | `assignment.artifact` 终态守卫 + 事务；回执 / 消费指令 / 活动一个事务；产物文件先写盘 | `tests/runs.test.js` | 已取消 run 不收产物 |
| S2-9 | `run-workspace.js`、`git.js`、`runs.js` | setup 脚本只在首次创建时跑；提交前比对 `git write-tree` 与 diff 记录的树哈希；取消 run 排队清理 | `tests/run-workspace.test.js`、`tests/workspace-runs.test.js` | 脚本不重跑；提交的是评审过的树 |
| S2-10 | `adapters/http.js`、`runs.js` | `/commands/recover` 必须带 `staleMs`；拒绝恢复刚更新过的 assignment | `tests/http-orchestration.test.js` | `recover {}` 返回 400 |

## 7. 阶段 3 · 读模型与存储

| 步骤 | 文件 | 改动 | 测试 | 验收 |
|---|---|---|---|---|
| S3-1 | `migrations.js`（v11） | 10 个索引（见方案 §4 S3-1） | `tests/persistence.test.js`：热查询 `SEARCH … USING INDEX` | 无全表扫描 |
| S3-2 | `service.js`、`application/read-model.js`（新） | `decorate` 接收预构建的 `Map`；列表查询数恒定 | `tests/service.test.js`：计数包装断言 | 查询数与行数无关 |
| S3-3 | `repositories.js`、`service.js` | `saveWorkItemCas`（`WHERE revision = ?`） | `tests/persistence.test.js` | 并发更新返回 409 |
| S3-4 | `application/command.js`、`validators.js`（新） | `command({ tx, cas, human, event })` 包装；`bounded()`；统一 id / limit | `tests/service.test.js` | 规则只写一遍 |
| S3-5 | `service.js` → `commands/*.js`、`queries.js` | 按领域拆分；`createWorkbenchService` 签名与公开方法表不变 | 路由快照测试 | 组合根 < 400 行 |
| S3-6 | `db.js`、`service.js`、`repositories.js`、`dispatcher.js` | 启动 `integrity_check`（失败时路由 503）；备份文件名加毫秒与 pid、保留最近 10 份；`restore` 命令；outbox 已投递 / 已跳过 30 天清理 | `tests/release.test.js` | 库损坏时插件仍加载 |
| S3-7 | `db.js`、`migrations.js` | `transaction()` 深度计数；迁移回滚包 `try/catch`；v2–v9 步骤可重入 | `tests/persistence.test.js` | `user_version` 丢失也能迁移 |
| S3-8 | `config.js` | 四个路径必须非空绝对；数值有上界；被丢弃的工具名与模型引用逐条告警 | `tests/config.test.js` | 无静默丢弃 |
| S3-9 | 多处 | 4 个只写不读的列、7 个未用导出、三处重复工具函数、4 条每次重新 prepare 的语句；`service.js` 不再依赖 `runtime/*` | `npm test` | 结构清理 |
| S3-10 | `service.js` | `diff.patch` 读取上限 8 MB | `tests/service.test.js` | 不再截断 |
| S3-11 | `service.js`、`adapters/http.js`（不新增 `library.json`；引用关系由工作流定义算出来） | `/queries/playbooks` 返回全部剧本（id、title、phase、summary、referencedBy、content） | `tests/playbook.test.js`（轨道 C） | 8 个剧本可达 |

## 8. 阶段 4 · 运行时桥

| 步骤 | 文件 | 改动 | 测试 | 验收 |
|---|---|---|---|---|
| S4-1 | `runtime/port.js` | 声明完整适配器形状并校验 | `tests/dsh-runtime.test.js` | 缺方法注册失败 |
| S4-2 | `runtime/dsh.js` | 中断：先确认 `whenIdle` 能落定再取消；送达失败时重发一次，仍失败则阶段失败并写 `interrupted_not_delivered` | `tests/interrupt.test.js` | 不再留下被截断的交付物 |
| S4-3 | `runtime/local.js`、`runtime/dsh.js` | 完成 / 失败删 session 记录；受保护阶段暂停前写同样两条活动；不泄漏 `live` | `tests/dsh-runtime.test.js` | 两个适配器活动流一致 |
| S4-4 | `runtime/session-tap.js` | 没有 `seq` 时按内容哈希去重；`mode` 由处理器参数个数决定 | `tests/dsh-runtime.test.js` | 无重复活动 |
| S4-5 | `runtime/dsh.js` | 沙箱 / 审批追加失败且授予了写或命令工具时阶段失败 | `tests/dsh-runtime.test.js` | 简报与实际一致 |
| S4-6 | `runtime/port.js`、`runs.js`、`service.js` | 配置的适配器不可用时拒绝启动 run（`runtime_unavailable`） | `tests/runs.test.js` | 不静默换成模拟器 |

## 9. 阶段 5 · 前端（轨道 B）

| 步骤 | 改动 | 验收 |
|---|---|---|
| S5-1 | 修掉 G1–G8、G10 与报告里的 15 条次要项 | 新增断言先红后绿 |
| S5-1b | `commit_failed` 的 run 行：显示错误、「重试提交」（`retry-workspace-commit`）、「放弃并删除」（`cleanup-workspace { force: true }`，二次确认） | 状态渲染断言 |
| S5-1c | Library 增加「方法库」：列出 `/queries/playbooks`，可展开阅读 | 渲染断言 |
| S5-2 | `client/src/*` + `scripts/build-client.mjs` + `npm run check:client`；第一步之后生成结果逐字节一致 | `npm test` + `check:client` |
| S5-3 | `useWorkbenchData`、`usePolling`、`useDialog`；每个房间页签一个组件；`paletteEntries` 用 `useMemo` | 轮询与对话框各一处实现 |

## 10. 阶段 6 · 测试、方法包与文档（轨道 C）

| 步骤 | 改动 | 验收 |
|---|---|---|
| S6-1 | `unverified` → `inconclusive`；`ship-release` 补 Workspace 段落；`document/publish` → `request-approval`；技能与原则补「主交付物已接受」 | 方法包不变量测试 |
| S6-2 | 方法包不变量测试（可写剧本有 Workspace 段落；受保护剧本提到审批；无非法状态词；每个剧本都被引用或明确标为「未被引用」） | `tests/playbook.test.js` |
| S6-3 | 新测试：技能适配层、10 个模型工具、HTTP 路由冒烟、v1 → v9 迁移、属性测试走到 `completed`、混沌假 store 遵守过滤、自动审核失败路径、墙钟依赖 | 先红后绿 |
| S6-4 | README 路由表由 switch 生成并有测试；`/queries/route` 参数更正；`RELEASE.md` 更新到 v9 并写「拒绝更新的库」；`VERIFICATION.md` 头部与 §7、§10.3；历史计划加横幅 | 数字与代码一致 |

## 11. 最终验收

1. `npm test` 全绿；`npm run check:client` 通过。
2. 实机 e2e（一次性 store + 临时仓库，真实宿主）：策略 → 建任务 → worktree → setup 脚本 → 中断与追加 → diff 评审 → 接受即提交 → 标准通过 → 归档清理 → cleanup 脚本 → 重启清扫；补一条提交失败后重试的路径。浏览器用带 cookie 的会话；拿不到 cookie 时改用 `curl` 的 cookie jar 做同一组 API 断言。
3. 浏览器走查五个页签与 diff 评审（键盘与鼠标各一遍），截图存 `docs/evidence/`。
4. 文档同步：`README.md`、`docs/VERIFICATION.md`、`docs/COMPATIBILITY.md`、`docs/RELEASE.md` 的数字与行为与代码一致。
5. 汇总：改动清单、测试数、遗留项。

## 12. 进度

- [x] S0-9 新库保护
- [x] S0-1 脚本运行器
- [x] S0-2 返工基线
- [x] S0-3 `commit_failed`
- [x] S0-4 标准判定注入
- [x] S0-5 自动审核应用
- [x] S0-6 审批动作闭集
- [x] S0-7 活跃 run 守卫
- [x] S0-8 limit / id
- [x] 阶段 1：S1-1 … S1-8
- [x] 阶段 2：S2-1 … S2-10
- [x] 阶段 3：S3-1 … S3-11

阶段 3 的实际结果与计划有出入的地方：

- S3-5：`commands/work-items.js` 拆出 `commands/dependencies.js`（依赖边与计划），现在每个命令模块都 < 800 行，组合根 320 行。
- S3-6：库损坏时的 `restore` 与服务内的 `restore` 用同一条操作员规则（`src/application/actors.js`）；恢复是"暂存 → 下次启动生效"，不在打开的连接上换文件。
- S3-7：v10 的表重建同样可重入；v3 / v4 / v5 / v8 的一次性数据回填只在步骤首次应用时执行，`user_version` 丢失后重跑不会改动已有数据。
- S3-8：路径校验覆盖全部 6 个路径配置项（`workbenchDir`、`dbPath`、`skillsDir`、`rootPath`、`workspaceRoot`、`worktreesDir`），非绝对路径直接拒绝加载；数值上界为 24 小时 / 64 MB，超界与不可用的值都逐条告警。
- S3-9：计划列的 4 个"只写不读"列里，`workflow_definition.enabled`（定义列表的过滤条件）与 `project.context_ref`（随项目返回）当前代码有读，保留；v12 迁移删除的是 `workspace.config_json` 与 `notification_snooze.created_at`。未用导出实际清理 28 个（5 个删除、23 个改为模块内部）。`service.js` 不再 import `runtime/*`：`index.js` 建好 `registry` 后注入。
- [x] 阶段 4：S4-1 … S4-6

阶段 4 的实际结果与计划有出入的地方：

- S4-1：注册表拆成 `resolve()`（只读，永不抛错）与 `select()`（要用适配器时用；不可用就抛 `CONFLICT` `runtime_unavailable`）。`service.js` 因此同时提供 `runtimeStatus()` 与 `runtimeFor()`。
- S4-2：阶段失败时指令留在账本上（`pending`，`deliveryError = interrupted_not_delivered`），下一阶段简报继续带上；扇出阶段只要有一片没收到指令，整个阶段失败。`tests/interrupt.test.js` 另加一条端到端用例：真实 dsh 适配器 + 取消后永不落定的宿主。
- S4-3：两条开场活动抽成 `activity.js` 的 `sessionStartEntries()`；受保护阶段不再进 `live`（`pending()` 为空），local 也不再为它发 "started" 进度。
- S4-4：`mode` 改为"订阅是否真的送达过事件"（`subscribe` / `poll`）；listener 的参数个数只决定哪个参数是事件。
- S4-5：tap 在追加沙箱 / 审批事件之前创建，否则这两条事件永远进不了活动流（真宿主上同样会漏）。
- S4-6：`resumeRun` / `retryRun` 同样拒绝；`recover()` 在适配器不可用时什么都不标丢（返回 `reason: 'runtime_unavailable'`）；run 已启动而适配器中途不可用时阶段失败并写明原因，不会落到模拟器。
- [x] 阶段 5（轨道 B）

阶段 5 的验收（2026-12-06，真实宿主 + 一次性 store，浏览器走查）：

- S5-1 / S5-1b / S5-1c / S5-3 的断言在 `tests/client-defects.test.js`、`tests/client-hooks.test.js`；`npm test` 全绿，`npm run check:client` 通过。
- 五个房间（Brief / 进展 / 交付物 / 证据 / 计划）鼠标与键盘各走一遍；`⌘K` 面板、`⌘J` 新建任务可用；能力库「方法库」22 个剧本可展开阅读。
- `commit_failed` 的 run 行在实机上显示错误、「重试提交」「放弃并删除」；提交被拒后点「重试提交」成功提交。截图在 `docs/evidence/walk-*.png`。
- [x] 阶段 6（轨道 C）

阶段 6 的实际结果与计划有出入的地方：

- S6-1 / S6-2 / S6-3：按计划完成；方法包不变量在 `tests/playbook.test.js`，迁移测试走到当前 `SCHEMA_VERSION`（v12）。
- S6-4：计划里写的是「`RELEASE.md` 更新到 v9」，实际更新到 v12，并补了暂存恢复、备份命名与保留、配置校验与上界、关闭任务拒绝判定；`VERIFICATION.md` §1 的逐文件测试数与 `README.md` 的测试数同步为 540。
- 收尾时另补三处：`verifyCriterion` 对已完成 / 已归档 / 已取消的任务拒绝改判（`CONFLICT` `task_closed`），自动审核只在 `awaiting_review` 时应用（`task_not_in_review`），评审期间任务被关闭时建议仍留证但不落判定；`tests/run-workspace.test.js` 的并发用例加看门狗（回归时失败而不是挂住）；客户端「完整性」文案由 `quick_check` 改为 `integrity_check` 并重建 `client.js`。
- [x] 最终验收

最终验收（2026-12-06）：

- `npm test` 540 / 540，`npm run check:client` 通过。
- 实机 e2e 与浏览器走查按 §11 的 2、3 项完成，记录在 `docs/evidence/refactor-e2e.md`，截图 `docs/evidence/walk-*.png`；§11 第 2 项里「浏览器用带 cookie 的会话」实际用的是 ego-browser 的宿主会话（应用内面板没有宿主会话，带 token 的导航被权限拦下，没有绕过）。
- 文档同步：`README.md`、`docs/VERIFICATION.md`、`docs/COMPATIBILITY.md`（新增 §5.1）、`docs/RELEASE.md` 的数字与行为已与代码一致。
