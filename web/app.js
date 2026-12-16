import { trace, applyFix } from '../src/index.js'
import { createElement, CloudOff, BookOpen, ExternalLink, File, ArrowRight, ChevronDown, Folder,
  FolderOpen, Upload, Download, GitBranch, Funnel, Layers, Check, X, CircleHelp,
  RotateCcw, Copy, Undo2, Minus, SlidersHorizontal } from 'lucide'

const icons = { CloudOff, BookOpen, ExternalLink, File, ArrowRight, ChevronDown, FolderOpen,
  Download, X, SlidersHorizontal }
const icon = shape => createElement(shape, { 'aria-hidden': 'true' })
const $ = selector => document.querySelector(selector)
const $$ = selector => [...document.querySelectorAll(selector)]
const element = (tag, cls, text) => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text) node.textContent = text
  return node
}
const button = (text, click, cls = '', shape) => {
  const node = element('button', cls, text)
  if (shape) node.prepend(icon(shape))
  node.onclick = click
  return node
}
for (const el of $$('[data-icon]')) el.replaceWith(icon(icons[el.dataset.icon]))

const local = EXAMPLE_YAML.replace('push: false', 'context: .\n          push: false')
const dropPath = yaml => yaml.replace('          path: dist/\n      - uses: docker/', '      - uses: docker/')
const checkout = '      - uses: actions/checkout@v4\n'
const examples = {
  'Git context': { workflow: EXAMPLE_YAML },
  'Wrong directory': { workflow: dropPath(local) },
  'Two blockers': { workflow: dropPath(EXAMPLE_YAML) },
  'Late checkout': { workflow: local.replace(checkout, '').replace('      - uses: docker/', checkout + '      - uses: docker/') },
  'Ignored file': { workflow: local, ignore: '# Local build outputs\ndist/\n' },
  'Hidden file': { workflow: local.replace('dist/app.js', 'dist/.manifest'), file: 'dist/.manifest',
    dockerfile: 'FROM scratch\nCOPY dist/.manifest /manifest\n' },
  'Working route': { workflow: local },
  'Blank inputs': { file: '', workflow: '', dockerfile: '' }
}
const defaultNames = { workflow: 'release.yml', dockerfile: 'Dockerfile', ignore: '.dockerignore' }
const titles = {
  'git-context': 'Docker reads the Git snapshot',
  'checkout-after-download': 'Checkout can clear the download',
  'not-copied': 'COPY misses the file',
  'outside-context': 'Outside the build directory',
  'ignored': 'An ignore rule excludes the file',
  hidden: 'The upload skips hidden files',
  copied: 'The file reaches COPY',
  'name-mismatch': 'Artifact names differ',
  'not-selected': 'The upload misses the file',
  'select-upload': 'Choose a producer',
  'select-build': 'Check the build job',
  ordering: 'Check the job order'
}
const picker = $('#example'), source = $('#source'), file = $('#path')
const preview = $('#preview'), gutter = $('#gutter')
const marker = { pass: Check, blocked: X, unknown: CircleHelp, skipped: Minus }
const labels = { pass: 'Passed', blocked: 'Blocked', unknown: 'Unresolved', skipped: 'Skipped' }
let data, names, report, selected, tab, custom, toastTimer
const history = []

function toast(message) {
  $('#toast').textContent = message
  $('#toast').hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { $('#toast').hidden = true }, 3400)
}

function loadExample(name) {
  const example = examples[name]
  data = { dockerfile: EXAMPLE_DOCKER, ignore: '', ...example }
  names = { ...defaultNames }
  file.value = example.file ?? 'dist/app.js'
  $('#job').value = $('#artifact').value = ''
  history.length = 0
  picker.value = name
  custom = false
  if (name === 'Blank inputs') {
    invalidate()
    openTab('workflow')
    file.focus()
  } else analyze()
}

function highlight() {
  const lines = source.value.split('\n')
  // Render text nodes only. Workflow contents must never become HTML.
  gutter.textContent = lines.map((_, i) => i + 1).join('\n')
  if (lines.length > 5000) {
    preview.textContent = source.value
    syncScroll()
    return
  }
  const frag = document.createDocumentFragment()
  for (const [i, line] of lines.entries()) {
    const active = selected?.source === tab && selected.line === i + 1
    const row = element('div', active ? 'highlight ' + selected.status : '')
    const match = tab === 'workflow' ? /^(\s*(?:-\s+)?)([\w.-]+)(?=:)/.exec(line)
      : tab === 'dockerfile' && /^(\s*)([A-Z]+)\b/.exec(line)
    if (match) row.append(match[1], element('span', 'key', match[2]), line.slice(match[0].length))
    else row.append(line || ' ')
    if (/^\s*#/.test(line)) row.classList.add('comment')
    frag.append(row)
  }
  preview.replaceChildren(frag)
  syncScroll()
}
function syncScroll() {
  preview.scrollTop = gutter.scrollTop = source.scrollTop
  preview.scrollLeft = source.scrollLeft
}
function openTab(next, line) {
  tab = next
  for (const btn of $$('[data-tab]')) {
    btn.setAttribute('aria-pressed', btn.dataset.tab === next)
    btn.textContent = names[btn.dataset.tab]
    btn.title = btn.textContent
  }
  source.value = data[tab]
  source.setAttribute('aria-label', 'Edit ' + names[tab])
  source.placeholder = tab === 'ignore' ? '# No ignore rules' : 'Paste or open ' + names[tab]
  highlight()
  const height = parseFloat(getComputedStyle(source).lineHeight)
  const maxRows = Math.floor((source.scrollHeight - source.clientHeight) / height)
  const offset = Math.min(maxRows, line - 1 - Math.floor(source.clientHeight * .56 / height))
  source.scrollTop = line && offset > 0 ? Math.round(offset * height + 5) : 0
  source.scrollLeft = 0
  syncScroll()
}
function invalidate(message = 'Trace the updated inputs', detail = 'Enter a path and select Trace file to run a new analysis.') {
  report = selected = null
  $('#route').replaceChildren()
  $('#route').hidden = true
  $('#result').replaceChildren(element('h2', '', message), element('p', '', detail))
  if (tab) highlight()
}
function analyze() {
  try {
    report = trace({ ...data, file: file.value, job: $('#job').value.trim(), artifact: $('#artifact').value.trim() })
  } catch (e) {
    invalidate('Check the inputs', e.message)
    openTab(tab || 'workflow')
    return
  }
  const route = $('#route')
  route.replaceChildren()
  route.hidden = false
  const shapes = [Folder, Upload, Download, GitBranch, Funnel, Layers]
  report.steps.forEach((s, index) => {
    const hop = button('', () => inspect(s), 'plain hop ' + s.status)
    const tile = element('span', 'tile')
    tile.append(icon(shapes[index]))
    if (s.status !== 'skipped') {
      const badge = element('span', 'badge')
      badge.append(icon(marker[s.status]))
      tile.append(badge)
    }
    const caption = s.code === 'git-context' ? 'Git snapshot' : s.path ?? labels[s.status]
    hop.append(tile, element('b', '', s.title), element('code', '', caption))
    hop.title = caption + ' · ' + s.detail
    hop.setAttribute('aria-label', [s.title, labels[s.status], caption].join(', '))
    route.append(hop)
  })
  inspect(report.steps.find(s => ['blocked', 'unknown'].includes(s.status)) ?? report.steps.at(-1))
}

function inspect(step) {
  selected = step
  $$('.hop').forEach((btn, i) => btn.setAttribute('aria-pressed', report.steps[i] === step))
  const target = $('#result')
  const top = element('div', 'summary')
  const status = element('span', 'status ' + step.status, labels[step.status])
  status.prepend(icon(marker[step.status]))
  top.append(status)
  if (step.source) {
    const where = names[step.source] + (step.line ? ':' + step.line : '')
    top.append(button(where, () => { openTab(step.source, step.line); source.focus() }, 'plain'))
  }
  target.replaceChildren(top, element('h2', '', titles[step.code] ?? step.title),
    element('p', '', step.detail))
  const fix = report.fix
  const replayable = fix && step.status === 'blocked'
  if (replayable) {
    const old = data.workflow.split(/\r?\n/)[fix.line - 1]
    const diff = (fix.deleteCount ? '−   ' + old.trim() + '\n' : '') +
      fix.lines.map(s => '+   ' + s.trim()).join('\n')
    target.append(element('pre', 'change', diff))
  }
  let note = step.hint
  if (step.code === 'git-context' && replayable) note = 'Review .dockerignore before sending workspace files to Docker.'
  if (step.code === 'copied') note = 'Assumes the file exists and the steps run. A later stage can still omit this file.'
  if (note) target.append(element('p', 'hint', note))
  const actions = element('div', 'actions')
  if (replayable) actions.append(button('Replay fix', () => {
    history.push(data.workflow)
    data.workflow = applyFix(data.workflow, fix)
    markCustom()
    analyze()
    toast('Replayed in memory. Original files unchanged.')
  }, 'primary', RotateCcw))
  if (history.length) actions.append(button('Undo', () => {
    data.workflow = history.pop()
    analyze()
  }, replayable ? '' : 'primary', Undo2))
  actions.append(button('Copy report', copyReport, '', Copy))
  target.append(actions)
  openTab(step.source ?? 'workflow', step.line)
}
function download(name, text) {
  const link = element('a')
  link.download = name
  link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 5000)
}
async function copyReport() {
  const text = ['Copyhop · ' + report.status + ' · ' + report.file,
    ...report.steps.map(s => [s.title, s.status, s.path, s.source && names[s.source] +
      (s.line ? ':' + s.line : ''), s.detail].filter(Boolean).join(' · ')),
    'Static trace. Assumes the source exists and the selected steps run.'].join('\n')
  try {
    await navigator.clipboard.writeText(text)
    toast('Report copied')
  } catch {
    download('copyhop-report.txt', text)
    toast('Clipboard unavailable. Report saved as text.')
  }
}

function markCustom() {
  custom = true
  picker.value = 'custom'
}
async function importFiles(files) {
  const items = [...files]
  if (!items.length) return
  if (items.length > 3) return toast('Open up to three files at a time.')
  const batch = {}
  for (const f of items) {
    const kind = /\.ya?ml$/i.test(f.name) ? 'workflow' : /dockerignore$/i.test(f.name) ? 'ignore'
      : /dockerfile/i.test(f.name) ? 'dockerfile' : items.length === 1 ? tab : null
    if (!kind || batch[kind]) return toast('Select one file per tab.')
    if (f.size > 1048576) return toast('Files must be smaller than 1 MiB.')
    const text = await f.text()
    if (text.length > 262144 || text.includes('\x00')) return toast('Use text up to 256 Ki characters.')
    batch[kind] = { text, name: f.name }
  }
  for (const [key, { text, name }] of Object.entries(batch)) {
    data[key] = text
    names[key] = name
  }
  history.length = 0
  markCustom()
  invalidate('Files loaded', 'Check the other tabs and enter the generated path before tracing.')
  openTab(Object.keys(batch)[0])
}

for (const name in examples) picker.add(new Option('Example: ' + name, name))
picker.add(new Option('Custom inputs', 'custom'))
picker.lastChild.disabled = true
picker.onchange = () => {
  if (custom && !confirm('Replace the current inputs with this example?')) {
    picker.value = 'custom'
    return
  }
  loadExample(picker.value)
}
source.oninput = () => {
  data[tab] = source.value
  history.length = 0
  markCustom()
  invalidate()
}
file.oninput = () => { markCustom(); invalidate() }
source.onscroll = syncScroll
for (const btn of $$('[data-tab]')) btn.onclick = () => openTab(btn.dataset.tab)
$('form').onsubmit = e => { e.preventDefault(); analyze() }
$('#guide').onclick = () => $('#manual').showModal()
$('#settings').onclick = () => $('#options').showModal()
$('#apply').onclick = () => { $('#options').close(); analyze() }
for (const b of $$('.close')) b.onclick = () => b.closest('dialog').close()
$('#load').onclick = () => $('#files').click()
$('#files').onchange = e => { importFiles(e.target.files).catch(() => toast('Could not read the file.')); e.target.value = '' }
$('.editor').ondragover = e => e.preventDefault()
$('.editor').ondrop = e => { e.preventDefault(); importFiles(e.dataTransfer.files).catch(() => toast('Could not read the file.')) }
$('#save').onclick = () => download(names.workflow, data.workflow)
loadExample('Git context')
