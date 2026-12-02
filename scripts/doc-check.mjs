#!/usr/bin/env node
// 文档与防伪检查：
// 1. 活文档无残留"待定/TODO"标记、无断链、不超行数上限（AGENTS.local.md / craft.md 40 行，STATE.md 150 行，PROJECT.md 350 行）；
// 2. 需求指纹对齐、成功标准勾选检查、资产地图对账、里程碑过程文件清理（--milestone）；
// 3. 手艺卡（.team/craft.md）防幻觉验真：引用的技能子文件必须真实存在；声明"对标"必须附真实 URL 或本地样本路径（无外部原件须如实声明）；
// 4. 反剧场式假验证（Verification Theater）：项目存在代码或页面产物时，verify 脚本不得仅靠 readFileSync 字符串正则冒充真实运行测试。
import fs from 'node:fs'
import path from 'node:path'
import { isDevAudience } from '../lib/guard.js'
import { requirementsFingerprint, upgradeLine } from '../lib/requirements.js'
import { checkStateHeader, parseStateHeader } from '../lib/state.js'
import { codeFiles, leftoverAdvice, leftoverProcessFiles, readGuardJson, scanMapProblems } from '../lib/freshness.js'

const args = process.argv.slice(2)
const confirmMode = args.includes('--confirm')
const milestoneMode = args.includes('--milestone')
const positional = args.filter(a => !a.startsWith('--'))
const root = path.resolve(positional[0] ?? '.')
const statePath = path.join(root, '.team', 'STATE.md')
const projectPath = path.join(root, 'PROJECT.md')
const craftPath = path.join(root, '.team', 'craft.md')

if (confirmMode) {
  const fail = (message) => { console.log(message); process.exit(1) }
  if (!fs.existsSync(projectPath)) fail(`没有 PROJECT.md：${projectPath}`)
  const fingerprint = requirementsFingerprint(fs.readFileSync(projectPath, 'utf8'))
  if (!fingerprint) fail('PROJECT.md 里没有 目的 / 用户与场景 / 成功标准 / 范围 / 假设 任何一节，没有可确认的内容')
  if (!fs.existsSync(statePath)) fail(`没有 .team/STATE.md：${statePath}`)
  const text = fs.readFileSync(statePath, 'utf8')
  const header = /^---(\r?\n)([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)
  if (!header) fail('.team/STATE.md 缺少文件头（模板见 templates/STATE.md），先补上再确认')
  const eol = header[1]
  const now = new Date()
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const lines = header[2].split(/\r?\n/).filter(line => !/^confirmed:/.test(line))
  const at = lines.findIndex(line => /^waiting:/.test(line))
  lines.splice(at < 0 ? lines.length : at, 0, `confirmed: ${date} ${fingerprint}`)
  fs.writeFileSync(statePath, `---${eol}${lines.join(eol)}${eol}---${eol}${text.slice(header[0].length)}`)
  console.log(`已记下需求确认：${date} ${fingerprint}`)
  process.exit(0)
}

const LIMITS = { 'AGENTS.local.md': 40, '.team/craft.md': 40, '.team/STATE.md': 150, 'PROJECT.md': 350 }
const MARKERS = /(?<!保持|设为|处于|状态为|状态是|仍为|转为|标为|显示为|置为)待(用户)?(拍板|确认|定|补|核实)|(?<![A-Za-z0-9_])(TODO|TBD|FIXME)(?![A-Za-z0-9_])/
const SKIP_DIRS = new Set(['node_modules', '.git', '.team', 'target', 'dist', 'build', 'tools', 'vendor', '_spike', '_inspect', '_v1', '_explorations'])

function safeDecode(raw) {
  try { return decodeURI(raw) } catch { return raw }
}

function liveDocs() {
  const files = []
  for (const name of ['AGENTS.local.md', 'PROJECT.md', 'PRODUCT.md', 'DESIGN.md', 'STORYBOARD.md', 'SPEC.md', 'README.md', 'CHANGELOG.md']) {
    if (fs.existsSync(path.join(root, name))) files.push(name)
  }
  for (const name of ['.team/STATE.md', '.team/craft.md']) {
    if (fs.existsSync(path.join(root, name))) files.push(name)
  }
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = path.join(dir, e.name)
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(rel) } else if (/\.md$/i.test(e.name)) files.push(rel.split(path.sep).join('/'))
    }
  }
  if (fs.existsSync(path.join(root, 'docs'))) walk('docs')
  return files
}

function countOpenCriteria(projectText) {
  const lines = projectText.split(/\r?\n/)
  let inCriteria = false
  let inFence = false
  let open = 0
  for (const line of lines) {
    if (/^\s*```/.test(line)) { inFence = !inFence; continue }
    if (inFence) continue
    const h2 = /^##\s+(.+?)\s*$/.exec(line)
    if (h2) { inCriteria = /^成功标准/.test(h2[1]); continue }
    if (inCriteria && /^\s*[-*]\s+\[ \]/.test(line)) open++
  }
  return open
}

function checkCraftProvenance(craftText) {
  const errs = []
  const lines = craftText.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    // 1. 核验复用工具行内引用的本地技能目录与反引号子文件是否真实存在
    if (/^\s*-\s*复用工具/.test(line)) {
      const absDirs = [...line.matchAll(/`([A-Za-z]:[\\/][^`]+|\/[^`]+)`/g)]
        .map(m => m[1])
        .filter(p => { try { return fs.statSync(p).isDirectory() } catch { return false } })
      const relFiles = [...line.matchAll(/`(?![A-Za-z]:[\\/]|\/)([\w./\\-]+?\.(?:md|m?js|cjs|ts|json|py|sh|ps1|html|css))`/gi)].map(m => m[1])
      if (absDirs.length > 0) {
        for (const rel of relFiles) {
          const existsAnywhere = absDirs.some(d => fs.existsSync(path.resolve(d, rel))) || fs.existsSync(path.resolve(root, rel))
          if (!existsAnywhere) {
            errs.push(`.team/craft.md:${i + 1} 引用了不存在的文件「${rel}」（严禁凭记忆虚构文件名作为裁剪或屏蔽依据）`)
          }
        }
      }
    }
    // 2. 核验活标尺行：若声明"对标"且未写"无外部原件"，必须附真实 URL 或磁盘上存在的本地样本路径
    if (/^\s*-\s*活标尺/.test(line) && /对标/.test(line) && !/无外部原件/.test(line)) {
      const hasUrl = /https?:\/\/[^\s)）>`]+/i.test(line)
      const pathCandidates = [
        ...[...line.matchAll(/`([^`]+)`/g)].map(m => m[1]),
        ...[...line.matchAll(/([A-Za-z]:[\\/][^\s,，；;）)`]+|[\w./\\-]+?\.(?:md|html|mp4|mov|png|jpe?g|webp|pdf|json|js|ts|py|go))/gi)].map(m => m[1]),
      ]
      const hasExistingLocal = pathCandidates.some((c) => {
        const clean = c.split('?')[0]
        const abs = path.isAbsolute(clean) ? clean : path.resolve(root, clean)
        return fs.existsSync(abs)
      })
      if (!hasUrl && !hasExistingLocal) {
        errs.push(`.team/craft.md:${i + 1} 假对标幻觉拦截：写了"对标"却没有任何可核验的 URL 或本地真实样本路径；未实查外部原件时必须如实写「无外部原件（依据：<真实本地路径>）」`)
      }
    }
  }
  return errs
}

function checkVerifyTheater() {
  const cfg = readGuardJson(root)
  const verify = typeof cfg.verify === 'string' ? cfg.verify.trim() : ''
  const m = /^node\s+["']?([^\s"';&|]+\.(?:m?js|cjs))["']?(?:\s|$)/i.exec(verify)
  if (!m) return []
  const scriptRel = m[1].replace(/^\.\//, '')
  const scriptAbs = path.resolve(root, scriptRel)
  if (!fs.existsSync(scriptAbs)) return []
  const runtimeOutputs = codeFiles(root).filter(f => f !== scriptRel.split(path.sep).join('/') && !/\.(md|markdown|txt)$/i.test(f))
  if (runtimeOutputs.length === 0) return []
  const src = fs.readFileSync(scriptAbs, 'utf8')
  const readsText = /\breadFileSync\b/.test(src)
  const hasRealExec = /\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork|fetch|createServer|playwright|puppeteer|chromium|chrome|msedge|node:test|vm\.run|import\s*\(|require\s*\()\b/i.test(src)
  if (readsText && !hasRealExec) {
    return [`${scriptRel} 疑似剧场式假验证：项目已有代码或页面产出（${runtimeOutputs.slice(0, 3).join('、')}），verify 不能只用 readFileSync 扫源码字符串，必须真实运行程序、接口或无头浏览器`]
  }
  return []
}

const problems = []
for (const rel of liveDocs()) {
  const text = fs.readFileSync(path.join(root, rel), 'utf8')
  const lines = text.split(/\r?\n/)
  let inFence = false
  lines.forEach((line, i) => {
    if (/^\s*```/.test(line)) inFence = !inFence
    if (inFence) return
    if (rel !== 'CHANGELOG.md' && rel !== '.team/STATE.md' && MARKERS.test(line)) problems.push(`${rel}:${i + 1} 残留待定标记：${line.trim().slice(0, 80)}`)
    for (const m of line.matchAll(/\]\(([^)\s#]+)(#[^)]*)?\)/g)) {
      const target = m[1]
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue
      const cleanTarget = safeDecode(target.split('?')[0])
      if (!cleanTarget) continue
      const abs = path.resolve(path.dirname(path.join(root, rel)), cleanTarget)
      if (!fs.existsSync(abs)) problems.push(`${rel}:${i + 1} 链接指向不存在的文件：${target}`)
    }
  })
  const limit = LIMITS[rel]
  if (limit && lines.length > limit) problems.push(`${rel} 有 ${lines.length} 行，超过 ${limit} 行上限：把已结束的内容压成履历一句话`)
}
if (fs.existsSync(craftPath)) {
  problems.push(...checkCraftProvenance(fs.readFileSync(craftPath, 'utf8')))
}
if (fs.existsSync(statePath)) {
  const stateText = fs.readFileSync(statePath, 'utf8')
  for (const p of checkStateHeader(stateText, { allowJargon: isDevAudience(root) })) problems.push(`.team/STATE.md 文件头：${p}`)
  const parsed = parseStateHeader(stateText)
  const confirmed = parsed.confirmed
  if (confirmed && fs.existsSync(projectPath) && requirementsFingerprint(fs.readFileSync(projectPath, 'utf8')) !== confirmed.fingerprint) {
    problems.push(`PROJECT.md 的需求（目的/用户与场景/成功标准/范围/假设）在 ${confirmed.date} 确认之后改过：给用户看改了什么，用户确认后运行 doc-check.mjs --confirm`)
  }
  const stage = parsed.stage
  if ((stage === 'deliver' || stage === 'delivered') && fs.existsSync(projectPath)) {
    const open = countOpenCriteria(fs.readFileSync(projectPath, 'utf8'))
    if (open > 0) problems.push(`PROJECT.md 还有 ${open} 条成功标准没打勾：做到并有证据的只把 [ ] 改成 [x]（不要在后面加说明，那会被当成改需求）；确实受阻未达成的在交付前与用户对齐范围并重新 --confirm`)
  }
  if (stage && stage !== 'intake' && stage !== 'hotfix' && fs.existsSync(projectPath) && !upgradeLine(fs.readFileSync(projectPath, 'utf8'))) {
    problems.push('PROJECT.md 缺少写好的「升级」一节：把用户原话升级成"从……到……"一行，再写推的方向（reference/intake.md §0），给用户看过')
  }
}
if (fs.existsSync(path.join(root, '.team')) && !fs.existsSync(path.join(root, 'AGENTS.local.md'))) {
  problems.push('缺少状态卡 AGENTS.local.md（模板见 skill 的 templates/state-card.md）')
}
if (fs.existsSync(path.join(root, '.team'))) {
  problems.push(...checkVerifyTheater())
  for (const p of scanMapProblems(root)) problems.push(`资产地图：${p}`)
  if (milestoneMode) {
    const left = leftoverProcessFiles(root)
    if (left.length > 0) problems.push(`过程文件还没清：${left.join('、')}。${leftoverAdvice(root)}`)
  }
}

if (problems.length === 0) {
  console.log(`文档检查通过：${root}`)
  process.exit(0)
}
console.log(`文档检查发现 ${problems.length} 个问题：`)
for (const p of problems) console.log(`- ${p}`)
process.exit(1)
