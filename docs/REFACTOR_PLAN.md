# 全局梳理与重构方案

> 状态：**已交付**（2026-12-14 核对）。下文是 2026-12-06 的方案原文（当时状态：草案，等待决策），保留作记录；实施结果见 [REFACTOR_IMPLEMENTATION_PLAN.md](REFACTOR_IMPLEMENTATION_PLAN.md)。

## 0. 审查范围与方法

| 项 | 值 |
|---|---|
| 代码 | `src/` 14,065 行 / 33 个文件；`client.js` 18,470 行；`index.js`；`cordis.patch.yml` |
| 测试 | `tests/` 10,690 行 / 38 个文件，`npm test` 366 / 366 |
| 方法包与文档 | `packs/` 1,429 行；`docs/` 3,935 行 |
| 方法 | 五个分区并行审查（领域与校验器、执行链路、持久化与适配层、前端、测试与文档）+ 结构分析（导入图、循环依赖、分层、未用导出、超长函数） |
| 核对 | 每个分区的阻断级与主要发现都逐条读过引用的代码；没有逐条核对的在表里标「报告」 |

## 1. 结论

| 区域 | 结论 |
|---|---|
| 领域层（状态机、工作流校验、错误类型） | 强，不动。完成门禁、非法转移、manifest 校验都有负例测试。 |
| 持久化核心（迁移、事务、WAL、路径包含检查） | 强，不动。每个迁移在自己的事务里，`user_version` 在同一事务里推进。 |
| git 层（`src/application/git.js`） | 强，不应动。每次调用都是 argv 数组 + 最小环境；全文件没有 push / merge / fetch / pull / remote。 |
| 应用服务（`src/application/service.js`） | 3,911 行闭包、95 个公开方法，同一条规则在多个命令里各写一遍。这是下面多数「规则漂移」的根源。 |
| 执行链路 | 工作区没有唯一所有者、没有状态机；outbox 没有租约。「接受 = 提交、绝不丢工作」目前是尽力而为，不是保证。 |
| 权限边界 | 「谁在操作」是一个请求头，「能碰到什么」是一张名字名单。模型工具可以建任务、启动无人值守的 run、挂载任意路径。 |
| 读路径 | 无界且缺索引：`workflow_run` 没有任何索引，`limit=-1` 等于无上限，列表每行至少两次全表扫描。 |
| 前端 | 传输层与样式封装是好的。三个巨型组件（40 / 27 / 31 个 `useState`）每次轮询重渲染全部子树；另有 10 个用户可见的缺陷。 |
| 测试 | 366 全绿，失败路径用的是真实 git。技能适配层 0 测试，10 个模型工具只测了 3 个，唯一的属性测试走不到 `completed`。 |
| 文档 | README 记了 94 条路由里的 46 条；`RELEASE.md` 停在 schema v2，并承诺了一个不存在的「拒绝更新的库」检查。 |

## 2. 严重程度

| 级别 | 含义 |
|---|---|
| 阻断 | 会丢数据、卡死流程，或让「只有人能判定」的规则被绕过 |
| 主要 | 在可预见的使用方式下会出错、给出错误结果，或让一条边界失效 |
| 次要 | 边角路径、体验问题、文档与实现不一致 |
| 清理 | 重复代码、死代码、命名 |

## 3. 发现总表

### A. 权限与信任边界

| 编号 | 级别 | 位置 | 问题与后果 | 阶段 |
|---|---|---|---|---|
| A1 | 阻断 | `service.js:194-196,2090-2092,2514-2516`；`state-machine.js:92` | `normalizeCriteria` 照抄调用方传入的 `status` / `verifiedAt` / `verifiedBy`，`update-work-item` 与 `apply-plan` 不检查 actor，完成门禁只看 `status === 'passed'`。任何调用方都能把标准标成已通过并完成任务。 | 0 |
| A2 | 阻断 | `service.js:225,267,1584-1585` | `actorOf` 缺省是 `human:local`；`auto-review {apply: true}` 不带 actor 时按人落账。伪造的人工判定，任务可自动完成。 | 0 |
| A3 | 主要 | `service.js:2341-2353` | `apply-auto-review` 没有人工校验，agent 也能套用自动审核结论。 | 0 |
| A4 | 主要 | `adapters/http.js:36-58`；`governance.js:24,110` | `x-workbench-actor` 是自称的；人工门只检查 `human:` 前缀；同源守卫拿 `Origin` 比 `Host`，且放行没有 `Origin` 的请求（DNS rebinding 下两者相等）。有 `bash` 的阶段可以 `curl -H 'x-workbench-actor: human:local'` 批准自己的受保护动作。 | 1 |
| A5 | 主要 | `adapters/tools.js:118-143`；`service.js:1763,1797,1815,1633-1639` | `workbench_create_task` 的 schema 只声明 9 个字段，`execute` 把参数原样传给服务；服务还接受 `status`、`mounts`、`dueAt`。模型可以建「就绪」任务（自动排队、启动 run）并挂载 `~/.ssh`。 | 1 |
| A6 | 主要 | `adapters/tools.js:170-193` | `workbench_update_status` 的枚举是全部 10 个状态，agent 可以把任务移到 `queued` / `canceled` / `archived`；归档会排队删除 worktree。 | 1 |
| A7 | 主要 | `service.js:3825-3884`；`adapters/http.js:342-343` | `updateWorkspacePolicy` 不检查 actor，HTTP 可达。能访问 API 的一方可以装上一条以操作者 `HOME` / `PATH` 运行的 shell 命令。 | 1 |
| A8 | 主要 | `cordis.patch.yml:24`；`adapters/tools.js:290-381` | 阶段读类工具含 `workbench_file_info`（任意绝对路径）与 `workbench_web_fetch`（任意 `http(s)`，没有私网过滤）。阶段可以探测 worktree 之外的路径，或抓取回环 API 上别的任务的交付物。 | 1 |
| A9 | 主要 | `config.js:51-52,76,79`；`service.js:718-733` | 只读阶段的 cwd 与读根默认是 `~/.dsh`，也就是库存放处：`workbench.sqlite`、全部产物、全部备份都在可读范围内。 | 1 |
| A10 | 主要 | `runtime/stage-tools.js:94-117` | 不在写 / 命令名单里的名字一律按「读」放行。`runtimeTools` 里误列 `bash` 就会发给只读阶段，而且不记录拒绝原因。当前默认配置只列了读工具。 | 1 |
| A11 | 主要 | `runtime/dsh.js:1194-1198,1262-1266`（对照 `:608-637`） | 阶段工具收敛在宿主没有 `tools.restrict` 时拒绝运行；起草与审核 agent 却是「有就限制，没有就算了」。审核者的输入是阶段写的交付物。 | 1 |

### B. 运行生命周期与数据安全

| 编号 | 级别 | 位置 | 问题与后果 | 阶段 |
|---|---|---|---|---|
| B1 | 阻断 | `application/scripts.js:186-214` | 子进程退出后，后台进程每输出一次就重置 1 秒排空计时器。`nohup … &` 这类 setup 脚本让 `runScript` 永不返回，`drainAsync` 的 `draining` 永远为真，**所有** run 的 prepare / commit / cleanup 整条卡死。 | 0 |
| B2 | 主要 | `application/scripts.js:204,234-235` | `spawn` 没有 `detached`，超时只杀 shell。`npm install` 超时后子进程继续往 worktree 里写。 | 0 |
| B3 | 主要 | `application/runs.js:1023-1040`；`run-workspace.js:173-180` | 返工基线取「最新一条 run 的分支，分支动了就用」，不是「最新一条已接受的」。run1 接受、run2 退回、run3 从仓库 HEAD 起，丢掉 run1 已接受的提交。 | 0 |
| B4 | 主要 | `runs.js:1169-1236`；`dispatcher.js:164-182`；`service.js:882-899`；`git.js:323-338` | 提交耗尽 5 次重试后永久 `failed`，工作区停在 `ready`；归档照样排队清理，`git worktree remove --force` 把已接受但没提交的改动删掉。 | 0 |
| B5 | 主要 | `service.js:2198-2224`；`runs.js:228-244,418-436` | 有活跃 run 时仍可手动改状态；`finishRun` 无条件再转一次 `awaiting_review`（从 `awaiting_review` 出发是非法转移，阶段完成被回滚），run 永远停在 `running`。 | 0 |
| B6 | 主要 | `runs.js:625-648` | `assignment.artifact` 没有终态守卫、没有事务。已取消的 run 仍能写入产物；两次写之间崩溃会留下没有事件的产物。 | 2 |
| B7 | 主要 | `run-workspace.js:199-221` | 复用 worktree（重试、启动清扫重排）时 setup 脚本会再跑一次，非幂等脚本重复执行。 | 2 |
| B8 | 次要 | `runs.js:858-886` | 取消 run 不排队清理，worktree 留到任务归档或人工清理。 | 2 |
| B9 | 次要 | `git.js:391-405`（报告） | `commitAll` 提交的是提交时刻的树，不是评审时算 diff 的树。B2 留下的进程在评审后写入的内容会进提交。 | 2 |
| B10 | 次要 | `service.js:743-751` | 隔离有两个来源（`run.isolation` 与工作区行状态）。当前触发路径下不会不一致。 | 2 |
| B11 | 次要 | `run-workspace.js:376-409`；`index.js:174-186`；`activity.js:106-108,155-166` | 启动清扫与 dispatcher 并发，目录扫描不在仓库锁内，可能删掉正在创建的 worktree（窗口很窄）。脚本输出每 4 KB 一行活动、每批都裁剪，啰嗦的 `npm install` 会把证据行挤掉。 | 2 |

### C. 事务、outbox 与并发

| 编号 | 级别 | 位置 | 问题与后果 | 阶段 |
|---|---|---|---|---|
| C1 | 主要 | `service.js:2604-2642`；`runs.js:665-691,858-886` | 指令下发、暂停、取消在事务里调用宿主（`attemptSteer` / `runtime.cancel`）。持锁期间做外部调用；后续失败则指令已送达但没有记录。 | 2 |
| C2 | 主要 | `persistence/runtime-repo.js:877-894`；`dispatcher.js:203-218`；`index.js:193-206` | 认领 outbox 只是 `SELECT`，没有租约；`draining` 是进程级；卸载只停计时器。桌面端与 `dsh web` 同时跑，或插件重载时，会对同一个仓库跑两次 `git worktree add`、把同一行处理两次。 | 2 |
| C3 | 主要 | `service.js:1408-1482` 等 15 个命令（清单为报告） | 唤醒、通知、已保存视图、触发器、工作区策略等变更不在事务里。`fireTriggerNow` 分四次写任务、触发运行、事件、`markTriggerFired`；中间崩溃会在下次重复建任务。 | 2 |
| C4 | 主要 | `service.js:1214,3179,3291` | `notificationFeed`、`overview`、`getWorkItem` 这些查询会顺带执行 `ro.expireApprovals()`。GET 改数据，两个并发请求看到不同结果。 | 2 |
| C5 | 主要 | `runs.js:502-564` | `assignment.context` 回执、消费指令、`human` 活动三次独立写。崩溃会留下「指令已消费但没有回执」，或「有回执但指令还在，下个阶段再收到一次」。 | 2 |
| C6 | 次要 | `persistence/db.js:29-43`；`migrations.js:546-563` | `transaction()` 没有重入保护；迁移的回滚没有包 `try/catch`；v2–v9 的 `ALTER TABLE` / `CREATE TABLE` 不可重入（`user_version` 丢失的库会在 v2 报 duplicate column，插件加载失败）。 | 3 |
| C7 | 次要 | `adapters/http.js:413`；`runs.js:893-951` | `POST /commands/recover {}` 用 `staleMs` 缺省 0：第二个进程会把所有自己不持有的活跃 assignment 标成 `lost` 并重新派发。 | 2 |

### D. 读模型与存储

| 编号 | 级别 | 位置 | 问题与后果 | 阶段 |
|---|---|---|---|---|
| D1 | 主要 | `migrations.js:109-131,223`；`runtime-repo.js:222-225,271-307`；`service.js:630` | `workflow_run` 没有任何索引，`assignment` 只有 `status` 索引；`decorate` 每行查一次 run 和一次主交付物。200 行的看板每次请求最多 400 次全表扫描。 | 3 |
| D2 | 主要 | `repositories.js:243-249,372-376`；`runtime-repo.js:343-354,484` | `domain_event` 的索引以 `aggregate_type` 开头，按 `aggregate_id` 或 `type` 查用不上；`artifact`、`outbox_message` 缺索引；两张表从不删除。 | 3 |
| D3 | 主要 | `service.js:3236,3388,3520-3528,3769` | `Math.min(Number(limit), 500)` 没有下界，`LIMIT -1` 在 SQLite 里是「无上限」。`?limit=-1` 会把整张表序列化进一个响应。 | 0 |
| D4 | 主要 | `service.js:3388,3421-3424` 等（抽样核对） | 查询方法直接收原始 id / limit，非法参数返回 500 而不是 400。 | 0 |
| D5 | 次要 | `persistence/repositories.js`（报告） | `saveWorkItem` 没有 `WHERE revision = ?`，11 处手写 revision 递增；并发更新会静默覆盖。 | 3 |
| D6 | 次要 | `service.js:3794-3814`；`db.js:14-23` | 备份文件名只到秒（一秒内点两次会失败）、从不清理、没有恢复命令；`openDatabase` 没有保护，库损坏时插件整体加载失败，而上一个 apply 的处理器还在回答请求。 | 3 |
| D7 | 次要 | `service.js:3029-3037` | `diff.json` 上限 8 MB，`diff.patch` 仍是 512 KB，评审里会拿到 `truncated: true`。 | 3 |

### E. 审批

| 编号 | 级别 | 位置 | 问题与后果 | 阶段 |
|---|---|---|---|---|
| E1 | 主要 | `governance.js:8,73-75,166-171` | 审批的 `action.type` 不校验；`PROTECTED` 里的 `delete` / `send` 没有任何阶段能力能覆盖。批了一个永远无法执行的动作，run 永远停在 `waiting_approval`。 | 0 |

### F. 运行时桥

| 编号 | 级别 | 位置 | 问题与后果 | 阶段 |
|---|---|---|---|---|
| F1 | 主要 | `runtime/dsh.js:647-678,882-889` | 中断先取消回合，再等 `whenIdle`（10 秒）。超时后返回 `interrupt.unsupported`，回合已经中止、`turn.interrupts` 没有加一：本阶段的交付物是被截断的前缀，追加指令被排到下一个阶段。 | 4 |
| F2 | 次要 | `runtime/local.js:15,79,134-141` | local 适配器只在 `cancel` 时删 session 记录，正常完成不删；`pending()` 会把已完成的 assignment 一直报成活跃。 | 4 |
| F3 | 次要 | `runtime/dsh.js:1128-1150` | 受保护阶段暂停后不删 `live` 记录，`pending()` 永久报它，`cancel()` 返回 true 却什么都没做。 | 4 |
| F4 | 次要 | `runtime/port.js:47-57`（报告） | 配置的适配器不可用时静默换成 local 模拟器，任务「完成」但没有可评审的交付物。 | 4 |
| F5 | 次要 | `runtime/dsh.js:787-796`（报告） | `sandbox/mode`、`approval/policy` 追加是尽力而为，失败后阶段带着宿主默认继续跑。 | 4 |
| F6 | 次要 | `runtime/session-tap.js:164-172,198`（报告） | 没有 `seq` 的事件会被 300 ms 轮询重复推入活动流。 | 4 |

### G. 前端

| 编号 | 级别 | 位置 | 问题与后果 | 阶段 |
|---|---|---|---|---|
| G1 | 主要 | `client.js:476,856,1817,2206`（使用处 `:4227,11316`） | `commandPlaceholder` 在中英词典里各定义了两次，后面的覆盖前面的。run 指令输入框的占位符显示成「搜索任务、项目、能力…」。 | 5 |
| G2 | 主要 | `client.js:10164-10169`；`service.js:2192,538` | `previewLine` 把 `unmet`（对象数组）直接塞进 `{n}`，确认框显示「[object Object],[object Object] 项依赖尚未满足」。 | 5 |
| G3 | 主要 | `client.js:17818-17820` | 行评论按钮用 `visibility:hidden`，`:focus` 永远触发不了；键盘用户无法添加行级评论。 | 5 |
| G4 | 主要 | `client.js:9178-9200` | `trackScrollEdges` 挂的 `ResizeObserver`、`MutationObserver`、`scroll`、`window resize` 从不移除，每次挂载看板都泄漏。 | 5 |
| G5 | 主要 | `client.js:4848-4927` | 10 秒全量刷新与 2 秒 / 2.5 秒轮询写同一份状态，没有请求序号保护；慢响应会覆盖新数据。 | 5 |
| G6 | 主要 | `client.js:2764-2770`；`service.js:3236` | 任务列表不带 `limit`，服务端缺省 200；超过 200 个任务时静默截断，看板的「N 项已隐藏」、项目计数、设置页的任务标题全部不对。 | 5 |
| G7 | 主要 | `client.js:6004-6005,13343-13359` | 焦点页提交后不等结果就清空输入；计划修订对话框不等结果就关闭。服务端拒绝时内容丢失，只剩一个提示。 | 5 |
| G8 | 次要 | `service.js:2155`；`client.js:1280-1284` | 服务端发出 `criteria.drafted`，词典里没有对应键，中文界面里显示英文 `summary`。 | 5 |
| G9 | 主要（结构） | `client.js:4666-5844,10087-12376,14081-15090` | `WorkbenchPage` 40 个、`TaskDetail` 27 个、`Settings` 31 个 `useState`；`TaskDetail` 每次渲染都构建全部五个页签。 | 5 |
| G10 | 次要 | `client.js:15930,16267,16387,16414,16478,16526,16637,17350`（对照 `:18279-18301`） | 8 处深色覆盖只在 `[data-theme="dark"]` 下生效，跟随系统深色时 `.wb-btn-danger-solid` 等仍是浅色配色。 | 5 |
| G11 | 次要 / 清理 | 报告，25 条中的其余 15 条 | 焦点恢复、团队查询重复、`paletteEntries` 每 2 秒重建、批量操作吞掉失败项、`<main>` 地标被替换、52 个死键、18 个死 CSS 类、reduced-motion 下仍平滑滚动、看板列按项目标题作 key 等。 | 5 |

### H. 测试、方法包与文档

| 编号 | 级别 | 位置 | 问题与后果 | 阶段 |
|---|---|---|---|---|
| H1 | 主要 | `docs/RELEASE.md:74-76`；`migrations.js:546-563` | 文档承诺「拒绝比代码更新的库」，`migrate()` 里没有这个检查；`user_version` 99 的库会照常打开。 | 6 |
| H2 | 主要 | `packs/core/playbooks/verify-behavior.md:15,21`；`packs/core/skills/prove-it-works/SKILL.md:24`；`service.js:57` | 两处让 agent 把标准标成 `unverified`，合法状态里没有它；agent 照做就收到校验错误。 | 6 |
| H3 | 主要 | `packs/core/workflows/shipping/manifest.json:26-41`；`playbooks/ship-release.md` | `shipping/package` 的剧本缺「在 worktree 内工作，不要提交或推送」段落。带这个段落的剧本只有四个：`implement-feature`、`refactor-safely`、`reproduce-bug`、`verify-behavior`。 | 6 |
| H4 | 主要 | `packs/core/workflows/document/manifest.json:57-73` | `document/publish` 用的是发布剧本 `ship-release`：文档发布阶段被告知去构建并公告，而且没被告知会暂停等审批。 | 6 |
| H5 | 主要 | `README.md:106-153,126`；`adapters/http.js:241-245` | README 只记了 94 条路由里的 46 条（中断、附件、触发器、通知等都没有）；`/queries/route` 的参数写成 `type=&title=`，实际要 `id`。 | 6 |
| H6 | 主要 | `README.md:392`；`index.js` | 文档里的 `autoReviewOnFinish: false` 没有接进 `index.js`，开关无效。 | 6 |
| H7 | 主要 | `docs/VERIFICATION.md:3,13,28,76,306-317,398-402` | 开头还写 162/162、schema v7、82/82、2 个技能、7 个工具，与 §1 的 366 和代码矛盾；`waiting-next-step` 一行写 7，实际 8。 | 6 |
| H8 | 主要 | `packs/core/playbooks/` | 22 个 playbook 里有 8 个没有任何 manifest 引用（`acceptance-criteria`、`clarify-request`、`close-out-retrospective`、`handle-blocked-work`、`refactor-safely`、`resume-tracked-work`、`scope-negotiation`、`spike-prototype`）；`shape-work-item.md:12` 还指向其中一个。 | 6 |
| H9 | 主要 | `src/adapters/skills.js`；`tests/tools.test.js` | 技能适配层没有任何测试；10 个模型工具只测了 3 个。 | 6 |
| H10 | 主要 | `tests/property.test.js:40`；`tests/chaos.test.js:15` | 属性测试的操作表里没有「接受交付物」，走不到 `completed`，完成门禁的不变量是空的；混沌测试的假 store 忽略种类与到期过滤，两条断言测的是生产里到不了的路径。 | 6 |
| H11 | 次要 | `packs/core/skills/workbench-mode/SKILL.md:62-67`；`packs/core/PRINCIPLES.md:97-100` | 完成门禁只写了「每条必需标准 `passed`」，漏了「主交付物已接受」这一半；agent 照做会收到 `deliverable_not_accepted`。 | 6 |
| H12 | 次要 | `tests/release.test.js:35,103`；`tests/run-workspace.test.js:629-674` | 备份断言 `user_version >= 2`（schema 已是 v9）；一个测试没有超时，回归时会让整套测试挂住而不是失败；若干测试依赖墙钟。 | 6 |

### I. 结构

| 编号 | 级别 | 位置 | 问题 | 阶段 |
|---|---|---|---|---|
| I1 | 主要 | `src/application/service.js` | 3,911 行闭包、95 个公开方法、约 30 个内部辅助函数；规则在每个命令里各写一遍。 | 3 |
| I2 | 主要 | `client.js` | 18,470 行单文件，没有构建步骤，宿主按一个脚本加载。 | 5 |
| I3 | 次要 | `service.js` → `runtime/port.js`、`runtime/local.js` | 应用层直接依赖运行时适配器。没有循环依赖。 | 3 |
| I4 | 清理 | 7 个导出 | `deleteActivityForItems`、`activityCount`、`APPROVAL_STATUSES`、`newProjectId`、`REOPENABLE`、`stageAt`、`RUNTIME_EVENTS` 没有使用者。 | 3 |
| I5 | 清理 | `git.js:69`、`run-workspace.js:56,74`、`runs.js:54`、`workspace-scope.js:71`、`repositories.js`、`runtime-repo.js`、`activity.js:130-136` | `canonicalPath` 两份、`inside` 三份（语义不同）、`parseJson` 三份（第三份为报告）。 | 3 |
| I6 | 清理 | `repositories.js:555,772`；`runtime-repo.js:871,888`（报告） | 4 条语句每次调用都重新 prepare，其中 `claimOutbox` 在 1.5 秒的 tick 上。 | 3 |
| I7 | 清理 | 4 列（报告） | `workspace.config_json`、`project.context_ref`、`workflow_definition.enabled`、`notification_snooze.created_at` 只写不读。 | 3 |

## 4. 分阶段方案

预估是单人顺序执行的人日，粗估。阶段 4、5、6 不依赖前面的结果，可以并行；两个写同一批文件的阶段不要同时进行。

| 阶段 | 目标 | 预估 | 依赖 |
|---|---|---|---|
| 0 止血 | 会丢数据、会被伪造、会被卡死的路径 | 2–3 | 无 |
| 1 权限边界 | 模型、脚本、HTTP 调用方不能冒充人；agent 工具面收窄 | 4–6 | 0 |
| 2 生命周期与并发 | 工作区有唯一所有者；写操作原子；不重复处理 | 7–10 | 0 |
| 3 读模型与存储 | 查询有界、有索引；`service.js` 按领域拆开 | 8–12 | 2 |
| 4 运行时桥 | 端口成为契约；两个适配器行为一致 | 4–6 | 无 |
| 5 前端 | 修掉可见缺陷；拆文件；轮询与对话框收敛成 hook | 7–10 | 无 |
| 6 测试、方法包与文档 | 补齐「说了没做」「做了没测」；让几类问题回不来 | 4–6 | 无 |

### 阶段 0 · 止血

不改架构、不改接口。每条一个独立提交、一个回归测试。

| 编号 | 改动 |
|---|---|
| S0-1 | 脚本运行器：子进程退出后不再重置排空计时器，改成从退出事件起算的一个硬截止；`detached: true`，超时时杀进程组。（B1、B2） |
| S0-2 | 返工基线改为「最新一条已接受提交的 run 分支」。（B3） |
| S0-3 | 提交耗尽重试后进入 `commit_failed`；清理与启动清扫跳过这种工作区；界面给重试入口；只有人显式「放弃并删除」才删。（B4） |
| S0-4 | `normalizeCriteria` 在 `update-work-item`、`apply-plan`、触发器模板里丢弃调用方传入的 `status` / `verifiedAt` / `verifiedBy`；写 `passed` 的路径只有 `verifyCriterion`（人）。（A1） |
| S0-5 | `auto-review {apply: true}` 与 `apply-auto-review` 必须带 `human:` actor，缺省不再是 `human:local`。（A2、A3） |
| S0-6 | 审批请求时校验 `action.type` 属于该阶段 manifest 声明的 `protectedActions`；`delete` / `send` 没有阶段声明，从集合里移除。（E1） |
| S0-7 | 有活跃 run 时拒绝手动改状态；`finishRun` 只在转移合法时应用 `awaiting_review`；`startAssignment` 检查任务状态。（B5） |
| S0-8 | 一个 `clampLimit(value, def, max)` 用于所有列表查询；id / limit 非法返回 400。（D3、D4） |

**验收**

- 每条一个测试，先红后绿；`npm test` 全绿。
- 一次性 store + 临时仓库，在真实宿主上重跑可写执行 e2e：策略 → 建任务 → worktree → 中断 → diff 评审 → 接受即提交 → 标准通过 → 归档清理 → 重启清扫。
- 补跑此前没在实机跑过的 setup / cleanup 脚本：一条正常脚本、一条 `nohup … &`、一条超时。

**回滚**：逐条 revert；不改表结构。

### 阶段 1 · 权限边界

| 编号 | 改动 |
|---|---|
| S1-1 | 人工判定的凭证：按 D2 的结论落地。面板请求带一个本机进程拿不到的凭证，或者明确把回环 API 写成「可信本机面」并在 README 说明。（A4） |
| S1-2 | 审批决定、标准通过、接受交付、应用自动审核统一走一个 `requireHuman(actor)`；缺 actor 时是 `system:http`，不是 `human:local`。 |
| S1-3 | 模型工具面：`workbench_create_task` 声明并白名单它接受的字段，agent 不能设 `mounts`；`workbench_update_status` 去掉 `queued` / `canceled` / `archived`。（A5、A6） |
| S1-4 | 工作区策略的修改与 `scripts.envPassthrough` 的变更需要人；事件里记录放行了哪些变量名。（A7） |
| S1-5 | HTTP 同源守卫：要求 `Host` 是回环字面量，`Origin` 缺失或回环才放行。（A4） |
| S1-6 | `workbench_web_fetch` 拒绝私网与回环地址；`workbench_file_info` 限制在该阶段的 `readRoots`；读类工具改成显式读名单，名单外的未知名字拒绝并记 `class`。（A8、A10） |
| S1-7 | 拆 `storeHome`（产物、附件、备份）与 `workspaceRoot`（阶段 cwd、读根）；阶段读根排除 `storeHome/workbench`。（A9） |
| S1-8 | 起草与审核 agent 在宿主没有 `tools.restrict` 时拒绝运行。（A11） |

**验收**

- 一张「命令 × actor」矩阵测试：`human` / `agent` / `system` / 无头四种来源，逐格断言允许或 403。
- `curl -H 'x-workbench-actor: human:local'` 在 `decide-approval`、`verify-criterion`、`accept-deliverable` 上得到 403（按 D2 的结论）。
- `Origin == Host` 且非回环的请求被拒。
- 阶段读工具对 `~/.ssh`、回环 URL 被拒并记录原因。

**回滚**：S1-1 的旧行为用一个配置开关保留（默认关），便于本机调试；其余逐条 revert。

### 阶段 2 · 生命周期与并发

| 编号 | 改动 |
|---|---|
| S2-1 | `application/workspace-state.js`：工作区状态机（`creating → ready → committed → removed`；`creating → failed`；`ready → failed / commit_failed`），五个写入点全部走它；隔离只从 `run.isolation` 读。（B10） |
| S2-2 | outbox 认领改为带租约的 `UPDATE … RETURNING`；启动时回收过期租约；异步 lane 按仓库分开，去掉全局 `draining`。（C2） |
| S2-3 | 15 个变更命令进事务；`fireTriggerNow` 的任务、触发运行、事件、`markTriggerFired` 在一个事务里。（C3） |
| S2-4 | 事务里不调用宿主：指令下发、暂停、取消先落账，事务外再调用，失败时记事件。（C1） |
| S2-5 | 查询不再写：`expireApprovals` 移到 dispatcher 的 tick。（C4） |
| S2-6 | 启动顺序：清扫完成后再启动 dispatcher；目录扫描进仓库锁；没有任何行且没有已注册 worktree 时不删目录。（B11） |
| S2-7 | 卸载时取消所有活跃 assignment、等待进行中的 drain 结束、释放工作区管理器。（C2） |
| S2-8 | 事件处理守卫：`assignment.artifact` 加终态守卫并进事务；回执、消费指令、活动记录进一个事务；产物文件先写盘再进事务。（B6、C5） |
| S2-9 | setup 脚本只在首次创建 worktree 时跑；提交前比对 `git write-tree` 与 diff 记录的树哈希；取消 run 时排队清理。（B7、B8、B9） |
| S2-10 | `POST /commands/recover` 必须带 `staleMs`，拒绝恢复刚更新过的 assignment。（C7） |

**验收**

- 崩溃注入测试：每个事务边界前后各一次。
- 两个连接同时认领同一行，只有一个成功。
- 重载测试：`pending()` 为空，没有 outbox 行被处理两次。
- `run1 接受 / run2 退回 / run3` 的基线测试；已接受未提交时归档不删 worktree 的测试。

**回滚**：租约需要 migration 10 的两列（`claimed_at` / `claimed_by`），回滚时保留空列即可；其余不改表。

### 阶段 3 · 读模型与存储

| 编号 | 改动 |
|---|---|
| S3-1 | migration 10：补索引——`workflow_run(work_item_id, created_at DESC)`、`workflow_run(status)`、`assignment(workflow_run_id)`、`assignment(work_item_id, created_at DESC)`、`assignment(agent_profile, created_at DESC)`、`domain_event(aggregate_id, seq DESC)`、`domain_event(type, occurred_at DESC)`、`artifact(assignment_id)`、`artifact(workflow_run_id, uri)`、`outbox_message(created_at DESC)`。（D1、D2） |
| S3-2 | 批量读模型：`decorate` 接收预先构建的 `Map`，列表查询数与行数无关。（D1） |
| S3-3 | `saveWorkItemCas`（`WHERE revision = ?`），替换 11 处手写递增。（D5） |
| S3-4 | 命令包装 `command({ tx, cas, human, event })`；校验器 `bounded()`；统一 id / limit 校验。（I1） |
| S3-5 | 拆分 `service.js`：`commands/work-items.js`、`commands/deliverables.js`、`commands/governance.js`、`commands/automation.js`、`queries.js`、`validators.js`；`createWorkbenchService` 的签名与公开方法表不变。（I1） |
| S3-6 | 存储生命周期：启动时 `PRAGMA integrity_check`（失败时插件仍加载，路由返回 503）；备份文件名加毫秒与 pid、保留最近 N 份；`restore` 命令；outbox 已投递 / 已跳过的行按 D8 清理。（D6） |
| S3-7 | `transaction()` 加深度计数；迁移回滚包 `try/catch`；v2–v9 的步骤按 `table_info` / `sqlite_master` 判断，可重入。（C6） |
| S3-8 | 配置校验：四个路径必须是非空绝对路径；数值有上界；被丢弃的工具名与模型引用逐条告警。 |
| S3-9 | 清理：4 个只写不读的列、7 个未用导出、三处重复的 `parseJson` / `canonicalPath` / `inside`、4 条每次重新 prepare 的语句；`service.js` 不再直接依赖 `runtime/port.js`、`runtime/local.js`。（I3–I7） |
| S3-10 | `diff.patch` 的读取上限与 `diff.json` 一致。（D7） |

**验收**

- `EXPLAIN QUERY PLAN`：所有热查询显示 `SEARCH … USING INDEX`。
- 用计数包装断言看板的查询数恒定；`?limit=-1` 返回上限条数。
- 路由快照测试：HTTP 路由与模型工具的行为在拆分前后一致。
- `service.js` 组合根 < 400 行，每个命令模块 < 800 行。

**回滚**：索引可 `DROP`；模块拆分是纯移动，逐提交可回退。

### 阶段 4 · 运行时桥

| 编号 | 改动 |
|---|---|
| S4-1 | `port.js` 声明完整适配器形状（`startAssignment`、`cancel`、`pending`、`steer?`、`interrupt?`、`draftCriteria?`、`reviewReport?`、`host?`）并在注册时校验。 |
| S4-2 | 中断：先确认 `whenIdle` 能落定再取消；送达失败时重发提示，或把阶段标为失败并写明 `interrupted_not_delivered`。（F1） |
| S4-3 | local 与 dsh 对齐：完成 / 失败时删 session 记录；受保护阶段暂停前写同样的两条活动；dsh 不再泄漏 `live` 记录。（F2、F3） |
| S4-4 | 活动流去重：没有 `seq` 时按内容哈希；`mode` 由订阅处理器的参数个数决定。（F6） |
| S4-5 | 沙箱 / 审批追加失败时，若授予了写或命令工具则阶段失败。（F5） |
| S4-6 | 适配器不可用时不静默降级：按 D7 的结论拒绝启动或明确标注 `local-fallback`。（F4） |

**验收**：同一个工作流分别走两个适配器，活动流的种类一致；`whenIdle` 永不落定的中断测试；重载后 `pending()` 为空。

**回滚**：纯代码改动。

### 阶段 5 · 前端

| 编号 | 改动 |
|---|---|
| S5-1 | 可见缺陷：重复的 `commandPlaceholder`；`[object Object]`；行评论按钮的键盘可达；提交失败不丢内容；对话框等结果再关；`criteria.drafted` 词典键；8 处深色覆盖并入 `:not([data-theme="light"])`；任务列表显式 `limit` 并显示截断；轮询加请求序号；`trackScrollEdges` 返回清理函数；批量操作报告失败项；`<main>` 地标；看板列按项目 id 区分。（G1–G8、G10、G11） |
| S5-2 | 生成式拆分：`client/src/*` 片段 + `scripts/build-client.mjs` 纯拼接 + `npm run check:client`（生成结果与提交的 `client.js` 不一致就失败）。顺序：样式 → 词典 → 传输 → 纯函数 → UI 基元 → 各功能 → 页面。（G9、I2） |
| S5-3 | 状态收敛：`useWorkbenchData`、`usePolling`、`useDialog`（焦点陷阱 + Escape + 焦点恢复）；每个房间页签一个组件；`paletteEntries` 用 `useMemo`；团队查询按页签触发。 |

**验收**

- 每一步之后 `npm test` + `npm run check:client`；拆分第一步之后生成前后 `client.js` 逐字节一致。
- ego-browser 走查五个页签与 diff 评审，键盘与鼠标各一遍。

**回滚**：生成物与片段一起提交，任意一步可回退到上一步的 `client.js`。

### 阶段 6 · 测试、方法包与文档

| 编号 | 改动 |
|---|---|
| S6-1 | 方法包：`unverified` → `inconclusive`；`shipping/package` 的剧本补「在 worktree 内工作」段落；`document/publish` 改用 `request-approval`；技能与原则里的完成门禁补上「主交付物已接受」。（H2–H4、H11） |
| S6-2 | 方法包不变量变成测试：可写阶段的剧本必须有 Workspace 段落；受保护阶段的剧本必须提到审批；剧本与技能里不得出现合法状态之外的词；每个 playbook 要么被 manifest 引用，要么在显式的 library 名单里（按 D9）。（H8） |
| S6-3 | 新测试：技能适配层；10 个模型工具的表驱动测试；HTTP 路由表的冒烟测试（每条路由不返回 404 / 500）；从 v1 库升级到 v9；属性测试走到 `completed`；混沌测试的假 store 遵守种类与到期过滤；自动审核失败路径；墙钟依赖改掉。（H9、H10、H12） |
| S6-4 | 文档：README 路由表由 `http.js` 的 switch 生成；`/queries/route` 参数更正；`autoReviewOnFinish` 接进 `index.js`；`RELEASE.md` 更新到 v9，并删除或实现「拒绝更新的库」；`VERIFICATION.md` 头部、§7、§10.3 刷新；历史计划加「已实现 / 历史」横幅，README 的「交付状态」指向 `VERIFICATION.md`。（H1、H5–H7） |

**验收**：新增测试先红后绿；一个测试断言 README 的路由表与 switch 一致。

**回滚**：纯文档与测试。

## 5. 默认处理（不需要拍板，不同意再说）

| 项 | 默认 |
|---|---|
| 返工基线 | 最新一条**已接受**提交的 run 分支（你之前定的 P3） |
| 已接受但未提交 | 进入 `commit_failed`，阻止清理，给人重试入口 |
| `delete` / `send` 受保护动作 | 没有阶段声明，从集合里移除 |
| `document/publish` 的剧本 | `request-approval` |
| `unverified` 标准状态 | 改成 `inconclusive` |
| `autoReviewOnFinish` | 接进 `index.js` |
| `scripts.envPassthrough` | 保持可用，但修改需要人，并在事件里记录放行的变量名 |
| `network: none` 与 shell 工具 | 做不到强制；文档写明它只按名字拦截 web 工具，阶段简报里说明 shell 仍可出网 |
| `/commands/recover` | 必须带 `staleMs` |

## 6. 需要你拍板

| 编号 | 需要你定 | 我的推荐 | 备选 |
|---|---|---|---|
| D1 | 执行范围 | 先做阶段 0–1（约 1 周），验收后再决定后面 | 阶段 0–2；全部六阶段（单人约 7–10 周） |
| D2 | 有 `bash` 的阶段能否冒充人（`curl -H 'x-workbench-actor: human:local'`） | 先花半天探测宿主能否给面板一个本机进程拿不到的凭证；探不到就明确把回环 API 写成「可信本机面」 | 直接接受现状（0 成本） |
| D3 | 模型能不能建「就绪」任务、挂载路径、取消或归档 | 可以建「就绪」任务（保留委派能力），但不能挂载路径、不能取消或归档 | 模型只能建草稿；保持现状 |
| D4 | 验收标准的 `passed` 谁能写 | 只有人；自动审核只写 `inconclusive` 证据 | `bounded_auto` 自主度下自动审核也可以写 |
| D5 | 多进程共用一个库 | 支持，outbox 加租约 | 声明为单进程，省掉租约 |
| D6 | 阶段的读工具与读根 | `web_fetch` 拒私网与回环，`file_info` 限读根，读根排除库存放处 | 从阶段允许名单里去掉这三个工具；保持现状 |
| D7 | local 运行时是测试替身还是生产兜底 | 测试替身：配置了 dsh 而不可用时拒绝启动 run | 保留静默降级，但在界面上标明 |
| D8 | 事件与 outbox 的保留期 | outbox 已投递 / 已跳过保留 30 天；事件不删，只加索引 | 两者都设保留期；都不删 |
| D9 | 8 个没人引用的 playbook | 在 Library 里暴露成方法库 | 删除 |
| D10 | 运维命令（`recover` / `dispatch` / `backup`） | 留在公开 API，但要求人并记事件 | 移到仅操作员可用的面 |

## 7. 没有验证的怀疑

| 怀疑 | 影响 |
|---|---|
| 宿主是否过滤模型工具 schema 之外的字段 | 决定 A5 的 `status` / `mounts` 能否经工具到达（HTTP 一定可以） |
| 宿主的 `web.fetch` 能否到回环地址、是否跟随重定向 | 决定 A8 的抓取路径是否成立 |
| 宿主是否给面板一个本机进程拿不到的凭证 | 决定 D2 走哪条路 |
| `agents.create` 用同一个 `sessionId` 重试时是续跑还是失败 | 决定重试阶段会不会拿到上一次尝试的答案 |
| `ctx.skills.registerProvider` 是否返回清理函数 | 决定重载后技能会不会重复注册 |
| `session/event` 是否带 `seq`、处理器是否收两个参数 | 决定 F6 的重复是否真实发生 |
| 第二个 `dsh` 进程是否真的会共用 `$DSH_HOME` | 决定 C2、C7 是跨进程问题还是只限重载 |
| `PRAGMA user_version` 在各种复制 / 恢复方式下是否保留 | 决定 C6 的失败模式是否真实可达 |

## 8. 不做的事

- OS 级沙箱（之前的计划里明确不做）。
- PR、合并、推送：接受仍然只是提交到 run 分支。
- agent 自己提出子任务。
- 中断路径 2（回滚再续跑）。
- 宿主侧改动，除非 D2 的探测结论需要。
