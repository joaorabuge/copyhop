import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { trace, applyFix } from '../src/index.js'
import { readWorkflow } from '../src/workflow.js'

const example = name => readFileSync(new URL('../examples/git-context/' + name, import.meta.url), 'utf8')
const file = 'dist/app.js'
const dockerfile = 'FROM scratch\nCOPY dist/app.js /app.js\n'
const build = '      - uses: docker/build-push-action@v6'
const checkout = '      - uses: actions/checkout@v4'
const checkoutPin = '11bd71901bbe5b1630ceea73d27597364c9af683'
const pinnedCheckout = checkout.replace('v4', checkoutPin + ' # v4')
const dynamic = '${{ inputs.target }}'

// Vary one step at a time without coupling the examples to line numbers.
function chain({
  upload = 'name: site\npath: dist/',
  download = 'name: site\npath: dist/',
  version = 'v4', context = '.', before = checkout, after, needs = 'compile'
} = {}) {
  const withInputs = text => '        with:\n          ' + text.replaceAll('\n', '\n          ')
  return [
    'jobs:',
    '  compile:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - uses: actions/upload-artifact@v4',
    withInputs(upload),
    '  image:',
    needs && '    needs: ' + needs,
    '    runs-on: ubuntu-latest',
    '    steps:',
    before,
    download && '      - uses: actions/download-artifact@' + version,
    download && withInputs(download),
    after,
    build,
    context && withInputs('context: ' + context)
  ].filter(Boolean).join('\n')
}

function run(workflow, options) {
  return trace({ file, workflow, dockerfile, ...options })
}

const stage = (report, id) => report.steps.find(step => step.id === id)

function stopped(report, status, id, code) {
  assert.equal(report.status, status)
  assert.deepEqual(report.steps.map(s => s.id), ['workspace', 'upload', 'download', 'context', 'ignore', 'copy'])
  const stop = stage(report, id)
  assert.equal(stop.status, status)
  if (code) assert.equal(stop.code, code)
  assert.ok(report.steps.slice(report.steps.indexOf(stop) + 1).every(s => s.status === 'skipped'))
  if (status === 'unknown') assert.equal(report.fix, undefined)
  return stop
}

function repair(workflow, report) {
  assert.ok(report.fix)
  const next = applyFix(workflow, report.fix)
  assert.notEqual(next, workflow)
  // Reparse the actual edited text, independent of any paths in the report.
  assert.doesNotThrow(() => readWorkflow(next))
  return next
}

test('published example traces both paths, fixes Git context and replays to COPY', () => {
  const workflow = example('release.yml')
  const options = { dockerfile: example('Dockerfile') }
  const first = run(workflow, options)
  const stop = stopped(first, 'blocked', 'context', 'git-context')
  assert.equal(stop.source, 'workflow')
  assert.match(workflow.split('\n')[stop.line - 1], /docker\/build-push-action/)
  assert.equal(stage(first, 'upload').path, 'app.js')
  assert.equal(stage(first, 'download').path, file)

  const next = repair(workflow, first)
  const { inputs } = readWorkflow(next).actions.find(step => step.action === 'docker/build-push-action')
  assert.equal(inputs.context, '.')
  assert.equal(inputs.push, 'false')
  const replay = run(next, options)
  assert.equal(replay.status, 'pass')
  assert.equal(replay.fix, undefined)
  assert.equal(stage(replay, 'copy').source, 'dockerfile')
  assert.equal(stage(replay, 'copy').path, file)
  assert.match(options.dockerfile.split('\n')[stage(replay, 'copy').line - 1], /COPY/)
})

test('a stale Git copy can build successfully and an intermediate COPY can miss the final image', () => {
  const loss = stopped(run(chain({ context: null })), 'blocked', 'context', 'git-context')
  assert.match(loss.detail, /generated/i)
  assert.match(loss.detail, /older.*same path/i)
  assert.match(loss.detail, /build.*(?:pass|succeed)/i)
  const report = run(chain(), { dockerfile: 'FROM scratch AS early\nCOPY dist/app.js /app.js\nFROM scratch' })
  assert.equal(report.status, 'pass')
  assert.match(stage(report, 'copy').detail, /final (?:stage|image)/i)
})

test('two replays isolate Git context first and then the missing restore directory', () => {
  const original = chain({ download: 'name: site', context: null }).replaceAll('\n', '\r\n')
  const first = run(original)
  stopped(first, 'blocked', 'context', 'git-context')
  assert.equal(stage(first, 'download').path, 'app.js')

  const local = repair(original, first)
  const second = run(local)
  stopped(second, 'blocked', 'copy', 'not-copied')
  assert.equal(stage(second, 'context').path, 'app.js')

  const fixed = repair(local, second)
  const final = run(fixed)
  assert.equal(final.status, 'pass')
  assert.equal(stage(final, 'download').path, file)
  assert.equal(stage(final, 'copy').path, file)
  assert.equal(final.fix, undefined)
  assert.doesNotMatch(fixed, /(?<!\r)\n/)
  assert.equal(fixed.endsWith('\r\n'), original.endsWith('\r\n'))
})

test('a restore repair uses the context root and the whole ZIP entry, then evaluates ignore again', () => {
  const workflow = chain({
    upload: 'name: site\npath: dist/**',
    download: 'name: site\npath: image/out\n# keep me',
    context: 'image'
  })
  const options = {
    file: 'dist/js/app.js', dockerfile: 'FROM scratch\nCOPY dist/js/app.js /app.js',
    ignore: '# generated\ndist/**\n'
  }
  const first = run(workflow, options)
  stopped(first, 'blocked', 'copy', 'not-copied')
  assert.equal(stage(first, 'upload').path, 'js/app.js')
  const fixed = repair(workflow, first)
  assert.ok(fixed.includes('# keep me'))
  const second = run(fixed, options)
  assert.equal(stage(second, 'download').path, 'image/dist/js/app.js')
  const ignore = stopped(second, 'blocked', 'ignore', 'ignored')
  assert.equal(ignore.source, 'ignore')
  assert.equal(ignore.line, 2)
  assert.equal(run(fixed, { ...options, ignore: options.ignore + '!dist/js/app.js' }).status, 'pass')
})

test('manual-only YAML edits protect comments, flow mappings, block scalars and multiline quotes', () => {
  const original = chain({ download: 'name: site\npath: other' })
  for (const workflow of [
    original.replace('path: other', 'path: other # preserve this note'),
    original.replace('path: other', 'path: |-\n            other'),
    original.replace('path: other', 'path: "other/\\\n            here"'),
    original.replace('with:\n          name: site\n          path: other', 'with: {name: site, path: other}')
  ]) {
    const report = run(workflow)
    stopped(report, 'blocked', 'copy', 'not-copied')
    assert.equal(report.fix, undefined)
  }
  const uses = chain({ context: null }).replace('docker/build-push-action@v6', '"docker/build-\\\n          push-action@v6"')
  const report = run(uses)
  stopped(report, 'blocked', 'context', 'git-context')
  assert.equal(report.fix, undefined)
})

test('a context repair needs an unconditional workspace checkout and a default Git context', () => {
  for (const settings of [
    { before: null }, { before: checkout + '\n        if: success()' },
    { before: checkout + '\n        with: {path: sources}' },
    { context: '"{{defaultContext}}:subdirectory"' }, { context: 'https://example.org/source.git' }
  ]) {
    const report = run(chain({ context: null, ...settings }))
    stopped(report, 'blocked', 'context', 'git-context')
    assert.equal(report.fix, undefined)
  }
})

test('uses the transitive needs graph and refuses to assume cross-job or reverse step ordering', () => {
  const workflow = chain({ needs: '[lint]' }).replace('  image:', [
    '  lint:', '    needs: compile', '    runs-on: ubuntu-latest',
    '    steps: [{run: echo lint}]', '  image:'
  ].join('\n'))
  const { depends } = readWorkflow(workflow)
  assert.equal(depends('image', 'compile'), true)
  assert.equal(depends('compile', 'image'), false)
  assert.equal(run(workflow).status, 'pass')
  stopped(run(chain({ needs: null })), 'unknown', 'download', 'ordering')
  stopped(run(chain({ download: null })), 'unknown', 'upload', 'no-download')
  const reverse = [
    'jobs:', '  image:', '    steps:',
    '      - uses: actions/download-artifact@v4', '        with: {name: site, path: dist}',
    '      - uses: actions/upload-artifact@v4', '        with: {name: site, path: dist}',
    build, '        with: {context: .}'
  ].join('\n')
  stopped(run(reverse), 'unknown', 'download', 'ordering')
})

test('local traces skip transfer stages and respect build job selection and path boundaries', () => {
  const local = ['jobs:', '  linux:', '    steps:', build, '        with: {context: .}',
    '  docs:', '    steps:', build, '        with: {context: dis}'].join('\n')
  stopped(run(local), 'unknown', 'upload', 'select-build')
  const selected = run(local, { job: 'linux', file: './dist//app.js' })
  assert.equal(selected.status, 'pass')
  assert.equal(selected.file, file)
  assert.equal(stage(selected, 'upload').status, 'skipped')
  assert.equal(stage(selected, 'download').status, 'skipped')
  stopped(run(local, { job: 'docs' }), 'blocked', 'context', 'outside-context')
})

test('artifact selection disambiguates downloads but cannot choose between duplicate producers', () => {
  const extra = ['      - uses: actions/download-artifact@v4', '        with: {name: docs, path: docs}'].join('\n')
  const workflow = chain({ after: extra })
  stopped(run(workflow), 'unknown', 'upload', 'select-download')
  assert.equal(run(workflow, { artifact: 'site' }).status, 'pass')
  const duplicate = workflow.replace('  image:', [
    '      - uses: actions/upload-artifact@v4', '        with: {name: site, path: elsewhere}', '  image:'
  ].join('\n'))
  stopped(run(duplicate, { artifact: 'site' }), 'unknown', 'upload', 'select-upload')
  stopped(run(chain({ download: 'name: typo' })), 'blocked', 'download', 'name-mismatch')
})

test('default artifact names and multiline selection preserve upload source locations', () => {
  const workflow = chain({
    upload: 'path: |\n  dist/**\n  !dist/*.js',
    download: 'name: artifact\npath: dist/'
  })
  const stop = stopped(run(workflow), 'blocked', 'upload', 'excluded')
  assert.equal(stop.source, 'workflow')
  assert.match(workflow.split('\n')[stop.line - 1], /path: \|/)
  assert.equal(run(workflow.replace('!dist/*.js', '!dist/*.map')).status, 'pass')
})

test('a post-download checkout matters only if it may touch the restored path', () => {
  const report = run(chain({ before: null, after: checkout }))
  stopped(report, 'blocked', 'context', 'checkout-after-download')
  assert.equal(report.fix, undefined)
  for (const setting of ['if: success()', 'with: {clean: false}', 'with:\n          clean: ' + dynamic]) {
    const workflow = chain({ before: null, after: checkout + '\n        ' + setting })
    stopped(run(workflow), 'unknown', 'context', 'checkout-after-download')
  }
  const elsewhere = chain({ before: null, after: checkout + '\n        with: {path: dis}' })
  assert.equal(run(elsewhere).status, 'pass')
})

test('a checkout SHA after download cannot prove cleanup, even with a version comment', () => {
  for (const context of ['.', null]) {
    const yaml = chain({ before: null, after: pinnedCheckout, context })
    const stop = stopped(run(yaml), 'unknown', 'context', 'checkout-version')
    assert.ok(yaml.split('\n')[stop.line - 1].includes(checkoutPin))
    assert.match(stop.hint, /keep .*pin/i)
  }
  const disabled = pinnedCheckout + '\n        if: false'
  assert.equal(run(chain({ after: disabled })).status, 'pass')
})

test('unknown checkout revisions cannot justify changing Git context to local', () => {
  for (const before of [pinnedCheckout, checkout + '\n' + pinnedCheckout + '\n        with: {path: .}']) {
    const report = run(chain({ before, context: null }))
    const stop = stopped(report, 'blocked', 'context', 'git-context')
    assert.equal(report.fix, undefined)
    assert.match(stop.hint, /keep .*pin/i)
  }
  // An earlier checkout does not determine the path of a subsequent download.
  assert.equal(run(chain({ before: pinnedCheckout })).status, 'pass')
})

test('unknown pinned transfers and builds identify the uses line without suggesting a tag', () => {
  for (const [action, sha, stage] of [
    ['actions/upload-artifact@v4', 'ea165f8d65b6e75b540449e92b4886f43607fa02', 'upload'],
    ['actions/download-artifact@v4', 'd3f86a106a0bac45b974a628896c90dbdf5c8093', 'download'],
    ['docker/build-push-action@v6', '263435318d21b8e681c14492fe198d362a7d2c83', 'context']
  ]) {
    for (const context of ['.', null]) {
      const yaml = chain({ context }).replace(action, action.split('@')[0] + '@' + sha)
      const stop = stopped(run(yaml), 'unknown', stage)
      assert.ok(yaml.split('\n')[stop.line - 1].includes(sha))
      assert.match(stop.hint, /keep .*pin/i)
      assert.doesNotMatch(stop.hint, /@v\d|(?:switch|replace|change|use) .*tag/i)
    }
  }
})

test('a lone declared upload does not prove the number of matches for unnamed downloads', () => {
  const settings = { download: 'path: dist/', version: 'v5' }
  stopped(run(chain(settings)), 'unknown', 'download', 'unknown-count')
  assert.equal(run(chain({ ...settings, download: 'path: dist/\nmerge-multiple: true' })).status, 'pass')
  const v4 = run(chain({ ...settings, version: 'v4' }), { dockerfile: 'COPY dist/site/app.js /app' })
  assert.equal(v4.status, 'pass')
  assert.equal(stage(v4, 'download').path, 'dist/site/app.js')
})

test('an unresolved pattern stops at its download line without guessing a source upload', () => {
  for (const upload of [undefined, 'name: site\npath: ' + dynamic]) {
    const yaml = chain({ upload, download: 'path: dist/\npattern: si*' })
    const report = run(yaml)
    const stop = stopped(report, 'unknown', 'download', 'unresolved-download')
    assert.equal(stage(report, 'upload').status, 'skipped')
    assert.equal(stage(report, 'upload').path, undefined)
    assert.equal(stop.source, 'workflow')
    assert.match(yaml.split('\n')[stop.line - 1], /pattern: si\*/)
    assert.match(stop.detail, /pattern/i)
    assert.match(stop.hint, /name/i)
  }
})

test('a literal download name takes precedence over the pattern, even when it mismatches', () => {
  const named = name => chain({ download: 'pattern: other*\nname: ' + name + '\npath: dist/' })
  assert.equal(run(named('site')).status, 'pass')
  const yaml = named('other')
  const stop = stopped(run(yaml), 'blocked', 'download', 'name-mismatch')
  assert.match(yaml.split('\n')[stop.line - 1], /name: other/)
})

test('other unresolved selectors point to the exact download field without echoing its value', () => {
  for (const [field, value] of [
    ['name', dynamic], ['artifact-ids', '39172'], ['run-id', '32981'],
    ['repository', 'private/sample'], ['github-token', 'private-marker']
  ]) {
    const yaml = chain({ download: 'path: dist/\n' + field + ': ' + value })
    const report = run(yaml)
    const stop = stopped(report, 'unknown', 'download', 'unresolved-download')
    assert.equal(stage(report, 'upload').status, 'skipped')
    assert.equal(yaml.split('\n')[stop.line - 1].trim(), field + ': ' + value)
    assert.ok(!JSON.stringify(report).includes(value))
  }
})

test('unresolved booleans, refs, matrix jobs and paths stop without speculative fixes', () => {
  for (const [workflow, id] of [
    [chain({ upload: 'path: dist\ninclude-hidden-files: ' + dynamic }), 'upload'],
    [chain({ upload: 'path: ' + dynamic }), 'upload'],
    [chain({ download: 'name: site\npath: ' + dynamic }), 'download'],
    [chain({ download: 'merge-multiple: ' + dynamic }), 'download'],
    [chain({ context: dynamic }), 'context'],
    [chain().replace('build-push-action@v6', 'build-push-action@main'), 'context'],
    [chain().replace('build-push-action@v6', 'build-push-action@v6@other'), 'context'],
    [chain().replace('  compile:', '  compile:\n    strategy: {matrix: {os: [linux, mac]}}'), 'upload']
  ]) stopped(run(workflow), 'unknown', id)
  stopped(run(chain(), { dockerfile: 'COPY $INPUT /app' }), 'unknown', 'copy')
})

test('reports, parse failures and validation errors do not echo unrelated input values', () => {
  const marker = 'COPYHOP_PRIVATE_NOTE'
  const original = 'env:\n  PRIVATE: ' + marker + '\n' + chain({ context: null })
  const report = run(original, { dockerfile: '# ' + marker + '\n' + dockerfile })
  assert.ok(!JSON.stringify(report).includes(marker))
  assert.ok(repair(original, report).includes(marker))
  const safeError = error => error instanceof Error && !error.message.includes(marker)
  for (const workflow of [
    'jobs: [' + marker,
    'jobs: {bad.id: {steps: []}} # ' + marker,
    'jobs: {image: {steps: ' + marker + '}}',
    'jobs: {image: {needs: [[compile]], steps: []}} # ' + marker,
    'jobs: {image: {steps: [{uses: actions/checkout@v4, with: ' + marker + '}]}}',
    original.replace('name: site', 'name: site\n          NAME: ' + marker),
    original.replace('name: site', 'name: [' + marker + ']'),
    original.replace('name: site', 'name: &alias ' + marker),
    original.replace('  image:', '  image: *missing' + marker)
  ]) assert.throws(() => run(workflow), safeError)
  for (const invalid of ['../' + marker, '/tmp/' + marker, marker + '/', marker + '/*']) {
    assert.throws(() => run(original, { file: invalid }), safeError)
  }
  assert.throws(() => run(original, { ignore: marker + 'a'.repeat(262145) }), safeError)
})

test('unresolved upstream paths and disabled actions never certify a working transfer', () => {
  stopped(run(chain({ upload: 'name: site\npath: ' + dynamic, download: null })), 'unknown', 'upload', 'no-download')
  const disabled = chain().replace('download-artifact@v4', 'download-artifact@v4\n        if: false')
  stopped(run(disabled), 'unknown', 'upload', 'disabled')
  stopped(run(chain().replace(build, build + '\n        if: false')), 'unknown', 'upload', 'disabled')
})

test('literal numeric-looking names retain their spelling', () => {
  const options = { upload: 'name: 001\npath: dist', download: 'name: 1\npath: dist' }
  stopped(run(chain(options)), 'blocked', 'download', 'name-mismatch')
})

test('never certify a Windows or runtime-selected runner using Linux path rules', () => {
  for (const runner of ['windows-2025', '[self-hosted, Windows, x64]', '{group: build, labels: windows-latest}', 'macos-15', dynamic]) {
    const source = chain().replace('ubuntu-latest', runner)
    const result = run(source)
    const stop = stopped(result, 'unknown', 'upload', 'runner')
    assert.match(source.split('\n')[stop.line - 1], /runs-on/)
    assert.match(stop.detail, /Linux/)
  }
  const consumer = chain().replace('needs: compile\n    runs-on: ubuntu-latest', 'needs: compile\n    runs-on: windows-latest')
  stopped(run(consumer), 'unknown', 'upload', 'runner')
  assert.equal(run(chain().replaceAll('ubuntu-latest', '[self-hosted, linux, x64]')).status, 'pass')
})

test('literal false expressions disable transfer, job, build and late checkout without running expressions', () => {
  const never = 'if: ${{ false }}'
  for (const field of ['actions/upload-artifact@v4', 'actions/download-artifact@v4', 'docker/build-push-action@v6']) {
    const yaml = chain().replace(field, field + '\n        ' + never)
    stopped(run(yaml), 'unknown', 'upload', 'disabled')
  }
  stopped(run(chain().replace('  compile:', '  compile:\n    ' + never)), 'unknown', 'upload', 'disabled')
  const later = chain({ after: checkout + '\n        ' + never })
  assert.equal(run(later).status, 'pass')
})

test('missing or cyclic needs on the route cannot prove availability', () => {
  for (const yaml of [
    chain({ needs: '[compile, typo]' }),
    chain().replace('  compile:', '  compile:\n    needs: image'),
    chain().replace('  compile:', '  compile:\n    needs: compile')
  ]) stopped(run(yaml), 'unknown', 'upload', 'dependency-graph')
  const independent = chain() + '\n  other:\n    needs: nonexistent\n    steps: []'
  assert.equal(run(independent).status, 'pass')
})

test('stdin contexts and ambiguous action inputs never generate a path repair', () => {
  stopped(run(chain({ context: '"-"' })), 'unknown', 'context', 'unresolved-context')
  assert.throws(() => run(chain().replace(build, build + '\n        if: [false, true]')), /condition/)
  assert.throws(() => run(chain().replace('        with:', '        WITH:')), /lowercase/)
})

test('a disabled prerequisite without any actions makes the downstream build uncertain', () => {
  const gate = [
    '  gate:', '    needs: compile', '    if: false', '    runs-on: ubuntu-latest',
    '    steps: [{run: echo skipped}]'
  ].join('\n')
  for (const needs of ['gate', '[compile, gate]']) {
    const yaml = chain({ needs }) + '\n' + gate
    const issue = stopped(run(yaml), 'unknown', 'upload', 'disabled')
    assert.match(yaml.split('\n')[issue.line - 1], /if: false/)
    assert.equal(run(yaml.replace('if: false', 'if: true')).status, 'pass')
  }
  assert.equal(run(chain() + '\n' + gate).status, 'pass')
})

test('needs must be a job name or a sequence of job names', () => {
  assert.throws(() => run(chain({ needs: '{}' })), /needs/)
})

test('wrapped null, numeric zero and empty string skip a step, unlike a nonempty string', () => {
  const withCondition = expression => chain().replace(build, build + '\n        if: ${{ ' + expression + ' }}')
  for (const expression of ['null', '0', '-0', "''", '0.0', '0e+2']) {
    stopped(run(withCondition(expression)), 'unknown', 'upload', 'disabled')
  }
  for (const expression of ["'false'", "'0'", '1', '0.1']) {
    assert.equal(run(withCondition(expression)).status, 'pass')
  }
})

test('file input requires an exact workspace path, even if the basename looks right', () => {
  const name = 'prod.Dockerfile'
  const declared = 'docker/' + name
  const yaml = chain().replace('context: .', 'context: .\n          file: ./' + declared)
  for (const dockerfilePath of [undefined, null, '', 'Dockerfile', name, 'other/' + name, '../' + declared, 'Docker/' + name]) {
    const report = run(yaml, { dockerfilePath })
    const step = stopped(report, 'unknown', 'context', 'dockerfile-mismatch')
    assert.match(yaml.split('\n')[step.line - 1], /file:/)
    assert.equal(report.inputs.expectedDockerfile, declared)
  }
  const sources = { workflow: 'B.yml', dockerfile: name, ignore: null }
  const result = run(yaml, { dockerfilePath: './docker//./' + name, dockerfileName: name, sources })
  assert.equal(result.status, 'pass')
  assert.equal(result.inputs.dockerfilePath, declared)
  assert.equal(result.inputs.workflow, 'B.yml')
  assert.equal(result.inputs.dockerfile, name)
  assert.equal(result.inputs.ignore, null)
  stopped(run(yaml, { dockerfilePath: declared, dockerfileName: 'Dockerfile' }), 'unknown', 'context', 'dockerfile-mismatch')
})

test('anonymous text and stale inputs need a fresh association even at the default path', () => {
  stopped(run(chain(), { dockerfilePath: null }), 'unknown', 'context', 'dockerfile-mismatch')
  for (const retained of [['dockerfile'], ['ignore']]) {
    stopped(run(chain(), { dockerfilePath: 'Dockerfile', retained }), 'unknown', 'context', 'retained-input')
  }
  assert.equal(run(chain(), { dockerfilePath: './Dockerfile' }).status, 'pass')
})

test('unknown or inline Dockerfile selectors never produce a fix or use a local fallback', () => {
  for (const spec of ['file: ' + dynamic, 'file: https://example.org/Dockerfile', 'file: "-"',
    'file: ../outside', 'file: /Dockerfile', 'file: docker/', 'file: dir/../Dockerfile',
    'file: docker\\prod', 'file: "*.Dockerfile"', 'dockerfile-inline: FROM scratch']) {
    const yaml = chain().replace('context: .', 'context: .\n          ' + spec)
    stopped(run(yaml), 'unknown', 'context', 'dockerfile-selector')
  }
})

test('a default Dockerfile belongs to the context but an explicit path starts at the workspace', () => {
  const yaml = chain({ context: './dist' })
  const dockerfile = 'FROM scratch\nCOPY app.js /app.js'
  const opts = { dockerfile, dockerfilePath: 'Dockerfile' }
  stopped(run(yaml, opts), 'unknown', 'context', 'dockerfile-mismatch')
  assert.equal(run(yaml, { ...opts, dockerfilePath: 'dist/Dockerfile' }).status, 'pass')
  const declared = yaml.replace('context: ./dist', 'context: ./dist\n          file: Dockerfile')
  assert.equal(run(declared, opts).status, 'pass')
  stopped(run(declared, { ...opts, dockerfilePath: 'dist/Dockerfile' }), 'unknown', 'context', 'dockerfile-mismatch')
})

test('an ambiguous build selector cannot borrow a matching Dockerfile from another job', () => {
  const yaml = chain() + '\n  other:\n    runs-on: ubuntu-latest\n    steps:\n' + build +
    '\n        with: {context: ., file: prod.Dockerfile}'
  stopped(run(yaml, { dockerfilePath: 'Dockerfile' }), 'unknown', 'upload', 'select-build')
  assert.equal(run(yaml, { dockerfilePath: 'Dockerfile', job: 'image' }).status, 'pass')
  stopped(run(yaml, { dockerfilePath: 'Dockerfile', job: 'other' }), 'unknown', 'context', 'dockerfile-mismatch')
})

test('source labels cannot impersonate implicit files or other Dockerfile-specific rules', () => {
  stopped(run(chain(), { sources: { dockerfile: 'B.Dockerfile' } }), 'unknown', 'context', 'dockerfile-mismatch')
  const yaml = chain().replace('context: .', 'context: .\n          file: B.Dockerfile')
  const selected = { dockerfilePath: 'B.Dockerfile', ignoreName: 'A.Dockerfile.dockerignore' }
  stopped(run(yaml, selected), 'unknown', 'context', 'ignore-mismatch')
  for (const ignoreName of ['.dockerignore', 'B.Dockerfile.dockerignore']) {
    assert.equal(run(yaml, { ...selected, ignoreName }).status, 'pass')
  }
})
