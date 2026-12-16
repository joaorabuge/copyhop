#!/usr/bin/env node
import { isUtf8 } from 'node:buffer'
import { constants, createReadStream, lstatSync, readFileSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { trace, applyFix } from '../src/index.js'

const help = `Usage: copyhop FILE --workflow PATH [options]

Trace a workspace-relative POSIX path from upload to Docker COPY.
Run from the build context root. FILE need not exist locally.
Select the Dockerfile used by the build. Workflow paths are checked
relative to the runner workspace and never opened automatically.
By default, use <Dockerfile>.dockerignore beside the selected Dockerfile,
falling back to .dockerignore in the current directory.
Use UTF-8 text without NUL bytes. Automatic paths must be regular files.
Select trusted symlinks explicitly with --dockerfile or --ignore.

  --workflow PATH    Read Actions YAML from PATH or - for stdin
  --dockerfile PATH  Read PATH from the context root (default Dockerfile)
  --ignore PATH      Use this ignore file instead of either default
  --job ID           Select the job that builds the image
  --artifact NAME    Select the uploaded artifact
  --json             Print the trace as JSON, or {before, after} for replay
  --replay           Retry a suggested fix in memory, without writing files
  -h, --help         Show help
  -v, --version      Show version

Exit codes: 0 pass, 1 blocked, 2 unknown or input error.
Replay uses the new result if a fix exists. Otherwise after is null.

Example: copyhop dist/app.js --workflow release.yml --replay`

const options = {
  workflow: { type: 'string' },
  dockerfile: { type: 'string' },
  ignore: { type: 'string' },
  job: { type: 'string' },
  artifact: { type: 'string' },
  json: { type: 'boolean' },
  replay: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
}

// Keep untrusted paths and diagnostics on one line, including in CI logs.
function printable(text) {
  return text.replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'))
}

async function read(path, flags = 'r') {
  const chunks = []
  let bytes = 0
  for await (const chunk of path === null ? process.stdin : createReadStream(path, { flags })) {
    bytes += chunk.length
    if (bytes > 1024 * 1024) throw new Error(`${path ?? 'stdin'} exceeds 1 MiB.`)
    chunks.push(chunk)
  }
  const data = Buffer.concat(chunks)
  if (!isUtf8(data) || data.includes(0)) {
    throw new Error(`${path ?? 'stdin'} must be UTF-8 text without NUL bytes.`)
  }
  return data.toString('utf8')
}

function readDefault(path, option, optional = false) {
  const file = lstatSync(path, { throwIfNoEntry: !optional })
  if (!file) return undefined
  if (!file.isFile()) {
    throw new Error(`${path} must be a regular file. Select a trusted path with ${option} PATH.`)
  }
  // Where supported, guard against a symlink or FIFO replacing the checked file.
  return read(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
}

async function readIgnore(ignore, dockerfile) {
  if (ignore !== undefined) return { path: ignore, text: await read(ignore) }
  for (const path of [`${dockerfile}.dockerignore`, '.dockerignore']) {
    const text = await readDefault(path, '--ignore', true)
    if (text !== undefined) return { path, text }
  }
  return { text: '' }
}

function show(result, sources, label = '') {
  console.log(label + printable(`${result.status.toUpperCase()}  ${result.file}`))
  console.log(printable(`  workflow=${sources.workflow}  dockerfile=${sources.dockerfile}  ignore=${sources.ignore ?? '(none)'}`))
  for (const step of result.steps) {
    const source = sources[step.source]
    const location = source ? `  ${source}${step.line ? ':' + step.line : ''}` : ''
    const path = step.path ? `  → ${step.path}` : ''
    const status = step.status.toUpperCase().padEnd(7)
    console.log(printable(`  ${status}  ${step.title}${path}${location}`))
    if (step.status === 'skipped') continue
    console.log(printable(`           ${step.detail} [${step.code}]`))
    if (step.hint) console.log(printable(`           ${step.hint}`))
  }
  if (result.fix) {
    const operation = result.fix.deleteCount ? 'Replace' : 'Insert at'
    console.log(printable(`Fix: ${result.fix.title}  (${operation} ${sources.workflow}:${result.fix.line})`))
    for (const line of result.fix.lines) console.log(printable(`+ ${line}`))
  }
}

async function main() {
  const { values, positionals, tokens } = parseArgs({ options, allowPositionals: true, tokens: true })
  if (values.help) return console.log(help)
  if (values.version) {
    const manifest = readFileSync(new URL('../package.json', import.meta.url), 'utf8')
    return console.log(JSON.parse(manifest).version)
  }
  const seen = new Set()
  for (const { kind, name, value } of tokens) {
    if (kind !== 'option' || value === undefined) continue
    if (seen.has(name)) throw new Error(`Specify --${name} only once.`)
    if (!value.trim()) throw new Error(`Provide a non-empty value for --${name}.`)
    seen.add(name)
  }
  if (positionals.length !== 1 || !positionals[0].trim()) throw new Error('Provide exactly one file to trace.')
  if (!values.workflow) throw new Error('Provide --workflow PATH or --workflow - for stdin.')
  const workflow = await read(values.workflow === '-' ? null : values.workflow)
  const dockerfilePath = values.dockerfile ?? 'Dockerfile'
  const dockerfile = values.dockerfile
    ? await read(dockerfilePath)
    : await readDefault(dockerfilePath, '--dockerfile')
  const ignore = await readIgnore(values.ignore, dockerfilePath)
  const sources = {
    workflow: values.workflow === '-' ? 'stdin' : values.workflow,
    dockerfile: dockerfilePath,
    ignore: ignore.path ?? null,
  }
  const input = {
    workflow, dockerfile, ignore: ignore.text, file: positionals[0],
    job: values.job, artifact: values.artifact,
    dockerfilePath: relative(process.cwd(), resolve(dockerfilePath)).split(sep).join('/'),
    dockerfileBase: 'context', sources,
  }
  const before = trace(input)
  const after = values.replay && before.fix
    ? trace({ ...input, workflow: applyFix(workflow, before.fix) })
    : null

  if (values.json) {
    console.log(printable(JSON.stringify(values.replay ? { before, after } : before)))
  } else {
    show(before, sources, values.replay ? 'Before  ' : '')
    if (after) show(after, sources, '\nAfter   ')
    else if (values.replay) console.log('No automatic fix available.')
  }
  process.exitCode = { pass: 0, blocked: 1, unknown: 2 }[(after ?? before).status]
}

try {
  await main()
} catch (error) {
  // Avoid printing parser excerpts that could contain unrelated settings.
  console.error(`copyhop: ${printable(error.message.split(/\r?\n/, 1)[0])}`)
  process.exitCode = 2
}
