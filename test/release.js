// Run with npm run test:release after building the offline page.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { posix } from 'node:path'

const read = path => readFileSync(path, 'utf8')
const html = read('dist/copyhop.html')
for (const path of ['LICENSE', 'node_modules/yaml/LICENSE', 'node_modules/lucide/LICENSE',
  'node_modules/@fontsource-variable/inter/LICENSE', 'node_modules/@fontsource/ibm-plex-mono/LICENSE']) {
  const notice = read(path).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  assert.ok(notice.trim() && html.includes(notice), 'Missing notice in offline HTML: ' + path)
}

const output = execFileSync(process.execPath, [
  process.env.npm_execpath, 'pack', '--dry-run', '--offline', '--ignore-scripts', '--json'
], { encoding: 'utf8' })
const [pack] = JSON.parse(output)
const files = new Set(pack.files.map(f => f.path))
assert.ok(files.has('LICENSE'))
assert.ok(files.has('README.md'))
for (const file of files) {
  if (!file.endsWith('.md')) continue
  for (const [, href] of read(file).matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
    if (/^\w+:/.test(href)) continue
    const target = posix.join(posix.dirname(file), href)
    assert.ok(files.has(target), 'Broken package link in ' + file + ': ' + target)
  }
}
console.log('Verified five license notices and local Markdown links in ' + files.size + ' package files.')
