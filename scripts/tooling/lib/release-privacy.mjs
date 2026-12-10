/**
 * release-privacy — the matching core of the release privacy scanner
 * (scripts/tooling/check-release-privacy.mjs).
 *
 * A shipped file must not reveal the computer it was built on. The scanner reads every
 * byte of a file as single bytes (UTF-8 / ASCII text and binaries) and as UTF-16LE at
 * both alignments, decodes inlined base64 data URIs (the wasm in the release page),
 * unpacks zips (nested too), and looks for this machine's folders and user names
 * (scripts/tooling/lib/build-paths.mjs), absolute cargo-registry / rustup paths of any
 * machine, and the private patterns. Findings carry place, offset and kind only, never
 * the matched text.
 */
import fs from 'node:fs'
import path from 'node:path'
import { unzipSync } from 'fflate'
import { MACHINE_FOLDERS, REPO_ROOT } from './build-paths.mjs'
import { patternPlace } from './private-patterns.mjs'

/** Containers nested deeper than this are reported instead of unpacked. */
export const MAX_DEPTH = 8

/** Base64 payloads shorter than this are not worth decoding (icons, fonts are far longer). */
const MIN_DATA_URI_LENGTH = 64

/**
 * Paths any build machine leaves behind, whoever built it: a remapped build shows
 * `/cargo/...` (no dot), so a dotted folder means the remapping did not apply.
 */
export const STRUCTURAL_NEEDLES = [
  { label: 'cargo registry path', regex: /[\\/]\.cargo[\\/]+registry/gi },
  { label: 'rustup toolchain path', regex: /[\\/]\.rustup[\\/]+toolchains/gi },
  { label: 'Windows user folder', regex: /\b[A-Za-z]:[\\/]+Users[\\/]+(?!Public\b)\w/gi },
]

/**
 * The project's public identity, which may ship: the GitHub account of the repository
 * (package.json `repository.url`, the one place it is spelled) and the author name, which
 * writes the account's trailing number as one enclosed number (42 as U+32B7). A finding
 * lying inside one of them (the user name inside the author name) is not a leak.
 */
export const publicNamesOf = (repositoryUrl) => {
  const owner = /github\.com\/([^/]+)/i.exec(repositoryUrl ?? '')?.[1]
  if (!owner) return []
  const enclosed = owner.replace(/\d+$/, (digits) => enclosedNumber(Number(digits)) ?? digits)
  return [...new Set([owner, enclosed])]
}

// The single enclosed-number character for 21..50 (circled numbers U+3251..U+325F, U+32B1..U+32BF).
const enclosedNumber = (n) =>
  n >= 21 && n <= 35 ? String.fromCodePoint(0x3251 + n - 21) : n >= 36 && n <= 50 ? String.fromCodePoint(0x32b1 + n - 36) : undefined

/** The public names of this repository (see publicNamesOf). */
export const PUBLIC_NAMES = publicNamesOf(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).repository?.url)

// Escape a literal for use inside a RegExp.
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// The single-byte (latin1) spelling of a text's UTF-8 bytes, so a byte view can match it.
const asBytes = (text) => Buffer.from(text, 'utf8').toString('latin1')

/**
 * A folder as a pattern that matches it with any separator run (`\`, `/`, the `\\` of
 * escaped JSON), case-insensitively. `encode` picks the view's spelling of each part.
 */
const folderRegex = (folder, encode) =>
  new RegExp(folder.split(/[\\/]+/).map((part) => escapeRegExp(encode(part))).join('[\\\\/]+'), 'gi')

// A user name as a whole word, so it is not found inside longer words or random text.
const nameRegex = (name, encode) => new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(encode(name))}(?![A-Za-z0-9])`, 'gi')

/**
 * Everything to search for: `{ label, bytes, text, utf8 }` with one RegExp for the byte
 * view and one for decoded text (UTF-16LE). `utf8` = also searched in the UTF-8
 * decoding (private patterns may hold non-ASCII text that the byte view cannot match).
 */
export function needlesFor({ folders, userNames }, privateMatchers = [], publicNames = PUBLIC_NAMES) {
  const needles = []
  for (const { kind, label } of MACHINE_FOLDERS) {
    for (const folder of folders[kind] ?? []) {
      needles.push({ label, bytes: folderRegex(folder, asBytes), text: folderRegex(folder, (part) => part) })
    }
  }
  for (const name of userNames) {
    needles.push({ label: 'user name', bytes: nameRegex(name, asBytes), text: nameRegex(name, (part) => part) })
  }
  for (const { label, regex } of STRUCTURAL_NEEDLES) needles.push({ label, bytes: regex, text: regex })
  // Spans that are allowed to ship; they only cancel the findings inside them.
  for (const name of publicNames) {
    const literal = (encode) => new RegExp(escapeRegExp(encode(name)), 'gi')
    needles.push({ label: 'public name', bytes: literal(asBytes), text: literal((part) => part), allowed: true })
  }
  for (const matcher of privateMatchers) {
    // An allow pattern (a `!` line of the repository's own list) only cancels what it covers.
    if (matcher.kind === 'allow') {
      needles.push({ label: 'allowed by private patterns', bytes: matcher.regex, text: matcher.regex, utf8: true, allowed: true })
      continue
    }
    // Kind = the pattern's file and line, never its text.
    const label = matcher.kind === 'base64' ? `private pattern ${patternPlace(matcher)} (base64)` : `private pattern ${patternPlace(matcher)}`
    needles.push({ label, bytes: matcher.regex, text: matcher.regex, utf8: true })
  }
  return needles
}

// Every match of `regex` in `text` as [index, length], skipping empty matches.
function* matchesOf(regex, text) {
  regex.lastIndex = 0
  for (const match of text.matchAll(regex)) if (match[0] !== '') yield [match.index, match[0].length]
}

/**
 * Scans one file's bytes (`where` names it for the report) and returns its findings
 * `{ where, offset, length, label, encoding }`, plus those of every data URI and zip
 * entry inside it.
 */
export function scanBuffer(buffer, where, needles, depth = 0) {
  if (isZip(buffer)) return scanZip(buffer, where, needles, depth)
  const findings = []
  // Inlined base64 payloads are scanned decoded, then blanked in every view: their text
  // only adds chance matches of the patterns' base64 forms.
  const visible = Buffer.from(buffer)
  for (const match of buffer.toString('latin1').matchAll(/data:[^;,"'\s]*;base64,([A-Za-z0-9+/=]+)/g)) {
    const payload = match[1] ?? ''
    if (payload.length < MIN_DATA_URI_LENGTH) continue
    const start = match.index + match[0].length - payload.length
    findings.push(...scanNested(Buffer.from(payload, 'base64'), `${where}#data-uri@${start}`, needles, depth))
    visible.fill(0x20, start, start + payload.length)
  }
  const bytes = visible.toString('latin1')
  const own = []
  // Byte view: offsets are byte offsets.
  for (const needle of needles) {
    for (const [index, length] of matchesOf(needle.bytes, bytes)) own.push({ where, offset: index, length, label: needle.label, allowed: needle.allowed === true, encoding: 'UTF-8' })
  }
  // UTF-16LE at both alignments: a character is two bytes.
  for (const align of [0, 1]) {
    // Decode a copy of whole characters only: Node 26 crashes the process when it decodes
    // an odd-length, unaligned slice as UTF-16LE.
    const text = Buffer.from(visible.subarray(align, align + ((visible.length - align) & ~1))).toString('utf16le')
    for (const needle of needles) {
      for (const [index, length] of matchesOf(needle.text, text)) {
        own.push({ where, offset: align + 2 * index, length: 2 * length, label: needle.label, allowed: needle.allowed === true, encoding: 'UTF-16LE' })
      }
    }
  }
  // UTF-8 decoding, for private patterns with non-ASCII text.
  const utf8Needles = needles.filter((needle) => needle.utf8)
  if (utf8Needles.length > 0) {
    const text = visible.toString('utf8')
    for (const needle of utf8Needles) {
      for (const [index, length] of matchesOf(needle.text, text)) {
        const offset = Buffer.byteLength(text.slice(0, index))
        own.push({ where, offset, length: Buffer.byteLength(text.slice(index, index + length)), label: needle.label, allowed: needle.allowed === true, encoding: 'UTF-8' })
      }
    }
  }
  return [...findings, ...mostSpecific(own)]
}

/** Findings for a name (a file or zip entry name) that `where` stands for. */
export function scanName(name, where, needles) {
  const findings = []
  for (const needle of needles) {
    for (const [index, length] of matchesOf(needle.text, name)) {
      findings.push({ where: `${where} (name)`, offset: index, length, label: needle.label, allowed: needle.allowed === true, encoding: 'name' })
    }
  }
  return mostSpecific(findings)
}

/** One report line: place, offset, kind and encoding; never the matched text. */
export const formatFinding = (finding) => `${finding.where}: offset ${finding.offset}: ${finding.label} (${finding.encoding})`

// A zip starts with a local file header (or is an empty archive's end record).
const isZip = (buffer) => buffer.length >= 4 && buffer.readUInt32LE(0) === 0x04034b50

// Each entry of a zip: its name, then its content (zips inside are unpacked in turn).
function scanZip(buffer, where, needles, depth) {
  if (depth >= MAX_DEPTH) return [{ where, offset: 0, length: 0, label: 'container nested too deep to scan', allowed: false, encoding: 'zip' }]
  let entries
  try {
    entries = unzipSync(buffer)
  } catch {
    return [{ where, offset: 0, length: 0, label: 'unreadable zip', allowed: false, encoding: 'zip' }]
  }
  const findings = []
  for (const [name, content] of Object.entries(entries)) {
    const inner = `${where}!${name}`
    findings.push(...scanName(name, inner, needles))
    if (!name.endsWith('/')) findings.push(...scanBuffer(Buffer.from(content), inner, needles, depth + 1))
  }
  return findings
}

// A decoded payload, one level deeper (a data URI can hold a zip or more data URIs).
function scanNested(buffer, where, needles, depth) {
  if (depth >= MAX_DEPTH) return [{ where, offset: 0, length: 0, label: 'container nested too deep to scan', allowed: false, encoding: 'base64' }]
  return scanBuffer(buffer, where, needles, depth + 1)
}

/**
 * One finding per leak: a match lying inside a longer one (the user name inside the
 * cargo home, the home folder inside the repository root) is dropped for the longer,
 * more telling one; the same span found twice is kept once; a public name hides what it covers.
 */
function mostSpecific(findings) {
  // Public names take part as covering spans, then drop out of the result.
  const sorted = [...findings].sort((a, b) => b.length - a.length || a.offset - b.offset)
  const kept = []
  for (const finding of sorted) {
    const covered = kept.some(
      (other) => other.offset <= finding.offset && finding.offset + finding.length <= other.offset + other.length,
    )
    if (!covered) kept.push(finding)
  }
  return kept.filter((finding) => !finding.allowed).sort((a, b) => a.offset - b.offset)
}
