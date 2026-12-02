/**
 * Parser for member hand-over reports (reference/team-ops.md), used by crew-guard to check
 * the user-facing `偏离` line before a member sends a report.
 */

const HEAD = /^\s*\[任务\s+(task-\d+)\]\s*(完成|阻塞|需要决定)\s*(?:[·•\-—:：]\s*)?(.*)$/u
const LABELS = { 结果: 'result', 交付: 'output', 检查: 'checks', 偏离: 'deviation', 文档: 'docs', 未验证: 'unverified', 遗留: 'leftover' }
const LABEL_LINE = new RegExp(`^\\s*(${Object.keys(LABELS).join('|')})\\s*[：:]\\s*(.*)$`, 'u')
/** Any short Chinese label at the start of a line ("问题：", "证据：") that is not one of ours. */
const OTHER_LABEL = /^\s*[一-龥]{1,6}\s*[：:]/u
const FIELD_LIMIT = 400
const SUMMARY_LIMIT = 240

const clip = (text, limit) => (text.length > limit ? `${text.slice(0, limit - 1)}…` : text)

/** A message without the "[任务 task-N]" line still counts as a report when it has this many labels. */
const LOOSE_LABELS = 3

/**
 * Parse one report body. Returns null when the text is not a task report.
 * @param {string} text - message text, normally starting with "[任务 task-N] …".
 * @returns {null | {taskId: string|null, status: string, summary: string, result?: string, output?: string, checks?: string, deviation?: string, docs?: string, unverified?: string, leftover?: string}}
 */
export function parseReport(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const first = lines.findIndex(line => line.trim() !== '')
  if (first < 0) return null
  const head = HEAD.exec(lines[first])
  if (!head && lines.filter(line => LABEL_LINE.test(line)).length < LOOSE_LABELS) return null
  const report = head ? { taskId: head[1], status: head[2], summary: clip(head[3].trim(), SUMMARY_LIMIT) } : { taskId: null, status: '完成', summary: '' }
  let current = null
  for (const line of lines.slice(head ? first + 1 : first)) {
    const labelled = LABEL_LINE.exec(line)
    if (labelled) {
      current = LABELS[labelled[1]]
      report[current] = labelled[2].trim()
    } else if (OTHER_LABEL.test(line)) {
      current = null
    } else if (current && line.trim() !== '' && !/^\s*#{1,6}\s/.test(line)) {
      report[current] = `${report[current]}\n${line.trim()}`.trim()
    } else if (line.trim() === '') {
      current = null
    }
  }
  for (const key of Object.values(LABELS)) if (report[key] !== undefined) report[key] = clip(report[key], FIELD_LIMIT)
  if (isOutline(report.summary)) report.summary = ''
  if (!report.summary && report.result) report.summary = clip(report.result, SUMMARY_LIMIT)
  if (!report.summary) report.summary = clip(firstBodySentence(lines.slice(first + 1)), SUMMARY_LIMIT)
  return report
}

const OUTLINE_WORD = /^(结果|结论|摘要|证据|证据路径|文档|遗留|遗留与风险|风险|交付|检查|未验证|关键)$/u

function isOutline(text) {
  const parts = String(text ?? '').split(/\s*[·・/、|]\s*/u).map(part => part.trim()).filter(Boolean)
  return parts.length > 0 && parts.every(part => OUTLINE_WORD.test(part))
}

function firstBodySentence(lines) {
  for (const raw of lines) {
    const line = raw.replace(/^[\s■□●○•▪\-*#>]+/u, '').replace(/\*\*/g, '').trim()
    if (line === '' || LABEL_LINE.test(raw)) continue
    return /^(.+?[。！？.!?])/u.exec(line)?.[1] ?? line
  }
  return ''
}
