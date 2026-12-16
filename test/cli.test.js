import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../bin/copyhop.js', import.meta.url))
const example = fileURLToPath(new URL('../examples/git-context/', import.meta.url))
const workflow = readFileSync(join(example, 'release.yml'), 'utf8')
const local = workflow.replace('push: false', 'context: .\n          push: false')
const fromFile = ['dist/app.js', '--workflow', 'release.yml']
const stdin = ['dist/app.js', '--workflow', '-']

function run(args, status, input, cwd = example) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd, input, encoding: 'utf8', timeout: 10_000,
  })
  assert.ifError(result.error)
  assert.equal(result.status, status, result.stderr + result.stdout)
  assert.doesNotMatch(result.stdout + result.stderr, /[\x00-\x09\x0b-\x1f\x7f-\x9f\u202e]/)
  if (result.stdout) assert.equal(result.stderr, '')
  return result
}

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'copyhop-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  return cwd
}

test('help and version work without a project', t => {
  const cwd = fixture(t)
  assert.match(run(['--help'], 0, undefined, cwd).stdout, /build context root/)
  assert.equal(run(['--version'], 0, undefined, cwd).stdout, '0.1.0\n')
})

test('plain output shows the loss and proposed edit with source locations', () => {
  const { stdout } = run(fromFile, 1)
  assert.match(stdout, /^BLOCKED +dist\/app\.js/)
  assert.match(stdout, /release\.yml:\d+/)
  assert.match(stdout, /\+ +context: \./)
  const replay = run([...fromFile, '--replay'], 0)
  assert.match(replay.stdout, /^Before +BLOCKED/)
  assert.match(replay.stdout, /^After +PASS/m)
  assert.match(replay.stdout, /Dockerfile:2/)
})

test('JSON replay traces the proposed workflow without changing the original', () => {
  const { stdout } = run([...fromFile, '--json'], 1)
  const trace = JSON.parse(stdout)
  assert.equal(trace.status, 'blocked')
  assert.equal(trace.file, 'dist/app.js')
  const { before, after } = JSON.parse(run([...fromFile, '--json', '--replay'], 0).stdout)
  assert.deepEqual(before, trace)
  assert.equal(after.status, 'pass')
  assert.equal(readFileSync(join(example, 'release.yml'), 'utf8'), workflow)
})

test('stdin and replay without an edit preserve the original result', () => {
  const input = local.replace('push: false', 'push: false\n          tags: PRIVATE_MARKER')
  const args = [...stdin, '--json', '--replay']
  const { stdout } = run(args, 0, input)
  const { before, after } = JSON.parse(stdout)
  assert.equal(before.status, 'pass')
  assert.equal(after, null)
  assert.doesNotMatch(stdout, /PRIVATE_MARKER/)
})

test('selectors disambiguate both the build job and its download', () => {
  const input = local.replace('      - uses: docker/build-push-action', [
    '      - uses: actions/download-artifact@v4',
    '        with: {name: metadata, path: reports/}',
    '      - uses: docker/build-push-action',
  ].join('\n')) + [
    '', '  other:', '    runs-on: ubuntu-latest', '    steps:',
    '      - uses: docker/build-push-action@v6',
  ].join('\n')
  const args = [...stdin, '--json']
  assert.equal(JSON.parse(run(args, 2, input).stdout).status, 'unknown')
  args.push('--job', 'image')
  assert.equal(JSON.parse(run(args, 2, input).stdout).status, 'unknown')
  args.push('--artifact', 'site')
  assert.equal(JSON.parse(run(args, 0, input).stdout).status, 'pass')
})

test('Dockerfile-specific ignore replaces the root rules, even if empty', t => {
  const cwd = fixture(t)
  mkdirSync(join(cwd, 'build'))
  const path = 'build/release.Dockerfile'
  writeFileSync(join(cwd, path), 'FROM scratch\nCOPY dist/app.js /app.js\n')
  writeFileSync(join(cwd, '.dockerignore'), '# release\ndist\n')
  const args = [...stdin, '--dockerfile', path]
  assert.match(run(args, 1, local, cwd).stdout, /\.dockerignore:2/)
  writeFileSync(join(cwd, path + '.dockerignore'), '')
  assert.match(run(args, 0, local, cwd).stdout, /^PASS /)
  const explicit = run([...args, '--ignore', '.dockerignore'], 1, local, cwd)
  assert.match(explicit.stdout, /\.dockerignore:2/)
  assert.match(run([...args, '--ignore', 'missing'], 2, local, cwd).stderr, /missing/)
})

test('replay can reveal a later unresolved COPY and exits accordingly', t => {
  const cwd = fixture(t)
  writeFileSync(join(cwd, 'Dockerfile'), 'FROM scratch\nCOPY $OUT/app.js /app.js\n')
  const { stdout } = run([...stdin, '--replay', '--json'], 2, workflow, cwd)
  const { before, after } = JSON.parse(stdout)
  assert.equal(before.status, 'blocked')
  assert.equal(after.status, 'unknown')
})

test('usage and read errors stay on stderr and escape control characters', () => {
  for (const args of [[], ['file'], [...fromFile, 'extra'], ['--bogus'], ['file', '--workflow', 'missing\x1b[31m\u202e']]) {
    const { stdout, stderr } = run(args, 2)
    assert.equal(stdout, '')
    assert.match(stderr, /^copyhop: /)
  }
})

test('invalid YAML and oversized stdin fail without printing source excerpts', () => {
  const invalid = run(stdin, 2, 'jobs: [PRIVATE_MARKER')
  assert.match(invalid.stderr, /YAML/)
  assert.doesNotMatch(invalid.stderr, /PRIVATE_MARKER/)
  assert.match(run(stdin, 2, 'x'.repeat(1024 * 1024 + 1)).stderr, /1 MiB/)
})
