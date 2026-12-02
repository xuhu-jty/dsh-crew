// 资产保鲜与路径原语：资产地图跟着核心产出走、里程碑推进时旧的过程文件清掉。插件刹车和 doc-check 共用。
// 内核零行业假设：支持 guard.json 用通配符自定义 deliverables（如 manuscript/*.md、scenes/*）、protected、mapIgnore、maxLines 与 evidence。

import fs from 'node:fs'
import path from 'node:path'

export const MAP_REL = '.team/map.md'
export const MAP_LINE_LIMIT = 260
export const mapPath = root => path.join(root, '.team', 'map.md')

/** .team 里允许长期留着的东西；其余都是过程文件，里程碑推进后要清掉（结论先并进活文档）。 */
export const TEAM_KEEP = new Set([
  'STATE.md', 'guard.json', 'map.md', 'craft.md', 'brief-common.md', 'evidence', 'qa', 'handoff',
  'TASKS-snapshot.md', 'skill-feedback.md', 'pause', 'commit-authorized', '.guard-state.json',
])

const CODE_EXT = /\.(m?js|cjs|jsx|tsx?|mts|cts|vue|svelte|astro|py|go|rs|java|kt|kts|scala|cs|fs|cpp|cc|c|h|hpp|m|mm|swift|rb|php|lua|dart|ex|exs|erl|clj|sh|bash|ps1|psm1|bat|cmd|sql|html?|css|scss|sass|less)$/i
const HARD_SKIP_DIRS = new Set(['node_modules', '.git', '.team', '__pycache__', 'venv'])
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'out', 'target', 'vendor', 'coverage', 'tools', '__pycache__', 'venv', '_spike', '_inspect', '_v1', '_explorations'])
const TEST_RE = /(^|\/)(tests?|__tests__|spec|specs|fixtures?|e2e)\//i
const TEST_FILE_RE = /[._-](test|spec)\.[^./]+$/i
const MAX_SCAN = 20000
const IS_WIN = process.platform === 'win32'

export const norm = p => String(p ?? '').split(/[/\\]+/).join('/').replace(/^\.\//, '')
const keyOf = p => (IS_WIN ? norm(p).toLowerCase() : norm(p))

/** 读取 .team/guard.json，坏了或不存在返回 {}。 */
export function readGuardJson(root) {
  if (!root) return {}
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, '.team', 'guard.json'), 'utf8'))
    return cfg && typeof cfg === 'object' ? cfg : {}
  } catch {
    return {}
  }
}

function readStringList(root, field) {
  const list = readGuardJson(root)[field]
  if (!Array.isArray(list)) return []
  return list.filter(item => typeof item === 'string' && item.trim().length > 0).map(item => norm(item.trim()))
}

export const readMapIgnore = root => readStringList(root, 'mapIgnore')
export const readDeliverablePatterns = root => readStringList(root, 'deliverables')
export const readProtectedPatterns = root => readStringList(root, 'protected')
export const readEvidenceKinds = root => readStringList(root, 'evidence')

export function readMaxLines(root) {
  const n = readGuardJson(root).maxLines
  return Number.isInteger(n) && n > 0 ? n : 0
}

function globToRegExp(pattern) {
  const raw = norm(pattern)
  const dirOnly = raw.endsWith('/') && !raw.includes('*') && !raw.includes('?')
  if (dirOnly) {
    const dir = raw.replace(/\/+$/, '').replace(/[.+^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`^${dir}(?:/.*)?$`, 'i')
  }
  const p = raw.endsWith('/**') ? raw : raw.endsWith('/') ? `${raw}**` : raw
  let rx = '^'
  for (let i = 0; i < p.length; i++) {
    if (p.slice(i, i + 3) === '**/') { rx += '(?:.+/)?'; i += 2; continue }
    if (p.slice(i, i + 2) === '**') { rx += '.*'; i += 1; continue }
    const ch = p[i]
    if (ch === '*') rx += '[^/]*'
    else if (ch === '?') rx += '[^/]'
    else if (/[.+^${}()|[\]\\]/.test(ch)) rx += `\\${ch}`
    else rx += ch
  }
  return new RegExp(`${rx}$`, 'i')
}

/** 判断项目内相对路径 rel 是否命中任一通配模式（支持 dir/、*.md、** 等）。 */
export function matchesGlob(rel, patterns) {
  if (!patterns || patterns.length === 0) return false
  const r = norm(rel)
  if (!r || r.startsWith('../')) return false
  return patterns.some(p => globToRegExp(p).test(r))
}

function ignoredByConfig(rel, ignores) {
  if (!ignores || ignores.length === 0) return false
  const r = norm(rel)
  return ignores.some(prefix => {
    const clean = prefix.replace(/\/+$/, '')
    return keyOf(r) === keyOf(clean) || keyOf(r).startsWith(`${keyOf(clean)}/`) || globToRegExp(prefix).test(r)
  })
}

function inHardSkippedDir(r) {
  const parts = r.split('/')
  return parts.length > 1 && parts.slice(0, -1).some(d => d.startsWith('.') || HARD_SKIP_DIRS.has(d))
}

function inSkippedDir(r) {
  const parts = r.split('/')
  return parts.length > 1 && parts.slice(0, -1).some(d => d.startsWith('.') || SKIP_DIRS.has(d))
}

/** 默认无配置时的核心产出文件判定（显式 deliverables 优先于 tools/dist 等默认跳过目录）。 */
export function isMappedCode(rel, ignores = [], deliverablePatterns = []) {
  const r = norm(rel)
  if (!r || r.startsWith('../') || r === 'AGENTS.local.md' || r.startsWith('.team/')) return false
  if (inHardSkippedDir(r) || ignoredByConfig(r, ignores)) return false
  if (matchesGlob(r, deliverablePatterns)) return true
  if (inSkippedDir(r)) return false
  if (!CODE_EXT.test(r) || TEST_RE.test(r) || TEST_FILE_RE.test(r)) return false
  return true
}

/** 带项目级 deliverables 与 mapIgnore 配置的核心产出文件判定。 */
export function isMappedCodeFor(root, rel) {
  return isMappedCode(rel, readMapIgnore(root), readDeliverablePatterns(root))
}

/** 地图里列出的路径与过长行：每行 `<路径> | ...`；以 / 结尾的是目录行（大仓库或分章目录统一覆盖时用）。 */
export function parseMap(text) {
  const files = new Set()
  const dirs = []
  const overlong = []
  let inFence = false
  const lines = text.split(/\r?\n/)
  lines.forEach((line, index) => {
    if (/^\s*```/.test(line)) { inFence = !inFence; return }
    if (inFence) return
    const m = /^\s*(?:[-*]\s+|\|\s*)?`?([^\s|`]+?)`?\s*\|/.exec(line)
    if (!m || /^[-:]+$/.test(m[1]) || !/[./]/.test(m[1])) return
    if (/[（()）]/.test(m[1]) && !m[1].includes('/')) return
    const p = norm(m[1])
    if (p.endsWith('/')) dirs.push(p)
    else files.add(p)
    if (line.trim().length > MAP_LINE_LIMIT) overlong.push(`${p}（第 ${index + 1} 行，${line.trim().length} 字）`)
  })
  return { files, dirs, overlong }
}

function readMap(root) {
  try { return parseMap(fs.readFileSync(mapPath(root), 'utf8')) } catch { return null }
}

function covered(map, rel) {
  const k = keyOf(rel)
  for (const f of map.files) if (keyOf(f) === k) return true
  return map.dirs.some(d => k.startsWith(keyOf(d)))
}

function hasFileEntry(map, rel) {
  const k = keyOf(rel)
  for (const f of map.files) if (keyOf(f) === k) return true
  return false
}

/**
 * 这一轮改过的产出文件在地图里的硬问题（新文件既没文件行也没目录行覆盖、删掉的文件那一行还在、还没有地图）。
 * @param touched 项目内相对路径列表
 */
export function touchedMapProblems(root, touched) {
  const ignores = readMapIgnore(root)
  const deliverables = readDeliverablePatterns(root)
  const rels = [...new Set(touched.map(norm))].filter(rel => isMappedCode(rel, ignores, deliverables))
  if (rels.length === 0) return []
  const exists = rel => fs.existsSync(path.join(root, rel))
  const map = readMap(root)
  if (!map) {
    const live = rels.filter(exists)
    return live.length > 0 ? [`还没有代码地图 ${MAP_REL}：建一个，写上模块表和这些文件（或目录）各一行（${live.slice(0, 5).join('、')}）`] : []
  }
  const out = []
  for (const rel of rels) {
    if (exists(rel) && !covered(map, rel)) out.push(`${rel} 没有自己那一行（也没被目录行覆盖）：补上`)
    if (!exists(rel) && hasFileEntry(map, rel)) out.push(`${rel} 已经删掉了，地图里那一行也删掉`)
  }
  return out
}

function deliverableTouchesDir(relDir, deliverables) {
  const prefix = `${norm(relDir).replace(/\/+$/, '')}/`
  return deliverables.some(p => norm(p).startsWith(prefix) || p.startsWith('**'))
}

/** 磁盘上的核心产出文件（相对路径）；超过上限就截断，不卡住。 */
export function codeFiles(root) {
  const ignores = readMapIgnore(root)
  const deliverables = readDeliverablePatterns(root)
  const out = []
  const walk = (dir) => {
    let entries
    try { entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (out.length >= MAX_SCAN) return
      const rel = dir ? `${dir}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (e.name.startsWith('.') || HARD_SKIP_DIRS.has(e.name) || ignoredByConfig(rel, ignores)) continue
        if (!SKIP_DIRS.has(e.name) || deliverableTouchesDir(rel, deliverables)) walk(rel)
      } else if (isMappedCode(rel, ignores, deliverables)) out.push(rel)
    }
  }
  walk('')
  return out
}

/** 全量对账：没进地图的产出文件、指向不存在文件的行、膨胀成历史流水的超长行。项目还没有产出文件时不要求地图。 */
export function scanMapProblems(root) {
  const files = codeFiles(root)
  const map = readMap(root)
  if (!map) return files.length > 0 ? [`还没有代码地图 ${MAP_REL}（已有 ${files.length} 个核心产出文件）：按 reference/lifecycle.md §4 建一个`] : []
  const out = []
  const missing = files.filter(rel => !covered(map, rel))
  if (missing.length > 0) out.push(`地图缺 ${missing.length} 个产出文件的行：${missing.slice(0, 8).join('、')}${missing.length > 8 ? ' 等' : ''}`)
  const stale = [...map.files].filter(rel => !fs.existsSync(path.join(root, rel)))
    .concat(map.dirs.filter(d => !fs.existsSync(path.join(root, d))))
  if (stale.length > 0) out.push(`地图里 ${stale.length} 行指向已经不存在的文件，删掉：${stale.slice(0, 8).join('、')}${stale.slice(0, 8).length < stale.length ? ' 等' : ''}`)
  if (map.overlong.length > 0) {
    out.push(`地图有 ${map.overlong.length} 行超过 ${MAP_LINE_LIMIT} 字上限（只写当前职责与红线，删掉历史版本流水）：${map.overlong.slice(0, 5).join('、')}${map.overlong.length > 5 ? ' 等' : ''}`)
  }
  return out
}

/** .team 里残留的过程文件（评审、勘察、草稿等）。 */
export function leftoverProcessFiles(root) {
  try {
    return fs.readdirSync(path.join(root, '.team')).filter(name => !TEAM_KEEP.has(name)).map(name => `.team/${name}`)
  } catch {
    return []
  }
}

export function hasGitCommits(root) {
  try {
    const head = fs.readFileSync(path.join(root, '.git', 'HEAD'), 'utf8').trim()
    const ref = /^ref:\s*(.+)$/.exec(head)
    if (!ref) return /^[0-9a-f]{40}$/i.test(head)
    if (fs.existsSync(path.join(root, '.git', ref[1]))) return true
    const packed = path.join(root, '.git', 'packed-refs')
    return fs.existsSync(packed) && fs.readFileSync(packed, 'utf8').includes(ref[1])
  } catch {
    return false
  }
}

export function leftoverAdvice(root) {
  return hasGitCommits(root)
    ? '有用的结论并进 PROJECT.md / STATE.md / 地图等活文档，然后删掉（git 里能找回）'
    : '有用的结论并进 PROJECT.md / STATE.md / 地图等活文档；这个项目没有 git 提交，删了找不回，先把它们打包进 .team/evidence/<上个里程碑>-process.tar.gz 再删'
}

export function cleanupProblems(root) {
  const out = []
  const left = leftoverProcessFiles(root)
  if (left.length > 0) out.push(`上个里程碑的过程文件还在：${left.slice(0, 10).join('、')}${left.length > 10 ? ' 等' : ''}。${leftoverAdvice(root)}`)
  return out.concat(scanMapProblems(root))
}
