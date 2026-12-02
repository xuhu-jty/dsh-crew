// crew-guard：crew 微内核硬刹车与 skill 注册。只在带 .team/ 目录的项目里生效，零行业耦合。
//
// 核心机制：
// 1. 提交审批与授权防伪造（.team/commit-authorized 必须是用户本人建的空文件，同名目录不算）。
// 2. 可配置交付物原语（guard.json deliverables / protected / maxLines / evidence）：
//    - deliverables：声明核心产出通配路径（如 manuscript/*.md、scenes/*），改动同样触发收工前 verify 与资产地图对账；普通说明文档仍免检。
//    - protected：锁死用户已拍板的首件样板或定稿章节，AI 擅改直接拦截。
//    - maxLines：新增或大幅扩写越过单文件行数红线时提醒拆分（存量老文件小幅热修不误拦）。
//    - evidence：开启 visual / metric 时，成员完成回报缺少真实画面核验或基线对比数据会被退回。
// 3. 双速轨道（build 常规里程碑 + hotfix 轻量热修支持 fastVerify，提交前补跑完整 verify）。
// 4. 状态卡保鲜、里程碑推进清理、中英文交付报告豁免的改后复审、步数提醒、逐条打勾、大白话检查（audience: "dev" 可放宽）。

import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { registerCrewSkill } from './skill.js'
import { checkStateHeader, jargonIn, parseStateHeader } from './state.js'
import { parseReport } from './reports.js'
import {
  MAP_REL,
  cleanupProblems,
  isMappedCodeFor,
  mapPath,
  matchesGlob,
  norm,
  readDeliverablePatterns,
  readEvidenceKinds,
  readGuardJson,
  readMaxLines,
  readProtectedPatterns,
  touchedMapProblems,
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

const GIT_WRITE_RE = /(^|[\s;&|(`'"])git(\s+-\S+(\s+(?!commit\b|push\b)[^\s;&|-]\S*)?)*\s+(commit|push)\b/i
const AUTH_MENTION_RE = /commit-authorized/i
const DELIVERY_DOC_RE = /(?:deliver|交付报告|验收报告)/i
const VISUAL_EVIDENCE_RE = /(\.(png|jpe?g|webp|gif|mp4)\b|截图|关键帧|首尾帧|真机画面|画面核验|视觉核对|渲染图|缩略图|样片)/i
const METRIC_EVIDENCE_RE = /(→|->|基线|对照|胜率|得分|分数|耗时|准确率|ms\b|fps\b|%|\d+\.\d+)/i

// ---------- 路径与文件 ----------

export function findTeamRoot(dir) {
  let cur = path.resolve(dir)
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
  return typeof p === 'string' && p.length > 0 ? path.resolve(cwd, p) : null
}

function workdirOf(args, cwd) {
  return args && typeof args === 'object' && typeof args.workdir === 'string' ? path.resolve(cwd, args.workdir) : cwd
}

export function filesWritten(toolName, args, cwd) {
  const targets = []
  const target = writeTarget(toolName, args, cwd)
  if (target) targets.push(target)
  if (PATCH_TOOLS.has(toolName)) {
    const text = typeof args?.patch === 'string' ? args.patch : typeof args?.input === 'string' ? args.input : JSON.stringify(args ?? {})
    for (const m of text.matchAll(/\*\*\* (?:Add|Update|Delete) File: ([^\n\\]+)/g)) targets.push(path.resolve(cwd, m[1].trim()))
    for (const m of text.matchAll(/\*\*\* Move to: ([^\n\\]+)/g)) targets.push(path.resolve(cwd, m[1].trim()))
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
  if (rel === CARD_FILE || rel.split('/')[0] === '.team') return false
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

export function isReviewRequest(toolName, args) {
  if (SPAWN_TOOLS.has(toolName)) return REVIEW_NAME_RE.test(`${args?.name ?? ''} ${args?.description ?? ''}`)
  if (toolName === 'send_message') return REVIEW_NAME_RE.test(String(args?.agent ?? '')) && !isDoneReport(toolName, args)
  return false
}

export function isReviewReply(toolName, args) {
  if (toolName !== 'send_message' || isReviewRequest(toolName, args)) return false
  const text = args?.message ?? args?.text ?? args?.content
  return typeof text === 'string' && text.trim().length > 0
}

export function isBulkCheck(toolName, args, cwd) {
  if (toolName !== 'edit' || !args?.replace_all) return false
  const target = writeTarget(toolName, args, cwd)
  return Boolean(target && /PROJECT\.md$/i.test(target) && /\[ \]/.test(String(args.old_string ?? '')) && /\[[xX]\]/.test(String(args.new_string ?? '')))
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
  if (/doc-check\.mjs\s+--confirm/i.test(cmd)) return true
  return /STATE\.md/i.test(cmd) && STATE_WRITE_RE.test(cmd)
}

const STATE_WRITE_RE = /Set-Content|Add-Content|Out-File|New-Item|Move-Item|Copy-Item|Remove-Item|WriteAllText|writeFileSync|\bsed\s+-i|\btee\b|\b(?:mv|cp|rm)\s|>/i

function matchesVerifyPattern(cmd, pattern) {
  if (typeof pattern === 'string') return pattern.length > 0 && cmd.includes(pattern)
  if (Array.isArray(pattern)) return pattern.some(item => typeof item === 'string' && item.length > 0 && cmd.includes(item))
  return false
}

export function progressOf(root) {
  try {
    const h = parseStateHeader(fs.readFileSync(statePath(root), 'utf8'))
    return h.ok ? { stage: h.stage, milestone: h.milestone } : null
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
  if (matchesVerifyPattern(cmd, cfg.verify)) return { root, kind: 'full' }
  if (isHotfix(root) && matchesVerifyPattern(cmd, cfg.fastVerify)) return { root, kind: 'fast' }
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
    `[crew 刹车] 项目 ${root} 在热修期间只跑过局部快测（fastVerify），还没有跑通完整验证命令（${verify}）。`,
    `先运行一次完整验证（${verify}），通过后再执行 git commit。`,
  ].join('\n'),
  askReason: 'crew：git 提交/推送需要用户批准（项目没有整批提交授权文件 .team/commit-authorized）',
  askDisplay: {
    en: 'crew: this git commit/push needs your approval.',
    zh: 'crew：agent 想执行 git 提交/推送，需要你批准。',
  },
  verifyMissing: (root, verify, fastVerify) => [
    `[crew 刹车] 这一轮你改动了 ${root} 里的产出文件，但改动之后还没有跑通验证命令（${fastVerify ? `快测 ${Array.isArray(fastVerify) ? fastVerify.join(' / ') : fastVerify} 或完整验证 ${verify}` : verify}）。`,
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
    `[crew 刹车] 项目 ${root} 的交付物在最近一次独立评审之后又改过，还没有人复审，不能当成定稿交出去。`,
    '现在该做的：把这次改了哪些地方（对照评审意见的编号）send_message 给原来的评审员，请它定向复核：只看改过的地方，加上有没有改出新问题。',
    '原评审员已退场或上下文太长：派一个新评审员。不要自己当复核人交付。',
    '复核回报回来以后再交付；复核又提出要改的，改完再走一遍。',
    '复核结论（"PASS""可以交"）写进 .team/ 下的证据或交付报告，不要回写进交付物本身：改交付物哪怕只加一句"复核通过"也算改过，又要再复审。',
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
  deviation: (problems) => [
    '[crew 刹车] 这条回报的"偏离："一行是要汇总给用户看的事，现在用户看不懂：' + problems.join('、') + '。',
    '改成一句大白话再发：只写会影响用户的取舍，60 字以内，不带文件名、路径、命令、代码。',
    '纯技术细节（探针、脚本、目录、命令）写进报告文件；没有影响用户的取舍就只写"偏离：无"。',
  ].join('\n'),
  question: (problems) => [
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
    `[crew 刹车] 资产地图 ${root}/${MAP_REL} 没跟上你改的产出文件：`,
    ...problems.slice(0, 8).map(p => `- ${p}`),
    '每个产出文件（或分章目录）一行：<路径> | 负责：… | 一起看：… | 被依赖：… | 别改错：…（只写现状与红线，控制在 260 字内；详见 reference/lifecycle.md §4）。',
    '改好再回报、再收尾：地图过期，后面的人就会照着旧的结构干活。',
  ].join('\n'),
  mapSoft: (root, files) => [
    `[crew 提醒] 这一轮你改了 ${files.slice(0, 8).join('、')}，但没动过资产地图 ${root}/${MAP_REL}。`,
    '只有当文件职责、对外依赖或红线真正变了时才覆盖那一行（只写现在的样子，禁止往行尾追加版本历史）；都没变就不用动。',
  ].join('\n'),
  fileTooLong: (root, bloated, maxLines) => [
    `[crew 提醒] 项目 ${root} 有产出文件越过了单文件 ${maxLines} 行健康线：${bloated.join('、')}。`,
    '不要继续往单文件巨石里堆逻辑（后面每改一处都会越来越慢）：能按职责拆分的现在拆开并同步地图；确实无法拆分的，在状态卡说明原因。',
  ].join('\n'),
  visualEvidenceMissing: root => [
    `[crew 刹车] 项目 ${root} 开启了视觉证据门禁（guard.json 的 evidence 含 visual），光跑通命令行不算完成。`,
    '请实际渲染并抽出关键帧或界面截图，亲眼核对遮挡、错位、字幕与节奏，把截图路径或视觉核验结果写进回报的「检查：」再发（若本任务纯改后台且无画面变化，在「未验证：」写明原因）。',
  ].join('\n'),
  metricEvidenceMissing: root => [
    `[crew 刹车] 项目 ${root} 开启了指标证据门禁（guard.json 的 evidence 含 metric），不能只写"通过了"。`,
    '请在回报的「检查：」或「结果：」里附上与已校准基线的具体对比数据（例如局数、胜率、得分、耗时前后对比）；若本任务不涉及指标变化，在「未验证：」写明原因。',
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

/** 校验完成回报是否满足 guard.json 声明的 visual / metric 证据门禁。 */
export function evidenceProblems(root, args) {
  const kinds = readEvidenceKinds(root)
  if (kinds.length === 0) return null
  const raw = String(args?.message ?? args?.text ?? args?.content ?? '')
  const body = raw.replace(/^Agent\s+\S+\s+sent a message:\s*/u, '')
  const report = parseReport(body)
  if (!report) return null
  const unverifiedExplained = Boolean(report.unverified && !NONE_RE.test(report.unverified.trim()))
  if (unverifiedExplained) return null
  const combined = `${report.checks ?? ''}\n${report.output ?? ''}\n${report.result ?? ''}`
  if (kinds.includes('visual') && !VISUAL_EVIDENCE_RE.test(combined)) return MSG.visualEvidenceMissing(root)
  if (kinds.includes('metric') && !METRIC_EVIDENCE_RE.test(combined)) return MSG.metricEvidenceMissing(root)
  return null
}

export const OPTION_LIMIT = 60
export const QUESTION_LIMIT = 80
const EVERYDAY_LATIN = new Set(['ai', 'app', 'ppt', 'pdf', 'word', 'excel', 'mac', 'windows', 'iphone', 'ipad', 'android', 'github', 'qq', 'ok', 'wifi', 'wi-fi', 'vip', 'id', 'pc', 'usb'])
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
    const where = `第 ${i + 1} 题`
    const qText = `${q?.header ?? ''} ${q?.question ?? ''}`
    const qp = plainProblems(qText)
    if (qp.length > 0) out.push(`${where}题目：${qp.join('、')}`)
    if (String(q?.question ?? '').length > QUESTION_LIMIT) out.push(`${where}题目太长（${String(q.question).length} 字）`)
    for (const op of Array.isArray(q?.options) ? q.options : []) {
      const label = String(op?.label ?? '')
      const desc = String(op?.description ?? '')
      const p = plainProblems(`${label} ${desc}`)
      if (p.length > 0) out.push(`${where}选项「${label.slice(0, 20)}」：${p.join('、')}`)
      if (desc.length > OPTION_LIMIT) out.push(`${where}选项「${label.slice(0, 20)}」说明太长（${desc.length} 字）`)
    }
  })
  return out
}

/** 事前判断（守卫用）：暂停、定稿保护、偏离、提问大白话、批量打勾与授权文件写入保护。返回拒绝理由或 undefined。 */
export function decideGuard(toolName, args, cwd) {
  const root = findTeamRoot(cwd)
  if (root && fs.existsSync(path.join(root, '.team', 'pause'))) return MSG.paused(root)
  const hit = protectedHit(toolName, args, cwd)
  if (hit) return MSG.protectedFile(hit[1])
  const allowJargon = isDevAudience(root)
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
const GIT_C_RE = /\bgit\s+-C\s+("[^"]*"|'[^']*'|\S+)/gi

export function dirTargets(cmd) {
  const out = []
  for (const re of [DIR_CHANGE_RE, GIT_C_RE]) {
    for (const m of cmd.matchAll(re)) out.push(m[1].replace(/^["']|["']$/g, ''))
  }
  return out
}

export function commitsOutsideProject(cmd, workdir, root) {
  const targets = dirTargets(cmd)
  const initsRepo = /\bgit\s+(?:-\S+\s+)*init\b/i.test(cmd)
  if (!fs.existsSync(path.join(root, '.git'))) return !(initsRepo && targets.length === 0)
  const outside = targets.some((t) => {
    if (/[$%]/.test(t)) return false
    const rel = path.relative(root, path.resolve(workdir, t))
    return rel.startsWith('..') || path.isAbsolute(rel)
  })
  if (outside) return true
  return targets.length > 0 && initsRepo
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
    if (typeof verify === 'string' && verify.length > 0) return { kind: 'deny', reason: MSG.commitNeedsFullVerify(root, verify) }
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
      const abs = path.join(root, rel)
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
    if (typeof verify === 'string' && verify.length > 0) {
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
    const hotfix = isHotfix(root) || turn.progressBefore?.get(root)?.stage === 'hotfix'
    if (hotfix) {
      if (rels.size > HOTFIX_FILE_LIMIT && !turn.hotfixScopeWarned?.has(root)) {
        turn.hotfixScopeWarned ??= new Set()
        turn.hotfixScopeWarned.add(root)
        out.push(MSG.hotfixScope(root, rels.size))
      }
      continue
    }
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
    return typeof cwd === 'string' && cwd.length > 0 ? cwd : null
  } catch {
    return null
  }
}

export function apply(ctx) {
  const skills = typeof ctx.get === 'function' ? ctx.get('skills') : ctx.skills
  if (skills) registerCrewSkill(ctx, skills)
  const authBefore = new Map()
  const askedCalls = new Map()
  const turns = new WeakMap()
  const cardNoticed = new WeakMap()
  const startMilestone = new WeakMap()
  const sessionSteps = new WeakMap()
  const pendingCleanup = new Map()
  const fastVerifiedOnly = new Set()
  const reviews = new Map()
  let clock = 0
  const reviewOf = root => { let r = reviews.get(root); if (!r) reviews.set(root, (r = { edit: 0, request: 0, covered: 0 })); return r }
  const needsReview = root => {
    const r = reviews.get(root)
    if (!r) return false
    if (isHotfix(root)) return r.request > r.covered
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
      if (roots.length > 0) authBefore.set(exec.callId, roots.map(root => [root, fingerprint(authPath(root))]))
      for (const root of roots) trackState(t, root)
      for (const abs of filesWritten(exec.name, exec.arguments, cwd)) {
        if (!t.linesBefore.has(abs)) t.linesBefore.set(abs, lineCountOf(abs))
      }
    }
    const downstream = await next()
    if (!cwd || downstream.kind !== 'allow') return downstream
    if (SPAWN_TOOLS.has(exec.name)) {
      const root = findTeamRoot(cwd)
      const dirtyOld = root && cleanupStill(root)
      return dirtyOld ? { kind: 'deny', reason: dirtyOld } : downstream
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
        const evProblem = evidenceProblems(root, exec.arguments)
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
        if (!isHotfix(root) || r.request > r.covered) r.edit = ++clock
        t.editedDeliverable = true
        t.deliverableRoots.add(root)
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
        const stage = progressOf(root)?.stage
        if ((stage === 'deliver' || stage === 'delivered') && needsReview(root)) reminders.push(MSG.reviewStale(root))
      }
    }
    if (reminders.length === 0) return
    t.reminders++
    try {
      agent.inbox.append('next-step', makeNotice(reminders.join('\n\n'), '收工前检查'))
    } catch { /* ignore */ }
  })
}
