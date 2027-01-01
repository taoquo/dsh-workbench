# DSH Workbench

[English](README.md) · **简体中文**

面向 DeepSeek Harness（DSH）的任务型工作台。任务、验收标准、依赖关系和事件历史都存放在插件自带的
SQLite 库里；Web 界面、模型工具和 HTTP 接口走的是同一套领域规则，所以任何一条路径都无法绕过证据
把任务标记为完成。

> **状态：0.2.9，1.0 之前。** 库结构（schema v20）和 HTTP API 都有版本，但两者在小版本之间仍可能变化。
> 已在 DSH `0.2.2-rc.5`（`web` profile）上验证。

## 为什么需要它

Agent 宿主能跑一轮模型对话，但「一轮对话」不是可以被人审查的工作单元。工作台补上的是它周围的部分：

- **在开工之前就存在的「完成」定义。** 每个任务都带验收标准。只要还有必填标准没被验证，或者运行的
  主交付物没被接受，完成就会被拒绝。
- **一个库，多个入口。** 浏览器里的人、调用工具的模型、发起 HTTP 请求的脚本，走的是同一个服务，
  谁都跳不过关卡。
- **可检查的运行。** 一次运行按工作流逐阶段推进；每个阶段用了哪个 playbook、遵守哪几条原则，都写在
  上下文回执里；它调用过的每个工具都在一条有序的活动流里。
- **不碰你的工作树的写入。** 可能改文件的运行在自己的 git worktree 里工作，以 diff 的形式被审查，
  接受后提交到该运行自己的分支。把这个分支合并到哪里，是另一个由你做的决定——「合并到当前分支」，
  或它给出的 `git merge` 命令。工作台从不推送。
- **人的决定就是决定。** 审批只能由 `human:*` 操作者做出；模型给出的判定只作为证据保存，永远不会
  变成决定本身。

## 盒子里有什么

| 面 | 做什么 |
|---|---|
| 存储 | SQLite（WAL、外键、`PRAGMA user_version` 迁移、schema v20），默认在 `~/.dsh/workbench/workbench.sqlite`：工作区、项目、任务（含任务级首选执行角色）、依赖（解锁条件 + 输入）、产物角色、任务挂载、任务来源（连接器引用）、工作区与项目策略、领域事件、outbox、运行/阶段、分配、带策略快照的授权、审批、验证、排队指令、自动化触发器、运行工作区、活动条目、评审意见、评审轮次 |
| 领域 | 10 状态的任务状态机、修订号 CAS、无环依赖、完成必须同时满足「必填标准已验证」**和「主交付物已接受」」、每次状态变化写一条事件 |
| 编排 | 7 个工作流（`investigation`、`research`、`feature`、`bug-fix`、`document`、`review`、`shipping`）加一个确定性的关键词/类型路由器，路由理由会被记录；每个阶段指明 `packs/core/playbooks/` 下的一个 playbook 和约束它的原则编号，两者都会注入该阶段的提示词；运行总是停在 `awaiting_review` |
| 执行 | 运行时端口有两个适配器：`dsh` 为每个阶段创建一个真实 agent，`local` 是确定性模拟器；按 profile 的模型路由（`stageModels`）、跨模型的独立审核（`reviewModel`）、阶段级扇出（2–4 个并行切片，文本合并）；每次运行一条有序活动流；阶段的工具在阶段开始时一次性确定，取自部署清单、工作区策略、清单能力、运行的隔离方式和网络开关；事务性 outbox + 调度器（带退避和启动恢复）；配置好的运行时不可用时，运行会被拒绝，而不是悄悄换到另一个适配器上执行 |
| 运行控制 | 失败或受阻的运行可以从失败的那个阶段重试；人可以排队一条随下一阶段送达的指令、引导正在运行的 agent，或者中断它再追加；运行详情显示每个阶段的耗时、活动流和上下文回执（指令哈希、playbook、原则、上游交付、指令、工作区） |
| 可写执行 | 可能改文件的运行会得到自己的 git worktree 和分支（`workbench/<run-id>`）；只有清单允许且运行已隔离时，写工具和命令工具才会给到阶段；运行以带行级意见的 diff 形式被审查；接受即提交到运行分支；合并由人决定，从不推送 |
| 唤醒与触发器 | 唤醒规则表覆盖依赖释放、交付待审、输入已答和 48 小时审查清扫；外部触发器（`manual` / `webhook` / `interval`）按 brief 模板创建普通任务，带按触发器去重和 `/hooks/trigger` 入口 |
| 自动开始 | 一段 brief 就够了：验收标准由它起草（先用模型，失败则用确定性起草器），到达 `ready` 的任务不需要手动拖动就会入队 |
| 执行链 | 依赖边带解锁条件（`completed` / `accepted` / `artifact`）和可选的 `inputs`；排队中的任务在所有条件满足前被挂起（`dispatch_held`），满足后释放；`patch.chain` 在一次计划修订里创建子节点和边，`inputs: ["primary"]` 把上游主交付物交给下游 brief |
| 策略与工作区 | 工作区策略（`readRoots`、`writeRoots`、`network`、`tools`、`defaultAutonomy`、`maxAutonomy`）在「设置」里配置，项目策略只能在它之内收窄；`defaultAutonomy` 是新任务的起点，`maxAutonomy` 是所有任务的上限；一个任务最多加 10 个只读挂载；运行时拿到的是解析后的 cwd、读根和网络，每个阶段授权都存下生效策略快照和它的 `policyVersion` |
| 网络与预算 | `network` 有两个可用档位：`web-read` 只保留网络读工具，`web-full` 还允许网络动作工具，`none` 移除所有网络工具；未知的网络工具需要 `web-full`。阶段的 `maxToolCalls` 预算在回合运行中实时执行、完成时再校验一次；`maxAttempts` 约束恢复、重试与启动恢复 |
| 任务来源 | 任务最多可挂 20 条外部引用，通过 `web`、`feed` 或 `repo` 连接器在新建任务第 2 步或 Brief 页添加；它们会去重、作为不受信任的数据进入阶段简报，插件本身从不抓取它们 |
| 交付物与分析 | 交付物支持 Markdown、图片、Diff、文本、PDF（浏览器原生框架）和 DOCX/PPTX/XLSX（无依赖的结构化文本预览），并可在同一任务内按文件名对比版本；「分析」页签显示最近 7/14/30 天或自定义日期区间的任务、运行与角色每日趋势 |
| 治理 | 每个阶段的执行授权、绑定到 `sha256(规范化动作)` 的审批、只能由人决定、单次使用、可过期；agent 的 `passed` 判定存为 `inconclusive`；已关闭的任务（完成、归档、取消）在重新打开前拒绝新的判定 |
| 等待与下一步 | 每个读模型（`overview`、`listWorkItems`、`notifications`、`getWorkItem`）都推导出一个 `waiting` 答案（`kind`、带类型的 `code`、操作者、起始时间、时长、48 小时逾期）和一个由服务端给出的 `nextStep` 及其动作；任务房间显示等待标签，「焦点」里的行用同一段文字，所以列表和房间不会各说各话 |
| HTTP API | `/workbench/api`——JSON 信封、带类型的错误、来源校验、POST 只收 JSON、请求体上限 1 MB；除 `/health` 和 `/hooks/trigger` 外，每条路由都需要宿主所有者的浏览器会话 |
| Web 界面 | 全页的「工作台」面板和侧栏入口：焦点 / 工作 / 项目 / 团队 / 能力库 / 活动 / 分析 / 设置；看板（可按项目、优先级、Agent 分泳道）、列表、计划图三种视图；任务房间有 Brief / 进展 / 交付物 / 证据 / 计划；跨任务全局活动页与高级检查；命令面板（⌘K） |
| 模型工具 | `workbench_create_task`、`workbench_list_tasks`、`workbench_update_status`、`workbench_verify_criterion`、`workbench_start_run`、`workbench_run_status`、`workbench_record_verification`、`workbench_file_info`、`workbench_web_search`、`workbench_web_fetch` |
| 技能 | `packs/core/skills/` 下自带 8 个：`workbench-mode`、`task-shaping`、`architect`、`interrogate`、`investigation`、`prove-it-works`、`research`、`verify-project` |
| 发布 | `VACUUM INTO` 备份，交付物和附件文件一并放在旁边（自动备份保留最新 10 份，手动备份保留最新 30 份；启动时如果最新的一份超过一天会自动备份一次）、分阶段的恢复、打开库时和按需的 `PRAGMA integrity_check`、性质/混沌/重启测试 |
| 测试 | 880 个测试，`node --test`，不需要安装任何依赖 |

## 环境要求

- DSH 宿主，版本在 `>=0.2.0 <0.3.0` 范围内。插件已在 `0.2.2-rc.5`（`web` profile）上验证。
- Node.js 24。插件使用内置的 `node:sqlite` 模块，没有任何 npm 依赖；开发和测试用的是 Node 24.22。
- 如果要用可写执行，`PATH` 上需要有 `git`。
- 如果要用 `dsh` 运行时：宿主必须能创建 agent，并且有可用的模型路由。没有的话用 `runtime: local`
  （见[配置](#配置)）。

## 安装

插件以「链接」方式从检出目录安装，不发布到 registry，所以运行中的宿主直接读这个目录，改完重启即生效。

```bash
git clone https://github.com/taoquo/dsh-workbench.git
cd dsh-workbench

# web：这个 profile 由 CLI 管理
dsh plugin --profile web add /path/to/dsh-workbench

dsh --profile web --port 3080 --no-open
```

`dsh plugin … add` 会把 `"dsh-workbench": "link:…"` 写进 profile，并把包追加到
`dsh.profile.bundles`。打开 CLI 打印的地址，点侧栏里的 **工作台**。刷新页面后面板不会自动恢复；
重新打开后，会回到地址栏片段记录的那个视图。

桌面 profile 由 Electron 应用自己管理，`dsh plugin` 会拒绝它。按应用的做法加依赖和符号链接：

```
~/.dsh/profiles/desktop/package.json
  "dependencies": { "dsh-workbench": "link:/path/to/dsh-workbench" }
  "dsh.profile.bundles": [ …, "dsh-workbench" ]
~/.dsh/profiles/desktop/node_modules/dsh-workbench → /path/to/dsh-workbench
```

### 东西都放在哪

| 什么 | 位置 |
|---|---|
| 插件代码 | 本仓库 |
| profile 链接 | `~/.dsh/profiles/<profile>/node_modules/dsh-workbench` → 本目录 |
| SQLite 库 | `$DSH_HOME/workbench/workbench.sqlite`（默认 `~/.dsh/workbench/…`） |
| 运行产物 | `$DSH_HOME/workbench/artifacts/…`（在库目录下） |
| 真实运行的截图 / 审计证据 | `$DSH_HOME/workbench/evidence/ux/…` |
| 阶段 agent 的工作目录 | `$DSH_HOME/workspace`（可写运行则是它自己的 worktree，见下） |
| 运行 worktree | `$DSH_HOME/workbench/worktrees/<run-id>`，分支 `workbench/<run-id>` |

`tests/isolation.test.js` 钉住了这些默认值：数据库、存储目录和阶段工作目录都必须落在包之外。
`.gitignore` 里对误入仓库的 `*.sqlite` / `artifacts/` 做了同样的拦截。本仓库里的截图只有
`docs/evidence/` 下合成场景那几组；真实运行的截图都在上面的证据目录里，文档也是链到那里。

两个 profile 默认共用 `~/.dsh/workbench`，所以在一边创建的任务在另一边也能看到。在某个 profile 的
patch 层里设置 `workbenchDir`（或 `DSH_HOME`），可以给它单独的库。

## 快速开始

1. 在「工作台」里按 **⌘J**（或点「新建任务」），用一段话描述要做的事。一段 brief 就够，不必自己写
   验收标准。
2. 工作台会从 brief 起草三到四条可检查的验收标准。想改就改，然后按 **⌘Enter**。任务以 `ready`
   创建，并在同一条命令里入队。
3. 运行会自动开始。路由器根据任务类型和措辞从七个工作流里选一个，并记录理由；「进展」里能看到每个
   阶段的进行情况、它拿到了什么、调用了什么。
4. 运行停在 `awaiting_review` 之后，读「交付物」，在「证据」里逐条判定标准，然后接受主交付物。
   两半都完成时任务关闭——后落下的那一半会关闭它。
5. 如果这次运行可能改文件，它会在自己的 worktree 里工作，「交付物」显示的是 diff。接受后会提交到
   运行分支。「合并到当前分支」会在 git 能干净完成时把它并入你当前所在的分支；不能时给出需要
   你自己执行的 `git merge` 命令。

同样的事情也可以让模型来做：`workbench-mode` 技能和 `workbench_*` 工具调用的就是界面背后的那个服务。

## 工作原理

### 任务状态

```
draft → ready → queued → in_progress → awaiting_review → completed → archived
```

主路径之外还有：`awaiting_input`（需要人回答，运行才能继续）、`blocked`（运行失败或被取消）、
`canceled` 和 `archived`。合法的迁移写在 `src/domain/state-machine.js` 里，每个读模型都会返回任务的
`nextStatuses`，所以任何入口都提供不出非法的操作。

有两条规则是在服务里强制的，不只是界面上的约束：

- 运行永远不会完成任务——它停在 `awaiting_review`；
- 审批必须由名字以 `human:` 开头的操作者决定，绑定到它所授权动作的哈希，并且只能使用一次。

### 一次运行

```
queued → [路由器] → run(shipping) → preflight ✓ → package ✓ → publish ⏸ 审批
       → publish ✓ → announce ⏸ 审批 → announce ✓ → 运行完成
       → 任务 awaiting_review → 人判定标准并接受交付物 → completed
```

任务移到 `queued` 就会派发。路由器根据任务类型和标题/目标里的关键词选工作流，理由存在运行上
（`keyword-ship`、`type:document`、`manual`……）。`document`、`research`、`investigation`
三个工作流的关键词是例外：它们说的是一个产物或一个话题，而不是一个动作，所以只在任务类型是
`general` 时才生效；显式声明的类型优先。`shipping` 和 `bug-fix` 的关键词仍然压过类型。`review`
没有关键词规则：只有任务类型是 `review` 时才会选中它，任何措辞都不会单独触发它。运行通过
outbox 逐阶段推进；受保护的阶段（`publish`、`announce`）会把运行停在 `waiting_approval`，并把任务
放进 `awaiting_input`，直到有人决定。

`document` 任务会在自己的 worktree 里起草文件（默认 `docs/<标题>.md`，任务指定了路径就用指定的），
并像代码改动一样以 diff 送审；`research`、`investigation` 和 `review` 仍然只读，答案写在报告里。
`review` 是三个阶段的工作流，最后给出一份评审报告：明确的结论（通过、有条件通过或需要修改）以及
按严重程度排序的发现。它不改代码，也不会替你判定验收标准。

创建时没有指定类型的任务会在入库时推断一个类型：有起草验收标准的 agent 时问它，没有就用关键词
规则；推断出的类型和理由会记录在任务上（`work_item.type_inferred`）。显式指定的类型不会被推翻。

`runtime` 可配置。bundle 里设的是 `runtime: dsh`，所以每个阶段会新建一个 DSH agent，把阶段 brief
发给它，等这一轮结束后把助手的文本存成 `deliverable.md`；JSON 报告留作回执。可用性在每次派发时
解析（agent 工厂可能在这个插件加载之后才注册），「设置」里显示实际会执行阶段的是哪个适配器。如果
宿主不能创建 agent，运行会以 `runtime_unavailable` 被拒绝——绝不会悄悄换成模拟器执行。

为阶段创建的 agent 拿到的是允许清单，而不是宿主的全部工具。在 Web 端，宿主会禁用全局工具包，改为
给每个会话一个预设，所以阶段先挂载 profile 的预设（和普通会话拿到的是同一个；可以用 `agentPreset`
钉住一个），然后才收窄。bundle 设置的是
`runtimeTools: [read, glob, grep, read_image, workbench_web_search, workbench_web_fetch]`：
本地只读文件工具，加上插件通过宿主的 `ctx.web` 接缝注册的两个工具（搜索和抓取，输出有上限）。所以
阶段可以读工作区和当前的公开信息。`writableTools` 和 `shellTools` 列出的是宿主的写工具和命令工具；
它们只是候选，不是授权，[可写执行](#可写执行)描述了它们要过的关。bundle 只列了写工具，**没有**列
命令工具：`shellTools` 默认是空的，因为实机测量表明阶段的 `bash` 并不会被限制在它的 worktree 里
（[实测记录](docs/evidence/host-capability-probe.md#6-2026-12-13-实测可写阶段的-bash-边界)）。接受
这一点的运维方可以在插件配置里加上 `shellTools: [bash]`。清单里配置的名字如果这个宿主
没有，会从允许清单里去掉（并记日志），绝不会被替换成「全部允许」；预设挂载失败会记日志，阶段继续
使用全局注册的工具。报告会记录 agent 实际看到的工具、每个缺失工具被去掉的原因，以及每个阶段做过的
调用。

有两个可选的配置键用来路由模型。`stageModels` 把 agent profile 映射到一个引用
（`provider/model` 或 `provider/model/effort`）；profile 在表里的阶段会在那里运行，报告里记
`modelRoute: "profile"`。`reviewModel` 给独立审核者单独的路由；它和执行者的模型不同时，审核结果
会标 `independent: true`。格式不对的引用会被忽略，而不是悄悄变成「用执行者的模型」。

```json
{
  "runtime": "dsh",
  "stageModels": { "researcher": "provider/fast-model", "engineer": "provider/strong-model" },
  "reviewModel": "provider/cross-judge"
}
```

### 自动开始

`POST /commands/create-work-item` 只给标题和目标、不给标准也可以；当 `autoCriteria` 打开时（bundle
默认打开），模型会从 brief 起草三到四条可检查的标准，存为 `source: "agent"`，在 Brief 和「证据」
里显示为 `auto` 标签。如果模型失败或超时，确定性起草器会写入 `source: "auto"` 的标准。无论哪种
方式，运行开始之前评分表都已经存在，人仍然可以改。

`autoDispatch` 打开时，到达 `ready` 的任务——创建时就是 ready、在创建对话框里被移过去、或者被
迁移过去——会在同一条命令里以 `system:auto-dispatch` 操作者入队。把它设为 `false`，`ready` 就恢复
成一个可以停放的状态。入队不等于开始：如果依赖的解锁条件没满足，任务停在 `queued`，事件日志里多
一条 `work_item.dispatch_held`，条件释放后才开始运行。派发从不跳过条件：任务的必填标准没验证、
主交付物没接受，就仍然不能完成。

### 执行链

依赖边带一个解锁条件（`gate`）——`completed`（默认）、`accepted` 或 `artifact`——以及可选的 `inputs`。
所以 `queued` 不再意味着「马上跑」：`startRun` 会重新检查每个条件，不满足就以 `dependencies_unmet`
拒绝；调度器把任务挂起而不算它失败；上游任务完成或交付物被接受时，下游会被释放（幂等，每条边的
每个修订只释放一次）。

链是在已有的「计划」界面里编写的，没有新增顶层按钮。`POST /commands/apply-plan` 接受
`patch.chain = { nodes, edges }`；`from: "self"` 指父任务。节点在同一个事务里变成子任务，并在最后
入队，所以作者在任何东西开始运行之前就能看到整条链。在界面里，「计划图」的「依赖表」给每条边一个
「解锁条件」下拉，「修订计划」的「后续节点」编辑器用同一套词汇加节点。带
`inputs: ["primary"]` 的边会把上游主交付物作为先前工作交给下游提示词（截断过的证据，不是隐藏的
写入）。

### 策略与跨工作区执行

权限挂在工作区上。「设置 → 工作区与权限」保存 `readRoots`、`writeRoots`、`network`
（`web-read` / `web-full` / `none`）、可选的工具清单、`defaultAutonomy` 和 `maxAutonomy`。工具清单
每行一个阶段可用的工具名（保存时去掉空行、去重；留空发送 `tools: null`，沿用部署允许的工具）；
清单只能收窄工具，不能授予部署没有的工具，部署提供哪些见「运行时」。新任务从
`defaultAutonomy` 开始（除非 brief 里选了级别），`maxAutonomy` 是任何任务都不能超过的上限：任务
在创建时、以及每次被修改时都会按它封顶——两者分开，所以设默认值不会放宽工作区允许的范围。同一个策略还接受
`scripts: { setup, cleanup, envPassthrough }`，用来配置 worktree 在阶段前后运行的脚本。
「设置 → 工作区与权限」可以一起编辑这三项：setup 和 cleanup 命令，以及要透传的环境变量名（每行一个，
保存时去掉空行、去重；`PATH`、`HOME`、`LANG`、`TERM`、`WORKBENCH_*` 等保留名在脚本运行时会被忽略）。

每个项目可以在项目房间的「策略」页签里（或通过 `POST /commands/update-project-policy`，只有人能
操作）收窄这份策略：`tools`、`network`、`readRoots`、`writeRoots`、`defaultAutonomy`、
`maxAutonomy`。留在「沿用工作区」（JSON `null`）的字段继承工作区值，`[]` 表示显式拒绝更多读或写，
任何字段都不能放宽工作区允许的范围：工具和根取交集，网络与自主度取更严的一档，项目也不能把新任务
的起始自主度抬得比工作区默认值更高。`scripts` 属于工作区，项目策略会拒绝它。生效策略是工作区策略
经任务所属项目收窄后的结果：新任务的默认自主度来自它，运行时拿到的是这份解析结果，每个阶段授权
都会存下确切的策略快照和 `policyVersion`（`p_` 加规范化快照 SHA-256 的前 12 位十六进制），审计时
能看出一个阶段当时在什么权限下运行、权限何时发生了变化。

工作区之外的任务可以显式加只读挂载（编辑任务 → 只读挂载，最多 10 个）；挂载是叠加的，永远不能放宽
部署时的工具清单。运行时从经项目收窄的工作区策略加挂载解析出实际的 cwd 和读根，并在应用阶段允许
清单之前，按策略和网络过滤配置好的工具。

运行开始之前，服务会扫描 brief（标题、目标、背景、范围、排除项和标准）里已有的文件路径。可读根
之外的路径会让任务停在 `awaiting_input`，并给出机器可读的 `workspace_scope` 原因，房间的下一步会
打开编辑对话框的「只读挂载」。加上覆盖这些路径的挂载后，任务会在同一条命令里重新入队；权限永远
不会被隐式放宽。

这仍然是传给阶段的一份收窄后的约定，不是操作系统级的沙箱：读工具能打开用户能读的任何路径，模型
在运行中途第一次提到的路径也不会被拦截。范围拦截覆盖的是人和规划者都同意的那份 brief，读根仍然
是一条指令和一条审计线索，而不是内核边界。

### 可写执行

工作流会改文件的运行不在用户的树里工作。在第一个阶段之前，它会得到自己的 git worktree，位置是
`$DSH_HOME/workbench/worktrees/<run-id>`，分支是 `workbench/<run-id>`，这次运行的每个阶段都以这个
目录作为 `cwd` 创建。主检出目录永远不是阶段的工作目录。但这是阶段工作的地方，不是它越不过去的
边界：运维方授予的命令工具实测能写到主检出目录和它的 `.git`（见下文关于 `shellTools` 的说明），
所以 bundle 默认不授予。

要不要给 worktree，在开始运行的那个事务里由两个便宜的事实决定：工作区策略的 `writeRoots` 必须
覆盖执行根，并且这个根看起来是一个 git 仓库。两个条件任一不满足——或者后面的准备工作发现没有
提交、没有 git、准备失败——运行会降级成只读执行而不是停下来：运行记录
`isolation: { kind: 'none', degraded: ['edit', 'execute'], reason }`（`policy`、`not_a_repo`、
`no_commits`、`git_unavailable`、`unavailable`、`prepare_failed`），运行详情里用一行说明原因。setup
脚本失败不一样：它会阻塞运行，因为一个装了一半的 worktree 是项目的事实，不是一次小抖动。

工具收敛到同一个答案。只有当清单声明了 `edit` 能力**并且**运行有 worktree 时，阶段才拿到写工具
（`writableTools`）；命令工具（`shellTools`）需要 `execute` 和 worktree。bundle 没有列命令工具，
所以在运维方配置之前，可以 `execute` 的阶段也没有命令工具。只读阶段拿到读允许清单，
别的什么都没有，报告记录阶段有过哪些工具、每个缺失的工具为什么被去掉（`policy`、`capability`、
`isolation`、`network`、`host`）。可写阶段的会话会追加 `sandbox/mode = workspace-write` 和
`approval/policy = never`：无人值守意味着不能有提示把这一轮卡住。真正写文件和执行命令的是宿主自己
的工具，工作台不注册自己的。

可写运行的最后一个阶段会输出相对于运行基线的 diff：`diff.json`（结构化，评审界面用）和
`diff.patch`（纯文本），其中 `diff.json` 成为这次运行的主交付物。返工运行从上一次被接受的状态开始
——上一个运行分支的顶端——没人接受的改动留在旧 worktree 里。

接受 diff 不是合并。接受会解决掉未处理的评审意见，并在运行自己的分支上排队一次提交
（`workbench: <title> (run <run-id>)`；仓库的钩子会运行，签名配置会被遵守）。运行那一行显示提交
状态——排队中、已提交及其 sha、失败及重试——落地之后还会给出要手动执行的那条 `git merge` 命令。
「合并到当前分支」把运行分支并入主工作区当前所在的分支，而且只在工作区干净、git 能无冲突完成时
才执行；不能合并时（工作区有未提交的改动、处于分离头指针、有没做完的 git 操作、有冲突）什么都
不会合并，这一行会说明原因，命令留给你自己执行。只有已接受的改动集才会出现这个按钮。
工作台不推送任何东西。关闭任务（归档或取消）会删除它的 worktree，保留它的分支。
删除任何 worktree 之前，它里面还没提交的内容都会先提交到那次运行的分支
（取消的运行是 `workbench: <title> (run <run-id>, canceled before review)`，其他运行是
`… removed before review`），未提交的工作不会随 worktree 一起丢掉；提交一直失败时 worktree 会留在
原处，界面会说明；状态读不出来的 worktree 不会被删除。`POST /commands/cleanup-workspace` 带
`force: true` 是人放弃那份工作。

启动清扫会把 worktree 目录和数据库对账。上一个进程没做完的准备会重新排队，已关闭任务的 worktree
会排队删除，登记在册、git 读得出状态且没有改动的 worktree 会被删除。有未提交改动且没有任何运行认领的 worktree、
没有任何运行认领的工作树，以及 worktrees 目录下两者都不是的目录，都会被保留并报告为游离项：
清扫从不删除它无法证明可以丢弃的工作。

### 评审

评审界面是为了让人读得尽量少而设计的。每个产物有一个角色：`primary`（唯一可评审的交付）、
`support`（过程材料）或 `receipt`（`report.json`）。「交付物」页只显示一个「主交付物」——最后一个
阶段的 `deliverable.md`，或者没有文字交付物时模拟器的最终报告——渲染成富文本，一键切换源码，其他
产物折叠进「过程材料」/「阶段回执」分组，它们存在是为了可追溯，不是为了让人判断。只有主交付物能
被接受或退回；过程材料和回执显示证据标签而不是评审决定，并且有主交付物的任务在它被接受之前不能
完成。

接受交付物和通过评分表是一个决定的两个半边。后落下的那一半关闭任务：主交付物已接受后再验证最后
一条必填标准，会在同一条命令里完成任务；评分表通过后再接受主交付物也一样。房间的下一步条会指出
还缺哪一半（判定评分表、接受交付物、或者把任务标记为完成），而不是去要已经存在的判定。

「自动审核」让另一个 agent（不带工具）对照验收标准读那份报告，给每条标准一个判定和理由。提示词里
带一份固定的事实基础——带 UTC 偏移的当前本地时间，以及任务自己的创建/截止日期——所以关于日期或
时间段的标准可以被判断，而不是回来一个 `inconclusive`；审核者只能拿报告和这些事实比较。推荐
意见是证据：它出现在「证据」里每条标准旁边，自己不做任何决定。每个完成的运行在落到
`awaiting_review` 时都会被自动审核；推荐由人点「按建议判定」来应用，任何自主度都不会自己应用。
在 bundle 配置里设 `autoReviewOnFinish: false` 可以要求显式审核：
运行落到 `awaiting_review` 时不会启动审核者，只有当人用 `POST /commands/auto-review` 明确请求时才
会有推荐。`inconclusive` 的判定永远不会被应用——「我判断不了」是去看的理由，不是一个判定。推荐属于它读过
报告的那次运行：之后有新的运行交付过时，它会被拒绝，而不是套用到没人审核过的工作上。不做
配置时审核者和执行者用的是同一个模型家族，所以它只是第二遍阅读，不是独立的依据；设置
`reviewModel` 会把它路由到另一个 provider/model，报告里记 `independent: true`。无论如何，来自
网络的报告仍然是不受信任的输入。

可写运行以 diff 的形式被评审。它的主交付物是最后一个阶段输出的结构化 `diff.json`，「交付物」页把
它渲染成文件栏加带新旧行号的 hunk。可以对任意一行或整个文件加意见；未处理的意见会在「退回」对话框
里计数，并折进下一个运行第一个阶段收到的说明里（`人工要求修改：…`），所以每条意见人只写一次。
对话框会用一行说明：接受是把改动提交到运行分支，不会合并。退回和接受一样，是人的决定；
「退回后立即重跑」默认勾选，在同一步里排队下一次运行。每一次决定都记为一轮——决定了什么、
谁决定的、什么时候、判定的是哪次运行——「交付物」页按顺序列出。

## Web 界面

面板是宿主里的一个全页，带自己的侧栏入口。

| 区块 | 用途 |
|---|---|
| 焦点 | 现在需要人处理的事：等待中的行，每一行都带着和任务房间一样的下一步 |
| 工作 | 所有任务，三种视图：看板、列表、计划图（带依赖的解锁条件） |
| 项目 | 项目及其背景、知识、决策、已接受的交付物，以及在工作区策略之内收窄的项目策略 |
| 团队 | 运行过的阶段 profile：在线情况、负载、近 7 天活动 |
| 能力库 | 方法库：按流水线顺序排列的 playbook、引用它们的工作流和阶段，以及原则 |
| 设置 | 库与 schema、运行时适配器、outbox 计数、备份、工作区策略 |

当前视图会写进地址栏片段（`#wb/focus`、`#wb/work/list`、`#wb/task/<id>`、`#wb/project/<id>` 等）：
页签、打开的任务或项目房间、工作视图（看板、列表、计划图）。带着同一片段刷新后，重新打开面板会回到
那个视图；书签可以直接指向任务房间；浏览器的后退/前进会在访问过的视图之间移动。筛选、排序和滚动位置
不进 URL。宿主不会在刷新后自动重新打开面板——从侧栏点 **工作台** 即可。

任务打开后是一个房间，五个页签：**Brief**（目标、范围、标准）、**进展**（运行、阶段、活动、运行
控制）、**交付物**（主交付物和过程材料）、**证据**（标准判定、验证、审核推荐）、**计划**（计划
修订、子节点、依赖）。在 **Brief** 里，未关闭任务的每条标准旁的「必需 / 可选」标签是一个按钮：
点击即可在不改措辞和判定的情况下切换这条标准的必填性；「证据」页保持只读。快捷键：**⌘K**
命令面板，**⌘J** 新建任务，**⌘Enter** 提交。

项目打开后是一个房间，页签包括任务、知识、交付物、决策、项目 Brief 与上下文，以及「策略」：
项目策略表单，工具、读写根、网络和自主度每项都可以沿用工作区或收窄，通过
`update-project-policy` 保存。

## 配置

配置就是插件的 bundle 配置对象（`cordis.patch.yml`，或 profile 的 `dsh.profile.bundles` 条目），
由 `src/config.js` 解析。不可用的值不会致命：它会被替换成默认值并报告为一条警告，插件启动时会把
所有警告打出来。不是绝对路径的路径会被拒绝，拒绝信息里会指出是哪个键。

| 键 | 默认值 | 含义 |
|---|---|---|
| `runtime` | `dsh` | `dsh`（每个阶段一个真实 agent）或 `local`（确定性，不用模型；离线模拟器，需要显式选择） |
| `runtimeStepMs` | `900` | local 运行时里阶段模拟步骤之间的间隔；测试里是 `0` |
| `runtimeTimeoutMs` | `900000` | 一个 `dsh` 阶段或一个扇出切片最多能跑多久，超时后先停掉它的回合，再放弃它的 agent |
| `dispatcherIntervalMs` | `1500` | outbox 调度器的 tick 间隔 |
| `recoveryStaleMs` | `5000` | 启动恢复把比这个时间更久、又没有会话的活跃分配视为丢失 |
| `autoDispatch` | `true` | 到达 `ready` 的任务不需要手动拖动就入队 |
| `autoCriteria` | `true` | brief 会起草验收标准 |
| `criteriaDraftTimeoutMs` | `60000` | 起草模型最多能用多久，超时后用确定性起草器 |
| `autoReviewOnFinish` | `true` | 完成的运行不需要任何人点击就会得到第一次独立审核 |
| `dbPath` / `workbenchDir` | `~/.dsh/workbench/…` | 库的位置（遵守 `DSH_HOME`） |
| `rootPath` | `~/.dsh` | 存储主目录：产物、附件和备份都在它下面（遵守 `DSH_HOME`） |
| `workspaceRoot` | `~/.dsh/workspace` | 库第一次创建时用它作为存储的工作区根；之后人可以在「设置」里或用 `POST /commands/set-workspace-root` 修改；没有自己 worktree 的阶段从这里开始；永远不是存储目录 |
| `worktreesDir` | `<workbenchDir>/worktrees` | 可写运行的 worktree 创建位置，每次运行一个目录 |
| `scriptTimeoutMs` | `600000` | worktree 的 setup 或 cleanup 脚本最多能跑多久；超过就被终止 |
| `apiToken` | （每个进程生成一个） | 宿主没有 `connection` 服务时 API 自己的令牌；写在这里可以让它在重启之间保持不变 |
| `maxBodyBytes` | `1048576` | 请求体上限（`/commands/attach-file` 拿到的是最大附件的信封大小） |
| `maxAttachmentBytes` | `10485760` | 单个附件的大小上限 |
| `runtimeTools` | `[]` | 阶段可以用的读类工具；bundle 设的是只读文件工具和 Web 工具 |
| `writableTools` | `[]` | 会改文件的宿主工具；只有带 `edit` 能力且有 worktree 的阶段才能拿到。`workbench_*` 名字永远不会在这里被接受 |
| `shellTools` | `[]` | 会执行命令的宿主工具；只有带 `execute` 能力且有 worktree 的阶段才能拿到。bundle 默认不给，因为阶段的 `bash` 不会被限制在 worktree 里（已实测，见[可写执行](#可写执行)） |
| `agentPreset` | `""` | 阶段在收窄工具之前挂载的 agent 预设；留空是 profile 默认 |
| `stageModels` | `{}` | 按 profile 或按阶段的模型路由（`provider/model[/effort]`） |
| `reviewModel` | `""` | 独立审核者的模型路由；留空是 profile 默认，这时审核者会说明自己不是独立的 |

工作区策略（「设置 → 工作区与权限」，或 `POST /commands/update-workspace-policy`）里的 `writeRoots`
是可写执行的日常开关：执行根不被 `writeRoots` 覆盖的运行会只读执行，并说明原因。

## HTTP API

所有路由都相对于 `/workbench/api`。查询是 `GET`；命令是 `POST`，`content-type: application/json`。
下面两张表列出了适配器会响应的每一条路由，是从它的 switch 生成的；两者不一致时
`tests/http-routes.test.js` 会失败。

### 查询

| 路由 | 用途 |
|---|---|
| `GET /health` | 插件版本和存活状态 |
| `GET /queries/overview` | 计数和需要关注的任务 |
| `GET /queries/projects` | 项目列表 |
| `GET /queries/project?id=` | 项目详情：它的任务、状态计数、知识、决策、已接受的交付物、背景和策略 |
| `GET /queries/work-items?status=&projectId=&q=&limit=` | 任务列表；`q` 搜索标题、id、目标、标准、范围和排除项 |
| `GET /queries/work-item?id=` | 任务详情：任务本身、项目、依赖、被依赖、可迁移到的状态、事件 |
| `GET /queries/dependencies` | 每个未关闭的任务及其依赖边、解锁条件和输入 |
| `GET /queries/events?id=&limit=` | 事件历史 |
| `GET /queries/notifications` | 通知流及其已读和延后状态 |
| `GET /queries/wakeups` | 唤醒规则、它们的状态和最近触发的记录 |
| `GET /queries/triggers` | 外部触发器（`manual` / `webhook` / `interval`） |
| `GET /queries/trigger-runs?id=` | 某个触发器的触发记录 |
| `GET /queries/saved-views` | 保存的列表筛选 |
| `GET /queries/artifact?id=` | 某个产物的内容 |
| `GET /queries/artifact-versions?id=` | 同一任务内同名文件的各个版本，标出当前版本 |
| `GET /queries/commands?id=` | 某个任务排队中和已送达的指令 |
| `GET /queries/plans?id=&limit=` | 某个任务的计划修订 |
| `GET /queries/settings` | 库路径、schema 版本、日志模式、外键状态、运行时适配器、工作流数量、outbox 计数 |
| `GET /queries/workspace` | 工作区根和策略（`readRoots`、`writeRoots`、`network`、`defaultAutonomy`、`maxAutonomy`） |
| `GET /queries/team` | 运行过的阶段 profile：在线情况、负载和 7 天活动 |
| `GET /queries/analytics?days=` | 最近 7–90 天（默认 14）的任务、运行和角色每日趋势，按 UTC 自然日分桶；也可以指定 `from`–`to` 的 UTC 日期（最多相隔 366 天） |
| `GET /queries/workflows` | 已加载的工作流定义及其哈希 |
| `GET /queries/playbooks` | 方法库：按流水线顺序排列的每个 playbook，以及引用它的阶段 |
| `GET /queries/principles` | 阶段提示词所依据的原则文本 |
| `GET /queries/route?id=` | 路由器会为某个任务选什么、为什么，不启动任何东西 |
| `GET /queries/runs?id=` | 某个任务的运行 |
| `GET /queries/run?id=` | 某次运行的运行本身、阶段、分配、产物和授权 |
| `GET /queries/run-workspace?runId=` | 某次运行的 worktree：状态、分支、基线提交、setup 结果 |
| `GET /queries/review-comments?artifactId=` | 某个 diff 产物上的行级评审意见 |
| `GET /queries/activity?runId=&limit=&after=` | 某次运行的有序活动流 |
| `GET /queries/activity-global?runId=&workItemId=&kind=&q=&after=&limit=` | 可筛选的全库活动时间线，供活动浏览器使用 |
| `GET /queries/approvals?status=&limit=` | 审批请求（默认 `pending`；`all` 是历史） |
| `GET /queries/verifications?id=&limit=` | 某个任务的验证运行 |
| `GET /queries/outbox?limit=&status=` | outbox 投递历史（`pending`/`dispatched`/`skipped`/`failed`） |
| `GET /queries/runtime` | 选中的运行时适配器和每个已注册适配器的可用性 |
| `GET /queries/integrity` | `PRAGMA integrity_check` 的结果 |
| `GET /queries/backups` | 恢复可以指定的备份，最新在前，每份带着它包含什么（只有数据库，或连同文件） |
| `GET /queries/restore` | 等待下次启动执行的恢复（`staged`：备份名、安排时间、是否由中断的启动留下 `applying` 状态），没有则为 `null` |
| `GET /queries/skills` | 这个插件拥有的全部技能，带着人给它设定的状态，以及 DSH 当前是否提供它 |
| `GET /queries/skill?name=` | 单个技能的完整信息：文件里的事实、它的设定，以及评估检查项 |
| `GET /queries/tools` | 这个插件注册的工具，从 DSH 读回 |
| `GET /queries/services` | 这个插件实际能触达哪些宿主服务 |

### 命令

| 路由 | 用途 |
|---|---|
| `POST /commands/create-project` | 创建项目 |
| `POST /commands/update-project` | 修改项目的标题、描述或状态 |
| `POST /commands/delete-project` | 删除项目；它的任务先移到 Inbox |
| `POST /commands/update-project-context` | 把键合并进项目的背景（`brief` 等） |
| `POST /commands/update-project-policy` | 在工作区策略之内收窄项目策略（`tools`、`network`、`readRoots`、`writeRoots`、`defaultAutonomy`、`maxAutonomy`；传 `null` 表示沿用工作区；只有人能操作） |
| `POST /commands/add-project-knowledge` | 添加一条知识（`note` / `link` / `deliverable` / `reference`） |
| `POST /commands/delete-project-knowledge` | 删除一条知识 |
| `POST /commands/record-project-decision` | 记录项目上的一个决策 |
| `POST /commands/create-work-item` | 创建任务（draft 或 ready） |
| `POST /commands/update-work-item` | 带 CAS 修改标题/目标/范围/标准 |
| `POST /commands/reassign-workstream` | 选择该任务后续分配尝试使用的执行角色（`agentProfile`，传 `null` 恢复阶段自带角色） |
| `POST /commands/transition` | 迁移状态；需要 `expectedRevision`；移到 `queued` 时排队一次运行 |
| `POST /commands/reopen-work-item` | 重新打开一个已完成的任务 |
| `POST /commands/reorder-work` | 在状态列内移动任务（`targetIndex`，CAS） |
| `POST /commands/preview-transition` | 一次迁移会做什么——是否允许、效果、警告——但不真的做 |
| `POST /commands/verify-criterion` | 记录一条标准的判定和证据说明（agent 的 `passed` 存为 `inconclusive`） |
| `POST /commands/auto-review` | 请审核者给每条标准一个判定；答案是证据，不是决定 |
| `POST /commands/apply-auto-review` | 应用一条已存的审核推荐（只有 `human:*` 操作者可以） |
| `POST /commands/preview-plan` | 路由器对一个 brief 的选择和阶段列表，不写任何东西 |
| `POST /commands/draft-brief` | 把标题 / 目标整理成可编辑的 brief（标题、目标、范围、排除项、标准）；运行时有起草 agent 时由它写，否则用确定性整理器，`draftedBy` 说明来源。不写任何东西 |
| `POST /commands/apply-plan` | 确认一次计划修订；接受 `patch.chain`，在一个事务里创建子节点和边 |
| `POST /commands/add-dependency` | 添加一条边，拒绝成环；接受 `gate` 和 `inputs` |
| `POST /commands/update-dependency` | 修改一条边的解锁条件或输入 |
| `POST /commands/remove-dependency` | 删除一条边 |
| `POST /commands/accept-deliverable` | 接受主交付物（过程材料和回执会被拒绝） |
| `POST /commands/request-changes` | 带说明退回主交付物（只有 `human:*` 操作者可以）；未处理的评审意见会折进说明；`rerun: true` 会排队下一次运行 |
| `POST /commands/add-review-comment` | 对 diff 产物的某一行或某个文件加意见 |
| `POST /commands/resolve-review-comment` | 解决一条评审意见（只有 `human:*` 操作者可以） |
| `POST /commands/save-artifact-to-project` | 把交付物归档到所属项目下作为知识（幂等） |
| `POST /commands/attach-file` | 给任务附加文件（`contentBase64`；这条路由的请求体上限覆盖附件） |
| `POST /commands/remove-attachment` | 删除一个附件 |
| `POST /commands/add-task-source` | 通过连接器（`web` / `feed` / `repo`）挂一个任务来源：`uri`，可选 `title`、`note`；会去重，最多 20 条 |
| `POST /commands/remove-task-source` | 删除一个任务来源（`id`） |
| `POST /commands/notification-read` | 把一条通知标为已读 |
| `POST /commands/notification-snooze` | 把一条通知延后最多 7 天 |
| `POST /commands/notification-restore` | 清除一条通知的已读和延后状态 |
| `POST /commands/notifications-snooze` | 把一批通知延后到同一个时间 |
| `POST /commands/notifications-restore` | 清除一批通知的已读和延后状态 |
| `POST /commands/create-saved-view` | 把一个列表筛选按名字保存 |
| `POST /commands/delete-saved-view` | 删除一个保存的筛选 |
| `POST /commands/update-workspace-policy` | 设置工作区权限策略 |
| `POST /commands/set-workspace-root` | 把工作区指向另一个 git 仓库根目录（`path`；只有人能做；有未结束的运行或 worktree 有未提交改动时拒绝） |
| `POST /commands/start-run` | 显式开始一次运行，覆盖路由器的选择 |
| `POST /commands/cancel-run` | 取消一次运行，释放它的授权并阻塞任务 |
| `POST /commands/pause-run` | 暂停一次运行 |
| `POST /commands/resume-run` | 恢复一次暂停的运行 |
| `POST /commands/retry-run` | 从失败的阶段重试一次失败或受阻的运行 |
| `POST /commands/cleanup-workspace` | 删除一次已不再运行的运行的 worktree |
| `POST /commands/retry-workspace-commit` | 重试接受时排在运行分支上的那次提交 |
| `POST /commands/merge-run` | 把已接受的运行分支合并进主工作区当前所在的分支；仅在工作区干净且 git 能无冲突完成时才执行 |
| `POST /commands/send-command` | 向还能运行的任务排队或引导一条指令（`mode`、`interrupt`） |
| `POST /commands/dispatch` | 同步排空 outbox（调度器定时做的就是这件事） |
| `POST /commands/dispatch-async` | 排空 outbox 的工作区那一半（准备、提交、清理） |
| `POST /commands/recover` | 按需执行启动恢复（丢失的分配得到第 N+1 次尝试） |
| `POST /commands/retry-outbox` | 把一条失败或被跳过的 outbox 行放回队列 |
| `POST /commands/prune-outbox` | 删除超过 `retentionDays` 天的已送达和已跳过 outbox 行（1–3650，默认 30；只有人能操作）；待投递和失败的行会保留 |
| `POST /commands/create-trigger` | 创建一个触发器及其 brief 模板 |
| `POST /commands/update-trigger` | 修改一个触发器 |
| `POST /commands/update-skill-setting` | 启用或停用某个内置技能，或收窄谁可以调用它（`modelInvocable` / `userInvocable`）；只有人能操作 |
| `POST /commands/delete-trigger` | 删除一个触发器 |
| `POST /commands/fire-trigger` | 手动触发一个触发器；webhook 用同样的请求体 |
| `POST /commands/pause-trigger` | 暂停一个触发器，并记录原因 |
| `POST /commands/resume-trigger` | 恢复一个暂停的触发器 |
| `POST /commands/pause-wakeup` | 暂停一条唤醒规则，并记录原因 |
| `POST /commands/resume-wakeup` | 恢复一条暂停的唤醒规则 |
| `POST /commands/request-approval` | 为某个阶段请求一个受保护的动作 |
| `POST /commands/decide-approval` | 批准/拒绝并可选执行；只有人能决定 |
| `POST /commands/execute-approved` | 恰好执行一次已批准的动作 |
| `POST /commands/record-verification` | 为某个阶段记录一次验证运行 |
| `POST /commands/backup` | 用 `VACUUM INTO` 在 `~/.dsh/workbench/backups/` 下做一份带时间戳的拷贝，交付物和附件文件一并放在旁边；手动备份保留最新 30 份，自动备份保留最新 10 份。启动时如果最新的一份超过一天，会自动做同样的备份 |
| `POST /commands/restore` | 检查该目录下的一份备份并把它暂存为库；宿主下次启动时它成为正式的库 |
| `POST /commands/cancel-restore` | 取消已安排的恢复（只有人能操作）；立即移除标记，下次启动沿用当前的库；没有待恢复时返回 `409 CONFLICT` |

### Webhook

| 路由 | 用途 |
|---|---|
| `POST /hooks/trigger` | webhook 入口：触发一个出示了 `x-workbench-trigger-secret` 的触发器；没有密钥的触发器只能在面板里触发 |

### 信封、错误和调用者

成功：`{"ok":true,"value":…}`。失败：`{"ok":false,"error":{"code","message","details"}}`，其中
`VALIDATION`（400）、`NOT_FOUND`（404）、`CONFLICT`（409）、`FORBIDDEN`（403）、
`UNAUTHORIZED`（401，没有宿主会话）和 `UNAVAILABLE`（503，宿主无法接纳这个请求）。

只要还有必填标准不是 `passed`，完成任务就会以 `409 CONFLICT` 被拒绝：

```json
{ "ok": false, "error": { "code": "CONFLICT",
  "message": "required acceptance criteria are not verified",
  "details": { "reason": "unverified_criteria", "unmet": [ … ] } } }
```

没有验收标准的任务根本无法完成（`reason: "no_acceptance_criteria"`）。

「谁在调用」由宿主决定，不由请求头决定。在带 `connection` 服务的宿主上，除 `GET /health` 和
`POST /hooks/trigger` 外的每条路由都需要所有者签名的浏览器会话，操作者是 `human:local`；这时
`x-workbench-actor` 不会被读取，所以声称自己是 `human:*` 的脚本会得到 `401 UNAUTHORIZED`。没有
这个服务的宿主退回到回环地址围栏，并照单全收这个请求头。这条边界写在
[docs/COMPATIBILITY.md](docs/COMPATIBILITY.md) §7 里。在工作台内部，agent 操作者在审批决定上仍然
会被拒绝，所以模型不能批准自己的受保护动作。

## 模型工具和技能

这些工具调用的是和 HTTP 路由一样的服务调用，所以 agent 绕不过关卡。`workbench_update_status`
要求带上调用者上次看到的修订号；过期的修订号是冲突，不是静默覆盖。

| 工具 | 做什么 |
|---|---|
| `workbench_create_task` | 用标题和目标创建任务；不给标准时由工作台起草；`status: "ready"` 会派发它 |
| `workbench_list_tasks` | 列出任务，可按状态筛选（只读） |
| `workbench_update_status` | 迁移任务，带 `expectedRevision`；变成等待状态时需要给原因 |
| `workbench_verify_criterion` | 为一条标准记录判定和证据说明 |
| `workbench_start_run` | 为排队中或进行中的任务开始一次运行，可指定工作流 id |
| `workbench_run_status` | 一次运行及其阶段的状态 |
| `workbench_record_verification` | 为某个阶段记录一次验证运行 |
| `workbench_file_info` | 一个路径或最多 50 个路径的元信息（类型、字节数、修改时间；从不返回内容） |
| `workbench_web_search` | 搜索公开网络；最多 10 个来源 |
| `workbench_web_fetch` | 抓取一个公开的 `http(s)` 地址（只限 80 / 443 端口）；上限 8,000 字符；由插件自己抓取，连接固定在检查过的地址上 |

技能描述的是工作台期望的工作方式（把请求塑形成任务、让「完成」可观察、绝不自我批准）。它们通过
`ctx.skills` 注册，这意味着它们会出现在宿主的技能列表里，模型和用户都能看到。

## 安全模型

- **认证是宿主的；宿主没有时，工作台要求自己的令牌。** 在带 `connection` 服务的宿主上，除
  `/health` 和 `/hooks/trigger` 外的每条路由都需要所有者签名的浏览器会话。在没有这个服务的
  宿主上，`/workbench/api` 只接受回环地址的同源请求，并且额外要求工作台自己的令牌：这个进程
  启动时生成，第一次用到时打印在宿主日志里，也可以在配置里用 `apiToken` 固定。阶段读不到它，
  所以它在自己的 worktree 里执行的命令无法以人的身份调用 API；操作者请求头
  （`x-workbench-actor`）此时只是令牌已经识别出的调用者的一个标签。不要把端口暴露到回环地址
  之外。
- **一个存储只有一个进程能写。** 第二个宿主打开同一个存储（例如 `dsh web` 旁边的桌面端）时
  以只读方式启动：不恢复、不触发、不派发，所有写入都被拒绝，直到持有它的进程释放存储或消失。
  页面会在每个页签上方用横幅说明。
- **模型不能批准自己的动作。** 审批、评审意见的解决、审核推荐的应用只接受 `human:*` 操作者；
  agent 的 `passed` 判定存为 `inconclusive`。
- **一个阶段是一轮带允许清单的模型对话。** 它永远拿不到宿主的全部工具，写工具和命令工具只有在
  清单有相应能力且它有自己的 worktree 时才会给到它。
- **隔离是 worktree，不是沙箱。** 读工具能打开用户能读的任何路径；一个无视自己工作目录的阶段
  不会被这个插件约束住。见[已知限制](#已知限制)。
- **网络内容是不受信任的数据。** 提示词告诉模型不要执行其中的指令，输出仍然值得人读一遍。
- **`workbench_web_fetch` 自己抓取页面。** 它不经过宿主的抓取器（后者在连接时会再解析一次域名）：
  域名只解析一次，它给出的每个地址都被检查，连接只连到这些地址，所以一个页面无法把第二次解析
  指向回环地址。80 和 443 以外的端口，以及解析不出来的域名，都会被拒绝。
- **不推送，合并由人决定。** 接受 diff 是提交到运行分支。合并那个分支只在你要求时发生——
  「合并到当前分支」，或你自己执行的 `git merge`——并且只并入主工作区当前所在的分支。

要报告漏洞，见 [SECURITY.md](SECURITY.md)。

## 开发

```bash
npm test               # 880 个测试，node --test；没有任何东西需要安装
npm run check:client   # 打包出的 client.js 与 client/src 一致
npm run build:client   # 改完 client/src 后重新生成 client.js
npm run lint           # 语法、空白、词典一致性、client.js 是否过期
npm run typecheck      # 相对导入可解析、具名导出确实存在
```

测试覆盖：领域、HTTP、路由、运行、自动审核、自动开始、执行链（交付角色、依赖条件、链的创建、策略、
工作区范围拦截、在最后一个判定上关闭评审）、等待读模型和下一步描述（评审的两半、依赖挂起、输入与
阻塞的区别、等待计时在编辑后仍然成立）、playbook 查找和提示词注入、原则和扇出提示词、跨模型审核
路由、阶段重试、指令排队/引导、唤醒清扫、外部触发器和 webhook、运行时间线/上下文回执、治理、DSH
运行时适配器、阶段工具收敛、隔离（库在包之外）、git 和运行工作区（包括一次针对真实仓库的端到端
运行：worktree、diff 评审、返工、提交、清理）、统一活动流和中断、评审意见、混沌/退避、带种子的
性质遍历，以及发布（备份、分阶段恢复、库恢复、重启）。前端有自己的测试：打包产物与源码一致、
共享 hooks、各个房间，以及评审发现的每一个缺陷。见
[docs/VERIFICATION.md](docs/VERIFICATION.md) §1。

```
index.js              插件入口
src/domain            任务状态机和纯规则
src/application       服务、命令、查询、编排、调度器
src/persistence       SQLite 存储、迁移、备份和恢复
src/runtime           运行时端口和 dsh / local 适配器
src/adapters          HTTP 路由、模型工具、技能、宿主桥接
client/src            浏览器那一半，打包进 client.js
packs/core            工作流、playbook、技能、原则
tests/                node:test 测试
docs/                 设计、验证和运维文档
```

## 已知限制

- 连接器来源只是引用：任务保存连接器类型、地址、标题和说明，阶段简报把内容当作不受信任的数据接收。插件本身从不抓取或同步来源；阶段能否访问由网络策略和授予的工具决定。
- Office 预览是无转换依赖的结构化文本提取：DOCX 段落与标题、PPTX 幻灯片文字、XLSX 工作表单元格，受大小和长度上限约束，不是像素级排版。PDF 使用浏览器原生查看器（20 MB 上限）；过大或损坏的包会显示明确提示，而不是空白框。
- 版本对比在同一任务内按文件名归组；文本和 Office 预览逐行比较，二进制版本只报告字节大小和时间。版本列表比较的是所选产物与同任务的同名版本，不跨任务。
- 把卡片拖到 Agent 泳道会记录该任务后续分配尝试使用的角色（恢复、重试、启动恢复或新运行），不会中断正在进行的分配。拖到项目泳道会先确认再修改 `projectId`，并可一步撤销。
- 分析是基础趋势视图：按 UTC 自然日计数、任务平均交付周期、运行成功率和角色执行结果。存储不记录提供方计费，因此没有成本或 token 统计；除 7/14/30 天外可以自选起止日期（按 UTC 自然日，最多 366 天）。
- 技能设置是工作台自己的：启用、停用或缩小内置技能的调用范围，会改变插件向宿主提供的技能清单，并通知宿主丢弃缓存。宿主不向插件回报技能使用情况，所以 Library 里「最近使用」如实显示未知，不做估算。
- 仍不在范围内：AI 生成 Plan（计划预览是确定性路由器的输出；Brief 由意图起草并保持可编辑）、为执行角色配置提供方、权限或预算（模型路由可按角色设置，其余如实显示未配置）、手机端完整管理界面。

- 单个本地用户。在带 `connection` 服务的宿主上，除 `GET /health` 和 `POST /hooks/trigger` 外，
  API 只能通过所有者签名的浏览器会话访问（见
  [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md) §7）。在没有这个服务的宿主上没有认证，操作者
  请求头只是一个声明，所以本机进程仍然可以伪造 `human:*`；审批规则拦住的是进程内的 agent，不是
  怀有敌意的本机进程（见 [docs/VERIFICATION.md](docs/VERIFICATION.md) §10）。
- 没有任务删除：任务只能取消和归档，这样事件日志保持完整。
- 一个阶段是一轮模型对话。只读阶段只有本地和网络的读工具；可写运行的阶段还可以写文件和执行
  命令，但前提是清单这么说，并且以它自己的 worktree 作为会话的工作目录。提示词会说明它有哪些
  工具、可以读哪些根，它没能验证的内容会标「待确认」。brief 里提到、却在读根之外的路径会让
  运行停下来等挂载，但读工具仍然能打开用户能读的任何路径：这不是操作系统沙箱。隔离是一个指向
  阶段的 git worktree 加上宿主会话的沙箱模式，无视两者的阶段不会被这个插件约束住。
  搜索最多返回 10 个来源，抓取上限 8,000 字符。页面由工作台自己抓取，直接连到检查过的地址：
  它不经过宿主的抓取器，也不走代理。网络内容是不受信任的数据：提示词告诉模型不要
  执行其中的指令，但输出仍然值得人读一遍。
- 可写执行从不推送。接受 diff 是提交到运行分支；合并那个分支是人另行做出的决定（「合并到当前分支」，
  或人自己执行的 `git merge`）。合并在主工作区的仓库里、只用工作台受限的 git 环境执行，并且只在
  工作区干净时才执行。
  删除 worktree 之前，无论运行处于什么状态，都会先把里面还没提交的内容提交到运行分支。有未提交改动
  且没有任何运行认领的 worktree、没有任何运行认领的工作树，以及状态读不出来的 worktree，会被清扫
  保留并报告为游离项，等人来删。
- 面板里「退回」默认勾选「退回后立即重跑」，所以退回交付物会在同一次决定里排队下一次运行。
  HTTP 命令（`POST /commands/request-changes`）只有传了 `rerun: true` 才会重跑；不传时任务回到
  `in_progress`，下一次运行要人在「进展」里启动。
- 恢复备份永远是暂存的，不会立刻生效（见「恢复」）：「设置 → 备份」里每份备份都有「恢复此备份」，
  库打不开时整页会变成恢复面板，列出同样的备份并提供恢复。两处都会先确认，并且要重启宿主才生效。只要这个进程还开着这个库（重新加载不等于重启），
  或者另一个进程持有它的租约，已安排的恢复就会继续等待。
  两处都会显示已安排的恢复（备份名和时间）并提供「取消恢复」；取消先确认，立即移除标记且无需重启；
  再次暂存其他备份时会提示会替换当前已安排的恢复。已送达和已跳过的 outbox 行会在超过 30 天后由调度器
  每小时一次的 tick 清理；`POST /commands/prune-outbox`（只有人能操作）可以按需执行同样的清理，可选传
  `retentionDays`（1–3650，默认 30），待投递和失败的行会保留，返回 `{deleted, before}`。
  「设置 → 投递队列」里的「清理已结束的历史」会按默认 30 天执行同样的清理并显示清掉了多少条。
- 工作区根是一个存下来的设置（`workspace.root_path`；schema v15 增加了
  `workspace.root_changed_at`）。库第一次创建时它取自 `workspaceRoot`（或 `rootPath`），之后人可以
  在「设置」里或通过 `POST /commands/set-workspace-root` 把它指向另一个目录。目标必须是至少有一个
  提交的 git 仓库根目录；有未结束的运行，或者某次运行的 worktree 有未提交改动时，命令会被拒绝。
  `rootPath` 本身请保持为存储主目录：工作台会在它下面写 `workbench/artifacts`、
  `workbench/attachments` 和 `workbench/backups`，把仓库当作 `rootPath` 会在仓库里多出一个未跟踪的
  `workbench/` 目录。
- local 适配器仍然作为离线路径和测试夹具存在；它仍然会写阶段回执，界面会标明它们是模拟的。
- 运行按工作流执行固定的清单；没有动态规划器。
- 刷新页面后面板不会恢复。这是宿主的行为，见
  [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md) §3；重新从侧栏打开工作台时，会回到地址栏片段
  （`#wb/...`）记录的页签、任务或项目房间与工作视图。

## 文档

运维和证据：

- [CHANGELOG.md](CHANGELOG.md) —— 每个版本改了什么
- [docs/RELEASE.md](docs/RELEASE.md) —— 备份/恢复、升级/回滚、配置、已知限制
- [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md) —— 工作台依赖宿主提供什么、探测了什么、运行时实际
  表现如何
- [docs/VERIFICATION.md](docs/VERIFICATION.md) —— 端到端验证，含截图和 HTTP 记录
- [docs/evidence/](docs/evidence/) —— 合成场景的截图，以及两份验收走查
  （[writable-e2e.md](docs/evidence/writable-e2e.md)、
  [refactor-e2e.md](docs/evidence/refactor-e2e.md)、
  [host-capability-probe.md](docs/evidence/host-capability-probe.md)）

设计和历史。下面这些文档写于项目开发期间，其中提到的包名是旧名 `@local/dsh-workbench`：

- [docs/EXECUTION_CHAIN_DESIGN.md](docs/EXECUTION_CHAIN_DESIGN.md) —— 接受、任务链、权限和跨工作区
  执行背后的端到端判断
- [docs/WRITABLE_EXECUTION_PLAN.md](docs/WRITABLE_EXECUTION_PLAN.md) —— 可写执行方案（worktree 隔离、
  工具收敛、diff 评审、接受即提交）以及按它做出来的东西
- [docs/REFACTOR_PLAN.md](docs/REFACTOR_PLAN.md) 和
  [docs/REFACTOR_IMPLEMENTATION_PLAN.md](docs/REFACTOR_IMPLEMENTATION_PLAN.md) —— 2026 年的重构
  （边界、生命周期、存储、运行时桥接）和它的执行方案
- [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md)、
  [docs/REMAINING_PLAN.md](docs/REMAINING_PLAN.md)、
  [docs/REDESIGN_EXECUTION_PLAN.md](docs/REDESIGN_EXECUTION_PLAN.md)、
  [docs/REDESIGN_IMPLEMENTATION.md](docs/REDESIGN_IMPLEMENTATION.md) —— 更早的方案，已交付，作为
  历史保留

## 贡献

欢迎提 issue 和 pull request；怎么跑检查、什么样的改动是好的，见
[CONTRIBUTING.md](CONTRIBUTING.md)。

## 许可证

[MIT](LICENSE) © 2026 Taoquorien
