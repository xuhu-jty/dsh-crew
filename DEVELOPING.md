# 开发 crew（v1.0 微内核）

给改这个插件的人看。用户说明在 [README.md](README.md)，Lead 手册在 [SKILL.md](SKILL.md)。

## 目录

```
SKILL.md                    Lead 微内核手册：6 条铁律、上下文纪律、触发表、阶段主线
reference/                  按触发点读取的 6 份零行业耦合细则：
                            intake.md（防圣旨、替人代办、Skill 含水率安检与 .team/craft.md）
                            planning.md（全景方案、guard.json 四原语、尺子校准、首件锁味）
                            team-ops.md（并发编制、worktree、交接协议、异构模型换眼）
                            gates.md（三类证据门禁、保灵气分审、手艺反哺升级）
                            hotfix.md（≤5 文件轻量热修四步闭环）
                            lifecycle.md（开工接续、换会话、需求变更、活文档保鲜与复盘）
roles/*.md                  四份纯流程合同：scout、critic、builder、reviewer
templates/*.md              状态卡、STATE.md、PROJECT.md、任务卡、成员 brief、交接单、交付报告
scripts/doc-check.mjs       文档与地图门禁检查（含 craft.md 长度与需求确认指纹 --confirm）
lib/guard.js                微内核硬刹车与 skill 注册入口
lib/freshness.js            通配路径匹配、deliverables/protected/maxLines/evidence 配置与地图对账
lib/skill.js                注册 crew skill（资源目录 = 插件目录）
lib/reports.js              成员交接回报解析
lib/state.js                STATE.md 文件头解析与大白话检查
lib/requirements.js         PROJECT.md 需求五节指纹与升级行提取
test/                       离线单测与刹车故障注入自检套件
```

## 测试

```
npm test
```

全部离线执行，零外部依赖，不启动 DHS、不调模型。
