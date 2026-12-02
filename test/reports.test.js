/**
 * Offline tests for member hand-over report parsing (`lib/reports.js`).
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { parseReport } from '../lib/reports.js'

const fixed = [
  '[任务 task-12] 完成',
  '结果：插件装进测试环境，三项验证都通过',
  '交付：.team/poc-evidence.md；lib/guard.js',
  '检查：pwsh -File verify.ps1 → exit 0，27/27',
  '文档：README.md',
  '未验证：正式 DHS 里没装',
  '遗留：无',
].join('\n')

test('the format documented in reference/team-ops.md is exactly what the parser reads', async () => {
  const { readFileSync } = await import('node:fs')
  const doc = readFileSync(new URL('../reference/team-ops.md', import.meta.url), 'utf8')
  const block = /## 交接协议[\s\S]*?```\r?\n([\s\S]*?)```/u.exec(doc)?.[1]
  assert.ok(block, 'team-ops.md keeps one fenced example of the hand-over format')
  const example = block.replace('完成 / 阻塞 / 需要决定', '完成').replace('task-N', 'task-1')
  const report = parseReport(example)
  for (const field of ['result', 'output', 'checks', 'deviation', 'docs', 'unverified', 'leftover']) {
    assert.ok(report[field], `documented label for ${field} is parsed`)
  }
})

test('parses the fixed crew hand-over format', () => {
  const report = parseReport(fixed)
  assert.equal(report.taskId, 'task-12')
  assert.equal(report.status, '完成')
  assert.equal(report.result, '插件装进测试环境，三项验证都通过')
  assert.equal(report.output, '.team/poc-evidence.md；lib/guard.js')
  assert.equal(report.checks, 'pwsh -File verify.ps1 → exit 0，27/27')
  assert.equal(report.unverified, '正式 DHS 里没装')
  assert.equal(report.leftover, '无')
  assert.equal(report.summary, '插件装进测试环境，三项验证都通过')
})

test('keeps a short summary for the older one-line format', () => {
  const report = parseReport('[任务 task-1] 完成 · 竞品与协议全景已写入 landscape.md（344 行）。\n\n结论摘要（每条一句）：\n1. 不是空白')
  assert.equal(report.status, '完成')
  assert.equal(report.summary, '竞品与协议全景已写入 landscape.md（344 行）。')
  assert.equal(report.checks, undefined)
})

test('a first line that only lists section names falls back to the first body sentence', () => {
  const report = parseReport('[任务 task-10] 完成 · 结果 · 证据 · 文档 · 遗留与风险\n\n■ 结论：改代码约半秒就生效，不碰你正在用的 DSH。后面还有。\n')
  assert.equal(report.summary, '结论：改代码约半秒就生效，不碰你正在用的 DSH。')
  const meaningful = parseReport('[任务 task-12] 完成 · POC-1/2/3 全通过 · 证据路径 · 遗留\n\n■ 结论')
  assert.equal(meaningful.summary, 'POC-1/2/3 全通过 · 证据路径 · 遗留')
})

test('blocked and needs-decision reports, and non-reports', () => {
  assert.equal(parseReport('[任务 task-3] 阻塞\n结果：权限被拒').status, '阻塞')
  assert.equal(parseReport('[任务 task-4] 需要决定 · 选 A 还是 B').status, '需要决定')
  assert.equal(parseReport('普通消息'), null)
  assert.equal(parseReport('[任务 x] 完成'), null)
  assert.equal(parseReport(''), null)
})

test('labelled fields can continue on following lines and are clipped', () => {
  const report = parseReport(`[任务 task-5] 完成\n检查：第一条\n第二条\n\n其他段落\n结果：${'长'.repeat(500)}`)
  assert.equal(report.checks, '第一条\n第二条')
  assert.ok(report.result.length <= 400)
})

test('a label outside the protocol ends the field above it (seen live 11-21)', () => {
  const report = parseReport('结果：十章写完\n证据：verify 通过\n偏离：第 16 章钩子改了称呼，因为排行查不到\n问题：需你定——金使未具名，按待考还是补史实库\n遗留：双评审待跑')
  assert.equal(report.deviation, '第 16 章钩子改了称呼，因为排行查不到')
  assert.equal(report.leftover, '双评审待跑')
})
