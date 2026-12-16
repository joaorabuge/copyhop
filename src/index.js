import { readWorkflow, applyFix } from './workflow.js'
import { mapUpload, mapDownload } from './artifact.js'
import { matchDockerfile } from './inputs.js'
import { checkCopy, checkIgnore } from './docker.js'

export { applyFix }
const stages = {
  workspace: 'Workspace', upload: 'Upload', download: 'Download',
  context: 'Build context', ignore: 'Ignore rules', copy: 'COPY'
}
const actions = {
  build: 'docker/build-push-action', upload: 'actions/upload-artifact',
  download: 'actions/download-artifact', checkout: 'actions/checkout'
}
const at = (step, key) => ({ source: 'workflow', line: key ? step.lineOf(key) : step.line })
const problem = (code, detail, hint, status = 'unknown') => ({ status, code, detail, hint })
const skip = detail => ({ status: 'skipped', code: 'skipped', detail })
const ok = (code, path, detail) => ({ status: 'pass', code, path, detail })
const nameOf = upload => upload.inputs.name ?? 'artifact'
const dynamic = name => name?.includes('${{')
const inside = (file, root) => !root || file === root || file.startsWith(root + '/')
// A SHA or branch does not establish checkout behavior. Version comments
// next to a pin are human annotations and never enter this decision.
const knownCheckout = step => /^v[2-6](?:\.\d+){0,2}$/.test(step.version)

// A literal download name takes precedence over pattern. Never echo selector
// values, since they can include repository details or credentials.
function unresolvedSelector(inputs, requested) {
  if (inputs.repository) return ['repository', 'Copyhop cannot verify the source repository for this download.']
  if (inputs['run-id']) return ['run-id', 'Copyhop cannot inspect artifacts from a specified workflow run.']
  if (inputs['artifact-ids']) return ['artifact-ids', 'Copyhop cannot map artifact IDs to uploads offline.']
  if (dynamic(requested) || dynamic(inputs.name)) return ['name', 'The artifact name is resolved at runtime.']
  if (!inputs.name && inputs.pattern) return ['pattern', 'Copyhop cannot resolve which artifacts match the download pattern.']
  if (inputs['github-token']) return ['github-token', 'The source of this authenticated download cannot be verified offline.']
}

function directory(value) {
  if (typeof value !== 'string' || value.length > 1024 || /^[~/]/.test(value) ||
      /[\\:$*?\x00-\x1f]/.test(value) || value.split('/').includes('..')) return null
  return value.split('/').filter(p => p && p !== '.').join('/')
}

// Trace one specific file version. A tracked file with the same name is a
// different version. The runner is assumed to reach each named step.
export function trace(selection) {
  let { file } = selection
  const { workflow, dockerfile, ignore = '', job, artifact, sources = {} } = selection
  const inputs = {
    workflow: sources.workflow ?? null, dockerfile: sources.dockerfile ?? null, ignore: sources.ignore ?? null,
    expectedDockerfile: null, dockerfilePath: null, retained: selection.retained ?? [],
    job: job ?? null, artifact: artifact ?? null
  }
  for (const [name, text] of Object.entries({ workflow, dockerfile, ignore })) {
    if (typeof text !== 'string' || text.length > 262144) throw new Error('Expected ' + name + ' text up to 256 Ki characters.')
  }
  if (typeof file !== 'string' || !file || directory(file) === null || file.endsWith('/') || file.endsWith('/.') || !directory(file)) {
    throw new Error('Enter one literal workspace-relative file path, such as dist/app.js.')
  }
  file = directory(file)
  const { actions: all, depends, checkDependencies } = readWorkflow(workflow)
  const steps = []
  function note(id, result, location) {
    steps.push({ id, title: stages[id], ...result, ...location })
  }
  function finish(id, result, location, fix) {
    if (id) note(id, result, location)
    const stop = steps.find(s => s.status === 'blocked' || s.status === 'unknown')
    for (const key of Object.keys(stages)) {
      if (!steps.some(s => s.id === key)) note(key, skip('Trace stopped at an earlier step.'))
    }
    const report = { version: 1, file, status: stop?.status ?? 'pass', steps, inputs }
    if (fix) report.fix = fix
    return report
  }

  note('workspace', ok('assumed', file, 'Assumed present when the upload starts, or before the build for a local file.'))
  const builds = all.filter(s => s.action === actions.build && (!job || s.job === job))
  if (builds.length !== 1) {
    return finish('upload', problem('select-build', builds.length
      ? 'Several Docker builds match this workflow.' : 'No matching docker/build-push-action step.',
    'Select one build job or provide a workflow with a single build step.'))
  }
  const build = builds[0]
  inputs.job = build.job
  if (build.disabled) return finish('upload', problem('disabled', 'The selected build is disabled by a literal condition.'), at(build))
  const dependencies = checkDependencies(build.job)
  if (dependencies.disabledLine) return finish('upload', problem('disabled',
    'An upstream job is disabled by a literal condition.',
    'Check whether downstream jobs run after a skip. Status expressions such as always() are not evaluated.'),
  { source: 'workflow', line: dependencies.disabledLine })
  if (dependencies.invalid) return finish('upload', problem('dependency-graph',
    'This job depends on a missing job or a cycle.', 'Check the needs list of the build and its upstream jobs.'), at(build))
  function unsupportedRunner(step) {
    return finish('upload', problem('runner', 'The selected runner cannot be verified as Linux.',
      'Resolve the runner label first. Copyhop models Linux paths only.'), { source: 'workflow', line: step.runnerLine })
  }
  if (build.runnerLine) return unsupportedRunner(build)
  const before = all.filter(s => s.job === build.job && s.index < build.index)
  const downloads = before.filter(s => s.action === actions.download)
  const uploads = all.filter(s => s.action === actions.upload)
  const checkouts = before.filter(s => s.action === actions.checkout && !s.disabled)
  let restored = file, download, entry

  if (!downloads.length && !artifact) {
    if (uploads.some(u => u.job !== build.job && depends(build.job, u.job) &&
      mapUpload(file, u.inputs, u.version).status !== 'blocked')) {
      return finish('upload', problem('no-download', 'A producer job may upload this path, but the build job has no download.',
        'Jobs do not share a workspace. Download the artifact before building or verify a local producer.'), at(build))
    }
    note('upload', skip('Local file in the build job.'))
    note('download', skip('No download before this build.'))
  } else {
    const matches = downloads.filter(d => !artifact || !d.inputs.name || dynamic(d.inputs.name) || d.inputs.name === artifact)
    if (matches.length !== 1) return finish('upload', problem('select-download',
      'Cannot identify one download before the build.', 'Specify the artifact name or isolate a single download.'), at(build))
    download = matches[0]
    const requested = artifact || download.inputs.name
    const unresolved = unresolvedSelector(download.inputs, requested)
    if (unresolved) {
      const [field, detail] = unresolved
      note('upload', skip('The download does not identify a source upload to trace.'))
      return finish('download', problem('unresolved-download', detail,
        'Check the selected artifacts in the run. For a local trace, use a literal artifact name from this workflow.'), at(download, field))
    }
    let candidates = uploads.filter(u => !requested || nameOf(u) === requested || dynamic(nameOf(u)))
    if (!candidates.length && !artifact && uploads.length === 1) candidates = uploads
    if (candidates.length !== 1) return finish('upload', problem('select-upload',
      'Cannot identify one producer for this download.', 'Check the artifact name and the number of producers.'), at(download))
    const upload = candidates[0]
    if (!dynamic(requested ?? nameOf(upload))) inputs.artifact = requested ?? nameOf(upload)
    if (upload.disabled || download.disabled) {
      return finish('upload', problem('disabled', 'A transfer step is disabled by a literal condition.'),
        at(upload.disabled ? upload : download))
    }
    if (upload.unresolvedMatrix) return finish('upload', problem('matrix',
      'The producer matrix can change which artifact is uploaded.',
      'Isolate a single resolved producer job.'), { source: 'workflow', line: upload.matrixLine })
    if (upload.runnerLine) return unsupportedRunner(upload)
    const packed = mapUpload(file, upload.inputs, upload.version)
    if (packed.status !== 'pass') {
      return finish('upload', packed, at(upload, packed.code === 'unsupported-version' ? null : 'path'))
    }
    entry = packed.path
    note('upload', packed, at(upload, 'path'))
    if (upload.job === build.job ? upload.index >= download.index : !depends(build.job, upload.job)) {
      return finish('download', problem('ordering', 'The upload is not guaranteed to finish before the download.',
        'Check step order and the needs dependency between jobs.'), at(download))
    }
    if (download.unresolvedMatrix) return finish('download', problem('matrix',
      'The consumer matrix can change which artifact or path is downloaded.',
      'Isolate a single resolved consumer job.'), { source: 'workflow', line: download.matrixLine })
    // A single declared upload is not proof of the run's actual artifact count.
    const unpacked = mapDownload(entry, nameOf(upload), download.inputs, download.version, null)
    if (unpacked.status !== 'pass') {
      return finish('download', unpacked, at(download, unpacked.code === 'unsupported-version' ? null : 'name'))
    }
    restored = unpacked.path
    note('download', unpacked, at(download, 'path'))
    const affectedBuild = [build, ...checkouts].find(step => step.unresolvedMatrix)
    if (affectedBuild) return finish('context', problem('matrix',
      'The consumer matrix controls the checkout or build inputs needed for this trace.',
      'Use the checkout and build inputs from one resolved job.'), { source: 'workflow', line: affectedBuild.matrixLine })
    for (const checkout of checkouts.filter(c => c.index > download.index)) {
      const root = directory(checkout.inputs.path ?? '')
      if (root === null || inside(restored, root)) {
        if (!knownCheckout(checkout)) return finish('context', problem('checkout-version',
          'This checkout follows the download. Its cleanup behavior is unresolved.',
          'Keep any commit pin intact. Check whether this revision cleans or replaces the download directory.'), at(checkout))
        const certain = root !== null && !checkout.conditional && (checkout.inputs.clean ?? 'true').toLowerCase() === 'true'
        return finish('context', problem('checkout-after-download',
          'A later checkout can clean or replace the directory containing the download.',
          'Move checkout before the download. Even clean: false can recreate the checkout directory.',
          certain ? 'blocked' : 'unknown'), at(checkout))
      }
    }
  }

  const context = build.inputs.context || '{{defaultContext}}'
  if (!/^v[2-7](?:\.\d+){0,2}$/.test(build.version)) {
    return finish('context', problem('build-version', 'The build action version is unresolved.',
      'Keep any commit pin intact. Verify which build context this revision uses.'), at(build))
  }
  const remote = context === '{{defaultContext}}' || context.startsWith('{{defaultContext}}:') ||
    /^(?:https?|git|ssh):\/\//.test(context)
  const root = remote ? '' : context === '-' || context.includes('{{') ? null : directory(context)
  if (root === null) return finish('context', problem('unresolved-context',
    'The build context cannot be resolved locally.', 'Provide a literal relative workspace directory.'), at(build, 'context'))
  const { code, detail, hint, key, ...paths } = matchDockerfile(build.inputs, root, selection)
  Object.assign(inputs, paths)
  if (code) return finish('context', problem(code, detail, hint), at(build, key))
  if (remote) {
    // Both an explicit "." and an unresolved checkout path can affect the root.
    const unresolvedCheckout = checkouts.some(c => !knownCheckout(c) && !directory(c.inputs.path ?? ''))
    const workspaceCheckout = checkouts.some(c => !c.inputs.path && !c.conditional)
    const fix = context === '{{defaultContext}}' && !unresolvedCheckout && workspaceCheckout
      ? build.edit('context', '.', 'Use the checked-out workspace') : undefined
    const hint = unresolvedCheckout
      ? 'Keep any commit pin intact. Verify where this checkout places the repository and review .dockerignore before using the workspace.'
      : 'Check out the repository before generating files. Review .dockerignore for sensitive files before using context: .'
    return finish('context', problem('git-context',
      'The remote context omits the generated workspace version. The build may still pass if COPY finds an older file at the same path.',
      hint, 'blocked'), at(build, 'context'), fix)
  }
  if (!inside(restored, root) || restored === root) return finish('context', problem('outside-context',
    'The file is outside the selected build directory.', 'Restore it under the context root or review the build context.',
    'blocked'), at(build, 'context'))
  const path = root ? restored.slice(root.length + 1) : restored
  note('context', ok('workspace-context', path, 'This is the path relative to the build context.'), at(build, 'context'))
  const inclusion = checkIgnore(path, ignore)
  if (inclusion.status !== 'pass') return finish('ignore', inclusion, { source: 'ignore' })
  note('ignore', { ...inclusion, path }, { source: 'ignore' })
  const copy = checkCopy(path, dockerfile)
  if (copy.status === 'pass') copy.detail += ' Docker can skip this stage, and the final image may omit the file.'
  let fix
  if (copy.expected && download?.inputs.name) {
    const target = [root, copy.expected].filter(Boolean).join('/')
    if (target === entry || target.endsWith('/' + entry)) {
      const dest = target === entry ? '.' : target.slice(0, -entry.length - 1)
      if (/^[A-Za-z0-9._/-]+$/.test(dest)) {
        fix = download.edit('path', JSON.stringify(dest), 'Restore the artifact under ' + dest)
        copy.hint = 'COPY expects ' + copy.expected + '. A new destination affects every file in this artifact.'
      }
    }
  }
  return finish('copy', { ...copy, path }, { source: 'dockerfile' }, fix)
}
