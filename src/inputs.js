// Inputs are snapshots. Never open a path taken from a workflow.
function resolvePath(value, context = '') {
  if (typeof value !== 'string' || value.length > 1024 || !value || value === '-' ||
      /^[~/]|[\\:$*?\x00-\x1f]|\{\{|\/$|(?:^|\/)\.{1,2}$/.test(value)) return null
  const parts = context ? context.split('/') : []
  for (const part of value.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      // Only a CLI selection relative to a nested context may go back up.
      if (!context || !parts.length) return null
      parts.pop()
    } else parts.push(part)
  }
  return parts.join('/') || null
}

export function matchDockerfile(build, root, selection) {
  const { dockerfilePath, dockerfileName, dockerfileBase, retained = [] } = selection
  const declared = Object.hasOwn(build, 'file')
  const expected = declared ? resolvePath(build.file) : (root ? root + '/' : '') + 'Dockerfile'
  // Preserve the API's default context snapshot for callers with no path metadata.
  // Browser clients explicitly pass null for anonymous or unbound text.
  const path = dockerfilePath === undefined && selection.sources?.dockerfile == null && !declared ? expected :
    resolvePath(dockerfilePath, dockerfileBase === 'context' ? root : '')
  const info = { expectedDockerfile: expected, dockerfilePath: path }
  const key = declared ? 'file' : 'context'
  if (Object.hasOwn(build, 'dockerfile-inline') || !expected) {
    return { ...info, key: Object.hasOwn(build, 'dockerfile-inline') ? 'dockerfile-inline' : 'file',
      code: 'dockerfile-selector', detail: 'The Dockerfile selector cannot be matched to a local file.',
      hint: 'Check the selected build and its literal workspace-relative file path.' }
  }
  if (retained.includes('dockerfile') || retained.includes('ignore')) {
    return { ...info, key, code: 'retained-input',
      detail: 'An input belongs to the previous workflow. The selected build expects ' + expected + '.',
      hint: 'Reopen the marked inputs for this workflow or start a new trace.' }
  }
  if (path !== expected || (dockerfileName != null && dockerfileName !== expected.split('/').at(-1))) {
    return { ...info, key, code: 'dockerfile-mismatch',
      detail: 'The selected build expects ' + expected + '. The current Dockerfile cannot be matched to that path.',
      hint: 'Check the file and its full path from the workspace root. A matching filename alone cannot identify a nested file.' }
  }
  const ignore = selection.ignoreName
  if (ignore && ignore !== '.dockerignore' && ignore !== expected.split('/').at(-1) + '.dockerignore') {
    return { ...info, key, code: 'ignore-mismatch',
      detail: 'The opened ignore file does not match the selected Dockerfile.',
      hint: 'Open its Dockerfile-specific ignore file or the effective .dockerignore from the build context.' }
  }
  return info
}
