/**
 * 微内核四原语故障注入自检（尺子校准）与核心文档减重校验：
 * 1. deliverables：声明文稿/分镜路径后，改 .md 正文不跑 verify 必拦，改普通 README.md 放行；
 * 2. protected：修改锁定的首件样板或定稿章节必被当场拒绝（含 write / edit / apply_patch）；
 * 3. maxLines：新文件越过行数红线提醒拆分；存量老巨石小修放行、继续大幅堆砌提醒拆分；
 * 4. evidence：visual 缺画面/关键帧核验退回，metric 缺基线对比数据退回；
 * 5. craft.md 保鲜与全仓手册总字符数严格低于重构前 v0.9 基线（79,294 字符）。
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { apply, cardPath, decideGuard, statePath } from '../lib/guard.js'
import { matchesGlob } from '../lib/freshness.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const DOC_CHECK = path.join(ROOT, 'scripts', 'doc-check.mjs')
const V09_CHAR_BASELINE = 79294

function makeSandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-mk-'))
  fs.mkdirSync(path.join(dir, '.team'), { recursive: true })
  fs.mkdirSync(path.join(dir, '.git'), { recursive: true })
  fs.writeFileSync(cardPath(dir), '# 状态卡\n')
  fs.writeFileSync(statePath(dir), '---\nstage: build\nmilestone: M1\nupdated: 2026-12-02T23:00+08:00\nwaiting: []\n---\n')
  const handlers = {}
  const guards = []
  const session = {}
  const inbox = []
  const agent = { session, inbox: { append: (target, m) => inbox.push({ target, m }) } }
  apply({
    on: (ev, fn) => { handlers[ev] = fn },
    tools: { guard: g => { guards.push(g); return () => {} } },
    workingDirectory: { get: s => (s === session ? dir : null) },
    get: name => (name === 'approval' ? { overrideOf: () => 'ask' } : undefined),
  })
  let n = 0
  async function userSays() {
    await handlers['agent/pre-step']({ agent, messages: [{ source: { kind: 'user' } }] }, async () => ({}))
  }
  async function run(name, args, { body = () => {}, exitCode = 0 } = {}) {
    const exec = { callId: `mk${++n}`, name, arguments: args, agent }
    const pre = await handlers['tools/pre-execute'](exec, async () => ({ kind: 'allow' }))
    if (pre.kind !== 'allow') return { stage: 'pre', decision: pre }
    for (const g of guards) {
      const reason = g(exec)
      if (reason) return { stage: 'guard', reason }
    }
    const result = { isError: false, value: { exitCode }, content: [] }
    await handlers['tools/execute'](exec, async () => { body(); return result })
    await handlers['tools/post-execute'](exec, result, async () => ({ kind: 'accept' }))
    return { stage: 'post' }
  }
  function tryStop() {
    const before = inbox.length
    handlers['agent/turn-stopping']({ agent, turn: 1 })
    return inbox.length > before ? inbox[inbox.length - 1].m.content[0].text : null
  }
  return { dir, userSays, run, tryStop }
}

test('matchesGlob handles wildcards, nested globs, and directory prefixes cleanly', () => {
  assert.equal(matchesGlob('manuscript/ch001.md', ['manuscript/*.md']), true)
  assert.equal(matchesGlob('README.md', ['manuscript/*.md']), false)
  assert.equal(matchesGlob('scenes/intro/shot1.html', ['scenes/**']), true)
  assert.equal(matchesGlob('web/a.js', ['web/']), true)
})

test('fault injection 1 & 2: deliverables (.md chapters trigger verify & map) and protected lock', async (t) => {
  const sb = makeSandbox()
  t.after(() => fs.rmSync(sb.dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(sb.dir, 'manuscript'), { recursive: true })
  fs.writeFileSync(path.join(sb.dir, 'manuscript', 'ch110-wall.md'), '定稿正文\n')
  fs.writeFileSync(path.join(sb.dir, '.team', 'guard.json'), JSON.stringify({
    verify: 'node scripts/verify.mjs',
    deliverables: ['manuscript/*.md'],
    protected: ['manuscript/ch110-*.md'],
  }))

  // protected 锁：write / edit / apply_patch 全拦
  assert.match(decideGuard('write', { file_path: 'manuscript/ch110-wall.md', content: '改' }, sb.dir) ?? '', /protected/)
  assert.match(decideGuard('apply_patch', { patch: '*** Begin Patch\n*** Update File: manuscript/ch110-wall.md\n*** End Patch' }, sb.dir) ?? '', /protected/)

  // 改普通 README.md → 免检放行
  await sb.userSays()
  await sb.run('write', { file_path: 'README.md', content: '# 说明\n' }, { body: () => fs.writeFileSync(path.join(sb.dir, 'README.md'), '# 说明\n') })
  assert.equal(sb.tryStop(), null)

  // 改声明为 deliverables 的 ch001.md → 必须触发地图与 verify 刹车
  await sb.userSays()
  await sb.run('write', { file_path: 'manuscript/ch001.md', content: '第一章\n' }, { body: () => fs.writeFileSync(path.join(sb.dir, 'manuscript', 'ch001.md'), '第一章\n') })
  const stopMsg = sb.tryStop() ?? ''
  assert.match(stopMsg, /verify\.mjs/, 'editing manuscript/*.md must require verify')
  assert.match(stopMsg, /资产地图|代码地图/, 'editing manuscript/*.md must require map coverage')

  fs.writeFileSync(path.join(sb.dir, '.team', 'map.md'), 'manuscript/ | 负责：正文各章 | 一起看：docs/canon.md | 被依赖：无 | 别改错：严守正典表\n')
  await sb.run('bash', { command: 'node scripts/verify.mjs' })
  assert.equal(sb.tryStop(), null)
})

test('fault injection 3: maxLines warns on new monoliths and large legacy growth, spares small hotfixes', async (t) => {
  const sb = makeSandbox()
  t.after(() => fs.rmSync(sb.dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(sb.dir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(sb.dir, '.team', 'guard.json'), JSON.stringify({ maxLines: 100 }))
  fs.writeFileSync(path.join(sb.dir, '.team', 'map.md'), 'src/ | 负责：核心逻辑 | 一起看：无 | 被依赖：无 | 别改错：无\n')

  // 存量 200 行老文件只微调 +3 行 → 不触发行数超标提醒
  const legacy = path.join(sb.dir, 'src', 'legacy.js')
  fs.writeFileSync(legacy, Array.from({ length: 200 }, (_, i) => `// line ${i}`).join('\n'))
  await sb.userSays()
  await sb.run('edit', { file_path: 'src/legacy.js', old_string: 'a', new_string: 'b' }, {
    body: () => fs.writeFileSync(legacy, Array.from({ length: 203 }, (_, i) => `// line ${i}`).join('\n')),
  })
  assert.doesNotMatch(sb.tryStop() ?? '', /100 行健康线/)

  // 存量老文件单轮继续堆砌 +40 行 → 触发拆分提醒
  await sb.userSays()
  await sb.run('edit', { file_path: 'src/legacy.js', old_string: 'a', new_string: 'b' }, {
    body: () => fs.writeFileSync(legacy, Array.from({ length: 245 }, (_, i) => `// line ${i}`).join('\n')),
  })
  assert.match(sb.tryStop() ?? '', /100 行健康线.*src\/legacy\.js/)

  // 新文件直接写到 120 行 → 提醒拆分
  const bigNew = path.join(sb.dir, 'src', 'monolith.js')
  await sb.userSays()
  await sb.run('write', { file_path: 'src/monolith.js', content: 'x' }, {
    body: () => fs.writeFileSync(bigNew, Array.from({ length: 120 }, (_, i) => `const x${i} = ${i};`).join('\n')),
  })
  assert.match(sb.tryStop() ?? '', /100 行健康线.*src\/monolith\.js/)
})

test('fault injection 4: visual and metric evidence gates reject blind completion reports', async (t) => {
  const sb = makeSandbox()
  t.after(() => fs.rmSync(sb.dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(sb.dir, 'scenes'), { recursive: true })
  fs.writeFileSync(path.join(sb.dir, '.team', 'guard.json'), JSON.stringify({
    deliverables: ['scenes/*.html'],
    evidence: ['visual'],
  }))
  fs.writeFileSync(path.join(sb.dir, '.team', 'map.md'), 'scenes/ | 负责：动画分镜 | 一起看：无 | 被依赖：无 | 别改错：无\n')

  await sb.userSays()
  await sb.run('write', { file_path: 'scenes/intro.html', content: '<div>hi</div>' }, {
    body: () => fs.writeFileSync(path.join(sb.dir, 'scenes', 'intro.html'), '<div>hi</div>'),
  })

  const blindReport = await sb.run('send_message', {
    agent: 'lead',
    message: '[任务 task-1] 完成\n结果：片头做好了\n交付：scenes/intro.html\n检查：npm run build → exit 0\n偏离：无\n未验证：无',
  })
  assert.equal(blindReport.stage, 'guard')
  assert.match(blindReport.reason, /视觉证据门禁/)

  // 假路径或写"未验证"借口同样拦截
  const fakeImgReport = await sb.run('send_message', {
    agent: 'lead',
    message: '[任务 task-1] 完成\n结果：片头做好了\n交付：scenes/intro.html\n检查：已看 .team/qa/missing.png\n偏离：无\n未验证：待会儿看',
  })
  assert.equal(fakeImgReport.stage, 'guard')
  assert.match(fakeImgReport.reason, /不存在或为空/)

  fs.mkdirSync(path.join(sb.dir, '.team', 'qa'), { recursive: true })
  const shotAbs = path.join(sb.dir, '.team', 'qa', 'intro-f1.png')
  fs.writeFileSync(shotAbs, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  // 过期旧截图（早于本次交付物修改时间 10 秒）→ 拦截
  const oldSec = (Date.now() - 10000) / 1000
  fs.utimesSync(shotAbs, oldSec, oldSec)
  const staleReport = await sb.run('send_message', {
    agent: 'lead',
    message: '[任务 task-1] 完成\n结果：片头做好了\n交付：scenes/intro.html\n检查：已抽 .team/qa/intro-f1.png\n偏离：无\n未验证：无',
  })
  assert.equal(staleReport.stage, 'guard')
  assert.match(staleReport.reason, /过期旧图/)

  // 刷新为最新截图 → 放行
  const nowSec = Date.now() / 1000
  fs.utimesSync(shotAbs, nowSec, nowSec)
  const verifiedReport = await sb.run('send_message', {
    agent: 'lead',
    message: '[任务 task-1] 完成\n结果：片头做好了\n交付：scenes/intro.html\n检查：npm run build → exit 0；已抽关键帧 .team/qa/intro-f1.png 核对字幕无遮挡\n偏离：无\n未验证：无',
  })
  assert.equal(verifiedReport.stage, 'post')

  // metric 证据门禁（孤立箭头 exit 0 不得误判通过）
  fs.writeFileSync(path.join(sb.dir, '.team', 'guard.json'), JSON.stringify({
    deliverables: ['scenes/*.html'],
    evidence: ['metric'],
  }))
  const noMetric = await sb.run('send_message', {
    agent: 'lead',
    message: '[任务 task-1] 完成\n结果：策略改好了\n检查：python scripts/verify.py -> exit 0\n偏离：无\n未验证：无',
  })
  assert.equal(noMetric.stage, 'guard')
  assert.match(noMetric.reason, /量化对比门禁/)

  const withMetric = await sb.run('send_message', {
    agent: 'lead',
    message: '[任务 task-1] 完成\n结果：策略改好了\n检查：对基线 200 局胜率 51.0% → 67.5%\n偏离：无\n未验证：无',
  })
  assert.equal(withMetric.stage, 'post')
})

test('fault injection 5: .team/craft.md is kept across milestones, capped at 40 lines, and total manual size < v0.9', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-craft-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, '.team'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'PROJECT.md'), '# P\n\n## 目的\n\n做短片。\n\n## 升级\n\n从"做短片"到"前 3 秒留人、全片零字幕穿模"。\n\n## 成功标准\n\n- [ ] 30 秒成片\n')
  fs.writeFileSync(path.join(dir, '.team', 'STATE.md'), '---\nstage: build\nmilestone: M1\nupdated: 2026-12-02T23:00+08:00\nwaiting: []\n---\n')
  fs.writeFileSync(path.join(dir, 'AGENTS.local.md'), '# 状态卡\n')
  fs.writeFileSync(path.join(dir, '.team', 'craft.md'), '# 手艺卡\n- 活标尺：样片拆解（https://example.com/benchmark） · 前 2 秒口播钩子\n')

  // --milestone 不会把 .team/craft.md 当残留过程文件报错
  const okRun = spawnSync(process.execPath, [DOC_CHECK, '--milestone', dir], { encoding: 'utf8' })
  assert.equal(okRun.status, 0, okRun.stdout)

  // craft.md 超过 40 行会被拦下
  fs.writeFileSync(path.join(dir, '.team', 'craft.md'), Array.from({ length: 45 }, (_, i) => `- 规则 ${i}`).join('\n'))
  const overRun = spawnSync(process.execPath, [DOC_CHECK, dir], { encoding: 'utf8' })
  assert.equal(overRun.status, 1)
  assert.match(overRun.stdout, /craft\.md 有 45 行，超过 40 行上限/)

  // 核验全仓手册与参考文件总字数比重构前 v0.9 更薄
  const docFiles = [path.join(ROOT, 'SKILL.md')]
  for (const sub of ['reference', 'roles', 'templates']) {
    for (const name of fs.readdirSync(path.join(ROOT, sub))) {
      if (name.endsWith('.md')) docFiles.push(path.join(ROOT, sub, name))
    }
  }
  const totalChars = docFiles.reduce((sum, f) => sum + fs.readFileSync(f, 'utf8').length, 0)
  assert.ok(totalChars < V09_CHAR_BASELINE, `expected totalChars (${totalChars}) < v0.9 baseline (${V09_CHAR_BASELINE})`)
})

test('fault injection 6: shell tamper rollback on protected files, backslash patch guard, and fastVerify anti-spoofing', async (t) => {
  const sb = makeSandbox()
  t.after(() => fs.rmSync(sb.dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(sb.dir, 'scenes'), { recursive: true })
  const hookAbs = path.join(sb.dir, 'scenes', 'hook.html')
  fs.writeFileSync(hookAbs, '<h1>Golden V2</h1>\n')
  fs.writeFileSync(path.join(sb.dir, '.team', 'guard.json'), JSON.stringify({
    verify: 'node scripts/verify.mjs',
    fastVerify: 'node scripts/verify.mjs --fast',
    deliverables: ['scenes/*.html'],
    protected: ['scenes/hook.html'],
  }))
  fs.writeFileSync(path.join(sb.dir, '.team', 'map.md'), 'scenes/ | 负责：场景 | 一起看：无 | 被依赖：无 | 别改错：无\n')

  // Windows 反斜杠 apply_patch 改受保护文件 → 事前拒绝
  assert.match(decideGuard('apply_patch', { patch: '*** Update File: scenes\\hook.html\n@@\n-a\n+b' }, sb.dir) ?? '', /定稿保护/)

  // 用 bash/pwsh 偷偷覆写受保护文件 → 事后自动回滚原字节并阻断
  await sb.userSays()
  await sb.run('bash', { command: 'echo hacked > scenes/hook.html' }, {
    body: () => fs.writeFileSync(hookAbs, 'HACKED'),
  })
  assert.equal(fs.readFileSync(hookAbs, 'utf8'), '<h1>Golden V2</h1>\n')

  // 正常阶段跑 --fast 或 echo 假命令 → 不能冒充全量 verify
  await sb.userSays()
  await sb.run('write', { file_path: 'scenes/s2.html', content: '<p>2</p>' }, {
    body: () => fs.writeFileSync(path.join(sb.dir, 'scenes', 's2.html'), '<p>2</p>'),
  })
  await sb.run('bash', { command: 'node scripts/verify.mjs --fast' })
  await sb.run('bash', { command: 'echo "node scripts/verify.mjs"' })
  assert.match(sb.tryStop() ?? '', /还没有跑通验证命令/)

  // 真正跑全量命令后放行（不过滤首件未审时，先测 dirty 已清空）
  await sb.run('bash', { command: 'node scripts/verify.mjs' })
  assert.equal(sb.tryStop(), null)
})

test('fault injection 7: doc-check blocks hallucinated benchmarks, fake skill files, and verification theater', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-antislop-'))
  const fakeSkill = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-skill-'))
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(fakeSkill, { recursive: true, force: true })
  })
  fs.mkdirSync(path.join(dir, '.team'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'scenes'), { recursive: true })
  fs.writeFileSync(path.join(fakeSkill, 'real-rule.md'), '# rule\n')
  fs.writeFileSync(path.join(dir, 'AGENTS.local.md'), '# 状态卡\n')
  fs.writeFileSync(path.join(dir, '.team', 'STATE.md'), '---\nstage: build\nmilestone: M1\nupdated: 2026-12-03T01:00+08:00\nwaiting: []\n---\n')
  fs.writeFileSync(path.join(dir, 'PROJECT.md'), '# P\n\n## 目的\n\n做短片。\n\n## 升级\n\n从"做短片"到"真画面快节奏短片"。\n\n## 成功标准\n\n- [ ] 完成\n')
  fs.writeFileSync(path.join(dir, 'scenes', 'hook.html'), '<div>v2</div>\n')
  fs.writeFileSync(path.join(dir, 'scripts', 'verify.mjs'), 'import fs from "node:fs"; const s = fs.readFileSync("scenes/hook.html", "utf8"); if (!s) process.exit(1);\n')
  fs.writeFileSync(path.join(dir, '.team', 'guard.json'), JSON.stringify({ verify: 'node scripts/verify.mjs' }))
  fs.writeFileSync(path.join(dir, '.team', 'map.md'), [
    'scenes/hook.html | 负责：首段 | 一起看：无 | 被依赖：无 | 别改错：无',
    'scripts/verify.mjs | 负责：验证 | 一起看：无 | 被依赖：无 | 别改错：无',
  ].join('\n'))
  fs.writeFileSync(path.join(dir, '.team', 'craft.md'), [
    '# 项目手艺卡',
    `- 复用工具与真源：挂载 \`${fakeSkill}\`（屏蔽 \`ghost-nonexistent.md\`）`,
    '- 活标尺（附实查出处）：对标「某虚构爆款投流短片」 · 前 3 秒切镜',
  ].join('\n'))

  const bad = spawnSync(process.execPath, [DOC_CHECK, dir], { encoding: 'utf8' })
  assert.equal(bad.status, 1)
  assert.match(bad.stdout, /引用了不存在的文件「ghost-nonexistent\.md」/)
  assert.match(bad.stdout, /假对标\/缺调研拦截/)
  assert.match(bad.stdout, /疑似剧场式假验证/)

  // 写"无外部原件"偷懒跳过联网调研 → 同样被拦截
  fs.writeFileSync(path.join(dir, '.team', 'craft.md'), [
    '# 项目手艺卡',
    `- 目标赛场与工具配比：短视频获客 · 挂载 \`${fakeSkill}\`（参考 \`real-rule.md\`）`,
    '- 活标尺（附实查出处）：无外部原件（依据：`scenes/hook.html`）',
  ].join('\n'))
  const lazy = spawnSync(process.execPath, [DOC_CHECK, dir], { encoding: 'utf8' })
  assert.equal(lazy.status, 1)
  assert.match(lazy.stdout, /偷懒免调拦截/)

  // 附上联网深调真实 URL + 真实进程执行后全绿通过
  fs.writeFileSync(path.join(dir, 'scripts', 'verify.mjs'), 'import { spawnSync } from "node:child_process"; spawnSync(process.execPath, ["-e", "process.exit(0)"]);\n')
  fs.writeFileSync(path.join(dir, '.team', 'craft.md'), [
    '# 项目手艺卡',
    `- 目标赛场与工具配比：短视频获客 · 挂载 \`${fakeSkill}\`（参考 \`real-rule.md\`）`,
    '- 活标尺（附实查出处）：行业爆款拆解（https://example.com/douyin-b2b-breakdown） · 前 2 秒真人口播痛点钩子 + 真机实录',
  ].join('\n'))
  const good = spawnSync(process.execPath, [DOC_CHECK, dir], { encoding: 'utf8' })
  assert.equal(good.status, 0, good.stdout)
})
