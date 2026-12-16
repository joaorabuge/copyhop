import test from 'node:test'
import assert from 'node:assert/strict'
import { mapUpload, mapDownload } from '../src/artifact.js'

function expectPath(result, path, code) {
  assert.equal(result.status, 'pass', result.detail)
  assert.equal(result.code, code)
  assert.equal(result.path, path)
  assert.ok(result.detail)
}

function expectStop(result, status, code) {
  assert.equal(result.status, status, result.detail)
  if (code) assert.equal(result.code, code)
  assert.ok(result.detail)
  assert.ok(result.hint)
  assert.equal(Object.hasOwn(result, 'path'), false)
}

const file = 'dist/pkg/app.js'
const upload = (path, inputs = {}, version = 'v4') =>
  mapUpload(file, { path, ...inputs }, version)
const download = (inputs, version = 'v5', count = null) =>
  mapDownload('pkg/app.js', 'bundle', inputs, version, count)

test('strips a literal file parent, a directory, or the pre-wildcard prefix', () => {
  for (const [pattern, entry] of [
    [file, 'app.js'],
    ['dist/', 'pkg/app.js'],
    ['./dist//pkg', 'app.js'],
    ['.', file],
    ['**/app.js', file],
    ['dist/*/app.?s', 'pkg/app.js'],
    ['dist/p*/**/app.js', 'pkg/app.js'],
    ['dist/*', 'pkg/app.js'], // Matched directories include their descendants.
    ['dist/pkg/*.js', 'app.js'],
    ['dist/**', 'pkg/app.js'],
  ]) expectPath(upload(pattern), entry, 'uploaded')
})

test('uses all positive roots, even unmatched ones, and never an exclusion', () => {
  expectPath(upload(file + '\nmissing/**'), file, 'uploaded')
  expectPath(upload(file + '\ndist/maps/'), 'pkg/app.js', 'uploaded')
  expectPath(upload(file + '\n' + file + '\n!docs/**'), 'app.js', 'uploaded')
  expectPath(upload('dist\n' + file + '\n!outside/**'), 'pkg/app.js', 'uploaded')
})

test('honors order, implicit descendants, comments and repeated negation', () => {
  const rules = ' # build output\r\n dist/** \r\n\n !dist/pkg/'
  expectStop(upload(rules), 'blocked', 'excluded')
  expectPath(upload(rules + '\n!!dist/pkg/app.js'), 'pkg/app.js', 'uploaded')
  expectStop(upload('dist/**\n!**/*.js'), 'blocked', 'excluded')
  expectStop(upload('dist/*.js'), 'blocked', 'not-selected')
  expectStop(upload('!dist/**'), 'blocked', 'not-selected')
  expectStop(upload(file + '/'), 'blocked', 'not-selected')
  expectStop(upload('Dist/**'), 'blocked', 'not-selected')
})

test('requires a nonempty upload path and cannot assume expressions stay on one line', () => {
  for (const inputs of [{}, { path: '' }, { path: '   \n\t' }]) {
    expectStop(mapUpload(file, inputs, 'v4'), 'unknown', 'unsupported-path')
  }
  expectStop(upload('dist\n# ${{ inputs.extra }}'), 'unknown', 'unsupported-path')
  expectStop(upload('# no paths'), 'blocked', 'not-selected')
})

test('single-character escapes retain literal search roots and ordered exclusions', () => {
  expectPath(upload('dist/[p]kg/**'), 'app.js', 'uploaded')
  expectPath(upload('dist/pkg/[a]pp.js'), 'app.js', 'uploaded')
  expectStop(upload('dist\n!dist/[p]kg/**'), 'blocked', 'excluded')
  const inputs = { path: 'dist/[[]slug]/*.js' }
  expectPath(mapUpload('dist/[slug]/app.js', inputs, 'v7'), 'app.js', 'uploaded')
  for (const rule of ['dist/[pk]kg', 'dist/[!a]', 'dist/[a-z]', 'dist/[.][.]/pkg', '[.]/dist']) {
    expectStop(upload(rule), 'unknown')
  }
})

test('question marks count UTF-16 code units in the upload glob matcher', () => {
  for (const [name, single] of [['藏', true], ['é', true], ['e\u0301', false], ['🦆', false]]) {
    const source = 'out/' + name + '.js'
    const match = pattern => mapUpload(source, { path: 'out/' + pattern + '.js' }, 'v7')
    expectPath(match(single ? '?' : '??'), name + '.js', 'uploaded')
    expectStop(match(single ? '??' : '?'), 'blocked', 'not-selected')
  }
})

test('uses the hidden-file default for the specified upload version', () => {
  const hidden = (version, flags = {}) =>
    mapUpload('dist/.cache/app.js', { path: 'dist', ...flags }, version)
  expectPath(hidden('v4.3.6'), '.cache/app.js', 'uploaded')
  for (const v of ['v4.4.0', 'v4', 'v5', 'v6.0.0', 'v7']) {
    expectStop(hidden(v), 'blocked', 'hidden')
    expectStop(hidden(v, { 'include-hidden-files': 'false' }), 'blocked', 'hidden')
    expectPath(hidden(v, { 'include-hidden-files': true }), '.cache/app.js', 'uploaded')
  }
  expectStop(mapUpload('dist/.env', { path: 'dist/.env' }, 'v4'), 'blocked', 'hidden')
})

test('checks hidden basenames starting at the actual glob traversal root', () => {
  const selected = '.cache/build/index.js'
  const select = path => mapUpload(selected, { path }, 'v7')
  expectPath(select(selected), 'index.js', 'uploaded')
  expectPath(select('.cache/build/*.js'), 'index.js', 'uploaded')
  expectStop(select('.cache/**'), 'blocked', 'hidden')
  expectStop(select(selected + '\n*.txt'), 'blocked', 'hidden')
})

test('does not guess dynamic paths, out-of-scope syntax, raw files or unknown refs', () => {
  for (const pattern of [
    'dist\n${{ inputs.other }}', 'dist/[ap]*', '../dist', '~/dist', '/dist', 'dist/./pkg',
    'dist\\pkg', 'dist\n' + 'x'.repeat(20_000),
  ]) expectStop(upload(pattern), 'unknown')
  expectStop(upload('dist', { archive: false }, 'v7'), 'unknown')
  expectStop(upload('dist', { name: '${{ matrix.os }}' }), 'unknown')
  expectStop(upload('dist', { 'include-hidden-files': '${{ inputs.show }}' }), 'unknown')
  expectStop(upload('dist', {}, 'a'.repeat(40)), 'unknown')
  expectStop(upload('dist', {}, 'v3'), 'unknown')
  expectStop(mapUpload('../oops', { path: '.' }, 'v4'), 'unknown')
})

test('handles repeated globstars and wildcard-heavy non-matches without backtracking', () => {
  expectPath(upload('**/'.repeat(40) + 'app.js'), file, 'uploaded')
  const long = 'a'.repeat(400)
  const stars = '*a'.repeat(100)
  expectStop(mapUpload(long, { path: stars + 'b' }, 'v4'), 'blocked', 'not-selected')
})

test('bounds rule sizes and rejects invalid roots even when other rules match', () => {
  expectPath(upload('dist\n'.repeat(128)), 'pkg/app.js', 'uploaded')
  expectStop(upload('dist\n'.repeat(129)), 'unknown')
  expectStop(upload('dist\n' + 'a'.repeat(1025)), 'unknown')
  expectStop(upload('dist\nC:/other'), 'unknown')
  expectStop(mapUpload(file, null, 'v4'), 'unknown')
  expectStop(mapDownload('a', ' .. ', {}, 'v4', 2), 'unknown')
  expectStop(download({ path: false }, 'v4'), 'unknown')
})

test('projects one archive entry through both actions without modifying their inputs', () => {
  const source = Object.freeze({ path: 'dist/**\n!dist/maps/', name: 'site build' })
  const destination = Object.freeze({ path: ' ./staging assets/ ', name: 'site build' })
  const entry = mapUpload(file, source, 'v6')
  expectPath(entry, 'pkg/app.js', 'uploaded')
  const restored = mapDownload(entry.path, source.name, destination, 'v8', 1)
  expectPath(restored, 'staging assets/pkg/app.js', 'downloaded')
})

test('explicit name takes precedence over pattern and restores directly', () => {
  expectPath(download({ name: 'bundle', pattern: 'other*' }, 'v4'), 'pkg/app.js', 'downloaded')
  expectPath(download({ name: 'bundle', path: './build/' }), 'build/pkg/app.js', 'downloaded')
  expectStop(download({ name: 'different' }), 'blocked', 'name-mismatch')
})

test('empty optional download inputs use the unnamed layout for that release', () => {
  for (const blank of ['', '  ', '\n']) {
    const inputs = { name: blank, path: blank }
    expectPath(download(inputs, 'v4', 1), 'bundle/pkg/app.js', 'downloaded')
    expectPath(download(inputs, 'v5', 1), 'pkg/app.js', 'downloaded')
    expectStop(download(inputs, 'v5'), 'unknown', 'unknown-count')
  }
  expectPath(download({ name: ' bundle\n', path: ' out ' }), 'out/pkg/app.js', 'downloaded')
})

test('download v5 changed the directory layout when exactly one artifact matches', () => {
  expectPath(download({}, 'v4', 1), 'bundle/pkg/app.js', 'downloaded')
  expectPath(download({}, 'v4.3.0'), 'bundle/pkg/app.js', 'downloaded')
  for (const v of ['v5', 'v6', 'v7', 'v8.0.2']) {
    expectPath(download({}, v, 1), 'pkg/app.js', 'downloaded')
    expectPath(download({ path: 'out' }, v, 2), 'out/bundle/pkg/app.js', 'downloaded')
    expectStop(download({}, v), 'unknown')
    expectPath(download({ 'merge-multiple': 'true' }, v), 'pkg/app.js', 'downloaded')
  }
  expectPath(download({ 'merge-multiple': true }, 'v4', 2), 'pkg/app.js', 'downloaded')
  expectStop(download({}, 'v5', 0), 'blocked')
})

test('unsupported download selectors and paths never produce a restored path', () => {
  for (const inputs of [
    { pattern: 'bun*' }, { 'artifact-ids': '17' }, { path: '../out' },
    { path: '${{ runner.temp }}' }, { name: '${{ matrix.build }}' },
    { 'merge-multiple': '${{ inputs.merge }}' }, { 'skip-decompress': true },
    { 'github-token': '${{ github.token }}', 'run-id': '100' },
  ]) expectStop(download(inputs, 'v8', 2), 'unknown')
  expectStop(download({ name: 'bundle' }, 'main'), 'unknown')
  expectStop(mapDownload('a', 'bad/name', {}, 'v4', 2), 'unknown')
  expectStop(mapDownload('../app.js', 'bundle', {}, 'v4', 2), 'unknown')
})
