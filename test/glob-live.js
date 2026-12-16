import { tmpdir } from 'node:os'
import { mkdtempSync, mkdirSync, writeFileSync, statSync, rmSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { create } from '@actions/glob'
import { mapUpload } from '../src/artifact.js'

const files = [
  'index.js', 'lib.js', '.env', 'dist/app.js', 'dist/APP.JS', 'dist/app.map',
  'dist/pkg/app.js', 'dist/pkg/lib.js', 'dist/pkg/lib.map', 'dist/pkg/sub/app.js',
  'dist/.env', 'dist/.cache/lib.js', 'dist/.cache/build/out.js', '.github/steps/build.js',
  '.cache/app.js', '.cache/build/index.js', 'docs/dir/site.md', 'docs/page.js',
  'module x/test 1.js', 'src/test/file.js', 'dist/pkg/hello world.js', 'src/lib.js'
]
const paths = [
  '.', 'dist/', 'dist/app.js', 'dist/pkg/app.js', 'dist/pkg/app.js\ndist/pkg/app.js',
  './dist//pkg', 'dist/*', 'dist/**', 'dist/**/', 'dist/*.js', 'dist/*/*.js',
  'dist/**/app.js', 'dist/p*/**/app.js', 'dist/**/**/lib.?s', '**/app.js', '**/*',
  'dist/pkg/*.js', 'dist/app.js\nmissing/**', 'dist/pkg/app.js\ndist/app.js',
  'dist/**\n!dist/pkg', 'dist/**\n!**/*.js', 'dist\n!dist/pkg/\ndist/pkg/sub',
  'dist\n!dist/pkg/\n!!dist/pkg/app.js', '# comment\n  dist/ \n!outside/**',
  'dist/pkg/app.js\ndist/pkg/app.js\n!docs/**', 'dist\nsrc\n!docs',
  'module x/* 1.js', '.cache/**', '.cache/build/*.js', '.cache/build/index.js',
  '.cache/build/index.js\n*.txt', 'dist/.env', 'dist/.cache/lib.js', 'dist/.cache/build/*',
  '.github/steps/build.js', 'dist/.*', 'dist/app.js/', 'dist/app.js/**', '!dist/**',
  'index.js\nlib.js', 'src/**/*.js\ndocs/*.js', 'src/test\n!src/test/**',
  'dist/\n!dist/**\ndist/pkg/*.js', 'dist/**.js', '**/pkg*/', '*', '*/**', './**'
]
const cwd = process.cwd()
const temp = mkdtempSync(resolve(tmpdir(), 'copyhop-glob-'))
const diffs = []
let checked = 0, selected = 0
try {
  process.chdir(temp)
  for (const file of files) {
    mkdirSync(dirname(file), {recursive: true})
    writeFileSync(file, 'fixture\n')
  }
  for (const path of paths) for (const hidden of [false, true]) {
    const glob = await create(path, {
      followSymbolicLinks: true, implicitDescendants: true,
      omitBrokenSymbolicLinks: true, excludeHiddenFiles: !hidden
    })
    const found = (await glob.glob()).filter(name => statSync(name).isFile())
    // Mirror upload-artifact src/shared/search.ts on POSIX using the actual
    // search roots, keeping the literal-single-file exception separate.
    const roots = glob.getSearchPaths()
    let root = roots[0]
    for (const next of roots.slice(1)) {
      while (relative(root, next).startsWith('..')) root = dirname(root)
    }
    if (roots.length === 1 && found.length === 1 && found[0] === root) root = dirname(root)
    for (const file of files) {
      const expected = found.includes(resolve(file)) ? relative(root, resolve(file)) : null
      const result = mapUpload(file, {path, 'include-hidden-files': hidden}, 'v7')
      const actual = result.status === 'blocked' ? null : result.path ?? 'UNKNOWN'
      checked++
      if (expected !== null) selected++
      if (actual !== expected) diffs.push({file, path, hidden, expected, actual})
    }
  }
} finally {
  process.chdir(cwd)
  rmSync(temp, {recursive: true})
}
console.log(JSON.stringify({files: files.length, rules: paths.length, checked, selected,
  differences: diffs.length, firstDifferences: diffs.slice(0, 12)}, null, 2))
process.exitCode = diffs.length ? 1 : 0
