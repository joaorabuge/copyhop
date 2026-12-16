import test from 'node:test'
import assert from 'node:assert/strict'
import { checkCopy, checkIgnore } from '../src/docker.js'

function expect(result, status, code, line) {
  assert.equal(result.status, status)
  assert.equal(result.code, code)
  assert.equal(result.line, line)
  assert.ok(result.detail)
}

test('ignore rules are rooted at the context, including matches on ancestor directories', () => {
  const rules = '\ufeff# header\r\n.\r\n /out/../dist/ \r\n'
  expect(checkIgnore('dist/js/a.js', rules), 'blocked', 'ignored', 3)
  expect(checkIgnore('app/dist/js/a.js', rules), 'pass', 'included', null)
  expect(checkIgnore('dist-old/js/a.js', rules), 'pass', 'included', null)
  expect(checkIgnore('anything', ''), 'pass', 'included', null)
})

test('last matching ignore rule wins, including exceptions to an excluded parent', () => {
  const rules = '*\n!dist/\ndist/*\n!dist/app.js\n'
  expect(checkIgnore('dist/app.js', rules), 'pass', 'included', 4)
  expect(checkIgnore('dist/sub/app.js', rules), 'blocked', 'ignored', 3)
  expect(checkIgnore('dist/app.js', rules + 'dist/'), 'blocked', 'ignored', 5)
  expect(checkIgnore('dist/app.js', 'dist\n!dist/app.js'), 'pass', 'included', 2)
})

test('ignore ** spans zero or more directories, ordinary stars stop at slashes', () => {
  const rules = 'out/**/v?/app.*\n**/temp\n*.js'
  expect(checkIgnore('out/v3/app.zip', rules), 'blocked', 'ignored', 1)
  expect(checkIgnore('out/a/b/v3/app.zip', rules), 'blocked', 'ignored', 1)
  expect(checkIgnore('out/a/b/v13/app.zip', rules), 'pass', 'included', null)
  expect(checkIgnore('src/temp/app.js', rules), 'blocked', 'ignored', 2)
  expect(checkIgnore('src/app.js', rules), 'pass', 'included', null)
  expect(checkIgnore('a/b/file', 'a/**'), 'blocked', 'ignored', 1)
  expect(checkIgnore('a', 'a/**'), 'pass', 'included', null)
})

test('a Docker ignore comment starts in column one, with no inline comments', () => {
  const rules = '#ignore\n #ignore\nlogs # retained'
  expect(checkIgnore('#ignore', rules), 'blocked', 'ignored', 2)
  expect(checkIgnore('logs', rules), 'pass', 'included', null)
  assert.equal(checkIgnore('logs', '!').status, 'unknown')
})

test('only the initial ignore-file BOM is stripped, then Go whitespace rules apply', () => {
  const rules = '\ufeff# header\n\ufeffdist\n\u0085tmp\u0085\n'
  expect(checkIgnore('dist/app.js', rules), 'pass', 'included', null)
  expect(checkIgnore('\ufeffdist/app.js', rules), 'blocked', 'ignored', 2)
  expect(checkIgnore('tmp/app.js', rules), 'blocked', 'ignored', 3)
  expect(checkIgnore('tmp/app.js', 'tmp\n!\u0085tmp/app.js'), 'pass', 'included', 2)
})

test('ordinary COPY matches exact paths, ancestors and the context root', () => {
  for (const source of ['app/js/main.js', '/app/js/', 'app', 'foo/../app', '../app/js', '.', '/']) {
    expect(checkCopy('app/js/main.js', 'FROM scratch\ncOpY ' + source + ' /srv/'), 'pass', 'copied', 2)
  }
  expect(checkCopy('app/other.js', 'COPY application/ /app/'), 'blocked', 'not-copied', 1)
  expect(checkCopy('app/a.js', 'COPY a.js /app/a.js'), 'blocked', 'not-copied', 1)
})

test('only a unique plausible literal source is offered for path repair', () => {
  const text = 'COPY package.json ./\nCOPY ./dist/app.js /srv/app.js'
  const result = checkCopy('app.js', text)
  expect(result, 'blocked', 'not-copied', 2)
  assert.equal(result.expected, 'dist/app.js')
  assert.equal(checkCopy('app.js', text + '\nCOPY foo/app.js .').expected, undefined)
  assert.equal(checkCopy('app.js', 'COPY file-a .\nCOPY file-b .').line, null)
  assert.equal(checkCopy('app.js', 'COPY build/*.js .').expected, undefined)
  assert.equal(checkCopy('app.js', 'COPY --from=build /dist/app.js .').expected, undefined)
})

test('flags, JSON with spaces, multiple sources and continuations retain the instruction line', () => {
  const json = 'COPY --chown=1000:1000 --chmod=0644 --link ["public/a b.js", "manifest.json", "/srv/"]'
  expect(checkCopy('public/a b.js', json), 'pass', 'copied', 1)
  expect(checkCopy('manifest.json', json), 'pass', 'copied', 1)
  const text = ['# syntax=docker/dockerfile:1', 'COPY lib/ \\', '# comment', '  dist/ \\', '  /srv/'].join('\r\n')
  expect(checkCopy('dist/app.js', text), 'pass', 'copied', 2)
  expect(checkCopy('lib/config', 'COPY --parents ./lib/config /'), 'pass', 'copied', 1)
})

test('a nonbreaking space within a COPY source does not split it into two paths', () => {
  const source = 'COPY dist\u00a0root.js /srv/'
  expect(checkCopy('dist\u00a0root.js', source), 'pass', 'copied', 1)
  expect(checkCopy('dist/app.js', source), 'blocked', 'not-copied', 1)
  expect(checkCopy('root.js', source), 'blocked', 'not-copied', 1)
  expect(checkCopy('root.js', 'COPY dist\troot.js /srv/'), 'pass', 'copied', 1)
})

test('embedded quoting in JSON COPY sources needs expansion before matching or repair', () => {
  for (const dir of ["'dist'", '"dist"']) {
    const text = 'COPY ' + JSON.stringify([dir, '/srv/'])
    expect(checkCopy('dist/app.js', text), 'unknown', 'unsupported', 1)
    expect(checkCopy(dir + '/app.js', text), 'unknown', 'unsupported', 1)
    const candidate = 'COPY ' + JSON.stringify([dir + '/app.js', '/srv/'])
    assert.equal(checkCopy('app.js', candidate).expected, undefined)
  }
})

test('COPY --parents does not flatten ambiguous /./ boundaries into normal paths', () => {
  for (const source of ['**/./*.js', 'dist/./../root.js', 'dist/./', '.']) {
    expect(checkCopy('dist/js/main.js', 'COPY --parents ' + source + ' /'), 'unknown', 'unsupported', 1)
  }
  expect(checkCopy('dist/js/main.js', 'COPY --parents dist/./js /'), 'pass', 'copied', 1)
  expect(checkCopy('dist/js/main.js', 'COPY --parents **/*.js /'), 'pass', 'copied', 1)
})

test('COPY globs use pathname segments, including directory sources', () => {
  expect(checkCopy('dist/a/v2/app.js', 'COPY dist/*/v?/*.js /'), 'pass', 'copied', 1)
  expect(checkCopy('dist/a/v2/app.js', 'COPY dist/* /'), 'pass', 'copied', 1)
  expect(checkCopy('dist/a/v2/app.js', 'COPY dist/*.js /'), 'blocked', 'not-copied', 1)
  expect(checkCopy('icon-😀.png', 'COPY icon-?.png /'), 'pass', 'copied', 1)
})

test('COPY --exclude acts on contents relative to the selected source directory', () => {
  const text = 'COPY --exclude=*.map --exclude=internal dist/ /srv/'
  expect(checkCopy('dist/app.js', text), 'pass', 'copied', 1)
  expect(checkCopy('dist/app.map', text), 'blocked', 'not-copied', 1)
  expect(checkCopy('dist/internal/data', text), 'blocked', 'not-copied', 1)
  expect(checkCopy('dist/app.map', text + '\nCOPY . .'), 'pass', 'copied', 2)
  expect(checkCopy('dist/sub/app.map', 'COPY --exclude=**/*.map . /'), 'blocked', 'not-copied', 1)
  expect(checkCopy('dist/app.map', 'COPY --exclude=*.map dist/app.map /'), 'pass', 'copied', 1)
  expect(checkCopy('dist/app.map', 'COPY --exclude=*.map dist/* /'), 'pass', 'copied', 1)
  expect(checkCopy('dist/js/main.map', 'COPY --exclude=*.map dist/* /'), 'blocked', 'not-copied', 1)
  assert.equal(checkCopy('dist/app.map', 'COPY --parents --exclude=*.map dist/* /').status, 'unknown')
})

test('tracks direct context use at any stage without treating another stage as the context', () => {
  const other = 'COPY --from=builder /dist/ /srv/'
  expect(checkCopy('dist/x', other), 'blocked', 'not-copied', 1)
  const stages = 'FROM scratch AS builder\nCOPY dist .\nFROM scratch\n' + other
  expect(checkCopy('dist/x', stages), 'pass', 'copied', 2)
  expect(checkCopy('dist/x', '# COPY dist /\nRUN echo COPY dist /'), 'blocked', 'not-copied', null)
})

test('a --from flag cannot hide unsupported flags, an unresolved stage or missing operands', () => {
  for (const body of ['--from=x --future /a /b', '--from=$STAGE /a /b', '--from=x --from=y . /', '--from=x /a']) {
    expect(checkCopy('app.js', 'COPY ' + body), 'unknown', 'unsupported', 1)
  }
  expect(checkCopy('app.js', 'COPY --from=0 --chown=1000 /app.js /'), 'blocked', 'not-copied', 1)
})

test('unsupported syntax cannot prove an absence or turn heredoc content into a COPY', () => {
  for (const source of [
    'COPY ${OUT}/app.js /srv/', 'COPY --future . /', 'COPY ["dist", broken]',
    'COPY <<EOF /a\nCOPY . .\nEOF', 'RUN <<SHELL\nCOPY . .\nSHELL',
    'COPY [ab]/foo .', 'COPY out/ \\',
    'COPY --exclude=$RULE . /', 'COPY ["a", 0]', 'COPY https://example.com/a /',
    '# escape=`\nCOPY . .',
  ]) {
    assert.equal(checkCopy('dist/app.js', source).status, 'unknown', source)
  }
  expect(checkCopy('dist/app.js', 'COPY ${OUT}/app.js .\nCOPY . /'), 'pass', 'copied', 2)
})

test('rules and instructions remain independent when some cannot be resolved', () => {
  const unsupported = 'dist/**suffix\n'
  assert.equal(checkIgnore('dist/app.js', unsupported).status, 'unknown')
  expect(checkIgnore('dist/app.js', unsupported + 'dist/'), 'blocked', 'ignored', 2)
  expect(checkIgnore('dist/app.js', unsupported + '!dist/'), 'pass', 'included', 2)
  const multiline = 'RUN echo \\\nCOPY . .\nCOPY --from=builder /dist/ /'
  expect(checkCopy('app.js', multiline), 'blocked', 'not-copied', 3)
  const dynamic = 'COPY dist/app.js .\nCOPY $ASSET .'
  assert.equal(checkCopy('app.js', dynamic).expected, undefined)
  assert.equal(checkCopy('app.js', dynamic).status, 'unknown')
})

test('complexity and invalid-input limits return unknown without throwing', () => {
  assert.equal(checkCopy('app.js', 'COPY ' + '--exclude=** '.repeat(400) + '. .').status, 'unknown')
  assert.equal(checkCopy('app.js', 'COPY ' + 'dist/ '.repeat(400) + '.').status, 'unknown')
  for (const check of [checkCopy, checkIgnore]) {
    assert.equal(check('../outside', '').status, 'unknown')
    assert.equal(check('app.js', null).status, 'unknown')
    assert.equal(check('x', 'a'.repeat(1_000_000)).status, 'unknown')
    const glob = '*a'.repeat(3000) + 'b'
    const rules = check === checkCopy ? 'COPY ' + glob + ' .' : glob
    assert.equal(check('a'.repeat(4000), rules).status, 'unknown')
  }
})
