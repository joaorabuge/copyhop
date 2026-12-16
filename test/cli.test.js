import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(run(['--version'], 0, undefined, cwd).stdout, version + '\n')
})

test('plain output shows the loss and proposed edit with source locations', () => {
  const { stdout } = run(fromFile, 1)
  assert.match(stdout, /^BLOCKED +dist\/app\.js/)
  assert.match(stdout.split('\n')[1], /workflow=release\.yml +dockerfile=Dockerfile +ignore=\(none\)/)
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
  assert.equal(trace.inputs.workflow, 'release.yml')
  assert.equal(trace.inputs.dockerfile, 'Dockerfile')
  assert.equal(trace.inputs.ignore, null)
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
  const path = join('build', 'release.Dockerfile')
  const input = local.replace('push: false', 'file: build/release.Dockerfile')
  writeFileSync(join(cwd, path), 'FROM scratch\nCOPY dist/app.js /app.js\n')
  writeFileSync(join(cwd, '.dockerignore'), '# release\ndist\n')
  const args = [...stdin, '--dockerfile', path]
  assert.match(run(args, 1, input, cwd).stdout, /\.dockerignore:2/)
  writeFileSync(join(cwd, path + '.dockerignore'), '')
  const { stdout } = run(args, 0, input, cwd)
  assert.match(stdout, /^PASS /)
  assert.ok(stdout.split('\n')[1].includes(`workflow=stdin  dockerfile=${path}  ignore=${path}.dockerignore`))
  const { inputs } = JSON.parse(run([...args, '--json'], 0, input, cwd).stdout)
  assert.equal(inputs.workflow, 'stdin')
  assert.equal(inputs.dockerfile, path)
  assert.equal(inputs.ignore, path + '.dockerignore')
  assert.equal(inputs.dockerfilePath, 'build/release.Dockerfile')
  const explicit = run([...args, '--ignore', '.dockerignore'], 1, input, cwd)
  assert.match(explicit.stdout, /\.dockerignore:2/)
  assert.match(run([...args, '--ignore', 'missing'], 2, input, cwd).stderr, /missing/)
})

test('workflow file paths are checked without opening the named files', t => {
  const cwd = fixture(t)
  writeFileSync(join(cwd, 'Dockerfile'), 'FROM scratch\nCOPY dist/app.js /app.js\n')
  mkdirSync(join(cwd, 'another'))
  for (const suffix of ['', '.dockerignore']) {
    writeFileSync(join(cwd, 'another', 'Dockerfile' + suffix), Buffer.from([0xff]))
  }
  const input = local.replace('push: false', 'file: another/Dockerfile')
  const { before, after } = JSON.parse(run([...stdin, '--json', '--replay'], 2, input, cwd).stdout)
  assert.equal(before.status, 'unknown')
  assert.equal(before.inputs.dockerfile, 'Dockerfile')
  assert.equal(before.inputs.expectedDockerfile, 'another/Dockerfile')
  assert.equal(after, null)
  const alternate = join('another', 'release.Dockerfile')
  writeFileSync(join(cwd, alternate), 'FROM scratch\nCOPY dist/app.js /app.js\n')
  const custom = run([...stdin, '--dockerfile', alternate, '--json'], 2, local, cwd)
  assert.equal(JSON.parse(custom.stdout).status, 'unknown')
})

test('nested contexts distinguish the workspace Dockerfile from the context default', t => {
  const workspace = fixture(t)
  const cwd = join(workspace, 'app')
  mkdirSync(cwd)
  for (const dir of [workspace, cwd]) {
    writeFileSync(join(dir, 'Dockerfile'), 'FROM scratch\nCOPY dist/app.js /app.js\n')
  }
  writeFileSync(join(workspace, '.dockerignore'), 'dist\n')
  const input = 'jobs:\n  image:\n    steps:\n      - uses: docker/build-push-action@v6\n        with:\n          context: ./app\n'
  const args = ['app/dist/app.js', '--workflow', '-', '--json']
  assert.equal(JSON.parse(run(args, 0, input, cwd).stdout).status, 'pass')
  assert.equal(JSON.parse(run(args, 0, input + '          file: ./app/Dockerfile', cwd).stdout).status, 'pass')
  const external = input + '          file: Dockerfile'
  assert.equal(JSON.parse(run(args, 2, external, cwd).stdout).status, 'unknown')
  const path = join('..', 'Dockerfile')
  const selected = [...args, '--dockerfile', path]
  const { inputs } = JSON.parse(run(selected, 0, external, cwd).stdout)
  assert.equal(inputs.dockerfile, path)
  assert.equal(inputs.ignore, null)
  writeFileSync(join(cwd, '.dockerignore'), 'dist\n')
  assert.equal(JSON.parse(run(selected, 1, external, cwd).stdout).inputs.ignore, '.dockerignore')
})

test('runtime Dockerfile selectors and stdin Dockerfiles remain unresolved', () => {
  for (const file of ['${{ matrix.dockerfile }}', '-', '../Dockerfile', 'https://example.com/Dockerfile']) {
    const input = local.replace('push: false', 'file: ' + JSON.stringify(file))
    const { stdout } = run([...stdin, '--json'], 2, input)
    assert.equal(JSON.parse(stdout).status, 'unknown')
  }
})

test('implicit inputs must be regular files', t => {
  const cwd = fixture(t)
  writeFileSync(join(cwd, 'Dockerfile'), 'FROM scratch\nCOPY dist/app.js /app.js\n')
  mkdirSync(join(cwd, '.dockerignore'))
  assert.match(run(stdin, 2, local, cwd).stderr, /\.dockerignore.*regular file/)
})

test('symlinked defaults require explicit selection and never fall through', t => {
  const cwd = fixture(t)
  writeFileSync(join(cwd, 'real.Dockerfile'), 'FROM scratch\nCOPY dist/app.js /app.js\n')
  writeFileSync(join(cwd, 'rules'), 'dist\n')
  try {
    symlinkSync('real.Dockerfile', join(cwd, 'Dockerfile'), 'file')
    symlinkSync('rules', join(cwd, '.dockerignore'), 'file')
    symlinkSync('missing', join(cwd, 'Dockerfile.dockerignore'), 'file')
  } catch (error) {
    if (['EACCES', 'EPERM', 'ENOSYS', 'ENOTSUP'].includes(error.code)) return t.skip('Symlinks unavailable')
    throw error
  }
  assert.match(run(stdin, 2, local, cwd).stderr, /Dockerfile.*--dockerfile/)
  const args = [...stdin, '--dockerfile', 'Dockerfile']
  assert.match(run(args, 2, local, cwd).stderr, /Dockerfile\.dockerignore.*--ignore/)
  rmSync(join(cwd, 'Dockerfile.dockerignore'))
  assert.match(run(args, 2, local, cwd).stderr, /\.dockerignore.*--ignore/)
  assert.match(run([...args, '--ignore', '.dockerignore'], 1, local, cwd).stdout, /\.dockerignore:1/)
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

test('empty selectors and repeated input options fail before reading sources', () => {
  for (const name of ['workflow', 'dockerfile', 'ignore', 'job', 'artifact']) {
    const option = '--' + name
    const args = name === 'workflow' ? ['dist/app.js'] : ['dist/app.js', '--workflow', 'missing.yml']
    for (const flags of [[option + '='], [option, '  '], [option, 'first', option + '=second']]) {
      const { stderr, stdout } = run([...args, ...flags], 2)
      assert.equal(stdout, '')
      assert.ok(stderr.includes(option), stderr)
      assert.doesNotMatch(stderr, /ENOENT|missing\.yml|first|second/)
    }
  }
})

test('invalid UTF-8 and NUL in source text cannot produce a passing trace', t => {
  const cwd = fixture(t)
  const dockerfile = 'FROM scratch\nCOPY dist/app.js /app.js\n'
  const broken = Buffer.from([0xc3, 0x28])
  const comment = Buffer.from('# PRIVATE_MARKER ')
  const malformed = text => Buffer.concat([Buffer.from(text), comment, broken])
  writeFileSync(join(cwd, 'Dockerfile'), dockerfile)
  for (const input of [malformed(local), local + '# PRIVATE_MARKER \0']) {
    const { stderr } = run(stdin, 2, input, cwd)
    assert.match(stderr, /stdin.*UTF-8/)
    assert.doesNotMatch(stderr, /PRIVATE_MARKER/)
  }
  writeFileSync(join(cwd, 'Dockerfile'), malformed(dockerfile))
  assert.match(run(stdin, 2, local, cwd).stderr, /Dockerfile.*UTF-8/)
  writeFileSync(join(cwd, 'Dockerfile'), dockerfile)
  writeFileSync(join(cwd, '.dockerignore'), malformed(''))
  assert.match(run(stdin, 2, local, cwd).stderr, /\.dockerignore.*UTF-8/)
  writeFileSync(join(cwd, 'Dockerfile.dockerignore'), '\uFEFF# aplicação\r\n')
  assert.match(run(stdin, 0, '\uFEFF' + local, cwd).stdout, /^PASS /)
})

test('replay treats shell steps and the traced file as data', t => {
  const cwd = fixture(t)
  mkdirSync(join(cwd, 'dist'))
  writeFileSync(join(cwd, 'dist/app.js'), Buffer.from([0xff]))
  writeFileSync(join(cwd, 'Dockerfile'), 'FROM scratch\nRUN echo PRIVATE_MARKER > docker-ran\nCOPY dist/app.js /app.js\n')
  const input = workflow.replace(/run: .*/, 'run: echo PRIVATE_MARKER > workflow-ran')
  for (const flags of [[], ['--json']]) {
    const { stdout } = run([...stdin, '--replay', ...flags], 0, input, cwd)
    assert.doesNotMatch(stdout, /PRIVATE_MARKER/)
    assert.equal(existsSync(join(cwd, 'workflow-ran')), false)
    assert.equal(existsSync(join(cwd, 'docker-ran')), false)
  }
})
