/**
 * private-patterns — matching core of the private-data guard (scripts/tooling/check-private.mjs).
 *
 * The maintainer's private details (real name, addresses, account names, local folder
 * layout) must never reach git. The patterns live OUTSIDE every repository, in two files
 * that are both read: %USERPROFILE%\.config\common\private-patterns.txt (shared by all of
 * the maintainer's repositories) and %USERPROFILE%\.config\sellfilecreator\private-patterns.txt
 * (this repository's own). $SFC_PRIVATE_PATTERNS replaces both with a path-delimited list
 * (`;` on Windows, `:` elsewhere). A missing file is skipped. Each file holds one
 * JavaScript regular expression per line, `#` starts a comment, matched
 * case-insensitively. Never copy a file or any value from it into the repository; tests
 * use synthetic patterns only. Findings name the pattern's file and line, never the
 * matched text.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Environment variable that points the guard at another patterns file (tests, other machines). */
export const PATTERNS_ENV = 'SFC_PRIVATE_PATTERNS'

/** Encoded forms shorter than this are not searched (they match random base64 too often). */
export const MIN_ENCODED_LENGTH = 5

/** The config folders whose private-patterns.txt is read: shared first, then this repository's. */
export const PATTERN_FOLDERS = ['common', 'sellfilecreator']

/**
 * The patterns files, in reading order: the entries of $SFC_PRIVATE_PATTERNS
 * (path-delimited), else the shared file and this repository's file.
 */
export const patternsPaths = (env = process.env, home = os.homedir()) =>
  env[PATTERNS_ENV] !== undefined
    ? env[PATTERNS_ENV].split(path.delimiter).filter((file) => file.trim() !== '')
    : PATTERN_FOLDERS.map((folder) => path.join(home, '.config', folder, 'private-patterns.txt'))

/** How findings name a patterns file: below the home folder as `~/...`, so no real path is printed. */
export function sourceName(file, home = os.homedir()) {
  const relative = path.relative(home, file)
  const inside = relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
  return inside ? `~/${relative.split(path.sep).join('/')}` : path.basename(file)
}

/**
 * Reads every patterns file that exists (missing ones are skipped); `undefined` when none
 * exists, so CI and other machines (which have nothing private to protect) pass without
 * configuration.
 */
export function loadMatchers(files) {
  const matchers = []
  // One base64 form is reported once, even when two files hold the same literal.
  const seen = new Set()
  let found = false
  for (const file of typeof files === 'string' ? [files] : files) {
    let text
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT') continue
      throw error
    }
    found = true
    matchers.push(...matchersFrom(text, sourceName(file), seen))
  }
  return found ? matchers : undefined
}

/**
 * The matchers of a patterns file's text: every pattern (case-insensitive), plus the
 * base64 forms of every pattern that is a plain literal (embedded data URIs, archives).
 * A line starting with `!` is an allow pattern: a finding lying wholly inside one of its
 * matches is not a finding (a public form of a private name). Allow lines belong in a
 * repository's own file, never in the shared one, which would weaken every repository.
 * `fileName` names the file in findings (as `source`); `seen` is shared across files to skip repeated forms.
 */
export function matchersFrom(text, fileName = 'private-patterns.txt', seen = new Set()) {
  const matchers = []
  text.split(/\r?\n/).forEach((raw, index) => {
    const trimmed = raw.trim()
    if (trimmed === '' || trimmed.startsWith('#')) return
    const allow = trimmed.startsWith('!')
    const pattern = allow ? trimmed.slice(1) : trimmed
    const line = index + 1
    let regex
    try {
      regex = new RegExp(pattern, 'gi')
    } catch {
      // Never echo the pattern itself: it is private.
      throw new Error(`private patterns: ${fileName}:${line} is not a valid regular expression`)
    }
    matchers.push({ regex, line, source: fileName, kind: allow ? 'allow' : 'pattern' })
    const literal = literalOf(pattern)
    if (literal === undefined) return
    // Distinct base64 forms only, so two literal lines never double-report one blob. An allow
    // literal gets its base64 forms too, so it also covers the encoded findings inside it.
    for (const form of base64Forms(literal)) {
      const key = `${allow ? 'allow' : 'block'}:${form}`
      if (seen.has(key)) continue
      seen.add(key)
      matchers.push({ regex: new RegExp(escapeRegExp(form), 'g'), line, source: fileName, kind: allow ? 'allow' : 'base64' })
    }
  })
  return matchers
}

/** The literal text a pattern matches when it is a plain string (anchors and \b aside), else `undefined`. */
export function literalOf(source) {
  const stripped = source.replace(/\\b/g, '').replace(/^\^/, '').replace(/\$$/, '')
  let literal = ''
  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped.charAt(i)
    if (ch === '\\') {
      // \d, \w, \s, ... are classes, not literals; an escaped symbol is its literal self.
      const next = stripped.charAt(i + 1)
      if (next === '' || /[A-Za-z0-9]/.test(next)) return undefined
      literal += next
      i++
    } else if ('.*+?()[]{}|^$'.includes(ch)) {
      return undefined
    } else {
      literal += ch
    }
  }
  return literal === '' ? undefined : literal
}

/**
 * The base64 forms of a literal at the three byte alignments: only the characters that
 * depend solely on the literal's bytes (so they appear in any base64 text embedding it),
 * in the standard and URL-safe alphabets. Forms shorter than MIN_ENCODED_LENGTH are dropped.
 */
export function base64Forms(literal) {
  const bytes = Buffer.from(literal, 'utf8')
  const forms = []
  for (let offset = 0; offset < 3; offset++) {
    const encoded = Buffer.concat([Buffer.alloc(offset), bytes]).toString('base64')
    // Skip the characters that mix in the padding bytes before and after the literal.
    const start = Math.ceil((8 * offset) / 6)
    const end = Math.floor((8 * (offset + bytes.length)) / 6)
    const form = encoded.slice(start, end)
    if (form.length < MIN_ENCODED_LENGTH) continue
    forms.push(form)
    const urlSafe = form.replace(/\+/g, '-').replace(/\//g, '_')
    if (urlSafe !== form) forms.push(urlSafe)
  }
  return forms
}

/** Every match in a text, with 1-based line and column and the matched text masked. */
export function scanText(text, matchers) {
  const findings = []
  let starts
  // Spans of the allow patterns; a match wholly inside one is not reported.
  const allowed = allowedSpans(text, matchers)
  for (const matcher of matchers) {
    if (matcher.kind === 'allow') continue
    matcher.regex.lastIndex = 0
    for (const match of text.matchAll(matcher.regex)) {
      if (match[0] === '') continue
      const end = match.index + match[0].length
      if (insideSpans(allowed, match.index, end)) continue
      // Line table built lazily: most scanned texts have no match at all.
      starts ??= lineStarts(text)
      const line = lineOf(starts, match.index)
      findings.push({ line: line + 1, column: match.index - starts[line] + 1, masked: mask(match[0]), matcher })
    }
  }
  return findings.sort((a, b) => a.line - b.line || a.column - b.column)
}

/** A matched text for error output: its first character and its length, never the text. */
export const mask = (text) => `${text.charAt(0)}${'*'.repeat(Math.max(0, text.length - 1))}`

/** A text (a file name, a ref) with every match masked, for error output. */
export function maskAll(text, matchers) {
  let out = text
  for (const matcher of matchers) {
    // Allow patterns mark public text: nothing to mask there.
    if (matcher.kind === 'allow') continue
    matcher.regex.lastIndex = 0
    // Spans of allowed text in the current string (masking keeps lengths, so they stay valid).
    const allowed = allowedSpans(out, matchers)
    out = out.replace(matcher.regex, (m, ...rest) => {
      const at = rest.find((value) => typeof value === 'number')
      return insideSpans(allowed, at, at + m.length) ? m : mask(m)
    })
  }
  return out
}

/** A matcher's place: the patterns file and line it comes from. */
export const patternPlace = (matcher) => `${matcher.source}:${matcher.line}`

/** How a finding names its matcher: the pattern's file and line (base64 forms say so), never its text. */
export const matcherLabel = (matcher) => (matcher.kind === 'base64'
  ? `the base64 form of private pattern ${patternPlace(matcher)}`
  : `private pattern ${patternPlace(matcher)}`)

/** One error line: where, which pattern (file and line), the masked match. */
export function describe(where, finding) {
  return `${where}:${finding.line}:${finding.column}: ${matcherLabel(finding.matcher)} matched "${finding.masked}"`
}

/** The `git log` format `pushSections` reads: commit id, author, committer, then the message. */
export const PUSH_LOG_FORMAT = '--format=%x00commit %H%n%an <%ae>%n%cn <%ce>%n%B'

/**
 * The scannable parts of a `git log -p` text in PUSH_LOG_FORMAT: each commit's author,
 * committer, message, changed file names and ADDED lines (a commit that deletes private
 * text is a fix, so removed lines are skipped).
 */
export function pushSections(log) {
  const sections = []
  for (const chunk of log.split('\0commit ').filter((c) => c.trim() !== '')) {
    const newline = chunk.indexOf('\n')
    const id = (newline < 0 ? chunk : chunk.slice(0, newline)).trim().replace(/^commit /, '').slice(0, 12)
    const [author = '', committer = '', ...body] = (newline < 0 ? '' : chunk.slice(newline + 1)).split('\n')
    sections.push({ where: `commit ${id} author`, text: author })
    sections.push({ where: `commit ${id} committer`, text: committer })
    // The message runs until the first file diff (or the end when the commit has none).
    const rest = body.join('\n')
    const diffAt = rest.search(/^diff --git /m)
    sections.push({ where: `commit ${id} message`, text: diffAt < 0 ? rest : rest.slice(0, diffAt) })
    if (diffAt < 0) continue
    for (const fileDiff of rest.slice(diffAt).split(/^(?=diff --git )/m)) {
      const name = /^\+\+\+ b\/(.*)$/m.exec(fileDiff)?.[1] ?? /^diff --git a\/.* b\/(.*)$/m.exec(fileDiff)?.[1]
      const where = `commit ${id} ${name ?? '?'}`
      if (name !== undefined) sections.push({ where: `${where} (file name)`, text: name })
      // Keep line positions aligned with the diff so findings point at a real line.
      const added = fileDiff.split('\n').map((l) => (l.startsWith('+') && !l.startsWith('+++ ') ? l.slice(1) : '')).join('\n')
      sections.push({ where: `${where} (added lines; line = line of the diff)`, text: added })
    }
  }
  return sections
}

// [start, end) spans of the allow patterns' matches in `text`.
function allowedSpans(text, matchers) {
  const spans = []
  for (const matcher of matchers) {
    if (matcher.kind !== 'allow') continue
    matcher.regex.lastIndex = 0
    for (const match of text.matchAll(matcher.regex)) spans.push([match.index, match.index + match[0].length])
  }
  return spans
}

// Whether [start, end) lies wholly inside one of the [from, to) `spans`.
function insideSpans(spans, start, end) {
  return spans.some(([from, to]) => from <= start && end <= to)
}

// Offsets at which each line of `text` starts.
function lineStarts(text) {
  const starts = [0]
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1)
  return starts
}

// Index of the line containing offset `at` (binary search over `starts`).
function lineOf(starts, at) {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (starts[mid] <= at) low = mid
    else high = mid - 1
  }
  return low
}

/** Escapes a literal for use inside a RegExp. */
export const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
