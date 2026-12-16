// Linux paths only. The caller chooses the context root and active ignore file.
const MAX_PATH = 4096
const MAX_TEXT = 262_144
const MAX_MATCH_WORK = 4_000_000
const MAX_COPY_ARGS = 256

function unknown(line, detail) {
  return { status: 'unknown', code: 'unsupported', line, detail }
}

function clean(path, rooted = true) {
  const parts = []
  for (const part of path.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (parts.length && parts.at(-1) !== '..') parts.pop()
      else if (!rooted) parts.push(part)
    } else {
      parts.push(part)
    }
  }
  return parts.join('/')
}

// Match one path component. The table records which filename prefixes match
// the glob consumed so far. No pattern becomes a regular expression.
function matchPart(name, glob) {
  if (!glob.includes('*') && !glob.includes('?')) return name === glob
  const chars = Array.from(name)
  const matched = new Uint8Array(chars.length + 1)
  matched[0] = 1
  for (const token of glob) {
    if (token === '*') {
      for (let i = 1; i <= chars.length; i++) matched[i] |= matched[i - 1]
    } else {
      for (let i = chars.length; i > 0; i--) {
        matched[i] = matched[i - 1] && (token === '?' || token === chars[i - 1])
      }
      matched[0] = 0
    }
  }
  return Boolean(matched[chars.length])
}

// A matched ancestor selects all its contents. Return the number of matched
// components, -1 for no match, or null when the outcome is uncertain.
function makeMatcher(path) {
  let remaining = MAX_MATCH_WORK
  const parts = path.split('/')
  return (pattern, recursive, offset = 0) => {
    const glob = /[*?]/.test(pattern)
    remaining -= glob ? (1 + pattern.length) * (1 + path.length) : 1 + pattern.length
    if (remaining < 0 || pattern.includes('[') || pattern.includes('\\')) return null
    if (!pattern) return 0
    const tokens = pattern.split('/')
    let positions = [offset]
    for (const [i, token] of tokens.entries()) {
      if (recursive && token.includes('**')) {
        if (token !== '**') return null
        // **/ can consume zero directories. A trailing dir/** needs a child.
        const start = positions[0] + (i === tokens.length - 1 ? 1 : 0)
        positions = []
        for (let j = start; j <= parts.length; j++) positions.push(j)
      } else {
        positions = positions
          .filter(j => j < parts.length && matchPart(parts[j], token))
          .map(j => j + 1)
      }
      if (!positions.length) return -1
    }
    return positions[0]
  }
}

function invalid(path, text) {
  return typeof path !== 'string' || path.length > MAX_PATH || !path ||
    path.startsWith('/') || path.endsWith('/') || /[\\\x00-\x1f\x7f]/.test(path) ||
    path.split('/').includes('..') || !clean(path) ||
    typeof text !== 'string' || text.length > MAX_TEXT || text.includes('\0')
}

// Go's strings.TrimSpace includes U+0085 and preserves U+FEFF. Only the
// very first BOM in the entire ignore file is stripped by Docker.
function trimRule(text) {
  let start = 0, end = text.length
  while (start < end && /\p{White_Space}/u.test(text[start])) start++
  while (end > start && /\p{White_Space}/u.test(text[end - 1])) end--
  return text.slice(start, end)
}

/** Evaluate a context-relative file against one .dockerignore, in line order. */
export function checkIgnore(path, ignoreText) {
  if (invalid(path, ignoreText)) return unknown(null, 'Invalid or oversized path or ignore file.')
  const match = makeMatcher(clean(path))
  let result = { status: 'pass', code: 'included', line: null, detail: 'No ignore rule excludes this file.' }
  const lines = ignoreText.replace(/^\uFEFF/, '').split('\n')
  for (const [index, raw] of lines.entries()) {
    if (raw.startsWith('#')) continue
    const line = index + 1
    const rule = trimRule(raw)
    const exception = rule.startsWith('!')
    const body = exception ? trimRule(rule.slice(1)) : rule
    if (exception && !body) return unknown(line, 'An ignore exception is missing its pattern.')
    const pattern = clean(body, body.startsWith('/'))
    if (!pattern) continue
    const depth = match(pattern, true)
    if (depth === -1) continue
    if (depth === null) {
      result = unknown(line, 'This ignore pattern is unsupported or too complex to trace.')
    } else if (exception) {
      result = { status: 'pass', code: 'included', line, detail: 'The last matching rule includes this file.' }
    } else {
      result = {
        status: 'blocked', code: 'ignored', line,
        detail: 'The last matching rule excludes this file from the build context.',
        hint: 'Narrow this rule or add a later exception for the file.',
      }
    }
  }
  return result
}

// Yield logical COPY lines, retaining the first physical line for diagnostics.
// Stop at heredocs so their content cannot be mistaken for Docker instructions.
function* copyLines(text) {
  const lines = text.replace(/^\uFEFF/, '').split('\n')
  let pending = ''
  let line = null
  for (const [i, raw] of lines.entries()) {
    const part = raw.trimEnd()
    if (/^\s*#\s*escape\s*=\s*`/i.test(part)) {
      yield unknown(i + 1, 'A custom Dockerfile escape character needs manual review.')
      return
    }
    if (!part || /^\s*#/.test(part)) continue
    line ??= i + 1
    if (part.endsWith('\\') && !part.endsWith('\\\\')) {
      pending += part.slice(0, -1)
      continue
    }
    const instruction = (pending + part).trimStart()
    if (/^(?:COPY|ADD|RUN|ONBUILD)\s/i.test(instruction) && instruction.includes('<<')) {
      yield unknown(line, 'A possible heredoc prevents reliable parsing of later COPY lines.')
      return
    }
    if (/^COPY(?:\s|$)/i.test(instruction)) {
      yield { line, body: instruction.slice(4).trimStart() }
    }
    pending = ''
    line = null
  }
  if (line !== null) yield unknown(line, 'The Dockerfile ends in an incomplete instruction.')
}

function parseCopy(body) {
  const excludes = []
  let parents = false
  let from = false
  let flagCount = 0
  while (body.startsWith('--')) {
    if (++flagCount > MAX_COPY_ARGS) return null
    const flag = body.split(/\s/, 1)[0]
    body = body.slice(flag.length).trimStart()
    if (/['"\\]/.test(flag)) return null
    if (/^--from=.+/.test(flag)) {
      if (from || flag.includes('$')) return null
      from = true
      continue
    }
    if (/^--(?:chown|chmod)=.+/.test(flag) || /^--link(?:=true|=false)?$/.test(flag)) continue
    if (/^--parents(?:=true|=false)?$/.test(flag)) {
      parents = flag !== '--parents=false'
    } else if (/^--exclude=.+/.test(flag)) {
      const rule = flag.slice(10)
      const pattern = clean(rule, false)
      if (rule.startsWith('/') || /[!$]/.test(rule) || !pattern) return null
      excludes.push(pattern)
    } else return null
  }

  let args
  if (body.startsWith('[')) {
    try {
      args = JSON.parse(body)
    } catch {
      return null
    }
  } else {
    if (/['"\\]/.test(body)) return null
    // Dockerfile shell-form sources use ASCII whitespace separators.
    args = body.split(/[ \t\r\n\v\f]+/)
  }
  if (args.length < 2 || args.length > MAX_COPY_ARGS ||
      !args.every(arg => typeof arg === 'string' && arg && !/[\x00-\x1f\x7f]/.test(arg))) return null
  return { sources: args.slice(0, -1), excludes, parents, from }
}

// With --parents the first /./ separates path resolution from the include
// pattern. Flattening it can move .. or a recursive wildcard across the pivot.
function uncertainParents(source, pattern) {
  if (!pattern) return true
  const pivot = source.indexOf('/./')
  if (pivot < 0) return false
  const after = source.slice(pivot + 3)
  return /[*?]/.test(source.slice(0, pivot)) || !clean(after) || after.split('/').includes('..')
}

/** Check for a direct COPY from the default context in any Dockerfile stage. */
export function checkCopy(path, dockerfileText) {
  if (invalid(path, dockerfileText) || !dockerfileText.trim()) {
    return unknown(null, 'Invalid or oversized path or Dockerfile.')
  }
  const file = clean(path)
  const name = file.split('/').at(-1)
  const match = makeMatcher(file)
  const expected = new Map()
  const directLines = new Set()
  let unresolved, excluded, from
  for (const item of copyLines(dockerfileText)) {
    if (item.status === 'unknown') return item
    const { line, body } = item
    const copy = parseCopy(body)
    if (!copy) {
      unresolved ??= unknown(line, 'This COPY syntax or flag needs manual review.')
      continue
    }
    if (copy.from) {
      from ??= line
      continue
    }
    directLines.add(line)
    for (const source of copy.sources) {
      const pattern = clean(source)
      // BuildKit expands COPY arguments even after decoding a JSON array.
      const dynamic = /[$'"\\]/.test(source) || source.includes('://') || source.startsWith('git@')
      const uncertain = dynamic || (copy.parents && uncertainParents(source, pattern))
      const depth = uncertain ? null : match(pattern, copy.parents)
      if (depth === null) {
        unresolved ??= unknown(line, 'This COPY source is dynamic, unsupported or too complex to trace.')
        continue
      }
      if (depth === -1) {
        if (!/[*?]/.test(pattern) && pattern.split('/').at(-1) === name) expected.set(pattern, line)
        continue
      }
      // BuildKit filters contents relative to each resolved directory. A
      // directly selected file has no relative children. --parents can change
      // the filter root via /./, so avoid inferring that combination.
      const filters = copy.excludes.map(rule => copy.parents ? null : match(rule, true, depth))
      if (filters.includes(null)) {
        unresolved ??= unknown(line, 'This COPY exclusion needs manual review.')
      } else if (filters.some(value => value >= 0)) {
        excluded ??= line
      } else {
        return { status: 'pass', code: 'copied', line, detail: 'A COPY source selects this file from the build context.' }
      }
    }
  }
  if (unresolved) return unresolved
  const result = {
    status: 'blocked', code: 'not-copied', line: null,
    detail: 'No COPY source selects this file from the build context.',
    hint: 'Use a COPY source relative to the build context root.',
  }
  if (excluded) {
    result.line = excluded
    result.detail = 'COPY --exclude filters out this file.'
    result.hint = 'Narrow this COPY exclusion to keep the file.'
  } else if (expected.size === 1) {
    [result.expected, result.line] = expected.entries().next().value
    result.detail = 'COPY expects this filename at a different path in the build context.'
  } else if (directLines.size === 1 && !from) {
    result.line = directLines.values().next().value
  } else if (from) {
    result.line = from
    result.detail = 'COPY --from reads another stage, image or named context. No direct COPY selects this file.'
  }
  return result
}
