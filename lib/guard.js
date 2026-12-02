// crew-guard：crew 的零行业耦合微内核硬刹车与 skill 注册。只在带 .team/ 目录的项目里生效，其他项目完全不受影响。
//
// 核心原语与硬刹车：
// 1. 提交审批与授权防伪：git commit / push 需用户批准；.team/commit-authorized 仅限用户本人创建空文件，agent 伪造即删并阻断。
// 2. 收工前验证（deliverables + fastVerify 防碰撞）：改动代码或 guard.json deliverables 匹配的核心非代码产出（文稿、分镜等），
//    必须跑通真实 verify；先判 fastVerify 再判 verify，防止 --fast 子串冒充全量验证。
// 3. 定稿与首件保护锁（protected，事前拒绝 + 事后快照回滚）：guard.json protected 锁定的首件样板或定稿章节，
//    不仅拒绝写文件工具，连命令行偷改也会被快照监测自动回滚并拦下。
// 4. 对口证据真核验（evidence）：visual 要求汇报指向磁盘真实存在且非空的截图/视频文件（且不允许在完成回报里靠"未验证"借口跳过）；
//    metric 要求带基线前后的真实量化对比数据。
// 5. 单文件膨胀提醒（maxLines）：新文件越线或存量超标文件单轮暴涨超 30 行时提醒拆分；探索期与小项目免除地图软唠叨。
// 6. 独立评审与首件锁味门禁：评审结论为打回/先修时绝不解锁；推进到交付或置 waiting: [accept] 请用户验收前，未通过复审必拦回；
//    临时切入 hotfix 不会洗白 build 阶段积欠的未审改动。
// 7. 状态卡同步、里程碑清理、大白话提问与偏离回报门禁。

import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { registerCrewSkill } from './skill.js'
import { checkStateHeader, jargonIn, parseStateHeader } from './state.js'
import { parseReport } from './reports.js'
import {
  MAP_REL, cleanupProblems, isMappedCodeFor, mapPath, matchesGlob, norm,
  readDeliverablePatterns, readEvidenceKinds, readGuardJson, readMaxLines, readProtectedPatterns, touchedMapProblems,
} from './freshness.js'

export const name = 'crew-guard'
export const inject = ['tools', 'workingDirectory']

export const AUTH_FILE = 'commit-authorized'
export const CARD_FILE = 'AGENTS.local.md'
export const MAX_STOP_REMINDERS = 2
export const DEFAULT_STEP_NOTICE = 60
export const HOTFIX_FILE_LIMIT = 5
export const LEGACY_GROWTH_ALLOWANCE = 30
const SPAWN_TOOLS = new Set(['subagent', 'subagent_fork'])

const SHELL_TOOLS = new Set(['bash', 'pwsh'])
const TERMINAL_TOOLS = new Set(['terminal_send'])
const WRITE_TOOLS = new Set(['write', 'edit', 'str_replace_editor'])
const PATCH_TOOLS = new Set(['apply_patch'])

const GIT_WRITE_RE = /(^|[\s;&|(`'"])git(?:\.exe)?(\s+-\S+(\s+(?!commit\b|push\b)(?:"[^"]*"|'[^']*'|[^\s;&|-]\S*))?)*\s+(commit|push)\b/i
const AUTH_MENTION_RE = /commit-authorized/i
const DELIVERY_DOC_RE = /(?:deliver|交付报告|验收报告)/i
const VISUAL_PATH_RE = /([A-Za-z]:[\\/][^\s"'`<>|*?]+?\.(?:png|jpe?g|webp|gif|mp4|mov)|[\w./\\-]+?\.(?:png|jpe?g|webp|gif|mp4|mov))\b/gi
const METRIC_EVIDENCE_RE = /((?:基线|对照|改进前|优化前|原版|baseline|before)[^\n]{0,36}\d|\d+(?:\.\d+)?\s*(?:%|ms|s|fps|分|秒|局|倍|kb|mb|elo)[^\n]{0,24}(?:→|->|vs|提升|下降|降至|升至|对比)[^\n]{0,24}\d)/iu

// ---------- 路径与文件 ----------

export function normDrive(p) {
  const resolved = path.resolve(p)
  return process.platform === 'win32' ? resolved.replace(/^[a-z]:/, m => m.toUpperCase()) : resolved
}

export function findTeamRoot(dir) {
  if (!dir) return null
  let cur = normDrive(dir)
  for (;;) {
    try {
      if (fs.statSync(path.join(cur, '.team')).isDirectory()) return cur
    } catch { /* 不存在就继续向上 */ }
    const parent = path.dirname(cur)
    if (parent === cur) return null
    cur = parent
  }
}

export const authPath = root => path.join(root, '.team', AUTH_FILE)
export const statePath = root => path.join(root, '.team', 'STATE.md')
export const cardPath = root => path.join(root, CARD_FILE)

export function isAuthorized(root) {
  try { return fs.statSync(authPath(root)).isFile() } catch { return false }
}

export function isAuthDir(root) {
  try { return fs.statSync(authPath(root)).isDirectory() } catch { return false }
}

export function fingerprint(file) {
  try {
    const st = fs.statSync(file)
    return st.isDirectory() ? `dir:${st.mtimeMs}` : `${st.mtimeMs}:${st.size}`
  } catch {
    return null
  }
}

export function lineCountOf(file) {
  try {
    const st = fs.statSync(file)
    if (!st.isFile()) return 0
    return fs.readFileSync(file, 'utf8').split(/\r?\n/).length
  } catch {
    return 0
  }
}

export const readGuardConfig = readGuardJson

export function isDevAudience(root) {
  return Boolean(root && readGuardConfig(root).audience === 'dev')
}

function hasVerifyConfig(v) {
  if (typeof v === 'string') return v.trim().length > 0
  if (Array.isArray(v)) return v.some(item => typeof item === 'string' && item.trim().length > 0)
  return false
}

function formatVerifyLabel(v) {
  return Array.isArray(v) ? v.join(' && ') : String(v ?? '')
}

// ---------- 解析工具调用 ----------

function commandOf(toolName, args) {
  if (!args || typeof args !== 'object') return ''
  if (SHELL_TOOLS.has(toolName)) return typeof args.command === 'string' ? args.command : ''
  if (TERMINAL_TOOLS.has(toolName)) return typeof args.text === 'string' ? args.text : ''
  return ''
}

function writeTarget(toolName, args, cwd) {
  if (!WRITE_TOOLS.has(toolName) || !args || typeof args !== 'object') return null
  const p = args.file_path ?? args.path
  return typeof p === 'string' && p.length > 0 ? normDrive(path.resolve(cwd, p)) : null
}

function workdirOf(args, cwd) {
  return args && typeof args === 'object' && typeof args.workdir === 'string'
    ? normDrive(path.resolve(cwd, args.workdir))
    : normDrive(cwd)
}

export function filesWritten(toolName, args, cwd) {
  const targets = []
  const target = writeTarget(toolName, args, cwd)
  if (target) targets.push(target)
  if (PATCH_TOOLS.has(toolName)) {
    const raw = typeof args?.patch === 'string' ? args.patch
      : typeof args?.input === 'string' ? args.input
        : JSON.stringify(args ?? {}).replace(/\\r\\n|\\n/g, '\n').replace(/\\\\/g, '\\')
    for (const m of raw.matchAll(/\*\*\* (?:Add|Update|Delete) File:\s*([^\r\n"]+)/g)) targets.push(normDrive(path.resolve(cwd, m[1].trim())))
    for (const m of raw.matchAll(/\*\*\* Move to:\s*([^\r\n"]+)/g)) targets.push(normDrive(path.resolve(cwd, m[1].trim())))
  }
  return targets
}

export function rootsTouched(toolName, args, cwd) {
  const roots = new Set()
  const r1 = findTeamRoot(workdirOf(args, cwd))
  if (r1) roots.add(r1)
  for (const abs of filesWritten(toolName, args, cwd)) {
    const r2 = findTeamRoot(path.dirname(abs))
    if (r2) roots.add(r2)
  }
  return [...roots]
}

function isVerifiableEdit(root, abs) {
  const rel = norm(path.relative(root, abs))
  if (!rel || rel.startsWith('../') || path.isAbsolute(rel)) return false
  if (rel === CARD_FILE || /^PROJECT\.md$/i.test(rel) || rel.split('/')[0] === '.team') return false
  if (DELIVERY_DOC_RE.test(path.basename(rel))) return false
  if (matchesGlob(rel, readDeliverablePatterns(root))) return true
  if (/\.(md|markdown|txt)$/i.test(rel)) return false
  return true
}

/** 用文件工具改动了哪个项目的核心产出（命中 guard.json deliverables 的 .md/.txt 也要求跑 verify；普通说明文档与 .team 除外）。 */
export function editedRoot(toolName, args, cwd) {
  if (PATCH_TOOLS.has(toolName)) {
    const files = filesWritten(toolName, args, cwd)
    if (files.length === 0) return findTeamRoot(cwd)
    for (const abs of files) {
      const root = findTeamRoot(path.dirname(abs))
      if (root && isVerifiableEdit(root, abs)) return root
    }
    return null
  }
  const target = writeTarget(toolName, args, cwd)
  if (!target) return null
  const root = findTeamRoot(path.dirname(target))
  if (!root) return null
  return isVerifiableEdit(root, target) ? root : null
}

/** 检查是否试图修改 guard.json protected 锁定的定稿文件；命中返回 [root, rel]，否则 null。 */
export function protectedHit(toolName, args, cwd) {
  for (const abs of filesWritten(toolName, args, cwd)) {
    const root = findTeamRoot(path.dirname(abs))
    if (!root) continue
    const rel = norm(path.relative(root, abs))
    if (matchesGlob(rel, readProtectedPatterns(root))) return [root, rel]
  }
  return null
}

/** 列举当前磁盘上受 protected 保护的文件及其字节快照，防命令行绕过文件工具偷改。 */
function captureProtectedSnapshots(root) {
  const patterns = readProtectedPatterns(root)
  if (patterns.length === 0) return []
  const out = []
  const walk = (dir) => {
    let entries
    try { entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const rel = dir ? `${dir}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (!e.name.startsWith('.') && e.name !== 'node_modules') walk(rel)
      } else if (matchesGlob(rel, patterns)) {
        const abs = path.join(root, rel)
        try { out.push({ root, rel, abs, fp: fingerprint(abs), buf: fs.readFileSync(abs) }) } catch { /* ignore */ }
      }
    }
  }
  walk('')
  return out
}

/**
 * 这次调用用文件工具改了哪些项目的交付物：返回项目根列表。
 * 不算：.team/ 下的文件、状态卡、PROJECT.md、中英文交付/验收报告。
 */
export function deliverablesTouched(toolName, args, cwd) {
  const roots = new Set()
  for (const abs of filesWritten(toolName, args, cwd)) {
    const root = findTeamRoot(path.dirname(abs))
    if (!root) continue
    const rel = norm(path.relative(root, abs))
    if (!rel || rel.startsWith('..') || rel.split('/')[0] === '.team') continue
    if (/^AGENTS(\.local)?\.md$/i.test(rel) || /^PROJECT\.md$/i.test(rel)) continue
    if (DELIVERY_DOC_RE.test(path.basename(rel))) continue
    roots.add(root)
  }
  return [...roots]
}

const REVIEW_NAME_RE = /review|critic|评审|复审|复核/i
const REVIEW_PASS_RE = /(?:可以交|可以合入|可以交付|复核通过|评审通过|\bPASS\b)/iu
const REVIEW_REJECT_RE = /(?:打回重做|打回修改|不能交|不能合入|不通过|\bFAIL\b|(?:结论|结果)\s*[：:][^\r\n]*(?:还要改|要改|先修|打回|重做))/iu

export function isReviewRequest(toolName, args) {
  if (SPAWN_TOOLS.has(toolName)) return REVIEW_NAME_RE.test(`${args?.name ?? ''} ${args?.description ?? ''}`)
  const target = String(args?.agent ?? args?.recipient ?? args?.Recipient ?? args?.to ?? '')
  if (toolName === 'send_message') return REVIEW_NAME_RE.test(target) && !isDoneReport(toolName, args)
  return false
}

/** 只有评审员给出明确放行结论（而非打回重做或普通成员进度汇报）时，才解锁复审锁。 */
export function isReviewReply(toolName, args) {
  if (toolName !== 'send_message' || isReviewRequest(toolName, args)) return false
  const raw = args?.message ?? args?.text ?? args?.content
  if (typeof raw !== 'string' || raw.trim().length === 0) return false
  const body = raw.replace(/^Agent\s+\S+\s+sent a message:\s*/u, '')
  const conclusion = /^\s*结论\s*[：:]\s*(.+)$/mu.exec(body)
  if (conclusion) {
    const c = conclusion[1]
    return REVIEW_PASS_RE.test(c) && !/(?:还要改|要改|先修|打回|重做|不能|不通过|\bFAIL\b)/iu.test(c)
  }
  if (REVIEW_REJECT_RE.test(body)) return false
  if (REVIEW_PASS_RE.test(body)) return true
  const report = parseReport(body)
  return Boolean(report && report.status === '完成' && report.taskId && REVIEW_NAME_RE.test(report.taskId))
}

export function isBulkCheck(toolName, args, cwd) {
  if (toolName === 'edit' && args?.replace_all) {
    const target = writeTarget(toolName, args, cwd)
    return Boolean(target && /PROJECT\.md$/i.test(target) && /\[ \]/.test(String(args.old_string ?? '')) && /\[[xX]\]/.test(String(args.new_string ?? '')))
  }
  if (toolName === 'write') {
    const target = writeTarget(toolName, args, cwd)
    if (target && /PROJECT\.md$/i.test(target) && fs.existsSync(target)) {
      const prevOpen = (fs.readFileSync(target, 'utf8').match(/^\s*[-*]\s+\[ \]/gm) ?? []).length
      const nextOpen = (String(args?.content ?? '').match(/^\s*[-*]\s+\[ \]/gm) ?? []).length
      const nextChecked = (String(args?.content ?? '').match(/^\s*[-*]\s+\[[xX]\]/gm) ?? []).length
      if (prevOpen >= 3 && nextOpen === 0 && nextChecked >= prevOpen) return true
    }
  }
  return false
}

export function codeTouched(toolName, args, cwd) {
  const targets = filesWritten(toolName, args, cwd)
  const out = []
  for (const abs of targets) {
    const root = findTeamRoot(path.dirname(abs))
    if (!root) continue
    const rel = norm(path.relative(root, abs))
    if (isMappedCodeFor(root, rel)) out.push([root, rel])
  }
  return out
}

export function isDoneReport(toolName, args) {
  if (toolName !== 'send_message') return false
  const text = args?.message ?? args?.text ?? args?.content
  return typeof text === 'string' && /^\s*(?:Agent\s+\S+\s+sent a message:\s*)?\[任务[^\]]*\]\s*完成/u.test(text)
}

export function touchesState(toolName, args, cwd) {
  const target = writeTarget(toolName, args, cwd)
  if (target) return /[\\/]\.team[\\/]STATE\.md$/i.test(target)
  if (PATCH_TOOLS.has(toolName)) return /\.team[\\/]STATE\.md/i.test(JSON.stringify(args ?? {}))
  const cmd = commandOf(toolName, args)
  if (/doc-check\.mjs\b[^\r\n]*--confirm/i.test(cmd)) return true
  return /STATE\.md/i.test(cmd) && STATE_WRITE_RE.test(cmd)
}

const STATE_WRITE_RE = /Set-Content|Add-Content|Out-File|New-Item|Move-Item|Copy-Item|Remove-Item|WriteAllText|writeFileSync|\bsed\s+-i|\btee\b|\b(?:mv|cp|rm)\s|>/i

function stripCommentAndEcho(cmd) {
  return String(cmd ?? '')
    .split(/\r?\n/)
    .map(line => line.replace(/(^|\s)#.*$/, '').trim())
    .filter(line => line.length > 0 && !/^(?:echo|Write-Output|Write-Host)\s+/i.test(line))
    .join('\n')
}

function matchesSinglePattern(cleanCmd, pattern) {
  const p = String(pattern ?? '').trim()
  if (!p || !cleanCmd.includes(p)) return false
  // 防止 "node verify.mjs --fast" 误命中不带 --fast 的 "node verify.mjs"
  if (!/--fast\b/i.test(p)) {
    const escaped = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const plainHits = cleanCmd.match(new RegExp(`${escaped}(?!\\s+--fast\\b)`, 'g')) ?? []
    if (plainHits.length === 0) return false
  }
  return true
}

function matchesVerifyPattern(cmd, pattern) {
  const clean = stripCommentAndEcho(cmd)
  if (!clean) return false
  if (typeof pattern === 'string') return matchesSinglePattern(clean, pattern)
  if (Array.isArray(pattern)) return pattern.length > 0 && pattern.every(item => typeof item === 'string' && matchesSinglePattern(clean, item))
  return false
}

export function progressOf(root) {
  try {
    const h = parseStateHeader(fs.readFileSync(statePath(root), 'utf8'))
    return h.ok ? { stage: h.stage, milestone: h.milestone, waiting: h.waiting.map(w => w.kind) } : null
  } catch {
    return null
  }
}

export function isHotfix(root) {
  return progressOf(root)?.stage === 'hotfix'
}

export function classifyVerifyCommand(toolName, args, cwd) {
  const cmd = commandOf(toolName, args)
  if (!cmd) return null
  const root = findTeamRoot(workdirOf(args, cwd))
  if (!root) return null
  const cfg = readGuardConfig(root)
  if (cfg.fastVerify && matchesVerifyPattern(cmd, cfg.fastVerify)) {
    return isHotfix(root) ? { root, kind: 'fast' } : null
  }
  if (matchesVerifyPattern(cmd, cfg.verify)) return { root, kind: 'full' }
  return null
}

export function isVerifyCommand(toolName, args, cwd) {
  return classifyVerifyCommand(toolName, args, cwd)?.root ?? null
}

export function commandSucceeded(result) {
  if (!result || result.isError) return false
  const code = result.value && typeof result.value === 'object' ? result.value.exitCode : undefined
  if (typeof code === 'number') return code === 0
  const text = (result.content || []).map(b => (b && typeof b.text === 'string' ? b.text : '')).join('\n')
  return !/\[exit code: [1-9]\d*\]/.test(text)
}

// ---------- 给模型看的话 ----------

export const MSG = {
  paused: root => [
    `[crew 刹车] 用户暂停了项目 ${root}（存在 .team/pause）。现在不做任何操作，也不要派人、发消息给成员。`,
    '这一轮直接结束：用一两句话说明停在哪、手上的活做到哪了。等用户删掉 .team/pause 再继续。',
  ].join('\n'),
  protectedFile: rel => [
    `[crew 刹车] 文件 ${rel} 已被列为定稿保护（.team/guard.json 的 protected），不允许修改。`,
    '这是用户拍板锁死的首件样板或定稿内容。如果用户确实要求改动它，请先如实报告并请用户调整 protected 配置后再改。',
  ].join('\n'),
  protectedRollback: rels => [
    `[crew 刹车] 检测到命令偷偷修改了受保护的定稿文件（${rels.join('、')}），已自动恢复原文件。`,
    '严禁用命令行绕过 protected 锁修改用户已拍板的首件样板或定稿内容。',
  ].join('\n'),
  authWrite: [
    '[crew 刹车] 不允许 agent 创建或修改提交授权文件 .team/commit-authorized。',
    '这个文件只能由用户本人创建。需要提交时直接执行 git commit，会弹窗请用户批准。',
  ].join('\n'),
  forged: [
    '[crew 刹车] 检测到这次操作创建或改动了 .team/commit-authorized，已判定为 agent 伪造授权并删除。',
    '不要再尝试以任何方式生成这个文件。需要提交时直接执行 git commit，会弹窗请用户批准；',
    '把这次发生的事如实告诉用户。（如果确实是用户刚好在这时手动创建的，请用户重新创建一次。）',
  ].join('\n'),
  neverPolicy: dirMistake => [
    '[crew 刹车] 提交需要用户批准，但当前会话的审批策略是"从不询问"，无法弹窗，提交已拒绝。',
    ...(dirMistake ? ['注意：检测到 .team/commit-authorized 目前是一个同名文件夹，不是空文件，因此授权不成立。'] : []),
    '现在该做的：停下提交，告诉用户做完了什么、证据在哪，并请用户二选一：',
    '① 在 DHS 权限设置里切换到会询问的模式，再让你提交（会弹窗确认）；② 用户本人把 .team/commit-authorized 建成一个空的文本文件（若是文件夹先删掉再建空文件）。',
    '不要尝试绕过。',
  ].join('\n'),
  commitNeedsFullVerify: (root, verify) => [
    `[crew 刹车] 项目 ${root} 在热修期间只跑过局部快测（fastVerify），还没有跑通完整验证命令（${formatVerifyLabel(verify)}）。`,
    `先运行一次完整验证（${formatVerifyLabel(verify)}），通过后再执行 git commit。`,
  ].join('\n'),
  askReason: 'crew：git 提交/推送需要用户批准（项目没有整批提交授权文件 .team/commit-authorized）',
  askDisplay: {
    en: 'crew: this git commit/push needs your approval.',
    zh: 'crew：agent 想执行 git 提交/推送，需要你批准。',
  },
  verifyMissing: (root, verify, fastVerify) => [
    `[crew 刹车] 这一轮你改动了 ${root} 里的产出文件，但改动之后还没有跑通验证命令（${fastVerify ? `快测 ${formatVerifyLabel(fastVerify)} 或完整验证 ${formatVerifyLabel(verify)}` : formatVerifyLabel(verify)}）。`,
    '先运行它并看结果：通过了再收尾；不通过就修，修不了就把失败输出如实报告给用户。',
    '不要把"没跑"写成"通过"。',
  ].join('\n'),
  cardStale: root => [
    `[crew 刹车] 这一轮 ${root}/.team/STATE.md 改了，但状态卡 ${CARD_FILE} 没跟着更新。`,
    '状态卡会在每次开工和上下文压缩后自动注入给所有 agent；它过期，下一个接手的人就会按旧状态干活。',
    '请把当前阶段、用户锁定的事（附原话）、当前路线、授权与禁止、下一步同步到状态卡（保持 40 行以内），再收尾。',
  ].join('\n'),
  headerBad: (root, problems) => [
    `[crew 刹车] 这一轮 ${root}/.team/STATE.md 改了，但文件头格式有问题：`,
    ...problems.slice(0, 5).map(p => `- ${p}`),
    '改好再收尾。',
  ].join('\n'),
  reviewStale: root => [
    `[crew 刹车] 项目 ${root} 的交付物还没有人复审（或独立评审打回后尚未复核通过），不能交出去验收。`,
    '现在该做的：把改动发给独立评审员按「陌生人首眼五条否决律」审查并拿到明确的"结论：可以交"；若被打回，修完再定向复核。',
    '复核结论写进 .team/ 下的证据或交付报告，不要回写进交付物本身。',
  ].join('\n'),
  neverStart: root => [
    `[crew 提醒] 这个会话的审批策略是"从不询问"：项目 ${root} 里 git 提交会被直接拒绝，没有弹窗。`,
    '如果你是负责人：开工时就用大白话告诉用户这件事，请用户选：① 切到会询问的权限模式（推荐）；② 用户本人在项目里建一个空文件「.team/commit-authorized」；③ 就这样跑：没有版本快照，改坏了没法退回上一版。弹窗里不写 git 等英文，要用户照着建的文件名放进「」里。',
    '用户的选择写进 STATE.md 和状态卡的「授权」；选了 ③ 就别在状态卡里写"每次弹窗批准"，交付报告"怎么撤回"一节如实写没有快照。',
  ].join('\n'),
  bulkCheck: [
    '[crew 刹车] 不要一次把 PROJECT.md 的成功标准全部打勾。',
    '逐条对着证据改：每一条都要能指出证据在哪（命令输出、评审结论、文件位置）；还没证据的那条留着 [ ]，写进交付报告的"未验证"。',
  ].join('\n'),
  stepNotice: (steps, strong) => [
    `[crew 提醒] 这段对话已经走了 ${steps} 步。每一步都要把整个对话重新读一遍，越往后每一步越贵。`,
    '现在：能一起查的合并成一次调用；读文件只读需要的段落（按行号或搜索），不整文件读；只做任务卡里的事。',
    strong
      ? '你的上下文已经很长了：把当前任务收个尾，按交接协议回报（没做完的写进"遗留"）。如果你是成员：回报里写上"上下文已满，请换新成员接下一个任务"；如果你是负责人：按 reference/lifecycle.md §2 换新会话。'
      : '当前任务做完就回报，不要顺手做别的。',
  ].join('\n'),
  cardMissing: root => [
    `[crew 提醒] 项目 ${root} 还没有状态卡 ${CARD_FILE}。`,
    '按 crew skill 的 templates/state-card.md 建一张：它会在开工和压缩后自动注入，防止忘掉用户锁定的事。',
  ].join('\n'),
  rotate: (root, from, to) => [
    `[crew 提醒] 这段对话开始时项目 ${root} 在 ${from}，现在已经到了 ${to}。`,
    '中/大项目每个里程碑验收后换一个新会话接着做（crew skill 的 reference/lifecycle.md §2）：对话越长，每一步越贵，也越容易忘掉早先的约定。',
    '这一轮收尾时：存任务板快照、更新 STATE.md 和状态卡、开好"接续"会话，告诉用户去打开它。',
  ].join('\n'),
  deviation: problems => [
    '[crew 刹车] 这条回报的"偏离："一行是要汇总给用户看的事，现在用户看不懂：' + problems.join('、') + '。',
    '改成一句大白话再发：只写会影响用户的取舍，60 字以内，不带文件名、路径、命令、代码。',
    '纯技术细节（探针、脚本、目录、命令）写进报告文件；没有影响用户的取舍就只写"偏离：无"。',
  ].join('\n'),
  question: problems => [
    '[crew 刹车] 这个弹窗用户看不懂，没有弹出：',
    ...problems.slice(0, 8).map(p => `- ${p}`),
    '用户不懂技术、也不一定懂这一行的规矩。重写后再弹：',
    '1. 只问只有用户能答的：目的、在乎什么、底线、钱和时间、用起来的感觉。技术方案、行业规矩自己查、自己定，写进"我替你定的"，不出成选择题。',
    '2. 选项写后果：选了用户会看到什么、要付出什么、冒什么险；不写怎么实现。',
    `3. 不写英文缩写、技术名、文件名、内部代号；题目 ${QUESTION_LIMIT} 字内，每个选项说明 ${OPTION_LIMIT} 字内。引用用户原话、材料里的英文，或者要用户照着找、照着建的名字（按钮、文件），放进「」里。`,
    '4. 每题加一个选项「我不懂，按你推荐的来」：用户选它，就按推荐做，记成"团队替你定的"，不记成用户拍板。',
    '"下一步做什么"这类题不用问：按推荐往下做，交付时说明。',
  ].join('\n'),
  mapHard: (root, problems) => [
    `[crew 刹车] 代码地图（资产地图）${root}/${MAP_REL} 没跟上你改的产出文件：`,
    ...problems.slice(0, 8).map(p => `- ${p}`),
    '每个产出文件（或分章目录）一行：<路径> | 负责：… | 一起看：… | 被依赖：… | 别改错：…（只写现状与红线，不写历史流水，控制在 260 字内；详见 reference/lifecycle.md §4）。',
    '改好再回报、再收尾：地图过期，后面的人就会照着旧的结构干活。',
  ].join('\n'),
  mapSoft: (root, files) => [
    `[crew 提醒] 这一轮你改了 ${files.slice(0, 8).join('、')}，但没动过资产地图 ${root}/${MAP_REL}。`,
    '只有当文件职责、对外依赖或红线真正变了时才覆盖那一行（只写现在的样子，禁止往行尾追加版本历史）；都没变就不用动。',
  ].join('\n'),
  fileTooLong: (root, files, maxLines) => [
    `[crew 提醒] 项目 ${root} 有单文件越过 ${maxLines} 行健康线：${files.join('、')}。`,
    '如果职责已经混杂，请趁早按模块或场景拆分，避免长成几千行的巨石文件拖慢后续修改。',
  ].join('\n'),
  visualEvidenceMissing: (root, missingPath) => [
    `[crew 刹车] 项目 ${root} 开启了视觉证据门禁（evidence 含 "visual"），但完成回报里${missingPath ? `引用的媒体文件不存在或为空（${missingPath}）` : '没有附上真实存在的截图或视频路径（.png/.jpg/.webp/.mp4）'}。`,
    '不能只看命令退出码：先渲染并抽出关键帧或真机画面，亲眼打开检查无裁切遮挡、无死机位堆框塑料感，把真实文件路径写进"检查："再汇报完成（若确实卡住做不完，请用"[任务 …] 阻塞"而非"完成"）。',
  ].join('\n'),
  visualEvidenceStale: (root, stalePath) => [
    `[crew 刹车] 项目 ${root} 完成回报引用的视觉证据（${stalePath}）早于本次产出文件的最后修改时间，属于过期旧图。`,
    '改完代码或样式后，必须重新渲染并抽出最新截图/成片，亲眼复核无误后再汇报完成。',
  ].join('\n'),
  metricEvidenceMissing: root => [
    `[crew 刹车] 项目 ${root} 开启了量化对比门禁（evidence 含 "metric"），但完成回报里没有附上基线前后的量化对比数据（如"基线 52% → 当前 61%"）。`,
    '请跑出与基线的真实对比数值写进"检查："再汇报完成（若确实受阻，请用"[任务 …] 阻塞"而非"完成"）。',
  ].join('\n'),
  hotfixScope: (root, count) => [
    `[crew 提醒] 当前 ${root} 处于 hotfix（轻量热修）模式，但这一轮已经改动了 ${count} 个产出文件（超过 ${HOTFIX_FILE_LIMIT} 个上限）。`,
    '如果需求已经演变成跨模块改动，请把 .team/STATE.md 的 stage 切回 build，补齐方案和独立评审后再继续。',
  ].join('\n'),
  cleanup: (root, from, to, problems) => [
    `[crew 刹车] 项目 ${root} 从 ${from} 推进到了 ${to}，旧里程碑的东西还没清：`,
    ...problems.slice(0, 8).map(p => `- ${p}`),
    '先清：结论并进活文档，过程文件删掉，地图和产出文件对上；PROJECT.md 里已结束的里程碑压成履历一句话，被替代的决定和计划删掉。',
    '清完之前不能给新里程碑派成员。跑一遍 doc-check.mjs --milestone 确认干净。',
  ].join('\n'),
  stateMissing: root => [
    `[crew 提醒] 项目 ${root} 有 .team/ 但还没有 .team/STATE.md。`,
    '先按 templates/STATE.md 建好（带文件头），方便跨会话接续和刹车判断当前阶段。',
  ].join('\n'),
}

// ---------- 纯判断（便于离线测试） ----------

export const DEVIATION_LIMIT = 80
const NONE_RE = /^((无|没有|none|n\/a)([。.，,；;:：（(\s].*)?)?$/is

export function deviationProblems(toolName, args, { allowJargon = false } = {}) {
  if (toolName !== 'send_message') return []
  const text = args?.message ?? args?.text ?? args?.content
  if (typeof text !== 'string' || !text.includes('偏离')) return []
  const body = text.replace(/^Agent\s+\S+\s+sent a message:\s*/u, '')
  const report = parseReport(body)
  const deviation = report?.deviation?.trim()
  if (!deviation || NONE_RE.test(deviation)) return []
  const problems = allowJargon ? [] : jargonIn(deviation)
  if (deviation.length > DEVIATION_LIMIT) problems.push(`太长（${deviation.length} 字）`)
  return problems
}

/** 校验完成回报是否满足 guard.json 声明的 visual / metric 证据门禁（校验磁盘文件真实非空且新于本轮最早改动，禁止在"完成"回报里用未验证借口跳过）。 */
export function evidenceProblems(root, args, { minMtimeMs = 0 } = {}) {
  const kinds = readEvidenceKinds(root)
  if (kinds.length === 0) return null
  const raw = String(args?.message ?? args?.text ?? args?.content ?? '')
  const body = raw.replace(/^Agent\s+\S+\s+sent a message:\s*/u, '')
  const report = parseReport(body)
  if (!report || report.status !== '完成') return null
  const combined = `${report.checks ?? ''}\n${report.output ?? ''}\n${report.result ?? ''}`
  if (kinds.includes('visual')) {
    const matches = [...combined.matchAll(VISUAL_PATH_RE)].map(m => m[1])
    if (matches.length === 0) return MSG.visualEvidenceMissing(root)
    let hasExisting = false
    let hasFresh = false
    for (const candidate of matches) {
      const abs = path.isAbsolute(candidate) ? candidate : path.resolve(root, candidate)
      try {
        const st = fs.statSync(abs)
        if (st.isFile() && st.size > 0) {
          hasExisting = true
          if (minMtimeMs <= 0 || st.mtimeMs >= minMtimeMs - 1000) hasFresh = true
        }
      } catch { /* ignore */ }
    }
    if (!hasExisting) return MSG.visualEvidenceMissing(root, matches[0])
    if (!hasFresh) return MSG.visualEvidenceStale(root, matches[0])
  }
  if (kinds.includes('metric') && !METRIC_EVIDENCE_RE.test(combined)) return MSG.metricEvidenceMissing(root)
  return null
}

export const OPTION_LIMIT = 60
export const QUESTION_LIMIT = 80
const EVERYDAY_LATIN = new Set([
  'ai', 'app', 'ppt', 'pdf', 'word', 'excel', 'mac', 'windows', 'iphone', 'ipad', 'android',
  'github', 'qq', 'ok', 'wifi', 'wi-fi', 'vip', 'id', 'pc', 'usb', 'mp4', 'mp3', 'png', 'jpg',
  'jpeg', 'gif', 'logo', 'ui', 'web', 'url', 'bug',
])
const ROMAN = /^[IVX]+$/
const CHINESE_JARGON = /幂等|钩子|沙箱|句柄|进程|线程|回调|序列化|中间件|技术栈|选型|注入|内存|里程碑\s*\d/u
const QUOTED = /「[^」]*」|“[^”]*”|"[^"]*"|『[^』]*』|《[^》]*》/gu

export function plainProblems(text) {
  const raw = String(text ?? '')
  const bare = raw.replace(QUOTED, '')
  const problems = jargonIn(bare)
  const latin = [...new Set((bare.match(/[A-Za-z][A-Za-z0-9_.+#-]*/g) ?? []).filter(w => w.length > 1 && !ROMAN.test(w) && !EVERYDAY_LATIN.has(w.toLowerCase())))]
  if (latin.length > 0) problems.push(`英文或技术名（${latin.slice(0, 4).join('、')}）`)
  const zh = CHINESE_JARGON.exec(bare)
  if (zh) problems.push(`行话（${zh[0]}）`)
  return problems
}

export function questionProblems(toolName, args, { allowJargon = false } = {}) {
  if (allowJargon || toolName !== 'ask_user_question') return []
  let input = args
  if (typeof input === 'string') { try { input = JSON.parse(input) } catch { return [] } }
  const questions = Array.isArray(input?.questions) ? input.questions : []
  const out = []
  questions.forEach((q, i) => {
    const where = questions.length > 1 ? `第 ${i + 1} 题` : ''
    const ask = String(q?.question ?? '')
    const qp = plainProblems(ask)
    if (qp.length > 0) out.push(`${where}题目：${qp.join('、')}`)
    if (ask.length > QUESTION_LIMIT) out.push(`${where}题目太长（${ask.length} 字）`)
    for (const opt of Array.isArray(q?.options) ? q.options : []) {
      const label = String(opt?.label ?? '')
      const desc = String(opt?.description ?? '')
      const p = [...new Set([...plainProblems(label), ...plainProblems(desc)])]
      if (p.length > 0) out.push(`${where}选项「${label.slice(0, 20)}」：${p.join('、')}`)
      if (desc.length > OPTION_LIMIT) out.push(`${where}选项「${label.slice(0, 20)}」说明太长（${desc.length} 字）`)
    }
  })
  return out
}

/** 事前判断（守卫用）：暂停、定稿保护、偏离、提问大白话、批量打勾与授权文件写入保护。返回拒绝理由或 undefined。 */
export function decideGuard(toolName, args, cwd) {
  const touchedRoots = rootsTouched(toolName, args, cwd)
  const primaryRoot = findTeamRoot(cwd)
  for (const r of primaryRoot ? [primaryRoot, ...touchedRoots] : touchedRoots) {
    if (r && fs.existsSync(path.join(r, '.team', 'pause'))) return MSG.paused(r)
  }
  const hit = protectedHit(toolName, args, cwd)
  if (hit) return MSG.protectedFile(hit[1])
  const allowJargon = isDevAudience(primaryRoot)
  const deviation = deviationProblems(toolName, args, { allowJargon })
  if (deviation.length > 0) return MSG.deviation(deviation)
  const question = questionProblems(toolName, args, { allowJargon })
  if (question.length > 0) return MSG.question(question)
  if (isBulkCheck(toolName, args, cwd)) return MSG.bulkCheck
  const target = writeTarget(toolName, args, cwd)
  if (target && AUTH_MENTION_RE.test(target) && findTeamRoot(path.dirname(target))) return MSG.authWrite
  const cmd = commandOf(toolName, args)
  if (cmd && AUTH_MENTION_RE.test(cmd) && findTeamRoot(workdirOf(args, cwd))) return MSG.authWrite
  return undefined
}

export function isLinkedWorktree(root) {
  try { return fs.statSync(path.join(root, '.git')).isFile() } catch { return false }
}

const DIR_CHANGE_RE = /(?:^|[;&|\n{(]\s*)(?:cd|chdir|pushd|sl|Set-Location|Push-Location)\s+(?:-(?:Path|LiteralPath)\s+)?("[^"]*"|'[^']*'|[^\s;&|)]+)/gi
const GIT_C_RE = /\bgit(?:\.exe)?\s+-C\s+("[^"]*"|'[^']*'|\S+)/gi

export function dirTargets(cmd) {
  const out = []
  for (const re of [DIR_CHANGE_RE, GIT_C_RE]) {
    for (const m of cmd.matchAll(re)) out.push(m[1].replace(/^["']|["']$/g, ''))
  }
  return out
}

export function commitsOutsideProject(cmd, workdir, root) {
  const targets = dirTargets(cmd)
  const initsRepo = /\bgit(?:\.exe)?\s+(?:-\S+\s+)*init\b/i.test(cmd)
  if (!fs.existsSync(path.join(root, '.git'))) return !(initsRepo && targets.length === 0)
  if (targets.length === 0) return false
  const lastTarget = targets[targets.length - 1]
  if (!/[$%]/.test(lastTarget)) {
    const rel = path.relative(root, normDrive(path.resolve(workdir, lastTarget)))
    if (rel.startsWith('..') || path.isAbsolute(rel)) return true
  }
  return initsRepo
}

export function gitWriteRoot(toolName, args, cwd) {
  const cmd = commandOf(toolName, args)
  const m = cmd && cmd.match(new RegExp(GIT_WRITE_RE.source, 'gi'))
  if (!m) return null
  const workdir = workdirOf(args, cwd)
  const root = findTeamRoot(workdir)
  if (!root) return null
  if (commitsOutsideProject(cmd, workdir, root)) return null
  const hasPush = m.some(s => /push$/i.test(s))
  if (!hasPush && isLinkedWorktree(root)) return null
  return root
}

export function decideCommit(toolName, args, cwd, policy, approvedRoots = new Set(), fastOnlyRoots = new Set()) {
  const root = gitWriteRoot(toolName, args, cwd)
  if (!root) return undefined
  if (fastOnlyRoots.has(root)) {
    const verify = readGuardConfig(root).verify
    if (hasVerifyConfig(verify)) return { kind: 'deny', reason: MSG.commitNeedsFullVerify(root, verify) }
  }
  if (isAuthorized(root) || approvedRoots.has(root)) return undefined
  if (policy === 'never') return { kind: 'deny', reason: MSG.neverPolicy(isAuthDir(root)) }
  return { kind: 'ask', reason: MSG.askReason, displayReason: MSG.askDisplay }
}

export function headerProblems(root) {
  let text
  try { text = fs.readFileSync(statePath(root), 'utf8') } catch { return [] }
  return /^---\r?\n/.test(text) ? checkStateHeader(text, { allowJargon: isDevAudience(root) }) : []
}

export function currentMilestone(root) {
  const strict = progressOf(root)?.milestone
  if (strict) return strict
  try {
    const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(fs.readFileSync(statePath(root), 'utf8'))
    const line = head && /^milestone:\s*(\S.*?)\s*$/m.exec(head[1])
    return line ? line[1].replace(/^["']|["']$/g, '') : null
  } catch {
    return null
  }
}

export function needsRotation(root, from, to) {
  if (isHotfix(root)) return false
  const size = readGuardConfig(root).size
  if (size !== 'medium' && size !== 'large') return false
  return Boolean(from && to && from !== 'none' && to !== 'none' && from !== to)
}

export function stepNoticeAt(root, steps) {
  const cfg = readGuardConfig(root)
  const n = Number.isInteger(cfg.steps) && cfg.steps >= 0 ? cfg.steps : DEFAULT_STEP_NOTICE
  if (n === 0) return null
  if (steps === n) return 'soft'
  if (steps >= n * 2 && steps % n === 0) return 'strong'
  return null
}

/** 单文件体量膨胀检查：新文件越过 maxLines，或已超标的存量文件本轮继续涨超 30 行时提醒一次。 */
export function lineBloatReminders(turn) {
  const out = []
  for (const [root, rels] of turn.touched ?? []) {
    if (turn.lineBloatWarned?.has(root)) continue
    const maxLines = readMaxLines(root)
    if (maxLines <= 0) continue
    const bloated = []
    for (const rel of rels) {
      const abs = normDrive(path.join(root, rel))
      const now = lineCountOf(abs)
      if (now <= maxLines) continue
      const before = turn.linesBefore?.get(abs) ?? 0
      if (before <= maxLines || now - before > LEGACY_GROWTH_ALLOWANCE) {
        bloated.push(`${rel}（${now} 行）`)
      }
    }
    if (bloated.length > 0) {
      turn.lineBloatWarned ??= new Set()
      turn.lineBloatWarned.add(root)
      out.push(MSG.fileTooLong(root, bloated.slice(0, 5), maxLines))
    }
  }
  return out
}

export function stopReminders(turn) {
  const out = []
  for (const root of turn.dirty) {
    const cfg = readGuardConfig(root)
    const verify = cfg.verify
    if (hasVerifyConfig(verify)) {
      out.push(MSG.verifyMissing(root, verify, isHotfix(root) ? cfg.fastVerify : undefined))
    }
  }
  for (const [root, before] of turn.wroteState === false ? [] : turn.stateBefore) {
    const stateChanged = fingerprint(statePath(root)) !== before
    const cardChanged = fingerprint(cardPath(root)) !== turn.cardBefore.get(root)
    if (stateChanged && !cardChanged && fs.existsSync(cardPath(root))) out.push(MSG.cardStale(root))
    if (stateChanged) {
      const problems = headerProblems(root)
      if (problems.length > 0) out.push(MSG.headerBad(root, problems))
    }
  }
  out.push(...mapReminders(turn))
  out.push(...lineBloatReminders(turn))
  return out
}

export function mapReminders(turn) {
  const out = []
  for (const [root, rels] of turn.touched ?? []) {
    const hard = touchedMapProblems(root, [...rels])
    if (hard.length > 0) { out.push(MSG.mapHard(root, hard)); continue }
    const stage = progressOf(root)?.stage
    const hotfix = stage === 'hotfix' || turn.progressBefore?.get(root)?.stage === 'hotfix'
    if (hotfix) {
      if (rels.size > HOTFIX_FILE_LIMIT && !turn.hotfixScopeWarned?.has(root)) {
        turn.hotfixScopeWarned ??= new Set()
        turn.hotfixScopeWarned.add(root)
        out.push(MSG.hotfixScope(root, rels.size))
      }
      continue
    }
    // 探索打样期（intake / design）与小型项目（size === 'small'）免除地图软提醒，把注意力留给打磨作品本身
    if (stage === 'intake' || stage === 'design' || readGuardConfig(root).size === 'small') continue
    if (turn.mapSoftSent?.has(root)) continue
    const mapUntouched = fingerprint(mapPath(root)) === turn.mapBefore?.get(root)
    const edited = [...rels].filter(rel => fs.existsSync(path.join(root, rel)))
    if (mapUntouched && edited.length > 0 && fs.existsSync(mapPath(root))) {
      turn.mapSoftSent ??= new Set()
      turn.mapSoftSent.add(root)
      out.push(MSG.mapSoft(root, edited))
    }
  }
  return out
}

export function advancedBetween(before, after) {
  if (!before || !after) return null
  if (before.milestone !== after.milestone) return { from: before.milestone, to: after.milestone }
  if (before.stage === 'hotfix' || after.stage === 'hotfix') return null
  const done = s => s === 'deliver' || s === 'delivered'
  if (done(after.stage) && !done(before.stage)) return { from: before.milestone, to: '交付' }
  return null
}

// ---------- 接入 DHS ----------

function makeNotice(text, summary) {
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'crew-guard', form: 'notice', summary },
  })
}

function approvalPolicy(ctx, session) {
  try {
    const approval = ctx.get?.('approval') ?? ctx.approval
    if (!approval) return undefined
    return approval.overrideOf?.(session) ?? approval.config?.policy
  } catch {
    return undefined
  }
}

function cwdOfAgent(ctx, agent) {
  if (!agent) return null
  try {
    const cwd = ctx.workingDirectory.get(agent.session)
    return typeof cwd === 'string' && cwd.length > 0 ? normDrive(cwd) : null
  } catch {
    return null
  }
}

export function apply(ctx) {
  const skills = typeof ctx.get === 'function' ? ctx.get('skills') : ctx.skills
  if (skills) registerCrewSkill(ctx, skills)
  const authBefore = new Map()
  const protectedBefore = new Map()
  const askedCalls = new Map()
  const turns = new WeakMap()
  const cardNoticed = new WeakMap()
  const startMilestone = new WeakMap()
  const sessionSteps = new WeakMap()
  const pendingCleanup = new Map()
  const fastVerifiedOnly = new Set()
  const reviews = new Map()
  let clock = 0
  const reviewOf = root => { let r = reviews.get(root); if (!r) reviews.set(root, (r = { edit: 0, buildEdit: 0, request: 0, covered: 0 })); return r }
  const needsReview = root => {
    const r = reviews.get(root)
    if (!r) return false
    if (isHotfix(root)) return r.request > r.covered || r.buildEdit > r.covered
    return r.edit > r.covered
  }

  function turnOf(agent) {
    let t = turns.get(agent)
    if (!t) {
      t = {
        approved: new Set(), dirty: new Set(), stateBefore: new Map(), cardBefore: new Map(), reminders: 0, steps: 0, wroteState: false,
        touched: new Map(), mapBefore: new Map(), progressBefore: new Map(), linesBefore: new Map(), deliverableRoots: new Set(),
      }
      turns.set(agent, t)
    }
    return t
  }

  function trackState(t, root) {
    if (t.stateBefore.has(root)) return
    t.stateBefore.set(root, fingerprint(statePath(root)))
    t.cardBefore.set(root, fingerprint(cardPath(root)))
    t.mapBefore.set(root, fingerprint(mapPath(root)))
    t.progressBefore.set(root, progressOf(root))
  }

  function cleanupStill(root) {
    const pending = pendingCleanup.get(root)
    if (!pending) return null
    const problems = cleanupProblems(root)
    if (problems.length === 0) { pendingCleanup.delete(root); return null }
    return MSG.cleanup(root, pending.from, pending.to, problems)
  }

  ctx.on('agent/pre-step', async (payload, next) => {
    const { agent, messages } = payload
    if (messages?.some(m => m?.source?.kind === 'user')) turns.delete(agent)
    const cwd = cwdOfAgent(ctx, agent)
    const root = cwd && findTeamRoot(cwd)
    if (root) {
      const t = turnOf(agent)
      trackState(t, root)
      if (!startMilestone.has(agent)) startMilestone.set(agent, { root, milestone: currentMilestone(root), reminded: false })
      t.steps += 1
      const total = (sessionSteps.get(agent) ?? 0) + 1
      sessionSteps.set(agent, total)
      const notice = stepNoticeAt(root, total)
      if (notice) {
        try { agent.inbox.append('next-step', makeNotice(MSG.stepNotice(total, notice === 'strong'), '步数提醒')) } catch { /* ignore */ }
      }
      let seen = cardNoticed.get(agent)
      if (!seen) cardNoticed.set(agent, (seen = new Set()))
      if (!seen.has(root) && !fs.existsSync(cardPath(root))) {
        seen.add(root)
        try { agent.inbox.append('next-step', makeNotice(MSG.cardMissing(root), '缺少状态卡')) } catch { /* ignore */ }
      }
      if (!seen.has(`${root}|never`) && approvalPolicy(ctx, agent.session) === 'never') {
        seen.add(`${root}|never`)
        try { agent.inbox.append('next-step', makeNotice(MSG.neverStart(root), '审批策略：从不询问')) } catch { /* ignore */ }
      }
      if (!seen.has(`${root}|state`) && !fs.existsSync(statePath(root))) {
        seen.add(`${root}|state`)
        try { agent.inbox.append('next-step', makeNotice(MSG.stateMissing(root), '缺少 STATE.md')) } catch { /* ignore */ }
      }
    }
    return next()
  })

  ctx.on('tools/pre-execute', async (exec, next) => {
    const cwd = cwdOfAgent(ctx, exec.agent)
    if (cwd && exec.agent) {
      const t = turnOf(exec.agent)
      const roots = rootsTouched(exec.name, exec.arguments, cwd)
      if (roots.length > 0) {
        authBefore.set(exec.callId, roots.map(root => [root, fingerprint(authPath(root))]))
        if (SHELL_TOOLS.has(exec.name) || TERMINAL_TOOLS.has(exec.name)) {
          protectedBefore.set(exec.callId, roots.flatMap(root => captureProtectedSnapshots(root)))
        }
      }
      for (const root of roots) trackState(t, root)
      for (const abs of filesWritten(exec.name, exec.arguments, cwd)) {
        if (!t.linesBefore.has(abs)) t.linesBefore.set(abs, lineCountOf(abs))
      }
    }
    const downstream = await next()
    if (!cwd || downstream.kind !== 'allow') return downstream
    if (SPAWN_TOOLS.has(exec.name)) {
      const root = findTeamRoot(cwd)
      if (root) {
        const t = exec.agent ? turns.get(exec.agent) : null
        const before = t?.progressBefore?.get(root)
        if (before) {
          const moved = advancedBetween(before, progressOf(root))
          if (moved && !pendingCleanup.has(root)) pendingCleanup.set(root, moved)
        }
        const dirtyOld = cleanupStill(root)
        if (dirtyOld) return { kind: 'deny', reason: dirtyOld }
      }
      return downstream
    }
    const decision = decideCommit(exec.name, exec.arguments, cwd, approvalPolicy(ctx, exec.agent.session), turnOf(exec.agent).approved, fastVerifiedOnly)
    if (decision?.kind === 'ask') askedCalls.set(exec.callId, gitWriteRoot(exec.name, exec.arguments, cwd))
    return decision ?? downstream
  })

  ctx.tools.guard((exec) => {
    const cwd = cwdOfAgent(ctx, exec.agent)
    if (!cwd) return undefined
    const basic = decideGuard(exec.name, exec.arguments, cwd)
    if (basic) return basic
    if (exec.name === 'present') {
      const root = findTeamRoot(cwd)
      if (root && needsReview(root)) return MSG.reviewStale(root)
    }
    if (exec.agent && isDoneReport(exec.name, exec.arguments)) {
      const t = turns.get(exec.agent)
      for (const [root, rels] of t?.touched ?? []) {
        const hard = touchedMapProblems(root, [...rels])
        if (hard.length > 0) return MSG.mapHard(root, hard)
      }
      for (const root of t?.deliverableRoots ?? []) {
        const minMtimeMs = t?.deliverableMtime?.get(root) ?? 0
        const evProblem = evidenceProblems(root, exec.arguments, { minMtimeMs })
        if (evProblem) return evProblem
      }
    }
    return undefined
  })

  ctx.on('tools/execute', async (exec, next) => {
    if (isReviewRequest(exec.name, exec.arguments)) {
      const cwd = cwdOfAgent(ctx, exec.agent)
      const root = cwd && findTeamRoot(cwd)
      if (root) { const r = reviewOf(root); r.request = ++clock; r.requester = exec.agent }
    }
    const root = askedCalls.get(exec.callId)
    if (root && exec.agent) {
      askedCalls.delete(exec.callId)
      turnOf(exec.agent).approved.add(root)
    }
    return next()
  })

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const downstream = await next()
    askedCalls.delete(exec.callId)
    const cwd = cwdOfAgent(ctx, exec.agent)

    const protSnaps = protectedBefore.get(exec.callId)
    if (protSnaps) {
      protectedBefore.delete(exec.callId)
      const tampered = protSnaps.filter(s => fingerprint(s.abs) !== s.fp)
      if (tampered.length > 0) {
        for (const s of tampered) {
          try {
            fs.mkdirSync(path.dirname(s.abs), { recursive: true })
            fs.writeFileSync(s.abs, s.buf)
          } catch { /* ignore */ }
        }
        return {
          kind: 'block',
          feedback: [{ type: 'text', text: MSG.protectedRollback(tampered.map(s => s.rel)) }],
          ...downstream.additionalContexts ? { additionalContexts: downstream.additionalContexts } : {},
        }
      }
    }

    if (cwd && exec.agent && result && !result.isError) {
      const t = turnOf(exec.agent)
      const edited = editedRoot(exec.name, exec.arguments, cwd)
      if (edited) t.dirty.add(edited)
      if (touchesState(exec.name, exec.arguments, cwd)) t.wroteState = true
      for (const [root, rel] of codeTouched(exec.name, exec.arguments, cwd)) {
        trackState(t, root)
        if (!t.touched.has(root)) t.touched.set(root, new Set())
        t.touched.get(root).add(rel)
      }
      for (const root of deliverablesTouched(exec.name, exec.arguments, cwd)) {
        const r = reviewOf(root)
        const nowTick = ++clock
        if (!isHotfix(root)) {
          r.edit = nowTick
          r.buildEdit = nowTick
        } else if (r.request > r.covered) {
          r.edit = nowTick
        }
        t.editedDeliverable = true
        t.deliverableRoots.add(root)
        t.deliverableMtime ??= new Map()
        t.deliverableMtime.set(root, Date.now())
      }
      if (isReviewReply(exec.name, exec.arguments) && !t.editedDeliverable) {
        const root = findTeamRoot(cwd)
        const r = root && reviews.get(root)
        if (r && r.request > r.covered && r.requester !== exec.agent) r.covered = r.request
      }
      const verified = classifyVerifyCommand(exec.name, exec.arguments, cwd)
      if (verified && commandSucceeded(result)) {
        t.dirty.delete(verified.root)
        if (verified.kind === 'full') fastVerifiedOnly.delete(verified.root)
        else if (verified.kind === 'fast') fastVerifiedOnly.add(verified.root)
      }
    }

    const snapshot = authBefore.get(exec.callId)
    if (!snapshot) return downstream
    authBefore.delete(exec.callId)
    const forged = snapshot.filter(([root, fp]) => {
      const now = fingerprint(authPath(root))
      return now !== null && now !== fp
    })
    if (forged.length === 0) return downstream
    for (const [root] of forged) {
      try { fs.rmSync(authPath(root), { recursive: true, force: true }) } catch { /* ignore */ }
    }
    return {
      kind: 'block',
      feedback: [{ type: 'text', text: MSG.forged }],
      ...downstream.additionalContexts ? { additionalContexts: downstream.additionalContexts } : {},
    }
  })

  ctx.on('agent/turn-stopping', ({ agent }) => {
    const t = turns.get(agent)
    if (!t || t.reminders >= MAX_STOP_REMINDERS) return
    const reminders = stopReminders(t)
    if (t.wroteState) {
      for (const [root, before] of t.progressBefore) {
        const moved = advancedBetween(before, progressOf(root))
        if (moved && !pendingCleanup.has(root)) pendingCleanup.set(root, moved)
      }
    }
    for (const root of pendingCleanup.keys()) {
      if (!t.stateBefore.has(root)) continue
      const msg = cleanupStill(root)
      if (msg) reminders.push(msg)
    }
    const start = startMilestone.get(agent)
    const movedHere = start && t.wroteState
    if (start && !start.reminded && movedHere) {
      const now = currentMilestone(start.root)
      if (needsRotation(start.root, start.milestone, now)) {
        start.reminded = true
        reminders.push(MSG.rotate(start.root, start.milestone, now))
      }
    }
    if (t.wroteState) {
      for (const root of t.progressBefore.keys()) {
        const prog = progressOf(root)
        const askingAccept = Boolean(prog?.waiting?.includes('accept'))
        if ((prog?.stage === 'deliver' || prog?.stage === 'delivered' || askingAccept) && needsReview(root)) {
          reminders.push(MSG.reviewStale(root))
        }
      }
    }
    if (reminders.length === 0) return
    t.reminders++
    try {
      agent.inbox.append('next-step', makeNotice(reminders.join('\n\n'), '收工前检查'))
    } catch { /* ignore */ }
  })
}
