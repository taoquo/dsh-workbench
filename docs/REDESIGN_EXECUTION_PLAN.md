# DSH Workbench 全局实施与验证计划

**对照基线：** `dsh-workbench-product-experience-redesign.md` v1.1（2026-11-18）  
**当前版本：** `0.2.2-rc.3`，profile `web`  
**编写日期：** 2026-11-18  
**用途：** 供你 review 后决定范围、顺序和取舍。本文不是完成声明，也不替代逐项验收。

---

## 0a. 执行状态（2026-11-19 复核）

这份计划编写于 2026-11-18，下面第 1–3 节保留当时的基线，便于对照。执行后的真实状态：

| Phase | 计划内容 | 状态 | 说明 / 证据 |
|---|---|---|---|
| 0 | 基线校准与证据重拍 | 已完成 | 编号截图 + 五视口矩阵 + 深色，见 `~/.dsh/workbench/evidence/ux/INDEX.md` |
| 1 | 数据与领域基座 | 已完成 | 产物正文落盘、`sort_order`、Plan Revision、通知已读 / Snooze、项目知识 / 决策 |
| 2 | New Work：Intent → Brief → Plan Review | 部分 | 两段式 Composer、确定性 Plan Preview 与 Brief 起草已上线；AI 生成 Plan 未做（无 Planner） |
| 3 | Board 深度 | 已完成 | 同列排序持久化、分组（项目/优先级/Agent）、密度、已保存视图、批量；拖到 Agent 泳道（`reassign-workstream`）与项目泳道（`update-work-item` + 确认）已在 0.2.8 上线 |
| 4 | Work Room：Timeline-first | 已完成 | 当前阶段、里程碑、可读事件、交付物、证据、计划版本 |
| 5 | Deliverables / Evidence / Plan Map | 已完成 | 报告可读、接受 / 请求修改；Plan Map 画布、连线、循环与重复拒绝 |
| 6 | Projects 深度 | 已完成 | 知识 / 决策 / Brief 与团队上下文 / 交付物 / 项目内新建 |
| 7 | Team 与 Library 深度 | 部分 | 角色详情、Skill 详情、Principles、角色模型路由、Skill 启用 / 配置 / 评估已上线；Provider / 权限 / 成本如实显示「未配置」 |
| 8 | 全局交互收尾 | 部分 | 通知中心、Inbox Snooze 与批量、快捷键、主题切换、响应式已上线；命令面板三类结果与逐页响应式回归未做，0.2.9 新增控件的 390px 走查也未做 |
| 9 | 全量 QA 与发布候选 | 部分 | 82/82 测试、五视口与深色验收；富媒体预览与真实上传仍未覆盖 |

> **0.2.8 更新（2026-12-17）：** 上表是 2026-11-19 的复核快照；之后的版本补齐了连接器来源、PDF/Office 预览与版本对比、Board Agent/项目泳道、全局 Activity Explorer 与 Inspector、基础 Analytics 以及 lint/typecheck 脚本。
>
> **0.2.9 更新（2026-12-19）：** 在 0.2.8 的基础上补齐了 Brief 起草、角色模型路由、Inbox Snooze 与批量、触发器编辑与触发记录、按需恢复、分析的自定义起止日期，以及 Skill 的启用 / 配置 / 评估。当前状态以 README 与 [RELEASE.md](RELEASE.md) 为准。

**验证口径：** `node --check client.js`；`node --test tests/*.test.js`（82 通过）；
ego lite 在运行应用里断言 DOM 后截图；无 `window.onerror` / `unhandledrejection`。

## 0. 结论摘要

1. **外壳和五个一级页面已经能用**：Focus、Work（Board / List）、Work Room、Projects、Team、Library、Settings，以及 ⌘K / ⌘J、Inbox 四类、Board 筛选与 Undo、跟随系统的深色主题，都已在运行中的应用里用 ego lite 断言过。
2. **P0 闭环还差三块关键能力**：New Work 的 Brief / Plan 生成与确认、Deliverable Review 的真实预览与 Accept / Request Changes、Work Room 的 Timeline-first（当前阶段、下一里程碑、可读事件、团队与决策区）。
3. **有四个数据/领域硬缺口**：产物正文没有落盘（只有 hash 与 URI）、没有 `sort_order`、没有 Plan Revision / Plan Patch、没有通知与 Snooze 存储。这四件事不做，对应 UI 只能做成"看起来有"。
4. **现在的验收以人工 ego 会话为主**：有截图和一次性断言，但没有固化成可重复用例，也没有完整的视口 × 主题 × 状态矩阵。第 5 节给出可执行的验证方案。

---

## 1. 当前基线（先对齐事实）

### 1.1 已在运行应用里验证过的能力

| 能力 | 证据 | 备注 |
|---|---|---|
| Focus 默认首页：委托框、Needs you、In motion、Recently delivered、Inbox 视图 | `redesign-focus.png`、`redesign-inbox.png`、`redesign-delegate-created.png` | 交付卡片目前是"完成的工作"，不是真实产物缩略图 |
| Work Board 五列、拖拽、状态转换 CAS、非法目标拒收、隐藏归档计数 | `redesign-work-board.png` | 没有同列排序、泳道、密度、多选、按负责人筛选 |
| Work List 高密度 + 搜索 + 无匹配空态 | `redesign-work-list.png` | 已替代旧 Tasks 页 |
| Work Room 五分区：Brief / 进展 / 交付物 / 证据 / 计划 | `redesign-work-room.png`、`redesign-room-progress.png` | 进展是阶段 + assignment 列表，事件仍是原始类型 |
| Projects 索引 + 新建 + Project Home | `redesign-projects.png`、`redesign-project-home.png` | Home 只有 Brief / 工作 / 最近完成 |
| Team 角色、能力、执行计数、最近工作 | `redesign-team.png` | 角色由工作流 manifest 的 `agentProfile` 聚合 |
| Library 运行时 Skills + 工作流 Playbook | `redesign-library.png` | 没有 Packs、Principles、详情与启用配置 |
| Command Bar ⌘K：工作 / 项目 / Skills / Playbooks / 一级入口 | `redesign-command.png` | 缺 Deliverable、Agent Profile、Recent Activity |
| Quick Delegate ⌘J，带当前项目上下文 | — | 需要补截图 |
| Inbox 四类：Decision / Approval / Review / Attention | `redesign-inbox.png`、`redesign-answer.png` | Decision 可就地回答并恢复工作 |
| Board Needs you / 优先级筛选、一步 Undo | — | Undo 只在反向转换合法时出现 |
| 深色主题跟随系统 + Reduced Motion | `redesign-dark.png` | 只有一张深色截图，没有应用内切换 |

代码基线：`client.js` 5,943 行，`src/application/service.js` 797 行；`node --check client.js` 通过；`npm test` 72/72 通过；六个页面与命令面板的 `window.onerror` / `unhandledrejection` 为 0；无名称表单控件 0 个；小于 24×24 的按钮 0 个。

### 1.2 数据库事实（只读核对，2026-11-18）

| 事实 | 数值 / 结论 |
|---|---|
| `work_item` | 30 行：archived 25、completed 4、awaiting_review 1 |
| `assignment` | 45 行，但只落在 2 个 profile：analyst 16、release-manager 29；manifest 里还有 engineer / writer / researcher 等角色没有历史执行 |
| `artifact` | 42 行，URI 全是 `workbench://assignment/<asg>/report.json`，正文没有落盘；报告内容在 `assignment.report_json` |
| `work_item_dependency` | 0 行；只有 `add-dependency` 命令，有 `wouldCreateCycle` 校验，没有删除命令 |
| `workflow_definition` / `workflow_run` | 6 个定义（bug-fix、document、feature、investigation、research、shipping），13 次运行；manifest 只有 `id/version/title/description/stages`，阶段只有 `id/title/agentProfile/objective/capabilities/protectedActions` |
| `approval_request` | 13 行，2 条 pending，**且两条都已过期、所属工作已 archived** |
| schema | `user_version = 2`；`work_item` 无 `sort_order`；无 plan revision、notification、snooze、project knowledge/decision 表 |
| 当前可见工作 | 只有 1 条 `awaiting_review`（"编写发布说明文档"）和 4 条 completed；Board 的默认列几乎是空的 |

> 这带来两个直接后果：截图和演示需要一个可重复的 fixture 集；审批表里留着已过期、所属工作已归档的 pending 行（Inbox 当前不会显示，因为查询排除了归档工作，但这仍是需要清理的状态，见 3.1-9）。

---

## 2. 需求对照矩阵

状态口径：**✅ 已实现**（当前应用里可复现）、**◐ 部分**、**✗ 未实现**、**⛔ 数据/领域阻塞**（不改后端做不实）、**— 不在 MVP**。

### 2.1 P0（文档 10.1）

| ID | 文档要求 | 现状 | 差什么 | 类型 |
|---|---|---|---|---|
| P0-1 | Focus：委托入口、Needs you、In Motion、Recently Delivered | ◐ | 委托框可用；Needs you 有决策/审批/评审/阻塞四类；差距是 Recently Delivered 展示的是"完成的工作"而非产物缩略图；In Motion 缺"下一里程碑 / 依赖提示"；空状态还没有三个可操作示例 | UI + 读模型 |
| P0-2 | New Work：自然语言输入、附件、Project、Brief 生成、Plan Review | ◐ | 只有标题/目标/验收项、项目、自治等级；没有附件、来源连接、Brief 生成、计划摘要与确认步骤；当前"创建"直接落库 | 领域 + UI |
| P0-3 | Work Room：Brief、阶段、Workstreams、Activity Summary、Guide Team | ◐ | 五分区已在；缺当前阶段目标/完成条件/下一里程碑、Team Inspector、可读事件分类（现在直接显示 `work_item.transitioned` 等原始类型）、Decisions 区、Guide Team 的结构化入口（现在只有上下文追加） | 读模型 + UI |
| P0-4 | Deliverable Review：文件预览、Evidence、Accept、Request Changes | ⛔◐ | 交付物区只列文件名、MIME、大小、版本、时间；没有内容读取接口、没有预览、没有版本对比、没有 Accept / Request Changes 命令。`artifact` 有记录但正文未持久化 | 数据 + 领域 + UI |
| P0-5 | Inbox：Approval、Decision、Review、Attention | ◐ | 四类分组和就地答复已做；缺"为什么现在 / 不处理的影响 / Agent 建议 / 可选操作 / 选择后发生什么"的完整表达、按紧急度排序、Snooze、批量、过期审批处理 | 领域 + UI |
| P0-6 | Work Board：状态拖拽、同列排序、筛选、Undo、转换校验 | ◐ | 跨列拖拽、CAS、Undo、项目/Needs you/优先级筛选已做；缺同列排序（无 `sort_order`）、按负责人筛选、保存视图、泳道、Comfortable/Compact、多选批量、拖到角色/项目 | 数据 + 领域 + UI |

### 2.2 P1

| ID | 文档要求 | 现状 | 差什么 | 类型 |
|---|---|---|---|---|
| P1-1 | Work List + Plan Map（依赖连线编辑、循环检测、阻塞链） | ◐ | List 已完成；Plan Map 只有依赖列表与只读层次示意，没有画布、连线、删除边、自动布局、Plan Revision 对比 | 领域 + UI |
| P1-2 | Projects：Brief、Work、Knowledge、Deliverables、Decisions、Team Context | ◐ | Brief / 工作 / 最近完成已在；Knowledge、Deliverables、Decisions、Team Context、项目内 New work 都缺；`project` 只有 title/description/context_ref | 数据 + UI |
| P1-3 | Team：固定角色、Profile、Assignment 视图 | ◐ | 角色卡片与详情已有，模型路由可设置；Provider / 权限 / 成本 / 延迟无来源，如实显示未配置；没有 Assignment 下钻到具体 Work | 数据（Provider/权限/成本无来源）+ UI |
| P1-4 | Library：Pack、Skill、Playbook 浏览和启用 | ✅ | Skills / Playbooks / Principles / Skill 详情 / 启用 / 配置 / 评估已有；最近使用宿主不记录，如实显示未知 | — |

### 2.3 P2 与明确不做

| 要求 | 现状 | 处理 |
|---|---|---|
| Activity Explorer（跨任务事件检索、Trace 过滤） | ✅ 基础版（0.2.8） | 「活动」页签：全局活动流、按类型/任务/运行/关键词筛选、游标分页、任务跳转与高级检查（原始 payload）；不承诺完整 Trace 检索 |
| Analytics（成本、周期、质量趋势） | ✅ 基础版（0.2.8，0.2.9 加自定义区间） | 「分析」页签：7/14/30 天或自选起止日期的任务、运行与角色趋势，KPI 卡片、趋势图与数据表、角色表；没有成本/Token 统计（存储不记录计费） |
| Automations（定时、事件触发） | ✅ 基础版 | 外部触发器（`manual` / `webhook` / `interval`）按 brief 模板创建普通任务，可编辑、可看触发记录；不订阅领域事件 |
| 文档第 15 节"不做"清单 | 已遵守 | 没有头像墙、没有聊天群、没有默认 DAG 编辑器、没有把 Tool Call 变成 WorkItem |

### 2.4 全局规范

| 要求 | 现状 | 差什么 |
|---|---|---|
| Command Bar ⌘K | ◐ | 缺 Deliverable / Agent Profile / Recent Activity 三类结果；结果分组与键盘已可用 |
| Quick Delegate ⌘J | ✅ | 带入当前项目；需补截图 |
| N / `/` / ⌘Enter | ✅ | N 新建、`/` 命令面板、⌘Enter 提交已上线；文本输入框内不触发单键快捷键 |
| 通知策略 | ✅ | 通知中心：四类通知、已读与延后 |
| Inbox Snooze / 批量 | ✅ | Inbox 内 Snooze（最长 7 天，到期重现）与多选批量延后 / 恢复 |
| 空状态 | ◐ | Focus / Board / List / Library 有基础空态；Project、Team 的空态还没按文档给"第一次成功体验" |
| 深色主题 | ✅ | 跟随系统 / 浅色 / 深色在设置里切换并持久化 |
| 键盘与无障碍 | ◐ | 已扫无名称控件、按钮尺寸；拖拽的键盘替代只有 Board 的移动菜单，同列排序/连线没有；缺少完整焦点顺序回归 |
| 响应式 | ◐ | 640px 以下有基础降级，390px 已验收 Inbox / 状态 / 批准 / 预览；没有按 390/768/1024 逐页回归；0.2.9 新增控件只核对了样式规则，390px 走查未完成 |
| 布局尺寸 | ◐ | 已用语义 token；未核对 1440px 最大宽度、28–40px 页面 padding、60–68px Header、300–360px Inspector |
| 动效 | ◐ | 有 reduced-motion；页进入、状态变化、产物出现、Inbox 计数的动效未系统实现 |
| 术语分离 | ✅ | Work / Deliverable / Evidence / Needs you / Run 已统一；内部 ID 只在高级区 |
| UI Action Contract | ◐ | 只有 create/update/transition/verify/addDependency/run/approval 等；缺 `reorderWork`、`removeDependency`、`reassignWorkstream`、`acceptDeliverable`、`requestChanges`、`applyPlanPatch`、`pauseWork`/`resumeWork`、`snooze` |

---

## 3. 实施过程中发现的问题

### 3.1 硬缺口（必须先后端解决，否则 UI 只能造假）

1. **产物正文没有持久化。** `assignment.completed` 只把报告 JSON 写进 `assignment.report_json`，`artifact` 行只有 hash/size/URI；`assignment.artifact` 事件里的 `body` 也只用于算 hash，随后丢弃。没有"读取产物内容"的 API，因此 Markdown/PDF/图片/Diff 预览、版本对比、下载都做不实。
2. **没有 `sort_order`。** Board 同列排序、List 排序、保存视图都没有持久字段；现在只能靠 `updated_at` 或 `priority` 间接排序。
3. **没有 Plan Revision / Plan Patch。** `workflow_run` 绑定的是 definition version，不是不可变的计划修订；无法表达"运行中改计划、保留旧 Revision、生成新 Patch"，也无法做 Plan Map 的变更对比。
4. **没有 Pause / Resume。** 运行状态只有 running / waiting_approval / completed / blocked / failed / canceled（`paused` 在代码里不存在）。Work Room 的 Pause 按钮没有领域命令可绑。
5. **没有通知 / Snooze / 重新提醒存储。** 通知中心、Snooze 截止时间、批量处理都没有表；现在的"最近事件"只是 `domain_event` 直出。
6. **Project 不是上下文容器。** 只有 `title/description/context_ref`；没有 Knowledge、Decisions、Team Context 的存储，Project Home 只能是 Brief + 工作列表。
7. **Team / Library 缺数据源。** workflow manifest 没有 model/provider/permission/cost/latency 字段；Library 没有 Packs、Principles、Skill 详情与启用状态。硬做 Profile 详情只能编造。
8. **依赖图只有"加"没有"删"，也没有 UI。** `work_item_dependency` 0 行；`add-dependency` 有循环校验，`removeDependency` 不存在；Plan Map 的连线编辑没有后端。
9. **过期审批没有统一清理。** 当前 2 条 pending 审批都已过期、所属工作已 `archived`；`listApprovals` 已按工作状态排除归档/取消，所以 Inbox 现在**不会**显示它们（复核后的结论，之前写成"会显示"是错的）。真正的问题是：审批表没有过期归档状态，`listApprovals` 也不按 `expires_at` 过滤；一旦工作被恢复或出现一条"未归档但已过期"的审批，它仍会以 pending 出现。需要在查询与治理层把 expired 作为明确状态处理。
10. **交付物与"完成"没有关联。** 完成门禁只看验收项；`acceptDeliverable` / `requestChanges` 不存在，Review 只能靠状态转换表达，无法记录"接受了哪个版本、要求改哪一份"。

### 3.2 交互与信息问题

| 问题 | 影响 | 处理阶段 |
|---|---|---|
| Inbox 单条没有 Agent 建议与可选项，只有 why/impact/context | 用户仍要打开 Work Room 才能判断 | Phase 4（读模型）+ Phase 8（排序/Snooze） |
| Work Room 时间线直接显示领域事件类型 | 用户看到 `assignment.created`，不是"研究员开始收集资料" | Phase 4 |
| Board 卡片没有依赖提示、交付物数量、负责人 | 与文档的卡片摘要不符 | Phase 3 |
| Focus 的 Review 卡片没有直接打开产物 | 违背"Review work 直接进产物与验收摘要" | Phase 5 |
| 命令面板缺 Deliverable / Agent / Recent Activity | 搜索结果不完整 | Phase 8 |
| Settings 仍是数据库/运行时/Outbox 工具集合 | 文档要求 Models & Providers、Connectors、Permissions、Storage、Appearance | Phase 8（先做 Appearance + 只读信息） |
| 深色截图只有一张，Focus/Answer 截图拍于 fixture 清理前 | 证据不能支撑逐项验收 | Phase 0 重拍 |

### 3.3 已经修复、不再列入计划的问题

- 旧 Overview / Tasks / Reviews 组件与只为它们服务的状态已删除；Tasks 的搜索移入 Work List。
- Team 计数排除 archived / canceled，避免"16 次执行"压在"还没有执行记录"上。
- 深色模式下输入框、弹窗、卡片仍是白底 → 已改用 `--wb-surface` 并加 `color-scheme: dark`。
- 深色覆盖把命令面板选中行压平 → 已从 surface 覆盖列表中移除。
- 之前出现过的重复字符串键与运行时报错已修复；`npm test` 72/72。

### 3.4 文档与证据问题

- `REDESIGN_IMPLEMENTATION.md` 第 0 节把 Deliverable Review、Recently Delivered 写成了"已上线"，但实际只有元数据列表与完成工作列表；需要改成"部分"，避免再次虚报。
- 现有截图没有索引，无法从"文档要求"追到"哪张图 / 哪条断言"。
- 没有可重复的 fixture 脚本；每次靠手工创建再归档，导致截图残留旧数据。

---

## 4. 执行计划

### 4.0 原则

1. **数据先行**：任何按钮必须绑定领域命令；没有读模型就先补读模型，不靠前端拼。
2. **不造假**：没有数据源的能力显示"未配置 / 暂不可用"，不用示例文案伪装 AI 生成。
3. **每阶段可独立验收**：阶段结束必须有服务端测试、DOM 断言、截图和文档更新，再进入下一阶段。
4. **先 P0 闭环，再 P1 深度**：P0 完成前不铺开 Team / Library 的装饰性页面。

### Phase 0｜基线校准与证据重拍（0.5–1 人日）

**目标：** 让"现状"和"文档说的现状"一致，后续对比有可信起点。

- 在 fixture 清理后的数据库上重拍 Focus / Inbox / Answer / Board / List / Work Room / Projects / Team / Library / Settings / Command / Dark。
- 新建 `~/.dsh/workbench/evidence/ux/INDEX.md`：一行一个"要求 → 截图 → 断言脚本 / 手工步骤"。
- 修正 `REDESIGN_IMPLEMENTATION.md` 第 0 节与第 7 节的状态口径（部分就写部分）。
- 记录数据库基线（表行数、user_version），后续每阶段结束对比。
- 固化 fixture 约定：标题前缀 `[E2E]`，只通过 API 创建/归档，结束后恢复基线。

**DoD：** 12 张基准截图全部来自同一份已归档 fixture 的数据库；INDEX 能覆盖第 2 节所有"✅"；文档不再出现"已上线但实际是列表"的表述。

### Phase 1｜数据与领域基座（3–4 人日）

**目标：** 一次性补齐后续四个阶段都依赖的存储、命令和读模型。

- **Migration v3**（在真实数据库副本上先跑，并做备份）：
  - `work_item.sort_order INTEGER NOT NULL DEFAULT 0`；
  - `artifact` 增加 `content_path` / `content_hash` / `origin`（或独立 `artifact_blob`），报告类产物把正文写入工作区内容寻址目录；
  - `plan_revision`、`plan_patch`；`workflow_run.plan_revision_id`；
  - `notification`、`notification_snooze`（或 `snoozed_until`）；
  - `project_knowledge`、`project_decision`、`project_context_json`（Phase 6 用，可先建表）。
- **命令**：`reorder-work`、`remove-dependency`、`reassign-workstream`、`pause-run` / `resume-run`、`accept-deliverable`、`request-changes`、`snooze-attention`。
- **读模型**：`/queries/work-room`（Brief / currentPhase / phases / workstreams / team / timeline / plan summary / deliverables / evidence / pending attention / actions）、`/queries/timeline`（HumanReadableEvent 映射）、`/queries/notifications`。
- **产物读取**：`GET /workbench/api/artifacts/<id>`（校验 work_item 归属与 MIME；只读，不给路径穿越）。
- **审批清理**：`overview()` 与 Inbox 排除过期、归档工作上的 pending 审批；审批列表增加 `expired` 状态与"重新请求"入口。
- **事件可读化**：领域事件 → `phase / workstream / decision / artifact / verification / attention`，保留 `sourceEventIds`。

**DoD：** migration 在副本上可重复执行；每个新命令有 service 测试（成功 / 冲突 / 非法状态 / 权限）；`work-room` 读模型覆盖当前所有 UI 需要；过期审批不再出现在 Inbox；`npm test` 全绿。

**风险：** 真实数据库只有 30 条工作，迁移容易过；但 `sort_order` 的默认值与同列顺序需要一次回填策略（建议按 `priority` + `updated_at` 回填，并在文档写明）。

### Phase 2｜New Work：Intent → Brief → Plan Review（2–3 人日）

**目标：** 让"交代方向"真正成立，而不是填任务表单。

- Composer 扩展：目标文本、文件附件（写入产物库作为输入）、Project、自治等级；"Review plan →" 进入确认步骤；简单任务允许直接启动。
- **Brief 生成**：先用确定性提取（标题 / 目标 / 范围 / 非目标 / 交付物 / 验收项 / 风险），并明确标注"根据你的描述整理，可编辑"；不伪装成模型生成。模型接入作为后续决策（D2）。
- **Plan Summary**：用 `routeWorkItem` 选 Playbook，从 manifest 生成"阶段 / 角色 / 可并行 / 前置"表；只在存在真实依赖时显示 Plan Map 入口。
- **Plan Review**：可编辑 Brief、验收项、自治等级、项目；"Start work" 创建 WorkItem（含验收项）并按需 `startRun`。
- 空状态给三个可操作示例（研究一个方向 / 整理资料 / 创建报告），点击带入 Composer。

**DoD：** 文档 13.1"创建简单 Work ≤ 2 个决策步骤"可复现；从 Focus 输入到 Board 出现 Ready/In Progress ≤ 3 次操作；Brief 内容全部可编辑且落库；`[E2E]` 全流程断言通过。

### Phase 3｜Board 深度（2 人日）

**目标：** 让 Board 成为日常管理界面，而不是只读看板。

- 同列拖拽排序 → `reorder-work`（CAS + 服务端确认 + 失败回滚）；键盘 `Alt+↑/↓` 排序。
- 泳道：Project / Priority / Agent，默认 none；密度 Comfortable / Compact。
- 筛选补 Assignee；保存视图（Saved Views，存储方案见 D4）；多选仅低风险属性（priority / project），禁止批量绕过审批。
- 拖到角色泳道 → `reassign-workstream`（记录后续 Assignment Attempt 的角色，记录 Revision / 事件；不中断正在运行的分配）；拖到 Project → `update-work-item` 的 `projectId` + 确认。两者均可一步 Undo。
- 卡片补依赖提示、交付物数量、负责人；Undo 扩展到排序与项目迁移。

**DoD：** 拖动只改变允许的字段，依赖不变；非法转换有解释；刷新后顺序保持；键盘可完成排序；每类操作有事件审计。

### Phase 4｜Work Room：Timeline-first（3 人日）

**目标：** 打开 10 秒内知道"现在到哪、下一步、需要我做什么"。

- Progress 顶部：Current Phase（目标、完成条件、下一里程碑）；阶段线。
- Workstreams：按 assignment 聚合，显示角色、当前动作、最近产物、状态。
- Execution Timeline：按 `occurredAt` + `recordedAt` 排序，按日/阶段分组，折叠为人类可读摘要；可展开到来源事件。
- Team Inspector：本工作的角色与状态，不显示全局在线人数；Decisions 区：待决策 / 已决策。
- Guide Team：补充上下文 / 改变范围 / 调整优先级 / 重新分配四种类型，各自绑定命令并留痕；`⌘Enter` 发送。
- Pause / Resume / Cancel；失败与恢复态（Resume / Retry / Reassign / Open diagnostics）。
- Advanced Inspector：Assignment / Attempt / Session / Tool 摘要，默认折叠；不展示推理链。
- Plan 区：依赖列表 + Blocked by / Blocking / 可并行；复杂时进 Plan Map（Phase 5 之后）。

**DoD：** 时间线不再出现原始事件类型；任一运行中工作都能看到下一里程碑；Pause 后状态与事件一致；Guide Team 两次交互内完成；`[E2E]` 覆盖"创建 → 执行 → 暂停 → 指导 → 恢复"。

### Phase 5｜Deliverables、Evidence 与 Plan Map（3 人日）

**目标：** 把"成果"变成可检查的东西。

- 产物预览：Markdown（安全渲染）、图片、JSON、纯文本 / Diff；PDF 用浏览器原生预览；DOCX/PPTX/XLSX 由无依赖解析器提取段落/幻灯片文字/单元格（0.2.8），不做版式级还原。
- 多产物切换、版本列表与版本对比（文本 diff；二进制给元数据差异）。
- Evidence Panel：来源、引用、测试、截图、基准；来自 `verification_run` 与产物关联。
- Accept / Request Changes：`accept-deliverable` 记录接受的产物版本与验收项；`request-changes` 生成修改要求并回到 `in_progress`；完成门禁仍要求必要验收项全部验证。
- "Save to Project"：把产物关联到项目（Phase 6 的 Project Deliverables 读取同一数据）。
- Plan Map：只对复杂依赖开放；节点拖动只改布局；连线走 `add/remove-dependency`；循环检测、阻塞链、自动布局、列表化可访问视图；改动生成 Plan Revision / Patch 并可对比。

**DoD：** 文档 10.2 垂直切片中"生成报告 → Verifier 检查 → 用户 Review → 保存到 Project"不需要离开应用；预览内容与 hash 一致；Accept 后状态与事件正确；删除依赖生成新 Revision。

### Phase 6｜Projects 深度（2 人日）

- Project Home 补 Knowledge（文件 / 链接 / 笔记）、Deliverables、Decisions、Team Context（指令 / 启用的 Playbook / 访问范围说明）。
- 项目内 New work（带入 projectId，不重复选择）。
- Project Brief 可编辑（目标 / 范围 / 成功定义）；项目归档与恢复。
- 空状态：添加背景资料或创建第一项工作。

**DoD：** 新工作能从项目上下文启动并回链；知识条目可增删改查；决策记录有状态与时间；项目页不出现内部 ID。

### Phase 7｜Team 与 Library 深度（2 人日）

- Team Profile：角色、能力、默认 Playbook、执行计数、成功率、最近工作、Assignment 下钻；模型 / Provider / 权限 / 成本 / 延迟只有在有数据源时显示，否则明确"未配置"（D6）。
- Library：Packs（先列 `packs/core` 的真实内容）、Skill 详情（用途 / 输入 / 输出 / 版本 / 最近使用）、启用 / 禁用；Principles 如果仍无数据源，显示"尚未定义"而不是假条目。
- 从 Skill / Playbook 反查最近使用（assignment.stage_id）。

**DoD：** 每个详情页的字段都能追到数据源；没有数据源的地方有诚实空态；不出现"虚拟员工"头像或拟人化文案。

### Phase 8｜全局交互收尾（2–3 人日）

- 通知中心：只收 Needs you、执行失败、交付完成、重大风险；完成通知直达 Review；不把 Tool Call 变成通知；桌面通知作为可选（D7）。
- Inbox：按紧急度 / 影响 / 阻塞关系排序；单条补"建议 / 选项 / 下一步"；Snooze 带截止时间与重新提醒；低风险同类型批量。
- 命令面板补 Deliverable、Agent Profile、Recent Activity；结果类型分组。
- 快捷键 `N`、`/`、`⌘Enter`；快捷键帮助；避开输入框焦点；与 DSH 原生快捷键核对。
- 深色：System / Light / Dark 三态，持久化；Settings > Appearance。
- 移动端：390px 下 Inbox、状态、批准、成果预览可用；不是完整管理界面。
- 空状态、加载、错误、冲突的统一表达；动效按 8.4，全部受 reduced-motion 约束。
- 布局尺寸核对：1440px 最大宽度、28–40px padding、Header 60–68px、Inspector 300–360px。

**DoD：** 全局快捷键冲突为 0；通知只来自四类事件；Snooze 到期重新出现；390 / 768 / 1024 无横向滚动；深色切换即时生效且持久化。

> 2026-12-19：通知中心、Snooze 与批量、快捷键、主题已上线；Inbox 排序与「建议 / 选项 / 下一步」、命令面板三类结果、布局尺寸核对未做。

### Phase 9｜全量 QA 与发布候选（2 人日）

- 跑完整验证矩阵（第 5 节），修回归。
- 逐条回填 `REDESIGN_IMPLEMENTATION.md`，删除所有"本次不做"式模糊表述。
- 生成验收报告：要求 → 证据 → 结果；截图索引齐全。
- 数据卫生：归档 fixture、恢复基线、确认无测试残留工作。
- 版本号与 release notes。

**DoD：** 第 5.5 节所有门槛通过；文档与实现无已知偏差；你按 INDEX 能独立抽查任意一项。

### 4.1 依赖关系与建议顺序

```text
Phase 0 ─→ Phase 1 ─┬─→ Phase 2 ─→ Phase 3 ─→ Phase 4 ─→ Phase 5 ─→ Phase 9
                    ├─→ Phase 4（读模型就绪后可与 2/3 并行）
                    └─→ Phase 6 / 7（依赖 1 的表与 5 的产物）
Phase 8 依赖 1（通知/Snooze）与 3/4/5 的入口，放在 6/7 之后
```

建议：**Phase 0–5 作为一个交付批次（P0 闭环）**，完成后再决定是否继续 P1/P2。这样可以在较短周期内得到一条真正端到端可用的委托—执行—审阅路径。

---

## 5. 验证计划

### 5.1 分层

| 层 | 工具 | 覆盖 |
|---|---|---|
| L1 领域单元 | `node:test` | 状态机、workflow 校验、路由、依赖循环、排序规则、Plan Revision 不变性 |
| L2 应用服务 | `node:test` + 临时 DB | 每个命令的成功/冲突/非法状态/权限；CAS；事件；迁移 |
| L3 HTTP 契约 | `http.test.js` 风格 | 路由、envelope、错误码、content-type、body 上限、origin |
| L4 DOM E2E | ego lite | 第 5.2 节每个场景；`data-testid` 断言；键盘路径 |
| L5 视觉 / 无障碍 | ego lite + 截图 | 视口 × 主题 × 状态矩阵；对比度；控件命名；焦点顺序 |
| L6 垂直切片 | ego lite + API | 文档 10.2 全流程 |

### 5.2 每个阶段的验收场景（DOM 级）

| 阶段 | 必测场景 | 关键断言 |
|---|---|---|
| 0 | 12 个页面基准截图 | 无 `window.onerror`；关键标题/计数存在；截图来自同一 DB |
| 1 | 迁移副本；新命令 | `PRAGMA user_version=3`；重复执行不报错；过期审批不在 Inbox；`artifact` 可取回正文且 hash 匹配 |
| 2 | Focus 输入目标 → Review plan → Start | 3 次操作内；生成的 Brief 字段可编辑并落库；Board 出现卡片；无网络错误 |
| 3 | 同列拖动 / 键盘排序 / 泳道 / 多选 / 拖到项目 | 刷新后顺序不变；依赖边数不变；非法拖拽有解释；事件有 actor/from/to |
| 4 | 打开 Work Room / 指导 / 暂停 / 恢复 | 10 秒信息：阶段、下一里程碑、需要我；时间线无原始事件名；暂停后 run 状态为 paused；恢复后继续 |
| 5 | 预览 / 版本对比 / Accept / Request Changes / Plan Map 连线 | 预览内容 hash 与产物一致；Accept 记录版本；Request Changes 回到 in_progress；删除边生成新 Revision；循环依赖被拒 |
| 6 | Project Home 各区块 / 项目内 New work | Knowledge/Deliverables/Decisions/Team Context 可读写；新工作带 projectId |
| 7 | Team Profile / Library 详情 | 每个字段可追到数据源；无数据源显示"未配置"；启用/禁用生效 |
| 8 | 通知 / Snooze / 快捷键 / 主题 / 390px | 只收四类通知；Snooze 到期重现；N / `/` / ⌘Enter 不冲突；390 无横向滚动 |
| 9 | 全量回归 | 5.5 门槛全部通过；INDEX 可逐条抽查 |

### 5.3 截图矩阵

**页面：** Focus（Today / Inbox）、Work Board、Work List、Work Room（Brief / Progress / Deliverables / Evidence / Plan）、Plan Map、Projects、Project Home、Team、Team Profile、Library、Library Detail、Command、Answer、Notifications、Settings。

**视口：** 390×844、768×1024、1024×768、1280×800、1440×900、1920×1080。  
**主题：** light / dark；关键页另拍 reduced-motion。  
**状态：** empty / loading / error / conflict / 长标题 / 多条目（至少 Board 20+、Inbox 10+）。

**命名：** `~/.dsh/workbench/evidence/ux/redesign-<surface>-<state>-<w>x<h>-<theme>.png`。  
**索引：** `~/.dsh/workbench/evidence/ux/INDEX.md`，列为「要求 ID / 截图 / 断言 / 结果 / 日期」。  
**基线：** 首次全量截图作为视觉回归基线；后续阶段只对变化页重拍，并在 INDEX 标注版本。

### 5.4 状态与冲突的制造方式

- **Empty：** 复制一份空库启动（或删除所有非系统数据后启动），复核各页空态。
- **Loading：** CDP `Network.emulateNetworkConditions` 限速，截图骨架屏；确认没有布局跳动。
- **Error：** CDP `Network.setBlockedURLs` 拦截 `/workbench/api/*`，确认错误横幅、重试按钮、不白屏。
- **Conflict：** 页面打开后，用 API 修改同一工作使 `revision` 前进，再在页面保存；断言 409 提示、刷新入口、不丢用户输入。
- **Long content：** 300 字标题、5000 字上下文；确认截断/换行/无横向溢出。
- **Density：** Board 20+ 卡片、Inbox 10+ 事项、活动 50+ 条；确认性能与折叠。

### 5.5 质量门槛（每阶段结束都跑）

1. `node --check client.js`、`npm test` 全绿；新增命令/读模型必须有测试。
2. 所有页面 `window.onerror` / `unhandledrejection` = 0。
3. 无名称表单控件 = 0；可交互元素 < 24×24 = 0。
4. 键盘可完成：导航、创建、状态移动、排序、批准、答复、关闭弹窗；焦点可见且不被困住。
5. 文本对比度 ≥ 4.5:1（正文）/ 3:1（大字）；状态不只靠颜色。
6. 390 / 768 / 1024 / 1280 / 1440 / 1920 无横向滚动；1024 以下 Inspector 变 Drawer。
7. 每张截图都有 INDEX 条目；没有旧数据残留。
8. 数据卫生：fixture 全部归档或删除，基线行数恢复（允许新增真实工作，但需说明）。

### 5.6 节奏

- 每个 Phase 内：先写/更新测试，再做 UI，最后截图与文档。
- Phase 结束：跑 5.5 + 该阶段 5.2 场景 + 更新 INDEX；不通过不进入下一阶段。
- Phase 5 与 Phase 9：各做一次完整垂直切片（文档 10.2），第二次必须从空库开始。

### 5.7 整体逻辑正确性清单（不只看页面）

| 不变量 | 检查方式 |
|---|---|
| 所有状态变化都经过状态机与 CAS | 服务端测试 + UI 冲突场景；页面上不出现"只改 Badge 不落库" |
| 完成门禁不可绕过 | 构造缺验收项的工作，拖到 Completed / 点 Accept 都应被拒并解释 |
| 每次修改都有 revision 与事件 | 抽查命令返回与 `domain_event` 的 actor / from / to |
| 归档 / 取消不进入注意力与计数 | 构造归档工作 + 过期审批，确认 Inbox、Board 隐藏计数、Team roster 都不包含 |
| 审批过期后不可批准 | 构造过期 pending，确认列表标记 expired、批准返回冲突 |
| 依赖无环且删除后计数一致 | API 级环路测试 + Plan Map 编辑后刷新 |
| Plan Revision 不可变 | 修改计划后旧 Revision 仍可读，Run 仍指向原 Revision |
| 交付物 hash 与预览内容一致 | 读取产物正文重新计算 hash，与 `artifact.hash` 比对 |
| 未授权操作被拒 | agent actor 调用 human-only 命令（批准、验收）返回 FORBIDDEN |
| 归档/删除不误伤其他工作 | 批量操作后核对行数与关联边 |


---

## 6. 需要你 review 的决策

| ID | 决策 | 选项 | 我的建议 | 影响 |
|---|---|---|---|---|
| D1 | 产物正文存哪里 | A. 工作区内容寻址目录 + `artifact.content_path`；B. SQLite BLOB | A | 大文件、预览、备份、清理都更简单；需要定义工作区根目录与清理策略 |
| D2 | Brief / Plan 由谁生成 | A. 确定性模板 + 可编辑；B. 接模型生成；C. 先 A 后 B | C（已按此实现：A 是底，B 可用时替换并标明来源，失败或超时回落 A） | Brief 起草按 C 实现，结果始终可编辑；Plan 仍是 A（没有 Planner）。选 B 需要 Provider 配置、失败降级、成本与延迟；只选 A 不会有"AI 生成"的假象 |
| D3 | Plan Revision 的范围 | A. 只记录依赖结构变更；B. 覆盖 Brief / 验收项 / 阶段 / 依赖 | B | B 更符合文档 5.3.6，但迁移和 UI 对比工作更大 |
| D4 | Saved Views 存哪 | A. 浏览器 localStorage；B. 服务端表 | A 起步，跨设备再迁 B | A 无迁移成本，但换设备丢失；B 需要表与 API |
| D5 | 文档格式预览范围 | A. Markdown / 图片 / JSON / 文本 / Diff / PDF；B. 再加 DOCX/PPTX/XLSX 转换 | A，B 作为后续 | B 需要转换依赖与安全边界，MVP 容易拖慢 |
| D6 | Team Profile 的模型/Provider/权限 | A. 只显示 manifest 能给的，其他标"未配置"；B. 扩展 manifest 字段；C. 从 DSH Runtime 读 | A 先做；B 需要改 `packs/core` 契约 | 选 C 取决于 Host 是否公开这些信息，需先验证 |
| D7 | 通知渠道 | A. 仅应用内通知中心；B. 加桌面通知 | A | B 涉及权限与打扰策略；文档也只要求通知中心 |
| D8 | 首批范围 | A. Phase 0–5（P0 闭环）；B. Phase 0–1（只打地基）；C. 全部 | A | 决定你多久能看到一条完整闭环 |
| D9 | 迁移与演示数据 | A. 保留现有归档历史，另建 fixture；B. 清空重建演示库 | A（先备份） | 现有 25 条 archived 是真实历史；清空会丢证据，但截图更干净 |

---

## 7. 里程碑与估算

| 里程碑 | 内容 | 估算（单线程） | 交付物 |
|---|---|---|---|
| M1 数据基座 | Phase 0–1 | 4–5 人日 | migration v3、命令、读模型、证据索引 |
| M2 P0 闭环 | Phase 2–5 | 10–12 人日 | 委托 → Brief/Plan → Board → Work Room → 交付物审阅 |
| M3 P1 深度 | Phase 6–7 | 4 人日 | Projects 上下文、Team Profile、Library 详情 |
| M4 发布候选 | Phase 8–9 | 4–5 人日 | 通知/快捷键/主题/移动端、全量 QA、验收报告 |

总计约 **22–26 人日**（不含模型接入与格式转换）。如果只做 M1–M2，约 **14–17 人日**。

---

## 8. 附录

### A. 现有命令 / 查询

- 命令：`create-project`、`update-project`、`delete-project`、`create-work-item`、`update-work-item`、`transition`、`verify-criterion`、`add-dependency`、`start-run`、`cancel-run`、`dispatch`、`recover`、`retry-outbox`、`request-approval`、`decide-approval`、`execute-approved`、`record-verification`、`backup`。
- 查询：`health`、`overview`、`projects`、`work-items`、`work-item`、`events`、`settings`、`team`、`workflows`、`route`、`runs`、`run`、`approvals`、`verifications`、`outbox`、`runtime`、`integrity`、`skills`、`tools`、`services`。

### B. 现有证据清单

`~/.dsh/workbench/evidence/ux/` 下：`redesign-focus.png`、`redesign-inbox.png`、`redesign-answer.png`、`redesign-work-board.png`、`redesign-work-list.png`、`redesign-work-room.png`、`redesign-room-progress.png`、`redesign-projects.png`、`redesign-project-home.png`、`redesign-team.png`、`redesign-library.png`、`redesign-settings.png`、`redesign-command.png`、`redesign-dark.png`、`redesign-delegate-created.png`。Phase 0 重拍后统一纳入 INDEX。

### C. 风险登记

| 风险 | 概率 | 影响 | 缓解 |
|---|---|---|---|
| 迁移在真实库上失败 | 中 | 高 | 先备份、副本演练、事务 + `user_version`；失败不启动 |
| 产物落盘后磁盘增长 | 中 | 中 | 内容寻址 + 去重 + 项目归档清理策略（D1） |
| Planner 被误认为 AI 生成 | 中 | 中 | 明确标注来源；D2 决策后再接模型 |
| 文档格式预览引入重依赖 | 中 | 中 | D5 先做轻格式，重格式明确"下载/外部打开" |
| 演示库与真实库混用 | 高 | 中 | `[E2E]` 前缀、只通过 API 清理、基线行数校验 |
| 现有归档历史影响截图 | 高 | 低 | D9 备份后建独立 fixture 库或标记 |
| 范围膨胀导致 P0 拖期 | 中 | 高 | Phase 0–5 为第一批次，P1/P2 另行确认 |

### D. 与现有文档的差异

`docs/REDESIGN_IMPLEMENTATION.md` 第 0 节把部分能力写成"已上线"，第 7 节是差距表。本计划以第 7 节和实际代码为准；Phase 0 会统一两份文档的口径。
