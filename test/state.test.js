/**
 * Tests for `.team/STATE.md` header parsing and validation (`lib/state.js`).
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { checkStateHeader, jargonIn, parseStateHeader, STAGES } from '../lib/state.js'

const FIXTURES = [
  '---\nstage: design\nmilestone: M0\nupdated: 2026-11-16T20:00-08:00\nwaiting:\n  - accept: 看看第一阶段的成果\n  - authorize: 允许第一次存档\n---\n# s\n',
  '---\nstage: build\nmilestone: M1\nupdated: 2026-11-16T20:00Z\nwaiting: []\n---\n# s\n',
  '---\r\nstage: hotfix\r\nmilestone: M8\r\nupdated: 2026-12-02T20:00+08:00\r\nwaiting: []\r\n---\r\n',
  '---\nstage: plan\nwaiting:\n  - approve: 未知类型\n  - act: 你去开开关\n---\n',
  '---\nstage: coding\nmilestone: 1\n---\n',
  '# 没有文件头\n- 当前阶段：M0\n',
  '',
  '---\nstage: build\nmilestone: M1\nupdated: 2026-11-17T08:00-08:00\nconfirmed: 2026-11-17 9f3a2c1b\nwaiting: []\n---\n',
  '---\nstage: build\nmilestone: M1\nupdated: 2026-11-17T08:00-08:00\nconfirmed: none\nwaiting: []\n---\n',
]

test('STAGES includes hotfix and parses CRLF headers cleanly', () => {
  assert.ok(STAGES.includes('hotfix'))
  const parsed = parseStateHeader(FIXTURES[2])
  assert.equal(parsed.ok, true)
  assert.equal(parsed.stage, 'hotfix')
  assert.equal(parsed.milestone, 'M8')
  assert.deepEqual(checkStateHeader(FIXTURES[2]), [])
})

test('the confirmed field: date + fingerprint, none, or a plain-Chinese problem', () => {
  assert.deepEqual(checkStateHeader(FIXTURES[7]), [])
  assert.deepEqual(checkStateHeader(FIXTURES[8]), [])
  assert.deepEqual(parseStateHeader(FIXTURES[7]).confirmed, { date: '2026-11-17', fingerprint: '9f3a2c1b' })
  assert.equal(parseStateHeader(FIXTURES[8]).confirmed, null)
  assert.equal(parseStateHeader(FIXTURES[1]).confirmed, null)
  const bad = checkStateHeader('---\nstage: build\nmilestone: M1\nupdated: 2026-11-17T08:00Z\nconfirmed: yesterday\nwaiting: []\n---\n')
  assert.equal(bad.length, 1)
  assert.match(bad[0], /--confirm/)
})

test('strict check passes valid headers and explains each problem', () => {
  assert.deepEqual(checkStateHeader(FIXTURES[0]), [])
  assert.deepEqual(checkStateHeader(FIXTURES[1]), [])
  assert.match(checkStateHeader(FIXTURES[5])[0], /缺少文件头/)
  const bad = checkStateHeader('---\nstage: coding\nmilestone: 1\nupdated: 2026-11-16 20:00\nwaiting:\n  - approve: 允许提交\n  - accept: <一句大白话>\n---\n')
  assert.equal(bad.length, 5)
  for (const fragment of ['approve', '没写内容', 'coding', 'milestone', '时区']) assert.ok(bad.some(p => p.includes(fragment)), fragment)
  assert.ok(checkStateHeader('---\nstage: plan\nmilestone: none\nupdated: 2026-11-16T20:00+08:00\n---\n').some(p => p.includes('缺少 waiting')))
})

test('waiting sentences must read plainly by default, and allowJargon relaxes it for dev audience', () => {
  for (const plain of ['打开网页试一遍记账流程', '允许把这一批改动存档', '在 DHS 里打开团队协作开关', '选界面方向：A 简洁 / B 卡片']) assert.deepEqual(jargonIn(plain), [], plain)
  assert.deepEqual(jargonIn('看一下 PROJECT.md 前五节'), ['文件名'])
  assert.deepEqual(jargonIn('确认 task-3 的结果'), ['任务编号'])
  assert.deepEqual(jargonIn('运行 `npm test`'), ['代码引号'])
  assert.deepEqual(jargonIn('看 D:\\dsh\\harness 里的结果'), ['路径'])
  assert.deepEqual(jargonIn('看 ./src/app 里的结果'), ['路径'])
  assert.deepEqual(jargonIn('用 --confirm 记下'), ['命令参数'])
  const headerWithFile = '---\nstage: build\nmilestone: M1\nupdated: 2026-11-17T08:00+08:00\nwaiting:\n  - accept: 看一下 PROJECT.md 前五节\n---\n'
  const problems = checkStateHeader(headerWithFile)
  assert.equal(problems.length, 1)
  assert.match(problems[0], /看不懂.*文件名/)
  assert.deepEqual(checkStateHeader(headerWithFile, { allowJargon: true }), [])
})
