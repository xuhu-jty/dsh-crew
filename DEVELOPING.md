# 开发 crew

给改这个插件的人看。用户说明在 [README.md](README.md)，Lead 的工作方法在 [SKILL.md](SKILL.md)。

## 目录

```
SKILL.md                    Lead 手册：铁律、按需定编制、找未知、上下文纪律、触发表、阶段
reference/                  到触发点才读的细节：resume / hotfix / intake / planning /
                            foundation / team-ops / gates / changes / docs-and-retro / blind-spots
roles/*.md                  角色合同（只按流程职责）：勘察、方案评审、实现、评审
templates/*.md              状态卡、STATE.md、PROJECT.md、任务卡、成员 brief、交接单、交付报告
scripts/doc-check.mjs       文档检查（里程碑关卡与膨胀防线）；--confirm 记下需求确认指纹
lib/guard.js                硬刹车与 skill 注册入口（纯 Host 插件，无前端面板）
lib/skill.js                注册 crew skill（资源目录 = 插件目录）
lib/reports.js              成员交接回报解析（供偏离大白话检查使用）
lib/state.js                STATE.md 文件头解析与大白话检查（刹车和文档检查共用）
lib/freshness.js            代码地图对账（含目录行、mapIgnore、单行长度上限）与过程文件清理检查
lib/requirements.js         PROJECT.md 需求五节指纹与升级行提取
test/                       离线单测套件（不启动 DHS、不调模型）
media/                      介绍视频与封面
```

## 测试

```
npm test
```

全部离线：硬刹车（提交审批、同名目录防误判、授权防伪造、收工前验证与 `apply_patch` 文档豁免、`hotfix` 与 `fastVerify`、状态卡与文件头、步数提醒、代码地图目录覆盖与 `mapIgnore`、里程碑推进清理、中英文交付报告豁免与改后复审、从不询问提醒、逐条打勾、弹窗与偏离大白话检查及 `audience: "dev"` 开关）、需求指纹、成员回报解析、skill 注册、`doc-check.mjs`（含 `map.md` 单行膨胀与业务待定词防误杀）。

## 依赖的 DHS 接口（0.2.2-rc.3）

- 刹车：`tools/pre-execute`、`ctx.tools.guard`、`tools/execute`、`tools/post-execute`、`agent/pre-step`、`agent/turn-stopping`、`ctx.workingDirectory`、`approval`；派成员的工具名 `subagent` / `subagent_fork`。
- skill：`ctx.skills.registerProvider`（资源目录 = 插件目录）。

## 看真实用量

DHS 把每段对话的用量存在 `~/.dsh/storages/session_projcache/sessions/<会话 id>.json` 的 `record.rows.tokenUsage.val.totals`（`uncachedInputTokens`、`cacheReadTokens`、`outputTokens`），`record.identity.cwd` 是项目目录。复盘编制时按项目目录汇总即可。
