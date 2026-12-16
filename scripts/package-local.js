// Maintainer command. Use an audited, clean Git checkout, never a user workflow.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const read = file => readFileSync(file, 'utf8')
const git = (...args) => execFileSync('git', args, {
  encoding: 'utf8', env: { ...process.env, TZ: 'UTC' }
}).trim()
const npm = (...args) => execFileSync(process.execPath, [process.env.npm_execpath, ...args],
  { encoding: 'utf8' }).trim()

if (git('status', '--porcelain', '--untracked-files=normal')) {
  throw new Error('Package from a clean Git checkout so all outputs refer to the same commit.')
}
const commit = git('rev-parse', 'HEAD')
const { name, version } = JSON.parse(read('package.json'))
const prefix = name + '-' + version
const out = join('dist', prefix)
const source = prefix + '-source.zip'
const offline = prefix + '.html'
const checksum = offline + '.sha256'
const download = 'https://github.com/joaorabuge/copyhop/releases/download/v' + version + '/'
const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex')
const digest = sha256('dist/copyhop.html')
const readme = read('README.md')
// Published links stay pinned during development. Enforce the next pair only
// when packaging a candidate, so a change to the page cannot ship a stale hash.
for (const asset of [offline, checksum]) {
  assert.ok(readme.includes('](' + download + asset + ')'), 'Missing versioned README link for ' + asset)
}
assert.ok(readme.split(/\r?\n/).includes(digest), 'Update the README HTML SHA-256 to ' + digest)

const tracked = new Set(git('ls-tree', '-r', '--name-only', commit).split('\n'))
const packArgs = ['pack', '--offline', '--ignore-scripts', '--json']
const [plan] = JSON.parse(npm(...packArgs, '--dry-run'))
for (const file of plan.files) {
  assert.ok(tracked.has(file.path.replaceAll('\\', '/')), 'Package would include an untracked file.')
}

mkdirSync(out, { recursive: true })
git('archive', '--format=zip', '--prefix=' + prefix + '/', '-o', join(out, source), commit)
copyFileSync('dist/copyhop.html', join(out, offline))
assert.equal(sha256(join(out, offline)), digest)
writeFileSync(join(out, checksum), digest + '  ' + offline + '\n')
const [pack] = JSON.parse(npm(...packArgs, '--pack-destination', out))
assert.equal(pack.filename, prefix + '.tgz')
assert.deepEqual(pack.files, plan.files)
const info = { commit, version, node: process.version, npm: npm('--version'), git: git('--version') }
writeFileSync(join(out, 'BUILD.json'), JSON.stringify(info, null, 2) + '\n')
const manifest = [source, pack.filename, offline, checksum, 'BUILD.json']
  .map(file => sha256(join(out, file)) + '  ' + file).join('\n') + '\n'
writeFileSync(join(out, 'SHA256SUMS.txt'), manifest)
console.log('Local artifacts in ' + out + '\n' + manifest)
