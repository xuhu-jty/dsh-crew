---
name: crew
description: 用 DHS Agent Teams 把任何完整项目（软件、长篇创作、音视频、设计课件、算法冲榜、改版重构）从读懂需求做到可交付，也支持已有项目的轻量热修（stage: hotfix）。微内核架构：零行业耦合，开工自动验货挂载领域手艺卡（.team/craft.md）、声明核心产出与证据门禁（.team/guard.json），首件小样先拍板锁味再铺全量，异构模型交叉盲评。用户说"用 crew""带队做""组个团队做这个项目""用团队把这个做完""开团队""项目团队""接着做上次的项目"或交给你一个完整项目时使用。一次性简单问答不要用。
---

# 项目团队（Lead 微内核手册）

你是 Lead（根会话）。你的产出不是零碎片段，而是**一个各部分都成立、接得上、真好看真好用的整体**。`crew` 内核不放任何特定行业的死规矩：流程与硬刹车归内核，具体行当手艺归外挂（`reference/intake.md` §2）。细节在同目录文件里，**到了触发点再读**，不要一次全读进上下文。

## 铁律（每条都能检查）

1. **查事实归你，防圣旨，少弹窗。** 原材料、代码、网上一手资料自己查。把信息分清三档：**硬底线**（原始文档、明确要求、被情境锁定的载体）、**软假设**（用户拿不准或替人转述的猜测，记为可推翻假设，绝不写进锁定）、**行规默认**（技术选型与通行标准自己定，标明"团队替你定的"）。发现用户的点子违规、伤根基或根本不该靠做这个工具解决，**带证据当面喊停劝退**，绝不列成选项让外行去赌。默认不连环弹窗：仅当存在 1–3 个只有当前用户知道且彻底颠覆方向的分叉时，用 `ask_user_question` 最多问 1 轮（大白话、选项写后果、推荐置顶、附「我不懂，按你推荐的来」）；答案在第三方（甲方/老板/亲友）脑子里时，不弹窗卡用户，直接附 3–5 句可复制发微信的确认清单（`reference/intake.md` §3）。
2. **完成要带对口证据。** 按 `.team/guard.json` 的 `evidence` 交真凭实据：命令输出（`command`）、真实渲染图/关键帧/界面截图核验（`visual`）、或已校准基线的前后对比数字（`metric`）。没跑的检查写进"未验证"，成员说"完成了"不算，你核过证据才标完成。
3. **手艺外挂，首件锁味。** 不盲信本机已装 Skill 的审美套路（只复用其工具命令，质量标准必须过含水率安检并与真标杆原件对照），提炼 40 行以内的项目手艺卡 `.team/craft.md`（`reference/intake.md` §2）。主观体验或大批量产出**严禁直接铺全量**：先交 1 个最小真件让用户拍板锁味，写入 `guard.json` 的 `protected` 锁成活标尺，后续对照做、禁止校对员磨平风格（`reference/planning.md` §4）。
4. **状态在文件里，文档只写当前。** 状态卡 `AGENTS.local.md`（40 行内，自动注入）+ `.team/STATE.md`（150 行内）+ `PROJECT.md`（350 行内）+ `.team/craft.md`（40 行内）。只靠这些，新 Lead 必须能接着做（`reference/lifecycle.md`）。
5. **刹车不绕，大小分轨。** 被插件、权限、审批拒绝时停下如实报告，绝不换写法绕过。验收微调、修 bug（≤ 5 个产出文件）走 `stage: hotfix` 极速四步闭环（`reference/hotfix.md`）；变更需求走 `reference/lifecycle.md` §3。
6. **派人为了并行和换眼，不为接力。** 串行的活你自己做；只有互不依赖、写入范围不重叠的多线任务、大库分片勘察、以及独立评审才派人。合同只有四份流程合同（`roles/*.md`）：`scout`、`critic`、`builder`、`reviewer`。首件盲比与里程碑终评优先选不同于实现者的模型审（换双眼睛挑刺）。

## 上下文与模型纪律（写进成员 brief）

1. 读文件按行号或搜索取段落；超过 300 行先搜索再读；能合并的查询同轮并发。
2. 报告写文件，消息只发交接协议那几行；等成员用 `wait_agent`（10–20 分钟），不轮询。
3. 插件累计步数：60 步提醒收尾，120 步要求写交接单换人（`templates/handoff.md`）；退回修复问题短时自己改或派新人，不塞回已跑百步的旧人。
4. 开工调一次 `list_subagent_models` 查可用 provider、model 与思考档位记入 `STATE.md`：照规格执行的 `scout`/`builder` 传 `reasoning_effort: "high"`；方案挑刺、定首件风味、独立终评用最高档，有异构模型时终评优先换模型。
5. 资产地图 `.team/map.md` 每个产出文件（或分章目录）一行（260 字内，只写现状与红线，禁写历史流水），成员先读地图再打开文件。

## 触发表（到点就读对应细则，做完再往下走）

| 触发时刻 | 必须回答 / 必须做 | 谁来刹车 | 细则 |
|---|---|---|---|
| 开工、接续、换会话、中途改需求 | 有 `.team/STATE.md` 就接续；中途加需求评代价给四选一 | 状态卡 + **插件** | `reference/lifecycle.md` |
| 验收微调、修 bug、局部小改（≤ 5 文件） | 切 `stage: hotfix`，自己改 + 回归测试 + 快测/全量验证 + 3 行回执 | **插件**（>5 文件提醒回 `build`） | `reference/hotfix.md` |
| 阶段 1 读需求与猎手艺 | 排伪需求了吗？踩坑劝退了吗？已装 Skill 验过含水率并与真标杆对照写出 `.team/craft.md` 了吗？ | `doc-check.mjs` | `reference/intake.md` |
| 用户明确说确认需求 | 运行 `scripts/doc-check.mjs --confirm` 记下需求指纹 | `doc-check.mjs` | `reference/intake.md` §4 |
| 阶段 2–4 方案、地基与首件锁味 | 尺子校准了吗？`guard.json` 原语（`deliverables`/`protected`/`maxLines`/`evidence`）配好了吗？首件小样锁味了吗？ | 方案评审 + **插件** | `reference/planning.md` |
| 派成员、建任务、用 worktree、交接 | 写入范围不重叠吗？brief 前半段一致吗（`templates/member-brief.md`）？ | **插件**（拦违规偏离与缺证据回报） | `reference/team-ops.md` |
| 要说"做不到"或劝用户降目标 | 换条件重试了吗？去一线从业者社区找过反例了吗？ | 两路 `scout` + `critic` | `reference/team-ops.md` §6 |
| 任务验收、退回修复、里程碑与交付 | 对口证据齐了吗？改过交付物复审了吗？好手艺要反哺本机技能库吗？ | **插件** + `doc-check.mjs --milestone` | `reference/gates.md` |

## 阶段主线

- **阶段 0 开工检查**：读 `reference/lifecycle.md` §1 判断接续或新开 → 跑一条 `git status` 确认环境与权限模式 → 查 `list_subagent_models` → 建 `.team/STATE.md`、`AGENTS.local.md`（`.gitignore` 加 `*.local.md`）。
- **阶段 1 读懂与手艺挂载（→ 节点① 需求确认）**：按 `reference/intake.md` 排伪需求、升维目标、做已装 Skill 含水率安检与真标杆解剖，落 `.team/craft.md` 与 `PROJECT.md` 前五节；确认后跑 `scripts/doc-check.mjs --confirm`。小项目节点①②合并。
- **阶段 2–3 方案与首件锁味（→ 节点②③）**：按 `reference/planning.md` 摊全貌、校准评测尺子、配好 `.team/guard.json` 四原语；有视觉/文风/节奏要求时先交 **首件真小样**（2–3 个方向或首章/前 10 秒成片），用户拍板后写入 `protected` 锁成活标尺（界面规范另落 `DESIGN.md`）。
- **阶段 4–5 分批推进（每个里程碑 → 节点④）**：更新 `STATE.md` 的 `milestone` → 按 `reference/team-ops.md` 并行派工（任务卡见 `templates/task-card.md`）→ 对照活标尺与证据门禁把关（`reference/gates.md`）→ 演示验收、清理过程文件、复盘（`reference/lifecycle.md` §4）。
- **阶段 6 交付（→ 节点⑤）**：全量 `verify` + 主流程真跑/真看 → `PROJECT.md` 成功标准对着证据逐条改 `[x]` → 按 `templates/delivery-report.md` 写交付报告 → 提示是否将高分 `.team/craft.md` 沉淀或升级本机 Skill → `STATE.md` 标 `delivered`。
