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
  'Pinned action': { workflow: EXAMPLE_YAML.replace('docker/build-push-action@v6',
    'docker/build-push-action@263435318d21b8e681c14492fe198d362a7d2c83') },
  'Ignored file': { workflow: local, ignore: '# Local build outputs\ndist/\n' },
  'Hidden file': { workflow: local.replace('dist/app.js', 'dist/.manifest'), file: 'dist/.manifest',
    dockerfile: 'FROM scratch\nCOPY dist/.manifest /manifest\n' },
  'Working route': { workflow: local },
  'Blank inputs': { file: '', workflow: '', dockerfile: '' }
}
const defaultNames = { workflow: 'release.yml', dockerfile: 'Dockerfile', ignore: '.dockerignore' }
const roles = { workflow: 'Workflow', dockerfile: 'Dockerfile', ignore: 'Ignore rules' }
const titles = {
  'git-context': 'Docker reads the Git snapshot',
  'checkout-after-download': 'Checkout can clear the download',
  'checkout-version': 'Check the checkout revision',
  'build-version': 'Check the build action revision',
  'unsupported-version': 'Check the artifact action revision',
  'retained-input': 'Check the retained inputs',
  'dockerfile-mismatch': 'Check the Dockerfile path',
  'ignore-mismatch': 'Check the ignore file',
  'dockerfile-selector': 'Check the Dockerfile selector',
  'unresolved-download': 'Check the download selector',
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
const supplied = new Set()
const retained = new Map()
const dockerPath = $('#dockerPath')
let origins, dockerName
let revision = 0
let options = { job: '', artifact: '' }

function toast(message) {
  $('#toast').textContent = message
  $('#toast').hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { $('#toast').hidden = true }, 3400)
}

function loadExample(name) {
  revision++
  supplied.clear()
  retained.clear()
  origins = {}
  dockerName = null
  dockerPath.value = name === 'Blank inputs' ? '' : 'Dockerfile'
  const example = examples[name]
  data = { dockerfile: EXAMPLE_DOCKER, ignore: '', ...example }
  names = { ...defaultNames }
  file.value = example.file ?? 'dist/app.js'
  options = { job: '', artifact: '' }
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
  const lines = source.value.split('\n', 5001)
  // Render text nodes only. Workflow contents must never become HTML.
  if (lines.length > 5000) {
    gutter.textContent = ''
    preview.textContent = source.value
    syncScroll()
    return
  }
  gutter.textContent = lines.map((_, i) => i + 1).join('\n')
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
  refreshEditor()
  source.setAttribute('aria-label', 'Edit ' + roles[tab] + ' · ' + names[tab])
  source.placeholder = tab === 'ignore' ? '# No ignore rules' : 'Paste or open ' + names[tab]
  highlight()
  const height = parseFloat(getComputedStyle(source).lineHeight)
  const maxRows = Math.floor((source.scrollHeight - source.clientHeight) / height)
  const offset = Math.min(maxRows, line - 1 - Math.floor(source.clientHeight * .56 / height))
  source.scrollTop = line && offset > 0 ? Math.round(offset * height + 5) : 0
  source.scrollLeft = 0
  syncScroll()
}
function originOf(key) {
  const origin = origins[key] ?? (key === 'path' || data[key] ? 'Example' : 'Not supplied')
  const state = retained.has(key) ? ' · Retained from previous workflow (' + retained.get(key) + ')' : ''
  return origin + state + (key === 'workflow' && history.length ? ' · Replay' : '')
}
function describe(key) {
  const value = origins[key] || data[key] ? names[key] + ' · ' + originOf(key) : 'Not supplied'
  const path = key === 'dockerfile' && supplied.has(key) ?
    ' · ' + (dockerPath.value ? origins.binding : 'Path unconfirmed') : ''
  return roles[key] + ' · ' + value + path
}
function refreshEditor() {
  $('#save').disabled = !data.workflow.trim()
  $('#origin').textContent = roles[tab] + ' · ' + originOf(tab) + ' · Local only. No uploads.'
  $('#inputs').hidden = !supplied.size
  $('#inputList').replaceChildren(...Object.keys(roles).map(key =>
    element('span', retained.has(key) ? 'retained' : '', describe(key))))
  if (file.value) $('#inputList').append(element('span', '', 'Generated path · ' + originOf('path')))
  $('#kept').hidden = !retained.size
  $('#binding').hidden = !supplied.has('dockerfile') || retained.has('dockerfile')
}
function focusResult() {
  // Rendering replaces the invoking button. Keep keyboard navigation in the diagnosis.
  const next = $('#result .actions button') ?? $('#result h2')
  if (next.tagName === 'H2') next.tabIndex = -1
  next.focus()
}
function undoButton(cls = '') {
  return button('Undo', () => {
    revision++
    const previous = history.pop()
    data.workflow = previous.workflow
    // Undoing a sample replay must not flag an untouched demo as user data.
    if (!supplied.size && previous.example !== 'custom') {
      custom = false
      picker.value = previous.example
    }
    analyze()
    focusResult()
  }, cls, Undo2)
}
function invalidate(message = 'Trace the updated inputs', detail = 'Enter a path and select Trace file to run a new analysis.') {
  report = selected = null
  $('#route').replaceChildren()
  $('#route').hidden = true
  $('#result').replaceChildren(element('h2', '', message), element('p', '', detail))
  if (history.length) {
    const actions = element('div', 'actions')
    actions.append(undoButton())
    $('#result').append(actions)
  }
  if (tab) highlight()
}
function analyze() {
  for (const key of ['workflow', 'dockerfile']) {
    if (!data[key].trim()) {
      invalidate('Missing ' + (key === 'workflow' ? 'workflow' : 'Dockerfile'),
        'Open or paste the build workflow and Dockerfile before tracing.')
      openTab(key)
      return
    }
  }
  try {
    report = trace({
      ...data, file: file.value, ...options,
      sources: { workflow: names.workflow, dockerfile: names.dockerfile,
        ignore: supplied.has('ignore') || data.ignore ? names.ignore : null },
      ignoreName: supplied.has('ignore') && names.ignore !== roles.ignore ? names.ignore : null,
      dockerfilePath: dockerPath.value || null, dockerfileName: dockerName, retained: [...retained.keys()]
    })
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
  if (step.code === 'copied') note = 'Assumes the generated file exists and the selected steps run.'
  if (note) target.append(element('p', 'hint', note))
  const actions = element('div', 'actions')
  if (replayable) actions.append(button('Replay fix', () => {
    history.push({ workflow: data.workflow, example: picker.value })
    data.workflow = applyFix(data.workflow, fix)
    markCustom()
    analyze()
    focusResult()
    toast('Replayed in memory. Original files unchanged.')
  }, 'primary', RotateCcw))
  if (history.length) actions.append(undoButton(replayable ? '' : 'primary'))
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
    ...Object.keys(roles).map(describe),
    'Generated path · ' + originOf('path'),
    'Active Dockerfile path · ' + (report.inputs.dockerfilePath || dockerPath.value || 'Unconfirmed'),
    'Expected Dockerfile path · ' + (report.inputs.expectedDockerfile ?? 'Unresolved'),
    'Build job · ' + (report.inputs.job ?? 'Unresolved'),
    'Artifact selector · ' + (report.inputs.artifact || 'No resolved selection'),
    ...report.steps.map(s => s.id === 'ignore' && s.status === 'pass' && report.inputs.ignore === null
      ? 'Ignore rules · assumed · No ignore rules supplied.'
      : [s.title, s.status, s.path, s.source && names[s.source] +
        (s.line ? ':' + s.line : ''), s.detail, s.status === 'unknown' && s.hint].filter(Boolean).join(' · ')),
    'Static trace. Assumes the generated file exists and the selected steps run.',
    'A direct COPY match does not guarantee inclusion in the final image.']
    .map(line => line.replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, ' ')).join('\n')
  try {
    await navigator.clipboard.writeText(text)
    toast('Report copied')
  } catch {
    if (confirm('Clipboard unavailable. Save the report, including file names and paths, to this device?')) {
      download('copyhop-report.txt', text)
    }
  }
}

function markCustom() {
  revision++
  custom = true
  picker.value = 'custom'
  refreshEditor()
}
// A replay changes the example workflow but does not make it an imported source.
function replacingWorkflow() {
  if (supplied.has('workflow')) {
    if (origins.path === 'Entered') origins.path = 'Reused path from previous workflow (' + names.workflow + ')'
    for (const key of ['dockerfile', 'ignore']) {
      if (supplied.has(key) && !retained.has(key)) retained.set(key, names.workflow)
    }
  }
  history.length = 0
  options = { job: '', artifact: '' }
}
function clearExampleInputs() {
  if (!supplied.has('dockerfile')) dockerPath.value = ''
  for (const key of Object.keys(defaultNames)) {
    if (!supplied.has(key)) data[key] = ''
  }
  if (!supplied.has('path')) file.value = ''
  if (!supplied.has('workflow')) {
    history.length = 0
    options = { job: '', artifact: '' }
  }
}
async function importFiles(files) {
  const items = [...files]
  if (!items.length) return
  const request = ++revision
  const reject = detail => {
    if (request === revision) invalidate('Files not loaded', detail + ' The current inputs are unchanged.')
  }
  if (items.length > 3) return reject('Open up to three files at a time.')
  const batch = {}
  for (const f of items) {
    const kind = /\.ya?ml$/i.test(f.name) ? 'workflow' : /dockerignore$/i.test(f.name) ? 'ignore'
      : /dockerfile/i.test(f.name) ? 'dockerfile' : items.length === 1 ? tab : null
    if (!kind || batch[kind]) return reject('Select one file per tab.')
    if (f.size > 1048576) return reject('The maximum file size is 1 MiB.')
    let text
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer())
    } catch {
      return reject('Select a readable UTF-8 text file.')
    }
    if (request !== revision) return
    if (text.length > source.maxLength || text.includes('\x00')) return reject('Use text up to 256 Ki characters.')
    if (kind !== 'ignore' && !text.trim()) return reject('The workflow and Dockerfile cannot be empty.')
    batch[kind] = { text, name: f.name }
  }
  const replaced = Object.keys(batch).filter(key => supplied.has(key) && data[key])
  if (replaced.length) {
    let message = 'Replace your current ' + replaced.map(key => names[key]).join(', ') + '?'
    if (replaced.includes('dockerfile') && !batch.workflow) {
      const kept = ['workflow', 'ignore'].filter(key => supplied.has(key) && !batch[key])
      if (kept.length) message += '\nThis keeps the current ' +
        kept.map(key => roles[key].toLowerCase() + ' (' + names[key] + ')').join(' and ') + '.'
    }
    if (!confirm(message)) return
  }
  clearExampleInputs()
  if (batch.workflow) replacingWorkflow()
  if (batch.dockerfile) {
    dockerPath.value = dockerName = batch.dockerfile.name
    origins.binding = 'Filename only, assumed at workspace root'
  }
  for (const [key, { text, name }] of Object.entries(batch)) {
    retained.delete(key)
    origins[key] = 'Opened'
    supplied.add(key)
    data[key] = text
    names[key] = name
  }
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
$('#new-trace').onclick = () => {
  if (!custom || confirm('Start a new trace? All current inputs and edits will be cleared.')) loadExample('Blank inputs')
}
$('#discard').onclick = () => {
  revision++
  for (const key of retained.keys()) {
    data[key] = ''
    supplied.delete(key)
    names[key] = defaultNames[key]
    delete origins[key]
    if (key === 'dockerfile') {
      dockerName = null
      dockerPath.value = ''
    }
  }
  retained.clear()
  invalidate()
  openTab(tab)
  $('#load').focus()
}
dockerPath.oninput = () => {
  origins.binding = 'Path entered'
  markCustom()
  invalidate()
}
let replacingSource = false
// A paste can replace the entire document while leaving edge whitespace unselected.
function pasteReplacesSource() {
  const { value, selectionStart, selectionEnd } = source
  return !value.slice(0, selectionStart).trim() && !value.slice(selectionEnd).trim()
}
source.onbeforeinput = e => {
  replacingSource = e.inputType === 'insertFromPaste' ? pasteReplacesSource()
    : source.selectionStart === 0 && source.selectionEnd === source.value.length
}
source.oninput = e => {
  const whole = replacingSource || !source.value || !data[tab]
  const paste = e.inputType === 'insertFromPaste'
  replacingSource = false
  if (whole) {
    clearExampleInputs()
    if (tab === 'workflow') replacingWorkflow()
    if (tab === 'dockerfile') {
      dockerName = null
      dockerPath.value = ''
    }
    names[tab] = roles[tab]
    origins[tab] = paste ? 'Pasted' : 'Typed'
    retained.delete(tab)
  } else if (origins[tab] !== 'Typed') {
    origins[tab] = origins[tab] === 'Pasted' ? 'Pasted and edited' : 'Edited'
  }
  data[tab] = source.value
  supplied.add(tab)
  if (tab === 'workflow') history.length = 0
  markCustom()
  invalidate()
}
// Native maxlength silently pastes a prefix, which could change what gets traced.
source.onpaste = file.onpaste = dockerPath.onpaste = e => {
  const field = e.currentTarget
  const text = e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n')
  const kept = field.value.length - (field.selectionEnd - field.selectionStart)
  replacingSource = false
  if (kept + text.length > field.maxLength || text.includes('\x00') || (field !== source && text.includes('\n'))) {
    e.preventDefault()
    const limit = field !== source ? 'one path up to 1,024 characters' : 'text up to 262,144 characters'
    invalidate('Paste cancelled', 'Use ' + limit + '. The current inputs are unchanged.')
  } else replacingSource = field === source && pasteReplacesSource()
}
file.oninput = () => {
  supplied.add('path')
  origins.path = 'Entered'
  markCustom()
  invalidate()
}
source.onscroll = syncScroll
for (const btn of $$('[data-tab]')) btn.onclick = () => openTab(btn.dataset.tab)
$('form').onsubmit = e => { e.preventDefault(); analyze() }
$('#guide').onclick = () => $('#manual').showModal()
$('#settings').onclick = () => {
  $('#job').value = options.job
  $('#artifact').value = options.artifact
  $('#options').showModal()
}
$('#apply').onclick = () => {
  options = { job: $('#job').value.trim(), artifact: $('#artifact').value.trim() }
  $('#options').close()
  analyze()
}
for (const b of $$('.close')) b.onclick = () => b.closest('dialog').close()
$('#load').onclick = () => $('#files').click()
$('#files').onchange = e => { importFiles(e.target.files).catch(() => toast('Could not read the file.')); e.target.value = '' }
$('.editor').ondragover = e => e.preventDefault()
$('.editor').ondrop = e => { e.preventDefault(); importFiles(e.dataTransfer.files).catch(() => toast('Could not read the file.')) }
$('#save').onclick = () => download('copyhop-workflow.yml', data.workflow)
loadExample('Git context')
