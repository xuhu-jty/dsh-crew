/**
 * The machine-readable header of `.team/STATE.md` (templates/STATE.md): one place for its rules.
 * Used by `lib/guard.js` and `scripts/doc-check.mjs`.
 */

export const STAGES = ['intake', 'plan', 'design', 'foundation', 'build', 'hotfix', 'deliver', 'delivered', 'paused']
/** Waiting kinds, most urgent first. */
export const WAIT_KINDS = ['authorize', 'accept', 'decide', 'answer', 'act']

const HEADER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/
/** `confirmed: <date> <fingerprint>` (fingerprint from lib/requirements.js), or `none`. */
const CONFIRMED = /^(\d{4}-\d{2}-\d{2})\s+([0-9a-f]{8})$/

/** @returns {{date: string, fingerprint: string} | null} */
function parseConfirmed(value) {
  const m = CONFIRMED.exec(String(value ?? '').trim())
  return m ? { date: m[1], fingerprint: m[2] } : null
}

/**
 * Lenient read. Unknown waiting kinds are dropped; a bad stage means "no header".
 * @param {string} text - whole STATE.md text.
 * @returns {{ok: true, stage: string, milestone: string, updated: string, confirmed: {date: string, fingerprint: string} | null, waiting: {kind: string, text: string}[]} | {ok: false}}
 */
export function parseStateHeader(text) {
  const match = HEADER.exec(String(text ?? ''))
  if (!match) return { ok: false }
  const fields = {}
  const waiting = []
  let inWaiting = false
  for (const line of match[1].split(/\r?\n/)) {
    const item = /^\s+-\s+([a-z]+):\s*(.+)$/.exec(line)
    if (item && inWaiting) {
      if (WAIT_KINDS.includes(item[1])) waiting.push({ kind: item[1], text: item[2].trim() })
      continue
    }
    const kv = /^([a-z]+):\s*(.*)$/.exec(line)
    if (!kv) continue
    fields[kv[1]] = kv[2].trim()
    inWaiting = kv[1] === 'waiting'
  }
  if (!STAGES.includes(fields.stage)) return { ok: false }
  return { ok: true, stage: fields.stage, milestone: fields.milestone ?? 'none', updated: fields.updated ?? '', confirmed: parseConfirmed(fields.confirmed), waiting }
}

/**
 * Things a waiting sentence must not contain for non-technical users: file names, paths,
 * task ids, command flags and code quotes.
 */
const JARGON = [
  [/`/, '代码引号'],
  [/[\w-]+\.(md|js|mjs|cjs|ts|tsx|jsx|json|ya?ml|ps1|sh|py|html|css|toml|lock|go|rs|java|sql)\b/i, '文件名'],
  [/[A-Za-z]:\\|(^|[\s(（])\.{0,2}\/[\w.-]+\/|\\[\w.-]+\\/, '路径'],
  [/\btask-\d+\b/i, '任务编号'],
  [/(^|\s)--?[a-z][\w-]*/i, '命令参数'],
  [/\bcwd\b|探针|变异|非产品问题/i, '过程细节'],
]

/** Which kinds of jargon a sentence shown to the user contains; empty when it reads plainly. */
export function jargonIn(text) {
  return JARGON.filter(([re]) => re.test(String(text ?? ''))).map(([, name]) => name)
}

/**
 * Strict check for the milestone gate and turn-stopping brake: every problem as a plain-Chinese sentence.
 * @param {string} text - whole STATE.md text.
 * @param {{allowJargon?: boolean}} [options]
 * @returns {string[]} problems; empty when the header is valid.
 */
export function checkStateHeader(text, options = {}) {
  const out = []
  const m = HEADER.exec(String(text ?? ''))
  if (!m) return ['缺少文件头：第一行起用 --- 包住 stage / milestone / updated / waiting（模板见 templates/STATE.md）']
  const fields = {}
  let waiting = null
  for (const line of m[1].split(/\r?\n/)) {
    if (/^\s*(#.*)?$/.test(line)) continue
    const item = /^\s+-\s+([a-z]+):\s*(.*)$/.exec(line)
    if (item) {
      if (waiting === null) { out.push(`列表项不在 waiting 下面：${line.trim()}`); continue }
      if (!WAIT_KINDS.includes(item[1])) out.push(`waiting 类型 "${item[1]}" 不认识，只能是 ${WAIT_KINDS.join(' / ')}`)
      if (item[2].trim().length === 0 || /^<.*>$/.test(item[2].trim())) out.push(`waiting 有一条没写内容：${line.trim()}`)
      else if (!options.allowJargon && jargonIn(item[2]).length > 0) out.push(`waiting 这一条用户看不懂（有${jargonIn(item[2]).join('、')}）：${item[2].trim()}。改成不懂技术的人也能看懂的一句话，细节写进正文"等用户"一节`)
      waiting.push(item[2])
      continue
    }
    const kv = /^([a-z]+):\s*(.*)$/.exec(line)
    if (!kv) { out.push(`文件头这一行看不懂：${line.trim()}`); continue }
    fields[kv[1]] = kv[2].trim()
    if (kv[1] === 'waiting') {
      if (kv[2].trim() === '[]' || kv[2].trim() === '') waiting = []
      else out.push('waiting 要么写 []，要么在下面逐行写 "  - 类型: 一句话"')
    }
  }
  if (!STAGES.includes(fields.stage)) out.push(`stage "${fields.stage ?? ''}" 不对，只能是 ${STAGES.join(' / ')}`)
  if (!/^(none|M-?\d+)$/.test(fields.milestone ?? '')) out.push(`milestone "${fields.milestone ?? ''}" 不对，写 none 或 M0、M1…`)
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})$/.test(fields.updated ?? '')) out.push(`updated "${fields.updated ?? ''}" 要带时区，例如 2026-11-16T20:00-08:00`)
  if ('confirmed' in fields && fields.confirmed !== 'none' && !parseConfirmed(fields.confirmed)) out.push(`confirmed "${fields.confirmed}" 不对，写 none 或 "日期 指纹"，用 doc-check.mjs --confirm 生成`)
  if (!('waiting' in fields)) out.push('缺少 waiting（没有就写 waiting: []）')
  return out
}
