# 体验重设计实施说明（对齐 dsh-workbench-product-experience-redesign.md v1.1）

本文件把产品文档的 IA 落到现有 DSH Workbench 插件上：哪些用现有数据就能做实、
哪些先做只读/占位、哪些明确不做。实施过程中每个界面在运行中的应用里用 ego lite
读 DOM 验收，截图放 `~/.dsh/workbench/evidence/ux/`。

## 0. 本轮实施结果（2026-11-19，历史记录）

插件 `0.2.0`，profile `web`。`node --check client.js` 通过；`node --test tests/*.test.js`
**82/82** 通过。截图与逐条断言见 `~/.dsh/workbench/evidence/ux/INDEX.md`。

| 本轮闭环 | 状态 | 证据 |
|---|---|---|
| Plan Map：依赖图查询、自动分层布局、设为前置 / 解除依赖、循环与重复依赖拒绝、图 / 列表切换、画布拖拽（仅布局） | 已上线 | `06-plan-map.png`、`07-plan-map-link.png`、`m-*-map.png` |
| Board：同列拖拽排序持久化（`sort_order`）、按项目分组、紧凑 / 舒适密度、已保存视图、批量选择与移动 | 已上线 | `08-board.png`、`09-board-grouped.png`、`m-*-board.png` |
| Work Room：计划版本（不可变、运行绑定）、交付物预览与接受 / 请求修改、暂停与恢复 | 已上线 | `03-paused-run.png`、`04-deliverables.png`、`05-deliverable-preview.png`、`15-plan-revisions.png` |
| Projects：知识（含正文）、决策、Brief 与团队上下文、交付物分区 | 已上线 | `18-project-knowledge.png`、`18b-project-context.png` |
| Team：角色详情（能力、阶段、模型 / 提供方 / 权限，未配置时如实显示） | 已上线 | `16-team-detail.png` |
| Library：Skill 详情、Playbooks、Principles | 已上线 | `17-library-skill.png` |
| 通知：已读、稍后提醒（60 / 1440 分钟） | 已上线 | `19-notifications-snooze.png` |
| 主题：跟随系统 / 浅色 / 深色应用内切换 | 已上线 | `11-focus-dark-1280.png`、`d-*-focus.png` |
| 响应式：390 / 768 / 1024 / 1440 / 1920 五个视口 | 已验收 | `m-*.png` 矩阵 |

本轮修掉的真实缺陷：看板排序查询忽略 `sort_order`；Plan Map 节点因 content-box
内边距重叠；窄屏页头把按钮文字压成竖排；重复依赖未拒绝；知识正文不显示；团队页
同一工作按 attempt 重复；Projects 副标题复用了错误文案。详见 INDEX 第 4 节。

## 0b. 初版实施结果（2026-11-18，历史记录）

已在运行中的插件（profile `web`，`0.2.2-rc.3`）里落地并通过验收：

| 交付 | 状态 | 验收证据 |
|---|---|---|
| Focus 作为默认首页：委托输入框、Needs you、In motion、Recently delivered、Inbox 视图 | 已上线 | `redesign-focus.png`、`redesign-inbox.png`、`redesign-delegate-created.png` |
| Work：Board 默认五列（可折叠空列、拖拽走 CAS）、List 高密度视图 + 搜索 | 已上线 | `redesign-work-board.png`、`redesign-work-list.png` |
| Work Room：Brief / 进展 / 交付物 / 证据 / 计划 五个分区，按状态给默认分区 | 已上线 | `redesign-work-room.png`、`redesign-room-progress.png` |
| Projects：索引 + 新建 + Project Home（Brief / 工作 / 最近完成） | 已上线 | `redesign-projects.png`、`redesign-project-home.png` |
| Team：专业角色、能力、运行计数、最近工作 | 已上线 | `redesign-team.png` |
| Library：运行时 Skills + 工作流 Playbook | 已上线 | `redesign-library.png` |
| Settings 降为次级入口（视觉右移、弱化） | 已上线 | `redesign-settings.png` |
| Command Bar（⌘K）：搜索工作 / 项目 / Skills / Playbooks 与一级入口，键盘上下选择 | 已上线 | `redesign-command.png` |
| Quick Delegate（⌘J）：任意页面打开委托 Composer，并带入当前项目 | 已上线 | — |
| Inbox 四类分离：Decision（可就地回答并恢复工作）/ Approval / Review / Attention | 已上线 | `redesign-inbox.png`、`redesign-answer.png` |
| Board 筛选：项目 + Needs you + 优先级；状态移动一步 Undo（仅反向转换合法时提供） | 已上线 | — |
| 深色主题（跟随系统）+ Reduced Motion | 已上线 | — |

验收数据：`node --check client.js` 通过；`npm test` 72/72 通过；六个页面与命令面板
在 ego lite 里扫描 `window.onerror` / `unhandledrejection` 均为 0；表单控件无名称 0 个；
小于 24×24 的按钮 0 个。答复流程做了端到端验证：创建 `awaiting_input` 工作 → Focus
显示「回答」→ 提交答复 → 答复写入上下文、状态回到 `in_progress`、事件留痕 → 清理归档。
Board Undo 也做了端到端验证：`in_progress → awaiting_review` 后撤销回 `in_progress`。

同时清理了被新 IA 取代的旧组件（Overview / Tasks / Reviews），以及只为它们服务的
`statusFilter`、`openView`、`items` 状态；原 Tasks 页的搜索能力移到 Work 的 List
视图（`work-search`，带「N / M 个任务」计数与无匹配空态）。

## 1. 导航与页面

| 一级入口 | 页面 | 数据来源 | 本次范围 |
|---|---|---|---|
| Focus（焦点） | Today / Inbox | `queries.overview` + `queries/work-items` | 委托输入框、Needs you、In motion、Recently delivered；Inbox 为同一页面的第二个视图，合并 Approval / Review / Attention |
| Work（工作） | Board / List → Work Room | `queries/work-items`、`queries/work-item` | Board 为默认；List 高密度替代并带搜索；点卡片进入 Work Room（Brief / Progress / Deliverables / Evidence / Plan） |
| Projects（项目） | Index / Home | `queries/projects`、`queries/work-items?projectId=` | 项目列表、新建、Project Home（Brief / Work / 最近完成） |
| Team（团队） | Roster | `queries/team`（新增） | 专业角色、能力、Playbook、真实 assignment 计数与最近工作 |
| Library（能力库） | Skills / Playbooks | `queries/skills`、`queries/workflows` | 运行时注册的 Skills + 工作流 Playbook；无数据时给诚实空态 |
| Settings（设置） | 次级入口 | `queries/settings` 等 | 保留现有数据库 / 运行时 / 项目 / Outbox 工具 |

导航仍是一个 `role="tablist"`（键盘左右/Home/End 可用），Settings 视觉上靠右弱化，
但仍保留 `data-testid="tab-settings"`，既有验证脚本不会失效。

`queries/team` 由 `service.teamRoster()` 聚合：角色取自工作流阶段的 `agent_profile`，
计数与「最近工作」都来自 `assignment` join `work_item`，并排除 `archived` / `canceled`
——归档的历史不属于「团队此刻在做什么」，也避免出现「16 次执行」压在「还没有执行记录」
之上的自相矛盾。

## 2. 状态映射（Board 五列）

产品文档的默认列映射到现有状态机：

| Board 列 | 现有状态 | 说明 |
|---|---|---|
| Ready（就绪） | `draft`、`ready` | 单状态不显示分色 chip，列头只给计数 |
| In Progress（进行中） | `queued`、`in_progress` | 两状态各带 chip 计数 |
| Waiting（等待） | `awaiting_input`、`blocked` | waitingReason 直接显示在卡片上 |
| In Review（待验收） | `awaiting_review` | |
| Completed（已完成） | `completed` | |

`canceled` / `archived` 不进默认列，列区下方以「N 项已取消或归档，未显示」告知真实数量
（`board-hidden-count`），不静默隐藏。空列默认展开但可折叠，折叠状态显示在按钮上。
拖拽仍走 `BOARD_TRANSITIONS` + revision CAS，非法目标不接收 `drop`；拖拽不创建依赖。
筛选有项目、Needs you（待回答 / 阻塞 / 待验收）与优先级三个维度，隐藏计数只按项目统计，
不会被筛选结果改写。状态移动后若反向转换仍然合法，工具栏出现「撤销这次移动」；不合法就
不提供，避免把历史改动伪装成可回滚。看板不设搜索框——五列横向空间不足，需要查找具体
工作时切到 List（⌘K 也能直接搜到任何工作）。

## 3. 术语

用户界面使用 Work / 工作、Deliverable / 交付物、Evidence / 证据、Needs you /
需要你处理、Run / 执行。Assignment、WorkflowRun、Mandate、AgentTeam 等内部对象只
出现在高级/诊断区域。状态的用户文案沿用现有 `statusLabel`。

## 4. 数据缺口与处理（如实）

| 产品能力 | 现状 | 本次处理 |
|---|---|---|
| Deliverables / artifact | 表存在，但没有写产物的代码路径 | Deliverables 视图读取 `detail.artifacts`（文件名、MIME、大小、版本、时间）与 assignment 报告；为空时显示「还没有交付物」并给出跳到证据的入口，不伪造文件 |
| Workstreams / Phase | `assignment` 有 stage、attempt、status，`run` 有阶段 | Progress 以「当前阶段」+ 每个阶段最新 assignment 呈现（`room-phase-*`），不新增 Phase 概念 |
| Guide Team | 无专门命令 | 复用 `update-work-item` 的 `patch.context`，把指导追加到任务上下文并留痕 |
| Plan Map | `work_item_dependency` 边 | `/queries/dependencies` 一次读全图；图视图自动分层、可「设为前置」连线、可解除依赖，循环与重复依赖由服务端拒绝；拖拽只改画布位置，不改数据 |
| Attention 分类 | 现有状态可推导 | Decision（awaiting_input，可就地回答并恢复）、Approval（pending）、Review（awaiting_review）、Attention（blocked）；At risk / Recovery 用 run 失败与过期审批表达 |
| 就地答复 | 无专门命令 | 答复追加进 `context`，再走合法的 `awaiting_input → in_progress` 转换，两步都返回修订号，答复与恢复都成为事件 |
| 自治等级文案 | 现有 `manual / assisted / bounded_auto` | UI 文案：Keep me involved / Handle the work / Work independently（Guided / Balanced / Independent），底层枚举不变 |
| Command Bar / Quick Delegate | 无 | 本次不做（记录为后续） |
| 深色模式 | 插件无主题切换 | 本次不做；颜色全部走语义变量，便于后续接 DSH Theme |

## 5. 视觉

Quiet Editorial Studio 的语义 Token 落在 `.wb-root`：纸白画布 `#F6F5F1`、面 `#FFFEFB`、
墨色 `#1C1A17`、次级文字 `#6B665E`、细边框、赤陶强调色 `#D96F50`；同时保留 DSH alias
变量作为回退，沿用现有 `--dsw-alias-*` 的地方自动跟随宿主主题。状态色仍是语义色，并
始终与文字标签同时出现。无紫色。

## 6. 验收方式

1. `node --check client.js`、`npm test`。
2. 每个页面/视图在运行中的应用里用 ego lite 断言关键 DOM：导航项、委托创建、
   Needs you 行、Board 五列与拖拽、List 搜索、Work Room 五个分区、Inbox 分类、
   Projects 首页、Team 角色、Library 列表。
3. 全程捕获 `window.onerror` / `unhandledrejection`，并要求 0 运行时错误；
   复扫 0 无名称表单控件、0 个小于 24×24 的按钮。
4. 截图存 `~/.dsh/workbench/evidence/ux/redesign-*.png`。

## 7. 还没实现的（对照产品文档，如实列出）

> **2026-11-19 更新：** 下表是 2026-11-18 的初版状态，其中多数条目已在本轮补齐。
> 当前仍成立的缺口见本节末尾的「仍然没做的」。

上一轮曾把其中一些写成「本次不做」，那是缩小了范围，不是文档里的决定。下面是逐项对照
后的真实状态，未完成的都列出来，不假装已交付。

| 产品文档要求 | 状态 | 说明 |
|---|---|---|
| New Work：附件 / 连接器 | 部分 | 附件已做（选文件 → 先存为草稿 → 逐个上传 → 转 ready；≤ 10 MB / 文件、≤ 20 个 / 任务、合计 ≤ 50 MB；Brief 页可预览文本、可删除）；连接器（外部来源接入）未做 |
| New Work：系统生成 Brief 与可读 Plan Summary | 未做 | 目前由用户填写标题 / 目标 / 验收项；领域层没有 Planner，硬造「AI 生成」会是假功能 |
| Deliverable Review：Markdown / PDF / DOCX / 图片 / Diff 预览、多产物切换、版本对比 | 部分 | Markdown 报告与 Diff 已可读（Diff 是结构化评审：文件栏 + hunk + 新旧行号 + 行级评论）；PDF / DOCX / 图片预览、多产物切换与版本对比未做 |
| Plan Map：画布、连线编辑、循环检测、阻塞链、自动布局 | 部分 | 有依赖列表、Blocked by / Blocking 与新增依赖命令；没有画布、删除连线与 Plan Revision/Patch |
| Board：同列手工排序（sortOrder 持久化）、泳道、Comfortable/Compact 密度、多选批量 | 未做 | 数据库没有 `sort_order` 列；筛选与 Undo 已做 |
| Board：拖到 Agent 泳道 / 拖到 Project | 未做 | 没有分配与迁移的领域命令 |
| Projects：Knowledge、Deliverables、Decisions、Team Context、项目内 New work | 未做 | Project Home 目前是 Brief / 工作 / 最近完成 |
| Team：Agent Profile 详情（模型、Provider、权限范围、成本、延迟） | 未做 | 只到角色卡片：能力、执行计数、最近工作 |
| Library：Principles、Packs、Skill 详情、启用 / 配置 / 评估 | 未做 | 只有 Skills 与 Playbooks 列表与阶段说明 |
| Inbox：Snooze、批量处理、从 Inbox 直接完成非审批决策 | 部分 | Decision 可就地回答；审批可就地批准/拒绝；无 Snooze 与批量 |
| 通知中心、全局 Activity Explorer、Advanced Technical Inspector | 部分 | 每次 run 现在有一条统一活动流（工具调用、人工指令、中断、diff 摘要），在 run 详情里可读；跨任务的全局 Activity Explorer 与 Inspector 未做 |
| 通用快捷键 N / `/` / ⌘Enter | 未做 | 只有 ⌘K、⌘J、Esc、Tab 键盘导航与 Board 的键盘移动菜单 |
| 深色主题手动切换 | 部分 | 只跟随 `prefers-color-scheme`，没有应用内切换 |
| 移动端完整管理界面 | 未做 | 640px 以下做了基础降级；文档本来也只要求 Inbox / 状态 / 批准 / 预览可用 |

### 仍然没做的（2026-11-19 复核）

| 产品文档要求 | 状态 | 为什么还没做 |
|---|---|---|
| New Work：附件 / 连接器 | 部分 | 附件已做（上传、预览、删除、进入阶段简报与可读范围）；连接器未做，不做假入口 |
| New Work：AI 生成 Brief / Plan | 未做 | 领域层没有 Planner；现有 Plan Preview 是确定性路由器的输出，界面已如实标注 |
| Deliverable：Markdown / PDF / DOCX / 图片 / Diff 富预览、版本对比 | 部分 | 文本报告与 Diff 可读、可接受 / 请求修改，Diff 可逐行评论；PDF / DOCX / 图片预览需要渲染器，版本对比未做 |
| 交付物写入路径 | 已做 | 阶段报告落盘为 artifact；用户上传的文件进内容寻址库，并物化到 `<workbenchDir>/attachments/<任务>/` 供阶段读取 |
| Board：拖到 Agent 泳道 / 拖到 Project | 未做 | 没有分配与迁移的领域命令，硬做会绕过所有权与 CAS |
| Agent 的模型 / Provider / 权限配置 | 未做（如实显示未配置） | 插件没有写入宿主模型配置的权限；界面只展示事实 |
| 全局 Activity Explorer、Advanced Inspector | 未做 | 活动流按 run 存在并在 run 详情里可读；跨任务的全局视图与 Inspector 未做 |
| 通用快捷键 N / `/` / ⌘Enter | 未做 | 现有 ⌘K、⌘J、Esc 与标签页键盘导航 |
| 移动端完整管理界面 | 部分 | 五个视口已验收，390px 可完成审阅与状态操作；复杂批量操作仍以桌面为主 |
