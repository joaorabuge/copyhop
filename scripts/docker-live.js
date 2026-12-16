// Opt in with `node scripts/docker-live.js --live` on a Linux Docker BuildKit host.
// Only generated files are sent to Docker. No image, registry or RUN is needed.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { checkCopy, checkIgnore } from '../src/docker.js'

const files = [
  'root.js', 'dist/app.js', 'dist/app.map', 'dist/js/main.js', 'dist/js/main.map',
  'app/dist/deep.js', 'assets/icon one.svg', 'tmp/cache', 'src/tmp/value', 'dist-old/data',
  'dist\u00a0root.js'
]

// Each output file carries its own source path, even when COPY changes the layout.
function collect(directory, seen = new Set()) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const child = join(directory, entry.name)
    if (entry.isDirectory()) collect(child, seen)
    else seen.add(readFileSync(child, 'utf8'))
  }
  return seen
}

function verify(root, name, rules, sources = ['.']) {
  const context = join(root, 'context')
  const output = join(root, name)
  const instructions = sources.map((source, i) => {
    const dest = '/' + i + '/'
    return 'COPY ' + (Array.isArray(source) ? JSON.stringify([...source, dest]) : source + ' ' + dest)
  })
  writeFileSync(join(context, 'Dockerfile'), ['FROM scratch', ...instructions, ''].join('\n'))
  writeFileSync(join(context, '.dockerignore'), rules)
  execFileSync('docker', ['build', '--network', 'none', '--output', 'type=local,dest=' + output, context],
    { timeout: 60_000, stdio: 'pipe' })

  for (const [i, instruction] of instructions.entries()) {
    const seen = collect(join(output, String(i)))
    for (const file of files) {
      const ignore = checkIgnore(file, rules)
      const copy = checkCopy(file, instruction)
      const label = [name, instruction, file].join(' · ')
      assert.notEqual(ignore.status, 'unknown', label)
      assert.notEqual(copy.status, 'unknown', label)
      assert.equal(ignore.status === 'pass' && copy.status === 'pass', seen.has(file), label)
    }
  }
  console.log(name, instructions.length * files.length, 'predictions matched Docker')
}

if (process.argv.includes('--live')) {
  const root = mkdtempSync(join(tmpdir(), 'copyhop-'))
  try {
    for (const file of files) {
      const path = join(root, 'context', file)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, file)
    }
    verify(root, 'copy', '', [
      '.', 'dist/', '../dist/app.js', 'dist/*.js', '**/*.js', ['assets/icon one.svg', 'tmp/cache'],
      '--exclude=*.js dist/', '--exclude=**/*.map .', '--exclude=*.js dist/app.js',
      '--chown=1000:1000 --chmod=0755 dist/js/', 'dist\u00a0root.js'
    ])
    verify(root, 'exception', '/dist/\n!dist/js/main.js\n')
    verify(root, 'recursive', '**/tmp\n**/*.map\n*.js\n')
    verify(root, 'last-rule', '*\n!dist/\ndist/js/\n!dist/js/main.map\n')
    verify(root, 'whitespace', '# heading\n\ufeffdist\n\u0085tmp\n')
  } finally {
    rmSync(root, { recursive: true })
  }
}
