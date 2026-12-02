/**
 * Host-only package contract: one MIT package, no client half, one Cordis row (`crew-guard`)
 * that registers both hard brakes and the crew skill.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const read = p => readFileSync(join(ROOT, p), 'utf8')
const pkg = JSON.parse(read('package.json'))

test('package manifest: host-only MIT package with no client half', () => {
  assert.equal(pkg.name, 'crew')
  assert.equal(pkg.license, 'MIT')
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.main, 'lib/guard.js')
  assert.equal(pkg.exports['.'], './lib/guard.js')
  assert.equal(pkg.exports['./guard'], './lib/guard.js')
  assert.equal(pkg.exports['./client'], undefined, 'client half removed')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh.client, undefined, 'no web client bundle')
  assert.equal(existsSync(join(ROOT, 'client.js')), false)
  assert.equal(existsSync(join(ROOT, 'lib', 'center.js')), false)
  assert.deepEqual(pkg.dependencies ?? {}, {})
  assert.deepEqual(pkg.devDependencies ?? {}, {})
  assert.match(read('LICENSE'), /MIT License/)
})

test('every published file exists, including the skill resources', () => {
  for (const entry of pkg.files) {
    const probe = entry.endsWith('/*.json') ? entry.replace('/*.json', '') : entry
    assert.ok(existsSync(join(ROOT, probe)), `${entry} exists`)
  }
  for (const entry of Object.values(pkg.exports)) {
    if (!entry.includes('*')) assert.ok(existsSync(join(ROOT, entry)), `${entry} exists`)
  }
})

test('patch inserts a single host-only row with only the services it uses', () => {
  const patch = read('cordis.patch.yml')
  assert.match(patch, /id: crew-guard\r?\n\s+name: 'crew'\r?\n\s+inject: \[tools, workingDirectory\]/u)
  assert.equal((patch.match(/^\s+- id:/gmu) ?? []).length, 1)
})

test('host modules import no DSH package', () => {
  for (const file of ['lib/guard.js', 'lib/skill.js', 'lib/reports.js', 'lib/state.js', 'lib/freshness.js', 'lib/requirements.js']) {
    assert.equal(/^import .*['"]@deepseek-ai/mu.test(read(file)), false, file)
  }
})

test('plugin page metadata and icon', () => {
  for (const locale of ['en', 'zh']) {
    const meta = JSON.parse(read(`locale/${locale}.json`)).meta
    assert.ok(meta.title.trim() && meta.description.trim().length > 20, locale)
  }
  assert.ok(statSync(join(ROOT, 'icon.svg')).size < 256 * 1024)
})
