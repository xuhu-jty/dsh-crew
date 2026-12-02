/**
 * Tests for the requirement-sheet fingerprint and upgrade line (`lib/requirements.js`).
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { requirementsFingerprint, upgradeLine } from '../lib/requirements.js'

const BASE = [
  '# 记账小工具',
  '',
  '> 项目全景。',
  '',
  '## 目的',
  '',
  '让我每月花 5 分钟看清钱花在哪。',
  '',
  '## 用户与场景',
  '- 我自己，每天晚上记一次。',
  '',
  '## 成功标准（可检查）',
  '- [ ] 记一笔 10 秒内完成',
  '- [ ] 月报一键导出',
  '',
  '## 范围',
  '**做**：记账、月报',
  '**不做**：多人共享',
  '',
  '## 假设',
  '- 只在电脑上用',
  '',
  '## 全景',
  '- 模块：记账、报表',
  '',
  '## 履历',
  '- 完成 2026-11-17 M0',
].join('\n')

const edit = (from, to) => BASE.replace(from, to)

const SAME = {
  'Windows line endings': BASE.replace(/\n/g, '\r\n'),
  'extra blank lines': BASE.replace('## 范围\n', '## 范围\n\n\n'),
  'spaces at line ends': BASE.replace('多人共享', '多人共享   '),
  'ticked criterion': edit('- [ ] 月报一键导出', '- [x] 月报一键导出'),
  'ticked with capital X': edit('- [ ] 记一笔 10 秒内完成', '- [X] 记一笔 10 秒内完成'),
  'edit outside the five sections': edit('- 模块：记账、报表', '- 模块：记账、报表、导出'),
  'new history line': `${BASE}\n- 完成 2026-11-18 M1`,
  'heading note changed': edit('## 成功标准（可检查）', '## 成功标准'),
  'title changed': edit('# 记账小工具', '# 记账本'),
}

const CHANGED = {
  'goal reworded': edit('5 分钟', '10 分钟'),
  'criterion added': edit('- [ ] 月报一键导出', '- [ ] 月报一键导出\n- [ ] 支持手机'),
  'scope item moved': edit('**不做**：多人共享', '**不做**：（无）'),
  'assumption changed': edit('只在电脑上用', '电脑和手机都用'),
  'users changed': edit('每天晚上', '每周一次'),
  'section removed': edit('## 假设\n- 只在电脑上用\n', ''),
}

test('formatting, ticks and other sections do not change the fingerprint', () => {
  const base = requirementsFingerprint(BASE)
  assert.match(base, /^[0-9a-f]{8}$/)
  for (const [name, text] of Object.entries(SAME)) assert.equal(requirementsFingerprint(text), base, name)
})

test('any wording change in the five sections changes the fingerprint', () => {
  const base = requirementsFingerprint(BASE)
  for (const [name, text] of Object.entries(CHANGED)) assert.notEqual(requirementsFingerprint(text), base, name)
})

test('no requirement sections means nothing to confirm', () => {
  assert.equal(requirementsFingerprint(''), null)
  assert.equal(requirementsFingerprint('# x\n## 全景\n- a\n### 目的\n- not a section\n'), null)
})

test('the upgrade line: first real line under "## 升级"', () => {
  const cases = [
    ['# t\n\n## 目的\n\n记账。\n\n## 升级\n\n从"做个记账命令"到"每天 10 秒记一笔、月底一眼看清花在哪"。\n- 方向：高度\n\n## 范围\n', '从"做个记账命令"到"每天 10 秒记一笔、月底一眼看清花在哪"。'],
    ['## 升级\n\n- **从**清单到全家共用\n', '从清单到全家共用'],
    ['## 升级\n\n从"<用户原话的要点>"到"<升级后要达成的结果>"。\n', null],
    ['## 升级\n\n## 范围\n\n做\n', null],
    ['## 目的\n\n记账\n', null],
  ]
  for (const [text, expected] of cases) assert.equal(upgradeLine(text), expected, text)
})
