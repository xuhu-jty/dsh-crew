// 偏离回报刹车与 audience: "dev" 开关离线测试。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { deviationProblems, decideGuard } from '../lib/guard.js'

test('a member report whose 偏离 line the user cannot read is sent back by default', () => {
  const send = message => ['send_message', { agent: 'lead', message }]
  assert.deepEqual(deviationProblems(...send('[任务 task-3] 完成\n结果：好了\n偏离：无（按计划）')), [])
  assert.deepEqual(deviationProblems(...send('[任务 task-3] 完成\n偏离：5000 卡性能在办公室没有演示数据时记为跳过，是否接受请验收时确认')), [])
  assert.deepEqual(deviationProblems(...send('[任务 task-3] 完成\n偏离：截图默认落 .team/qa/m5-ops/ 目录，已改为 lib.mjs 参数')), ['文件名'])
  assert.match(deviationProblems(...send('[任务 task-3] 完成\n偏离：复验探针修正后 7/7（非产品问题）')).join(), /过程细节/)
  assert.match(deviationProblems(...send(`[任务 task-3] 完成\n偏离：${'很'.repeat(90)}`))[0], /太长/)
  assert.deepEqual(deviationProblems('send_message', { message: '普通聊天，不是回报' }), [])
  assert.deepEqual(deviationProblems('bash', { command: 'echo 偏离：`x`' }), [])
  const reason = decideGuard(...send('[任务 task-3] 完成\n偏离：改用 `pwsh -File x.ps1`'), process.cwd())
  assert.match(reason, /偏离/)
  assert.match(reason, /60 字/)
})

test('audience: "dev" in guard.json allows technical terms in 偏离 and ask_user_question while keeping length cap', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-dev-aud-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, '.team'))
  fs.writeFileSync(path.join(root, '.team', 'guard.json'), JSON.stringify({ audience: 'dev' }))

  const techReport = ['send_message', { agent: 'lead', message: '[任务 task-3] 完成\n偏离：OCR 回读改用 `scale=4` 并同步 send.go' }]
  assert.equal(decideGuard(...techReport, root), undefined)

  const overlongReport = ['send_message', { agent: 'lead', message: `[任务 task-3] 完成\n偏离：${'长'.repeat(90)}` }]
  assert.match(decideGuard(...overlongReport, root) ?? '', /太长/)

  const techQuestion = {
    questions: [{
      header: '架构',
      question: 'Go 侧 OCR 回读要不要保留 PostMessage 兜底？',
      options: [{ label: '保留（推荐）', description: '内存开销不变' }],
    }],
  }
  assert.equal(decideGuard('ask_user_question', techQuestion, root), undefined)
})
