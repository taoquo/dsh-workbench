# 执行链路设计：验收、串联、权限与跨工作区

> 2026-11-22。本文不是功能清单，而是对「一次任务从 brief 到完成」整条链路的判断：
> 现在哪些概念是断开的，应该用哪一个概念把它们接起来，以及先改哪一段最划算。
> 结论先行：四个问题其实是同一个缺口——**任务链缺少一份统一的「执行契约」**。

## 0. 一句话结论

- **验收**的单位应该从「文件」回到「一次交付」：一次运行只有一个主交付物需要决定，
  过程材料与回执是证据，不是待办。
- **派发**不等于「可执行」。`ready → queued` 可以自动，但 `queued` 是否真正开跑，
  应该由链上的依赖条件决定，而不是由状态本身决定。
- **权限**不应该是一个全局工具名单，也不应该靠一次次审批；它应该是按
  「部署 → 工作区 → 项目 → 任务 → 阶段」解析的一份策略，默认收窄、显式放宽。
- **工作区**应该是执行上下文（根目录、可读/可写范围、产物归属），不是设置里的一个
  字符串。跨工作区不是「读绝对路径」，而是一次显式的只读挂载。

---

## 1. 现状：四条链路各自断在哪里

### 1.1 验收：把「证据」摆成了「待办」

现在的数据与界面：

| 事实 | 位置 | 后果 |
| --- | --- | --- |
| 一次 4 阶段运行产生 8 个 artifact（每阶段 `deliverable.md` + `report.json`） | `runs.finishRun` / artifact store | 交付物页出现 8 行 |
| 每个 artifact 默认 `review_status = 'pending'` | `migrations.js` v3：`artifact.review_status` | 每一行都带「待审阅」 |
| `acceptDeliverable` 接受**一个** artifact；若判定门槛已过，任务随即完成 | `service.js` `acceptDeliverable` | 收一份文件 = 收整个任务 |
| 自动审核只审「最终阶段的正文 vs 验收标准」 | `service.autoReview` | 建议针对任务，不针对 8 个文件 |
| 「要求修改」可针对单个 artifact，也可针对全部 pending | `service.requestChanges` | 语义上又回到逐文件 |

判断：**审核的真实单位是任务，不是文件。** 但数据模型和列表把每个文件都标成
「待审阅」，于是人看到 8 个决定，实际只需要做 1 个决定（收 / 退）加 N 条要素判定。
这就是「文件太多、逐个审核成本太高」的根因——不是文件真的需要逐个看，而是链路把
证据当成了待办。

### 1.2 串联：依赖是画出来的，不是执行的

| 事实 | 位置 | 后果 |
| --- | --- | --- |
| `work_item_dependency` 有 `type`，但只用于图、环检测、展示 | `migrations.js`、`service.addDependency` | 依赖不影响执行 |
| `startRun` 只检查 `queued/in_progress`、是否已有活动 run | `runs.js` `startRun` | 前置任务没完成也能开跑 |
| `autoDispatch` 让 `ready` 直接 `queued`，派发器立即拉起 | `service.autoQueue`、dispatcher | 串行链会并发执行 |
| `parent_id` 只用于分组 | `work_item` 表 | 没有「父任务等子任务」的语义 |
| 计划（`plan_revision`）只描述单任务的 workflow / 标准 | `service.applyPlan` | 没有节点式的链定义位置 |

判断：**「节点式串联」今天没有落脚点。** 不是缺一个按钮，而是缺一层语义：
任务之间的边到底意味着「顺序」「数据交接」还是「验收后解锁」。自动派发本身没错，
错在 `queued` 没有门禁。

### 1.3 权限：三套东西各管一段，没有统一入口

| 层 | 现在是什么 | 谁能改 |
| --- | --- | --- |
| 工具白名单 | `runtimeTools`（bundle 配置，全局一份） | 改 `cordis.patch.yml` 或插件配置 |
| 阶段能力 | manifest 里的 `capabilities: [read/analyze/publish]` | 改 workflow manifest |
| 治理记录 | `execution_grant` 记录每阶段的 capabilities/risk | 运行时自动写入，不可作为策略 |
| 审批 | 受保护动作逐个 `approval_request` | 每次人工批准 |
| 身份 | `x-workbench-actor` 头，本机可伪造 | 文档已声明限制 |

判断：**「在哪里设置权限」目前没有答案**，因为权限不是一个可配置对象，而是散落在
配置、manifest、运行时和审批里。实际效果是：要么全开（改配置文件），要么逐个审批。
阶段能力标签没有映射到工具，`runtimeTools` 对每个阶段一视同仁。

### 1.4 工作区：有字段，没有执行语义

| 事实 | 位置 | 后果 |
| --- | --- | --- |
| `workspace.root_path` 存在 | `migrations.js` v1 | 只在建默认工作区时写入，之后不再使用 |
| 运行时 `rootPath` 来自插件配置（默认 `~/.dsh`） | `src/runtime/dsh.js`、`dsh.js` `meta.cwd` | 所有任务都在同一个目录执行 |
| `work_item.workspace_id` 存在 | `work_item` 表 | 执行时不读取 |
| 产物存储按全局 `rootPath` | `artifact-store.js` | 产物不按工作区分区 |
| 工具能读绝对路径 | `read/glob/workbench_file_info` | 读得到 `~/Downloads`，但 cwd、相对路径、产物归属都不对 |

判断：**「任务不在那个文件夹里」不是工具问题，是执行上下文缺位。** 现在能靠绝对
路径绕过，但那不是设计：下一个任务换个目录，cwd、相对路径、产物、权限全部失配。

---

## 2. 设计原则

1. **验收的对象是「一次交付」，不是「每个文件」。** 文件分角色：主交付物、支撑材料、
   回执。只有主交付物是审核单位；另外两类是证据，永远不阻塞。
2. **派发 = 入队；执行 = 链上条件满足。** 自动派发保留，但 `queued` 只是「已就绪」，
   真正开跑由依赖边、策略与预算共同决定。
3. **权限是策略，不是开关。** 按作用域叠加解析，deny wins；审批只处理策略之外的例外。
4. **工作区是上下文，不是路径字符串。** 主工作区 + 显式只读挂载 = 一次执行的可见范围。

---

## 3. 目标链路

```text
brief
  → 起草验收标准（已有）
  → 绑定工作区 + 解析策略（新增语义，不新增按钮）
  → 入链：节点（WorkItem）+ 边（gate / inputs）（新增语义）
  → 门禁：依赖满足 + 策略允许 + 预算足够 → 才真正执行
  → 一次运行 → 一个主交付物 + 若干证据
  → 任务级验收（收 / 退）+ 逐条标准判定（已有自动审核建议）
  → 完成 → 解锁后继节点
```

### 3.1 验收收口：8 个文件 → 1 个交付决定

**数据。** 给 artifact 增加 `role`：

| role | 例子 | 可审核 | 界面 |
| --- | --- | --- | --- |
| `primary` | 最后一次运行的最终 `deliverable.md` | 是 | 主交付物卡片 |
| `support` | 其它阶段的 `deliverable.md` | 否 | 过程材料（折叠，只读） |
| `receipt` | 所有 `report.json` | 否 | 阶段回执（折叠，只读） |

现有的 `review_status` 只对 `primary` 有意义；`support` / `receipt` 不再显示
「待审阅」chip，也不参与「要求修改」的待处理集合。

**流程。**

- 接受 = 接受这次运行的 `primary`；任务完成仍要求所有必需要素已通过（现有门槛不变）。
- 要求修改 = 对这次交付提出一次意见，备注挂在 `primary` 上，由下一轮运行处理；
  不再需要逐文件勾选。
- 证据页保持逐条标准判定；自动审核建议已经在标准下方，仍是「建议」，人可一键应用。

**为什么不是「批量勾选」。** 批量勾选只是把 8 次点击变成 2 次，仍然假设每个文件都
需要被决定。收口是改变审核单位，不是加速错误单位。

**迁移。** 现有 artifact 按 uri 推导 role（`report.json` → receipt；每次运行最后一个
`deliverable.md` → primary；其余 → support）；旧的 pending 状态保留用于历史，但不再
出现在待办计数里。

### 3.2 串联：节点与边进入执行语义

**节点**就是 WorkItem（已有），**边**就是依赖（已有表），需要给边补两个字段：

| 字段 | 取值 | 含义 |
| --- | --- | --- |
| `gate` | `completed` / `accepted` / `artifact` | 前置任务完成即可、验收通过才解锁、某个主交付物产出即可 |
| `inputs` | `[]` / `['primary']` | 把前置任务的主交付物作为本轮上下文输入 |

**门禁。** 派发器处理一个 `queued` 任务时先做链检查：

1. 所有 `depends_on` 的 gate 已满足；
2. 策略允许该任务在当前工作区执行（见 3.3）；
3. 预算足够（`maxAttempts` 约束恢复/重试/启动恢复；`maxToolCalls` 在阶段运行中实时执行并在完成时再校验）。

不满足时写 `work_item.dispatch_held`，payload 带 `unmet`（依赖 id 与 gate）与
`reason: dependency | policy | budget`；任务仍停在 `queued`，不进入 `in_progress`。
前置任务完成/验收通过时，派发器重新评估它的 dependents（复用现有 outbox 即可）。

**在哪里编排。** 不新增顶层按钮，把链放进现有的「计划」面：

- `plan_revision.patch.chain = { nodes: [...], edges: [...] }`；
- `applyPlan` 在一个事务里创建子任务（`parent_id`）、写依赖边、写每节点的标准与
  workflow；
- 已有任务的「添加依赖」成为同一模型的单边编辑；
- 任务详情里的「计划」页展示链（只读图 + 每节点状态），节点完成时链自动推进。

**Auto-dispatch 的定位。** 保留：`ready → queued` 仍然自动，不再需要拖拽。变化的是
`queued` 之后要先过门禁；用户看到的不是「又停一下」，而是「等 A 验收后自动开始」。

### 3.3 权限：一份按作用域解析的策略

**策略对象。**

```text
Policy = {
  tools:       [read, glob, grep, file_info, web_search, web_fetch, ...],
  readRoots:   [workspace root, ...mounts],
  writeRoots:  [] | [workspace root],
  network:     none | web-read | web-full,
  approvals:   [publish, git.push, delete, ...],
  budget:      { modelCalls, wallClockMs, toolCalls },
  defaultAutonomy: manual | assisted | bounded_auto | null,
  maxAutonomy:     manual | assisted | bounded_auto | null
}
```

**解析顺序**（后者只能收窄，不能越权放宽；deny wins）：

```text
部署默认（bundle）
  → 工作区策略（主入口）
    → 项目策略（收窄）
      → 任务覆盖（自主度、只读挂载）
        → 阶段能力映射（manifest capabilities → 工具类别）
```

**在哪里设置。** 设置页的「工作区」是主入口：可读根目录、是否允许联网、允许的动作、
新任务的默认自主度与自主度上限（两者分开：默认值不改变上限）。项目页只能在其子集内收窄。任务上的「自主度」保留为唯一逐任务覆盖。
阶段不再暴露原始工具名，manifest 的 `capabilities` 映射到工具类别：

| capability | 工具 / 行为 |
| --- | --- |
| `read` | `read`、`glob`、`grep`、`read_image`、`workbench_file_info` |
| `analyze` | 不额外给工具（用已有上下文） |
| `web` | `workbench_web_search`、`workbench_web_fetch` |
| `publish` / `write` | 必须走审批；默认不给写工具 |

`execution_grant` 记录「本次解析出来的策略快照 + policy_version」，这样审计能回答
「当时为什么允许它读这个目录」。审批只处理策略之外的例外，不再承担主要控制。

### 3.4 工作区与跨工作区

**工作区是执行上下文：**

```text
Workspace = {
  id, name,
  rootPath,                  // cwd 与相对路径的基准
  readableRoots: [rootPath], // 策略可加挂载
  writableRoots: [],         // 默认只读；写需要策略 + 审批
  artifactRoot,              // 产物按工作区分区
  device                     // 本机 / 远程执行端
}
```

任务创建时从项目继承 `workspace_id`（默认工作区）。执行时：

- `cwd = workspace.rootPath`（不再是全局 `~/.dsh`）；
- `readRoots = workspace.readableRoots + task.mounts`；
- 写只允许在 `writableRoots`，默认空；
- 产物挂在 `workspace.artifactRoot/<workspaceId>/…`。

**跨工作区 = 显式挂载。** 任务可以声明：

```text
mounts: [{ workspaceId | path, mode: 'read' }]
```

解析后并入 `readRoots`；写永远只发生在主工作区。若 brief 指向的路径不在任何根内：

- 策略允许只读挂载 → 自动挂载，并在事件里记录 `workspace.mounted`；
- 不允许 → 任务进入 `awaiting_input`，原因 `workspace_scope`，给出「要读哪个目录」
  的一条建议。

这正好覆盖 `~/Downloads` 这类任务：主工作区仍是 Personal，`Downloads` 作为只读挂载，
cwd 与相对路径不乱，跨工作区也不靠绝对路径碰运气。

---

## 4. 落地顺序与验收

### P0 — 验收收口（改动最小、收益最大）

- artifact 增加 `role`；默认 pending 只对 `primary` 生效；历史数据按 uri 推导。
- 交付物页：主交付物 1 个可审单位；support/receipt 无「待审阅」、不参与要求修改。
- 证据页与自动审核不变。
- 验收：一次 4 阶段运行，待审阅计数从 8 → 1；接受主交付物 + 标准通过 → 任务完成；
  support/receipt 不阻塞；旧任务打开不报错。

### P1 — 依赖门禁与计划里的链

- 依赖边加 `gate` / `inputs`；派发器先过门禁，写 `dispatch_held`。
- `applyPlan` 支持 `patch.chain`，一次创建节点与边；任务详情「计划」页展示链状态。
- 前置完成/验收后自动解锁后继；auto-dispatch 保留。
- 验收：A →(accepted)→ B 的链，A 未验收时 B 停在 `queued` 且事件可见；A 验收后 B
  自动开跑；B 的 brief 能引用 A 的主交付物。

### P2 — 策略与工作区上下文

- Policy 解析器与 workspace 执行上下文；`runtime` 的 cwd/readRoots 从任务解析。
- 设置页工作区策略；项目收窄；任务只读挂载；`workspace_scope` 等待原因。
- 验收：同一任务在不同工作区执行时 cwd 与产物归属正确；跨工作区读取只发生在
  `mounts`；未挂载路径触发 `awaiting_input` 而不是静默越界。

---

## 5. 取舍与风险

| 选择 | 代价 | 缓解 |
| --- | --- | --- |
| 只审主交付物 | 支撑材料里的问题可能被忽略 | support 仍可打开；自动审核 + 标准判定兜底 |
| 依赖门禁 | 链会「看起来停住」 | `dispatch_held` 在任务页显示一句「等 A 验收」 |
| 工作区默认只读 | 需要写的任务要显式放宽 | 日常开关是策略里的 `writeRoots`（覆盖执行根目录才可能可写）；可写 run 在自己的 worktree 里写，接受后提交到 run 分支，不合并、不推送；审批保留给 publish / announce |
| 策略分层 | 解析逻辑变复杂 | 每次解析写快照 + policy_version，可审计 |
| 不做逐文件审核 | 历史习惯改变 | 回执/材料仍在，只是不再是待办 |

**明确不做：** 不再为每个文件提供独立的「接受 / 退回」入口；不新增顶层「编排」按钮；
不允许跨工作区隐式读取；不把审批当作日常权限控制；接受交付物不等于同意合并——可写 run
的改动只提交到它自己的分支，不 push、不建 PR、不合并到主分支。

---

## 6. 对四个原始问题的直接回答

1. **交付物太多怎么审？** 审核单位改成「一次运行的主交付物」，8 个文件变成 1 个决定；
   其余是证据，不参与待办。
2. **节点式串联在哪里做？** 在现有的「计划」里定义节点与边；自动派发保留，但 `queued`
   之后由依赖门禁决定何时真正执行。
3. **权限在哪里设置？** 设置 → 工作区是主入口，项目只能收窄，任务只覆盖自主度；
   阶段能力映射到工具类别，审批只处理例外。
4. **任务不在当前文件夹怎么跨工作区？** 任务绑定工作区（cwd + 产物），跨目录通过
   显式只读挂载；未授权路径让任务停下来问，而不是靠绝对路径越界。

---

## 7. 实施状态（2026-11-22，R232）

三阶段已按第 4 节的顺序落地，schema 从 v2 升到 v5（v4 含历史 artifact 角色回填，
v5 增加 `waiting_since`）。下表区分「已实现」与「仍是边界」：

| 设计 | 状态 | 落点 |
| --- | --- | --- |
| 一次运行一个主交付物 | 已实现 | `artifact.role`；`finishRun` 把最终阶段 `deliverable.md` 提升为 primary，模拟器回执兜底；完成门禁要求 primary 已接受 |
| 验收只有一次收口 | 已实现 | 接受交付物与判定验收标准是同一个决定的两半：`accept-deliverable` 与 `verify-criterion` 谁最后落地谁负责关闭任务。房间顶部的下一步只指出仍缺的那一半（判定 / 接受 / 标记完成），不再在全部通过后重复「逐条判定」 |
| 等待可见、下一步单一来源 | 已实现 | 所有读模型（`overview` / `listWorkItems` / `notifications` / `getWorkItem`）返回同一个 `waiting`（kind、reason code、actor、since、age、48h overdue）与 `nextStep`（标题、正文、actions）；房间显示等待 chip，焦点行使用同一句文案，列表与房间不会各说一套 |
| 阶段执行清单接线 | 已实现 | 6 个工作流的每个阶段在 manifest 里声明 `playbook`；`packs/core/playbooks/*.md` 正文注入阶段提示词（4000 字截断），计划预览显示「清单：<id>」；缺失文件在加载时报 warning，不阻塞 |
| 一句话起步的配方 | 已实现 | 新建任务第 1 步提供 6 个任务配方（调研 / 缺陷 / 文档 / 发布 / 排查 / 周报），一次填入标题、目标、类型与验收草稿；用户仍可修改 |
| support/receipt 不是待办 | 已实现 | 交付物页折叠为 过程材料 / 阶段回执；只有 primary 可接受/退回 |
| 依赖边带 gate/inputs | 已实现 | `work_item_dependency.gate`（completed/accepted/artifact）、`inputs_json`；`startRun` 与派发器都检查 |
| `queued` 不等于开跑 | 已实现 | 未满足时写 `work_item.dispatch_held` 并保持 queued；释放时写 `dispatch_released` |
| 计划里编排链 | 已实现 | `applyPlan` 的 `patch.chain`；`from: "self"`；节点成为子任务并在同一事务末尾自动排队 |
| 下游引用上游主交付物 | 已实现 | `inputs: ["primary"]` 把上游 primary 正文（截断）注入下游 prior work |
| 工作区策略与任务挂载 | 已实现 | `workspace.policy_json` + `work_item.mounts_json`；设置页「工作区与权限」；任务编辑里的只读挂载 |
| 运行时 cwd/readRoots | 已实现 | `executionContext(item)` 解析后传给 `runStage`，写入运行元数据与提示词 |
| 未挂载路径 → `awaiting_input` | 已实现（brief 预检） | `src/application/workspace-scope.js` 读取 title/objective/context/scope/exclusions/criteria 中存在的文件路径；不在 read roots 内的路径让任务在开跑前进入 `awaiting_input`，`waitingReason` 带 `workspace_scope::` 与路径；添加覆盖它们的只读挂载后同一条命令重新排队 |
| OS 级沙箱 | **未实现**（设计也未要求） | 读工具仍可打开用户可读的任意路径；模型运行中第一次提到的路径不会被拦截。brief 预检是审计与最小权限提示，不是内核边界 |
| `web-read` 与 `web-full` 分档 | 已实现（0.2.8） | `src/runtime/stage-tools.js` 按工具形状区分网络读工具与网络动作工具：`web-read` 只保留读工具，`web-full` 额外允许动作工具，未知网络工具需要 `web-full`，`none` 移除全部；阶段工具预算 `maxToolCalls` 在运行时超限立即停止回合（`TOOL_BUDGET_EXCEEDED`）并在完成路径复查，`maxAttempts` 在恢复、重试、启动恢复创建分配前检查 |
| 项目层策略、policy 快照/版本 | 已实现 | `project.policy_json` + 项目房间「策略」页签 / `POST /commands/update-project-policy`；`src/application/policy.js` 把工作区策略按项目收窄后解析出执行上下文；`execution_grant.policy_version` / `policy_json` 记录每阶段的生效策略快照与内容哈希版本 |

其余取舍不变：没有新增顶层「编排」按钮；链在「计划」里编辑；权限在「设置」与
「编辑任务」里；跨工作区靠显式只读挂载，不靠绝对路径碰运气。

### 验证

- `tests/execution-chain.test.js` 覆盖 primary 唯一性、accepted/artifact 门禁、
  链创建、策略与挂载校验，以及「brief 指向工作区外 → 暂停 → 加挂载 → 重新排队、
  开跑」；最后一项判定在交付物已接受时直接完成任务，rubric 通过但交付物未接受则不完成。
  `tests/waiting-next-step.test.js` 覆盖两种 review 缺口的切换、依赖保持、scope
  停止、输入与阻塞的区分、读模型一致性，以及编辑不重置等待时钟；
  `tests/playbook.test.js` 覆盖 playbook 读取、提示词注入、清单文件齐全与团队名册。
  全量 `node --test` **162 / 162**（R233 后；新增模型路由、独立审阅者、切片、重试、命令队列/插话、唤醒规则、外部触发器、时间线与上下文回执）。
- 真实实例（3080，schema v5）：历史任务的 artifact 角色回填为每任务一个 primary；
  五个待审任务的 `waiting` 分别为 `review_ready` / `review_criteria`，房间读回等待
  chip 与「去证据页判定」，焦点行读回同一句文案；新建任务配方点击后类型变为
  `research`，计划预览读回「清单：verify-behavior」等；计划图「依赖表」渲染解锁条件
  选择器；修订计划渲染后续节点编辑器；设置页渲染工作区策略表单（未点击保存，线上
  策略保持 `{}`）。

### 7.1 可写执行（2026-12-05）

第 5 节里「工作区默认只读」这一行，在可写执行落地后被取代。设计与实施见
[WRITABLE_EXECUTION_PLAN.md](WRITABLE_EXECUTION_PLAN.md)。

| 设计 | 状态 | 落点 |
| --- | --- | --- |
| 策略开关 + worktree 隔离 | 已实现 | `writeRoots` 覆盖执行根目录、且根目录是 git 仓库才可写；`$DSH_HOME/workbench/worktrees/<run-id>` + 分支 `workbench/<run-id>`；否则降级为只读并在 run 上写明原因 |
| 工具按能力收敛 | 已实现 | `src/runtime/stage-tools.js`；写 / 命令工具需要 manifest 的 `edit` / `execute` **且** run 有 worktree；被移除的每个工具记第一条移除它的规则 |
| 一次 run 一条活动流 | 已实现 | `src/application/activity.js`；工具调用、人工指令、中断、diff 摘要按序落库，游标分页 |
| 中断 + 追加指令 | 已实现 | `sendCommand({ interrupt: true })`；中止当前 turn 后把指令作为新 turn 发给同一会话；不支持时降级为 queue 并记原因 |
| diff 评审 + 行级评论 | 已实现 | 可写 run 的主交付物是 `diff.json`；评论按行 / 按文件保存，退回时折叠进下一 run 的简报 |
| 接受 = 提交到 run 分支 | 已实现 | 不合并、不推送；仓库 hooks 运行、签名配置沿用；失败可重试 |
| OS 级沙箱 | 仍未实现 | 隔离 = worktree + 宿主会话沙箱模式，不是内核边界；读工具仍可打开用户可读的任意路径 |

全量 `node --test` 当前为 **366 / 366**。
