# 重构验收 · 端到端实机走查（2026-12-06）

重构（`docs/REFACTOR_IMPLEMENTATION_PLAN.md` 的阶段 0–4、轨道 B 前端、轨道 C 方法包）完成后，
在真实宿主上把整条链路又跑了一遍，并把前端的每个页面走了一遍。本文只记录**实际发生的事**。

## 1. 环境与方法

| 项 | 值 |
|---|---|
| 宿主 | `@deepseek-ai/dsh@0.2.2-rc.5`（`dsh`），profile `web`，端口 3080 |
| 插件 | `@local/dsh-workbench` 0.2.0，分支 `r232-waiting-next-step`（HEAD `fbff2bc` + 工作区改动） |
| 一次性 store | `/tmp/wb-e2e.RCbZrK`（`rootPath`、`workbenchDir`、`dbPath`、`worktreesDir` 都指到这里） |
| 临时仓库 | `/tmp/wb-e2e.RCbZrK/repo`，`main` 在 `303b26a`，本地身份 `Workbench E2E <workbench-e2e@localhost>` |
| 运行时 | `dsh`（真实模型）；独立审核模型走宿主配置的跨模型路由 |
| 浏览器 | ego-browser（ego lite 2.2.1），打开不带 token 的 `http://127.0.0.1:3080/` |

方法：宿主用 `--patch` 加载一份覆盖层，只替换 workbench 插件的配置，把 store 指到一次性目录；
**真实库 `~/.dsh/workbench/workbench.sqlite` 全程没有打开**。任务、仓库、worktree、分支都是这次验收
自己建的，结束后全部删除。

## 2. 页面走查

| 截图 | 内容 |
|---|---|
| `walk-1-brief.png` | 任务 Brief 房间 |
| `walk-2-progress.png` | 进展房间：run 行与阶段 |
| `walk-3-deliverables.png` | 交付物房间 |
| `walk-4-evidence.png` | 证据房间：验收标准与判定 |
| `walk-5-plan.png` | 计划房间 |
| `walk-kbd-1-tabs.png` | 键盘在房间标签之间移动 |
| `walk-kbd-2-palette.png` | `⌘K` 命令面板 |
| `walk-6-library-methods.png` | 能力库 · 方法库：22 个剧本按阶段列出 |
| `walk-7-library-method.png` | 展开阅读一个剧本 |
| `walk-8-diff-review.png` | 改动评审 |
| `walk-9-diff-comments.png` | 行级评论与文件级评论 |
| `walk-10-rework-diff.png` | 返工 run 的改动评审 |
| `walk-11-commit-failed.png` | `commit_failed` 的 run 行：错误、「重试提交」、「放弃并删除」 |
| `walk-12-commit-retried.png` | 「重试提交」成功之后 |
| `walk-13-integrity.png` | 设置页的完整性检查：`数据库完整（integrity_check: ok）` |

## 3. 端到端链路

| # | 步骤 | 结果 |
|---|---|---|
| 1 | 工作区策略：`writeRoots: ["/tmp/wb-e2e.RCbZrK/repo"]`、`network: none`、`defaultAutonomy: manual`、`scripts.setup` / `scripts.cleanup`（各一行 `echo … $WORKBENCH_BRANCH`） | ok |
| 2 | 浏览器新建任务 1「Add a greeting file to the demo repo」（engineering，manual；3 条验收标准由 brief 起草） | `ready`，自动入队 |
| 3 | run 1 `run_7e94de6c0e0e46df86baaa29`：`feature` v2，4 个阶段（plan / implement / self-check / handoff），worktree + setup 脚本 | `completed`；自动审核建议 ac_2 未通过（按字节严格读：结尾 LF → 26 字节），建议不落判定 |
| 4 | 改动评审：行级评论 + 文件级评论，解决一条，「要求修改」 | 任务 `in_progress`；评论折进下一条指令「人工要求修改：…」；**没有自动起 run** |
| 5 | 进展房间点「启动运行」→ run 2 `run_8dc41325341b4a67a6b5e5fd`；run 运行中发中断「写完后运行 cat GREETING.md 自查：文件里只能有这一行。」 | 两条指令都是 `delivered`：排队的那条在 run 2 第一个阶段被消费，中断的那条以 `turn_abort` 送达 |
| 6 | 接受 run 2 的交付 | 提交被 pre-commit 钩子拒了一次，outbox 自动重试后提交 `d085224`；自动审核三条全部建议通过 |
| 7 | 浏览器新建任务 2「Add a second note file to the demo repo」（4 条验收标准）→ run 3 `run_46f7974420b54612843de9d3` | `completed` |
| 8 | 接受 run 3 的交付前，在 worktree 里改了 `SECOND.md` | 提交被拒：`the worktree changed after the review: it holds tree b0b30361…, the reviewed tree is 0745c7db…`；outbox 标 `skipped`（永久错误，不重试）；run 进入 `commit_failed` |
| 9 | 把文件改回去，点「重试提交」 | 提交 `28c102e`，tree 是评审时的 `0745c7db…` |
| 10 | 证据房间把两个任务的标准逐条标记通过 | 两个任务各自在最后一条通过时自动 `completed`（交付物已被接受） |
| 11 | 归档两个任务（状态选「已归档」+ 确认对话框） | 三个 worktree 全部 `removed`，三个分支保留；cleanup 脚本三次都跑了 |
| 12 | 重启宿主 | schema v12；`orphan-clean` 被删、`stray-dirty` 保留为 stray；两个任务仍归档；已归档 run 的活动流清空（0 条）；运行时 `dsh` 可用；完整性 ok |
| 13 | 重启后的宿主上，用 HTTP 对已归档任务补判定、应用自动审核 | `verify-criterion` → 409 `task_closed`；`apply-auto-review` → 409 `task_not_in_review`；`auto-review {apply:true}` → 400；`reopen-work-item` → 409。已归档任务的判定没有被改写 |

Outbox 汇总（全部一次投递，除非另注）：`assignment.dispatch` 14、`workspace.prepare` 3、
`workspace.cleanup` 3、`workspace.commit` 2（其中一条第 2 次尝试成功）+ 1 `skipped`。没有 `failed`。

## 4. 结论

| 能力 | 实机结论 |
|---|---|
| 五个房间、键盘切换、`⌘K` 面板、`⌘J` 新建 | 是 |
| 方法库：22 个剧本按阶段列出，可原地展开阅读 | 是 |
| diff 评审：行级 / 文件级评论、解决、要求修改 | 是 |
| 中断 + 追加指令 | 是（`turn_abort`） |
| 接受 = 提交到 run 分支；不 push、不合并 | 是 |
| 提交被钩子拒绝 → outbox 自动重试 | 是 |
| 评审后 worktree 被改动 → 不提交、`commit_failed`、手动重试成功 | 是 |
| 最后一条标准通过 → 自动完成 → 归档（确认对话框） | 是 |
| 归档清理：删 worktree、留分支、跑 cleanup 脚本 | 是 |
| 启动清扫：删干净孤儿、留有改动的 stray | 是 |
| 已关闭的任务拒绝补判定与自动审核 | 是 |
| OS 级沙箱 | 未实现（计划里明确不做） |

## 5. 发现（记录，未改）

1. **要求修改不会自动起 run。** 任务回到 `in_progress`，run 要在进展房间点「启动运行」。
2. **自动审核对「恰为一行」按字节严格判定。** run 1 的建议是 ac_2 未通过（结尾 LF 算 26 字节），
   人判通过后任务完成。建议从不落判定，这是设计。
3. **没有 restore 的界面。** `POST /commands/restore` 只有 API。
4. **`pruneOutbox` 没有路由，也没有定时器调用。**

## 6. 清理

宿主已停止；`/tmp/wb-e2e.RCbZrK` 与本次用到的临时文件已删除；浏览器 space 已结束。
真实库、用户自己的任务与项目都没有被改动。
