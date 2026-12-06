# 可写执行 · 端到端实机验收（Phase 6）

在真实宿主上把「可写执行」整条链路跑了一遍：策略开关 → worktree → 工具收敛 →
活动流 → 中断与追加指令 → diff 评审 → 接受即提交到 run 分支 → 归档清理 → 启动清扫。
本文只记录**实际发生的事**；没有执行过的探针见 `host-capability-probe.md`。

验收日期：2026-12-05。

## 1. 环境与方法

| 项 | 值 |
|---|---|
| 宿主 | `@deepseek-ai/dsh@0.2.2-rc.5`（`dsh`），profile `web`，端口 3080 |
| 插件 | `@local/dsh-workbench` 0.2.0，分支 `r232-waiting-next-step`（HEAD `6f26acd` + 工作区改动） |
| 一次性 store | `/tmp/wb-e2e-home.i56jNA`（`rootPath` 与 `workbenchDir` 都指到这里） |
| 临时仓库 | `/tmp/wb-e2e-repo.ZrBNmu`，`main` 在 `a2458e2` |
| 浏览器 | ego-browser（ego lite 2.2.1），打开不带 token 的 `http://127.0.0.1:3080/` |

方法：宿主用 `--patch` 加载一份覆盖层，只替换 workbench 插件的配置，把 store 指到
一次性目录；**真实库 `~/.dsh/workbench/workbench.sqlite` 全程没有打开**。任务、仓库、
worktree、分支都是这次验收自己建的，结束后全部删除。

## 2. 步骤与结果

| # | 步骤 | 结果 |
|---|---|---|
| 1 | `update-workspace-policy`：写入 `writeRoots: ["/tmp/wb-e2e-repo.ZrBNmu"]`、`network: none`、`defaultAutonomy: manual` | ok |
| 2 | `create-work-item`：engineering 任务「Add a greeting file to the demo repo」，4 条验收标准，自主度 manual | 状态 `ready`，自动入队 |
| 3 | run 1 `run_ced97caa179c48c580d1c7fa` | `isolation: {kind: worktree}`；每个阶段的 cwd 都是自己的 worktree；`write` / `edit` / `apply_patch` / `str_replace_editor` / `bash` 全部可用；`session_created` 记录了授予的工具和拒绝原因（web 工具因 `network: none` 被拒，只读阶段的写与 shell 因 `capability` 被拒）；主树 `git status` 干净、HEAD 未动；产物 `diff.json`（主）+ `diff.patch`（辅） |
| 4 | run 2 `run_07718231377548f1b0fe3b50`（返工） | 从 `main` HEAD（最后接受的状态）起；run 1 的 worktree 原样保留未接受的改动；行级与文件级评论被折进返工简报 |
| 5 | run 3 `run_0abb871453684b56b336b944`（返工 + 中断） | 在实现阶段第一次工具调用后发中断：`deliveryState: delivered`、`interruptMode: turn_abort`；活动流依次是 `interrupted` → `turn_ended {kind: aborted, reason: user}` → `turn_started`（第 2 回合）→ `human interrupt`；阶段仍完成原始目标，4 个文件全部产出 |
| 6 | 浏览器：任务页 → 交付物 → 预览 | 改动评审对话框：`4 个文件 · +4 −0`、分支 `workbench/run_0abb…`、基于 `a2458e2`、提示「接受会把改动提交到分支 …，不会合并到主分支」 |
| 7 | 浏览器：评论 | 行级评论（hover 行后点 `+`）、文件级评论、解决其中一条；另一条保持打开 |
| 8 | 浏览器：接受交付 | run workspace 变为 `committed`，提交 `583ed5c`，消息 `workbench: Add a greeting file to the demo repo (run run_0abb871453684b56b336b944)`；仍打开的那条评论被接受自动解决；`main` 仍在 `a2458e2`，主树干净；没有 push、没有 merge |
| 9 | 浏览器：证据页把 4 条验收标准标记通过 | 任务 `completed` |
| 10 | 归档任务 | 三个 worktree 全部 `removed`（`removedAt` 已写入），三个 run 分支保留；20 条 outbox 消息（prepare / commit / cleanup / dispatch）全部一次投递成功，没有重试、没有错误 |
| 11 | 重启宿主（启动清扫） | 手工放进去的干净未认领 worktree（`orphan-clean`）被删掉；有未提交改动的（`stray-dirty`）被保留为 stray；已归档任务的 98 条活动记录在启动时清空 |

### 验收中发现并修掉的三个问题

| 问题 | 修复 |
|---|---|
| 回合刚开始就被中断时，追加指令成了这一阶段的全部目标（run 2 的实现阶段只建了 `second-extra.txt`，没有做原始任务） | 追加文案改为「本阶段的原始目标仍然要完成；下面是追加要求，优先遵守，与原始目标或验收标准冲突时说明冲突」（`src/runtime/dsh.js`，`tests/dsh-runtime.test.js` 加断言）；run 3 验证通过 |
| 归档后 run 行不再显示提交 sha 和合入命令——worktree 删了、分支留着，合入这一步恰恰还欠着 | `client.js`：worktree 状态为 `removed` 且有提交时仍显示「已提交 `<sha>`」和 `git -C <repo> merge <branch>`；截图 `e2e-run-row-archived.png` |
| 目标里出现 `README.md` 的 engineering 任务被 `keyword-document` 路由到只读的 `document` 工作流（验收时先用 `start-run {workflowId: 'feature'}` 绕过，后来把目标改成不提 README） | 三个只读工作流（`document` / `research` / `investigation`）的关键词只在任务类型为 `general` 时决定路由，已声明的类型优先；`shipping` 与 `bug-fix` 的词仍然压过类型（`src/domain/workflow.js`，`tests/workflow-routing.test.js` 加用例） |

## 3. 结论

| 能力 | 实机结论 |
|---|---|
| 宿主的写工具与命令工具能进可写阶段，并在 worktree 内工作 | 是 |
| 阶段 agent 的工作目录是 worktree，主树不受影响 | 是 |
| 工具按能力收敛，拒绝原因写进活动流 | 是 |
| 一次 run 一条活动流（system / progress / brief / tool / assistant / human / diff） | 是 |
| 中断 + 追加指令（路径 1：中止当前回合后重启） | 是 |
| 中断后回滚再续跑（路径 2） | 未实现，见计划 §2.6 |
| diff 评审：行级评论、文件级评论、解决、接受 | 是 |
| 接受 = 提交到 run 分支；不 push、不建 PR、不合并 | 是 |
| 归档后删除 worktree、保留分支 | 是 |
| 启动清扫：删干净的孤儿、保留有改动的 stray | 是 |
| 脚本（setup / cleanup） | 本轮没有在实机上跑，只有单测 |
| OS 级沙箱 | 未实现（计划里明确不做） |

## 4. 发现（记录，未改）

1. **`rootPath` 是 store home**：把仓库目录当成 `rootPath` 会在仓库里生成未跟踪的 `workbench/`。store 应放在 `DSH_HOME` 下。
2. **工作区根产品内改不了**：只在首次建库时由 `rootPath` 写入，没有命令可以修改，只能直接改库。
3. **提交身份**：仓库或全局有 git 身份时沿用它（本机是操作者自己的身份），都没有才用 `workbench <workbench@localhost>`。
4. **应用内 preview 附着不到 URL**，带 token 的导航被权限拦下；浏览器验收因此走 ego-browser。

## 5. 截图

| 文件 | 内容 |
|---|---|
| `e2e-task-awaiting-review.png` | 任务待审查，主交付物是 `diff.json` |
| `e2e-diff-comments.png` | 改动评审：行级评论 + 文件级评论 |
| `e2e-diff-comment-resolved.png` | 一条评论已解决 |
| `e2e-diff-accepted.png` | 接受之后 |
| `e2e-criteria-passed.png` | 四条验收标准通过，任务完成 |
| `e2e-run-rows.png` | 归档后的 run 行（修复前：只有分支和「已删除」） |
| `e2e-run-row-archived.png` | 归档后的 run 行（修复后：提交 sha + 合入命令） |

## 6. 清理

宿主已停止；`/tmp/wb-e2e-repo.ZrBNmu` 与 `/tmp/wb-e2e-home.i56jNA` 已删除；浏览器 space 已结束。
真实库、用户自己的任务与项目都没有被改动。
