import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { readFileSync as read, mkdirSync, writeFileSync } from 'node:fs'

const utf = path => read(path, 'utf8')
const fixture = file => utf('examples/git-context/' + file)
const { outputFiles } = await build({
  entryPoints: ['web/app.js'], bundle: true, minify: true,
  write: false, platform: 'browser', target: 'es2022',
  define: {
    EXAMPLE_YAML: JSON.stringify(fixture('release.yml')),
    EXAMPLE_DOCKER: JSON.stringify(fixture('Dockerfile'))
  }
})
const thirdParty = ['yaml', 'lucide', '@fontsource-variable/inter', '@fontsource/ibm-plex-mono']
  .map(name => name + '\n' + utf('node_modules/' + name + '/LICENSE')).join('\n\n')
const notices = 'Copyhop\n' + utf('LICENSE') + '\nThird-party licenses\n\n' + thirdParty
const css = utf('web/style.css').replaceAll(/url\(npm:([^)]+)\)/g, (_, file) =>
  'url(data:font/woff2;base64,' + read('node_modules/' + file).toString('base64') + ')')
const { version } = JSON.parse(utf('package.json'))
const script = outputFiles[0].text.replaceAll(/<\/script/gi, '<\\/script')
const scriptHash = createHash('sha256').update(script).digest('base64')
const html = utf('web/index.html')
  .replace('<!-- version -->', version)
  .replace('/* style */', () => css)
  .replace('/* bundle */', () => script)
  .replace('<!-- script-hash -->', scriptHash)
  .replace('<!-- notices -->', () => notices.replaceAll('&', '&amp;').replaceAll('<', '&lt;'))
mkdirSync('dist', { recursive: true })
writeFileSync('dist/copyhop.html', html)
console.log('Wrote dist/copyhop.html (' + Math.round(Buffer.byteLength(html) / 1024) + ' KiB)')
