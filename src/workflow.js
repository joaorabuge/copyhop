import { LineCounter, isAlias, isMap, isScalar, isSeq, parseDocument, visit } from 'yaml'

// Avoid silently dropping a selector (e.g. WITH) and using action defaults.
function checkKeys(node, fields) {
  for (const { key } of node.items) {
    if (!isScalar(key) || typeof key.source !== 'string') throw new Error('Expected literal workflow keys.')
    const normalized = key.source.toLowerCase()
    if (fields.includes(normalized) && key.source !== normalized) {
      throw new Error('Use lowercase workflow keys before tracing.')
    }
  }
}

function disabled(node) {
  if (!node.has('if')) return false
  const condition = node.get('if', true)
  if (!isScalar(condition)) throw new Error('Expected a scalar condition.')
  const value = condition.source.trim()
  const wrapped = /^\$\{\{\s*(.*?)\s*\}\}$/.exec(value)
  if (!wrapped) return /^false$/i.test(value)
  // Only recognize explicit falsy literals. Quoted 'false' and '0' are truthy.
  return /^(?:false|null|''|-?0(?:\.0+)?(?:e[+-]?\d+)?)$/i.test(wrapped[1])
}

const usesMatrix = value => /\$\{\{[^}]*\bmatrix\b/i.test(value ?? '')

// No expression evaluation: only a Cartesian product with exactly one
// literal scalar per axis and no include/exclude can pass the matrix gate.
function singleLiteralMatrix(matrix) {
  return isMap(matrix) && matrix.items.length > 0 && matrix.items.every(({ key, value }) =>
    isScalar(key) && /^[a-zA-Z_][\w-]*$/.test(key.source) &&
    !/^(?:include|exclude)$/i.test(key.source) &&
    isSeq(value) && value.items.length === 1 && isScalar(value.items[0]) &&
    ['string', 'number', 'boolean'].includes(typeof value.items[0].value) &&
    !String(value.items[0].source).includes('${{'))
}

// The host running Copyhop is independent of the OS being modeled. A missing
// label is permitted in a reduced fixture. Custom runners must confirm Linux.
function linuxRunner(node) {
  if (!node) return true
  const labels = isMap(node) ? node.get('labels', true) : node
  const values = isSeq(labels) ? labels.items : [labels]
  return values.some(label => isScalar(label) && /^(?:linux|ubuntu(?:-.+)?)$/i.test(label.source)) &&
    values.every(label => isScalar(label) && !/\$\{\{|^(?:macos|windows)(?:-|$)/i.test(label.source))
}

// Validate only the selected build's ancestors. An iterative traversal keeps
// long dependency chains off the call stack.
function checkGraph(graph, start, disabledJobs) {
  const active = new Set()
  const done = new Set()
  const stack = [[start, false]]
  while (stack.length) {
    const [job, leaving] = stack.pop()
    if (leaving) {
      active.delete(job)
      done.add(job)
    } else if (!done.has(job)) {
      if (!graph.has(job) || active.has(job)) return { invalid: true }
      if (disabledJobs.has(job)) return { disabledLine: disabledJobs.get(job) }
      active.add(job)
      stack.push([job, true])
      for (const dep of graph.get(job)) stack.push([dep, false])
    }
  }
  return {}
}

// Keep source locations so explanations and repairs refer to the original text.
// A syntax error must never print a source excerpt, which may contain secrets.
export function readWorkflow(text) {
  const counter = new LineCounter()
  const doc = parseDocument(text, { lineCounter: counter, prettyErrors: false, logLevel: 'silent' })
  const pos = node => counter.linePos(node.range[0])
  if (doc.errors.length || doc.warnings.length) {
    const problem = doc.errors[0] ?? doc.warnings[0]
    throw new Error('Unsupported or invalid YAML at line ' + counter.linePos(problem.pos[0]).line + '.')
  }
  visit(doc, (_, node) => {
    if (isAlias(node) || node?.anchor || node?.key?.value === '<<') {
      throw new Error('Expand YAML anchors and merges before tracing.')
    }
  })
  if (!isMap(doc.contents)) throw new Error('Expected a workflow with a jobs mapping.')
  checkKeys(doc.contents, ['jobs'])
  const jobs = doc.get('jobs', true)
  if (!isMap(jobs) || !jobs.items.length) throw new Error('Expected a workflow with a jobs mapping.')
  const actions = []
  const graph = new Map()
  const disabledJobs = new Map()
  for (const { key, value: job } of jobs.items) {
    if (!isMap(job) || !isScalar(key) || !/^[a-zA-Z_][\w-]*$/.test(key.source)) {
      throw new Error('Expected literal job IDs and job mappings.')
    }
    checkKeys(job, ['if', 'steps', 'needs', 'runs-on', 'strategy'])
    const jobId = key.source
    const runner = job.get('runs-on', true)
    const runnerLine = runner && !linuxRunner(runner) ? pos(runner).line : null
    const strategy = job.get('strategy', true)
    if (isMap(strategy)) checkKeys(strategy, ['matrix'])
    const matrix = isMap(strategy) && strategy.get('matrix', true)
    const matrixLine = matrix && pos(matrix).line
    const unresolvedMatrix = matrix && !singleLiteralMatrix(matrix)
    const jobMatrixCondition = usesMatrix(job.get('if', true)?.source)
    const jobDisabled = disabled(job)
    if (jobDisabled) disabledJobs.set(jobId, pos(job.get('if', true)).line)
    const deps = job.get('needs', true)
    const needs = isSeq(deps) ? deps.items : (deps ? [deps] : [])
    if (needs.some(n => !isScalar(n))) throw new Error('Expected job names in needs.')
    graph.set(jobId, needs.map(n => n.source))
    const steps = job.get('steps', true)
    if (!steps) continue
    if (!isSeq(steps)) throw new Error('Expected a list of steps.')
    for (const [index, node] of steps.items.entries()) {
      if (!isMap(node)) throw new Error('Expected a mapping for each step.')
      checkKeys(node, ['uses', 'with', 'if'])
      const uses = node.get('uses', true)
      if (!uses || typeof uses.value !== 'string') continue
      const [action, ...ref] = uses.value.trim().split('@')
      const version = ref.join('@')
      const args = node.get('with', true)
      if (args && !isMap(args)) throw new Error('Expected a with mapping on line ' + pos(args).line + '.')
      const inputs = Object.create(null)
      for (const { key, value } of args?.items ?? []) {
        if (!isScalar(value) || !isScalar(key)) throw new Error('Expected scalar action inputs.')
        const name = key.source.toLowerCase()
        if (Object.hasOwn(inputs, name)) throw new Error('Duplicate action input on line ' + pos(key).line + '.')
        inputs[name] = String(value.source ?? '').trim()
      }
      const line = pos(uses).line
      const lineOf = field => {
        const input = args?.items.find(i => i.key.source.toLowerCase() === field)
        return input ? pos(input.key).line : line
      }
      actions.push({
        job: jobId, index, line, lineOf, action: action.toLowerCase(), version, inputs,
        runnerLine, disabled: jobDisabled || disabled(node),
        matrixLine,
        unresolvedMatrix: Boolean(unresolvedMatrix || (matrix && (
          jobMatrixCondition || usesMatrix(node.get('if', true)?.source) || usesMatrix(uses.value) ||
          Object.entries(inputs).some(([field, value]) =>
            (action.toLowerCase() !== 'docker/build-push-action' || field !== 'platforms') && usesMatrix(value))
        ))),
        conditional: job.has('if') || node.has('if'),
        edit: (key, value, title) => editInput(text, node, key, value, title, pos)
      })
    }
  }
  function depends(job, producer) {
    const pending = [job]
    const seen = new Set()
    while (pending.length) {
      const current = pending.pop()
      if (seen.has(current)) continue
      if (current === producer) return true
      seen.add(current)
      pending.push(...(graph.get(current) ?? []))
    }
    return false
  }
  return { actions, depends, checkDependencies: job => checkGraph(graph, job, disabledJobs) }
}

// Small line edits retain comments, key order and line endings elsewhere.
// Complex YAML is still readable. We never re-serialize a user's workflow.
function editInput(text, node, key, value, title, pos) {
  const args = node.get('with', true)
  if (node.flow || args?.flow) return
  const lines = text.split(/\r?\n/)
  const pair = args?.items.find(i => i.key.source.toLowerCase() === key)
  if (pair) {
    const { line, col } = pos(pair.key)
    if (pos(pair.value).line !== line || /[\r\n]/.test(text.slice(pair.key.range[0], pair.value.range[1])) || /BLOCK/.test(pair.value.type) ||
        /\S/.test(lines[line - 1].slice(0, col - 1)) ||
        /\S/.test(text.slice(pair.value.range[1], pair.value.range[2]))) return
    return { title, line, deleteCount: 1, lines: [' '.repeat(col - 1) + key + ': ' + value] }
  }
  if (args?.items.length) {
    const { line, col } = pos(args.items[0].key)
    if (/\S/.test(lines[line - 1].slice(0, col - 1))) return
    return { title, line, deleteCount: 0, lines: [' '.repeat(col - 1) + key + ': ' + value] }
  }
  const uses = node.items.find(i => i.key.value === 'uses')
  const { line, col } = pos(uses.key)
  if (args || pos(uses.value).line !== line || /[\r\n]/.test(text.slice(uses.key.range[0], uses.value.range[1])) || /BLOCK/.test(uses.value.type)) return
  const indent = ' '.repeat(col - 1)
  return { title, line: line + 1, deleteCount: 0, lines: [indent + 'with:', indent + '  ' + key + ': ' + value] }
}

export function applyFix(workflow, fix) {
  const lines = workflow.split(/\r?\n/)
  lines.splice(fix.line - 1, fix.deleteCount, ...fix.lines)
  return lines.join(workflow.includes('\r\n') ? '\r\n' : '\n')
}
