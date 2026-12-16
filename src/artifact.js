// Pure path projection for a known, regular file on a POSIX runner. No filesystem
// access, expression evaluation, or inference about the rest of the build.
const MAX_PATH = 1024
const MAX_RULES = 128
const MAX_INPUT = 8192

const unknown = (code, detail, hint) => ({ status: 'unknown', code, detail, hint })
const blocked = (code, detail, hint) => ({ status: 'blocked', code, detail, hint })
const pass = (code, path, detail) => ({ status: 'pass', code, path, detail })
const trimmed = value => typeof value === 'string' ? value.trim() : value

function release(ref, latest) {
  if (typeof ref !== 'string' || ref.length > 32) return null
  const parts = /^v([4-8])(?:\.(\d{1,4})(?:\.\d{1,4})?)?$/.exec(ref)
  if (!parts || Number(parts[1]) > latest) return null
  // Floating v4 uses the current v4 behavior. Hidden entries became opt-in in v4.4.
  return { major: Number(parts[1]), legacyHidden: parts[1] === '4' && Number(parts[2]) < 4 }
}

function validInputs(inputs) {
  return inputs && typeof inputs === 'object' && !Array.isArray(inputs) &&
    Object.keys(inputs).length <= 64 &&
    Object.values(inputs).every(value => typeof value === 'boolean' ||
      typeof value === 'number' || (typeof value === 'string' && value.length <= MAX_INPUT))
}

function flag(value, fallback = false) {
  if (value === undefined) return fallback
  if (typeof value === 'boolean') return value
  value = trimmed(value)
  if (['true', 'True', 'TRUE'].includes(value)) return true
  if (['false', 'False', 'FALSE'].includes(value)) return false
  return null
}

function validName(name) {
  return typeof name === 'string' && name.length <= MAX_PATH &&
    !['', '.', '..'].includes(name.trim()) && !/[\\/"<>:|?*$\x00-\x1f]/.test(name)
}

// @actions/glob treats a one-character class as literal when computing
// search roots. Decode a small unambiguous subset, including [[] for "[".
function decodeLiterals(part) {
  let result = ''
  for (let i = 0; i < part.length; i++) {
    if (part[i] === '[') {
      if (part[i + 2] !== ']' || !/[A-Za-z0-9._#\[-]/.test(part[i + 1])) return null
      result += part[i + 1]
      i += 2
    } else {
      result += part[i]
    }
  }
  return result
}

// Normalize separators and a leading ./, but never silently normalize away
// unsupported traversal or a GitHub expression that might change the root.
function segments(text, glob = false) {
  if (typeof text !== 'string' || !text || text.length > MAX_PATH ||
      text.startsWith('/') || text.startsWith('~') || /[\\$"<>:|\x00-\x1f]/.test(text)) return null
  if (glob ? /[{}]|[?*+@!]\(/.test(text) : /[*?]/.test(text)) return null
  const parts = text.split('/').filter(Boolean)
  if (parts[0] === '.') parts.shift()
  const decoded = glob && text.includes('[') ? parts.map(decodeLiterals) : parts
  if (decoded.includes(null) || decoded.includes('..') || decoded.includes('.')) return null
  return decoded
}

// Each frontier marks all input prefixes reachable after the current token.
// The action's minimatch uses UTF-16 code units for ?, even on Unicode paths.
// A star can consume zero or more characters. No regex is built from input.
function segmentMatches(pattern, text) {
  if (pattern === '*') return true
  if (!/[*?]/.test(pattern)) return pattern === text
  const reachable = new Uint8Array(text.length + 1)
  reachable[0] = 1
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === '*') {
      for (let j = 1; j <= text.length; j++) reachable[j] |= reachable[j - 1]
    } else {
      for (let j = text.length; j > 0; j--) {
        reachable[j] = reachable[j - 1] && (pattern[i] === '?' || pattern[i] === text[j - 1])
      }
      reachable[0] = 0
    }
  }
  return Boolean(reachable[text.length])
}

function matches(rule, file) {
  const reachable = new Uint8Array(file.length + 1)
  reachable[0] = 1
  for (const token of rule.parts) {
    if (token === '**') {
      for (let j = 1; j <= file.length; j++) reachable[j] |= reachable[j - 1]
    } else {
      for (let j = file.length; j > 0; j--) {
        reachable[j] = reachable[j - 1] && segmentMatches(token, file[j - 1])
      }
      reachable[0] = 0
    }
  }
  // @actions/glob implicitly includes descendants of each matched directory.
  // A trailing slash can match a parent directory but never the file itself.
  const first = reachable.indexOf(1)
  return first >= 0 && (!rule.directory || first < file.length)
}

function parseRules(text) {
  // Expressions are expanded before the globber splits lines. An apparent
  // comment can introduce new rules if a value contains a newline.
  if (typeof text !== 'string' || !text.trim() || text.includes('${{')) return null
  const rules = []
  for (let line of text.split('\n')) {
    line = line.trim()
    if (!line || line.startsWith('#')) continue
    let i = 0
    let exclude = false
    while (line[i] === '!') {
      exclude = !exclude
      i++
      while (i < line.length && /\s/.test(line[i])) i++
    }
    const parts = segments(line.slice(i), true)
    if (!parts || rules.length >= MAX_RULES) return null
    const wildcard = parts.findIndex(part => /[*?]/.test(part))
    const root = wildcard < 0 ? parts : parts.slice(0, wildcard)
    rules.push({ parts, root, exclude, directory: line.endsWith('/') })
  }
  return rules
}

function commonPrefix(a, b) {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return a.slice(0, i)
}

export function mapUpload(file, inputs, version) {
  const releaseInfo = release(version, 7)
  if (!releaseInfo) return unknown('unsupported-version', 'The upload version is unknown.',
    'Keep any commit pin intact. Verify the archive root and hidden file rules at this revision.')
  const parts = segments(file)
  if (!parts?.length || file.endsWith('/') || !validInputs(inputs)) {
    return unknown('unsupported-input', 'The source path or upload inputs cannot be traced.',
      'Use a workspace-relative file and simple, bounded inputs.')
  }
  if (!validName(trimmed(inputs.name) ?? 'artifact')) return unknown('unsupported-name',
    'The upload name is not a supported literal.', 'Check the resolved artifact name.')
  if (flag(inputs.archive, true) !== true) return unknown('unsupported-archive',
    'The upload might bypass ZIP creation.', 'Check the raw filename and download mode.')
  const includeHidden = releaseInfo.legacyHidden ? true : flag(inputs['include-hidden-files'])
  if (includeHidden === null) return unknown('unsupported-flag',
    'The hidden-file setting is unresolved.', 'Check the value of include-hidden-files.')
  const rules = parseRules(inputs.path)
  if (!rules) return unknown('unsupported-path', 'The upload selection cannot be resolved.',
    'Use relative paths, *, ?, ** and newline-separated ! exclusions.')

  let root = null
  let traversal = Infinity
  let selected = false
  let included = false
  for (const rule of rules) {
    if (!rule.exclude) {
      // Even an unmatched positive search root can widen the archive prefix.
      root = root === null ? rule.root : commonPrefix(root, rule.root)
      if (rule.root.every((part, i) => parts[i] === part)) {
        traversal = Math.min(traversal, rule.root.length)
      }
    }
    if (matches(rule, parts)) {
      selected = !rule.exclude
      if (selected) included = true
    }
  }
  if (!included) return blocked('not-selected', 'No upload rule selects this file.',
    'Check the path relative to the workspace and the file extension.')
  if (!selected) return blocked('excluded', 'An exclusion removes this file from the upload.',
    'Review the order of the matching path and ! exclusion rules.')

  // Glob checks the basename of each visited entry, starting at the shallowest
  // covering search root. Earlier ancestors of a literal root are never visited.
  if (!includeHidden && parts.slice(Math.max(0, traversal - 1)).some(p => p.startsWith('.'))) {
    return blocked('hidden', 'The upload skips a dot-prefixed file or directory.',
      'Review the selected files for secrets before using include-hidden-files.')
  }
  // A literal file is its own search root. Only in that case use its parent.
  if (root.length === parts.length) root = root.slice(0, -1)
  return pass('uploaded', parts.slice(root.length).join('/'), root.length
    ? 'The upload removes the leading directory ' + root.join('/') + '.'
    : 'The archive preserves the workspace-relative path.')
}

export function mapDownload(entry, artifactName, inputs, version, matchCount) {
  const releaseInfo = release(version, 8)
  if (!releaseInfo) return unknown('unsupported-version', 'The download version is unknown.',
    'Keep any commit pin intact. Verify when this revision adds an artifact-name directory.')
  const parts = segments(entry)
  if (!parts?.length || entry.endsWith('/') || !validInputs(inputs)) {
    return unknown('unsupported-input', 'The archive entry or download inputs cannot be traced.',
      'Check the archive path and use simple, bounded inputs.')
  }
  const name = trimmed(inputs.name) ?? ''
  if (!validName(artifactName) || (name !== '' && !validName(name))) {
    return unknown('unsupported-name', 'The artifact name is unresolved.',
      'Check the exact upload and download names.')
  }
  if (trimmed(inputs['github-token']) || trimmed(inputs['run-id']) || trimmed(inputs.repository)) {
    return unknown('unsupported-source', 'The download may refer to a different run.',
      'Verify the source repository and run before comparing paths.')
  }
  if (trimmed(inputs['artifact-ids']) || (!name && trimmed(inputs.pattern))) return unknown('unsupported-selector',
    'The download uses an artifact selector outside this trace.', 'Check the resolved artifact names.')
  if (name && name !== artifactName.trim()) return blocked('name-mismatch',
    'The download requests a different artifact.', 'Match the download name to the upload name.')
  if (matchCount === 0) return blocked('not-selected', 'The download matches no artifacts.',
    'Check that the upload produced the requested artifact.')
  if (flag(inputs['skip-decompress']) !== false) return unknown('unsupported-archive',
    'The download may leave the archive packed.', 'Check skip-decompress before looking for extracted files.')
  const path = trimmed(inputs.path)
  const dest = segments(path === '' || path === undefined ? '.' : path)
  if (!dest) return unknown('unsupported-path', 'The destination path cannot be resolved.',
    'Use a workspace-relative download directory.')
  const merge = flag(inputs['merge-multiple'])
  if (merge === null) return unknown('unsupported-flag', 'The merge setting is unresolved.',
    'Check the value of merge-multiple.')

  // v4 always nests unnamed, unmerged downloads. Since v5 the *artifact*
  // count matters, even when only one file is being traced.
  let nested = !name && !merge
  if (nested && releaseInfo.major >= 5) {
    if (!Number.isSafeInteger(matchCount) || matchCount < 1) return unknown('unknown-count',
      'The restore directory depends on how many artifacts match.',
      'Check the artifact count or specify the download name.')
    nested = matchCount > 1
  }
  if (nested) dest.push(artifactName.trim())
  return pass('downloaded', dest.concat(parts).join('/'), nested
    ? 'The download adds a directory named after the artifact.'
    : 'The download extracts directly into the destination.')
}
