# Crew（v1.0）：跨品类 AI 项目团队微内核

Crew 是 DeepSeek Harness（DHS）的轻量总控与硬刹车插件。不论是**软件开发、长篇创作、音视频制作、课件画册，还是算法冲榜**，你说一句"用 crew 做 ××"，Lead 会先筛掉伪需求、验货挂载这一行真正前 10% 的手艺卡（`.team/craft.md`）、用首件真小样锁住味道，再带着团队一路做到可交付；日常微调与修 Bug 则走 `stage: hotfix` 秒级闭环。

[![一分钟看懂 crew：同一句话，两条路](media/crew-why-poster.jpg)](media/crew-why.mp4)

▶ [一分钟介绍视频](media/crew-why.mp4)

## 为什么是「微内核 + 外挂手艺卡」？

传统项目管理提示词要么**只懂管代码**（写文稿、做视频时验证刹车全盲），要么**往核心里乱塞各行各业的死规矩变成大杂烩**。Crew v1.0 把底座与手艺彻底分开：

- **内核零行业偏见，四原语通吃全品类**：在 `.team/guard.json` 用几行配置声明这个项目的核心产出是什么（`deliverables`，如 `manuscript/*.md`、`scenes/*`）、哪几件定稿锁死不许乱改（`protected`）、单文件超多少行报警（`maxLines`）、必须交哪类客观证据（`evidence`: 命令 / 真实关键帧画面 / 基线指标）。
- **外挂手艺先验货，绝不盲信水货 Skill**：本机已装 Skill 只直接复用其工具命令；审美与好坏标准一律先做含水率安检，并以**解剖 1–2 个真标杆原件 + 一线退稿/差评外行死穴**为准，过滤掉空泛形容词后落入该项目专属的 `.team/craft.md`（≤ 40 行），实战胜出还可反哺升级本机旧 Skill，永远不把 `crew` 核心搞脏。
- **首件小样锁味 + 异构换眼盲审**：带主观体验或大批量的活（长文、视频、界面）先交 1 个最小真件让你拍板锁味（写入 `protected`），后续批量推进只抓硬伤、不磨平灵气；终审优先换不同模型盲评。
- **替人代办免拷问**：不搞连环弹窗问卷地狱；遇到答案在甲方/老板/亲友脑子里的事，直接给可复制发微信的 3–5 句大白话确认清单与零成本探路方案。
- **大里程碑严谨，小热修极速（`stage: hotfix`）**：≤ 5 个文件的微调与修 Bug 支持局部快测 `fastVerify` 先收尾、提交前补一次全量 `verify`、免写交付报告，3 行回执直接交活。

## 安装

1. DHS 左栏 → 插件 → 添加插件 → 本地目录，填这个文件夹的完整路径，按提示重启 DHS。
2. 权限模式选"会询问"的那种（AI 要提交存档时会弹窗问你）。

## `.team/guard.json` 微内核原语示例

```json
{
  "verify": "node scripts/verify.mjs",
  "fastVerify": "node scripts/verify.mjs --fast",
  "deliverables": ["manuscript/*.md"],
  "protected": ["manuscript/ch001.md"],
  "maxLines": 800,
  "evidence": ["command", "visual"],
  "size": "medium",
  "audience": "non-tech",
  "mapIgnore": ["web/mockups/"]
}
```

- `verify`（必填）：完整验证命令片段；`fastVerify`（可选）：`hotfix` 轮次局部快测。
- `deliverables`（可选）：非传统代码后缀的核心产出通配路径（改动同样触发收工前 `verify` 与 `.team/map.md` 对账；普通 `README.md` 仍免检）。
- `protected`（可选）：用户已拍板锁死的首件样板或定稿路径，AI 擅改直接物理拦截。
- `maxLines`（可选）：单文件体量膨胀预警线（新文件越线或存量老文件单轮继续堆超 30 行提醒拆分）。
- `evidence`（可选）：`"command"` / `"visual"`（必交关键帧或真实画面核验记录）/ `"metric"`（必交基线对比数字）。
- `audience`（可选）：默认 `"non-tech"`；开发者自用设 `"dev"` 放宽技术术语拦截。
- `mapIgnore`（可选）：忽略进 `.team/map.md` 的目录前缀（`_spike/`、`_inspect/` 已默认跳过）。

## 硬刹车一览（只在带 `.team` 的项目生效）

| 刹车 | 触发时机 | 效果 |
|---|---|---|
| 提交审批与防伪造 | `git commit` / `git push` 或触碰授权文件 | 弹窗问你，或凭你本人建的空文件 `.team/commit-authorized` 放行（同名文件夹识别报错；AI 伪造当场删除拦截）。 |
| 定稿物理锁（`protected`） | 写入或打补丁命中 `protected` | 当场拦截，防止后续成员篡改已拍板的首件样板或定稿章节。 |
| 全品类收工验证（`deliverables`） | 改了代码或声明的核心产出未跑验证 | 收工前拉回先验证（`hotfix` 支持先跑 `fastVerify`，`git commit` 前强制核对全量 `verify`）。 |
| 对口证据门禁（`evidence`） | 成员发送"完成"回报 | 开启 `visual` 缺画面/关键帧核验、开启 `metric` 缺基线对比数据时直接退回。 |
| 单文件防膨胀（`maxLines`） | 产出文件越过体量红线堆砌 | 收工前提醒按职责拆分，防止长出几千行的巨石文件。 |
| 资产地图与状态保鲜 | 新建/删除产出文件、修改 `STATE.md` | 地图漏行或超 260 字上限、`STATE.md` 未同步状态卡时拉回修正。 |
| 改后复审与里程碑清理 | 评审后又改交付物、推进里程碑 | 未复核完拦下展示与交付（中英文交付报告本身豁免）；未清过程文件前禁派新成员。 |
| 步数、逐条打勾与大白话检查 | 60/120 步、批量打勾、弹窗与偏离 | 防长对话失忆、防无证据全打勾、防向非技术用户甩黑话（`audience: "dev"` 自动放宽）。 |

## 开发与测试

目录结构与测试说明见 [DEVELOPING.md](DEVELOPING.md)，运行 `npm test` 即可离线跑完全部测试套件。

借鉴的方法（借思路，不照抄文本）：[garrytan/gstack](https://github.com/garrytan/gstack)（MIT）、[pbakaus/impeccable](https://github.com/pbakaus/impeccable)、[DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail)（MIT）、[Yun-BaiBai/plain-to-meta](https://github.com/Yun-BaiBai/plain-to-meta)（MIT），以及 Felix Rieseberg 与 Thariq 的方法论实践。

许可证：[MIT](LICENSE)。
