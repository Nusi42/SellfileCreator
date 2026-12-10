/* eslint import/no-unused-modules: off */
// Release privacy scanner core (scripts/tooling/lib/release-privacy.mjs). Neutral paths
// and synthetic patterns only — never a real machine's folders, user name or private list.
import { strict as assert } from 'node:assert'
import test from 'node:test'
import { strToU8, zipSync } from 'fflate'
import type { MachinePaths } from '../../scripts/tooling/lib/build-paths.mjs'
import { base64Forms, matchersFrom } from '../../scripts/tooling/lib/private-patterns.mjs'
import { formatFinding, needlesFor, publicNamesOf, scanBuffer, scanName } from '../../scripts/tooling/lib/release-privacy.mjs'

// A neutral machine: user `dev`, checkout C:\work\project, cargo home in the home folder.
const MACHINE: MachinePaths = {
  folders: {
    home: ['C:\\home\\dev'],
    temp: [],
    rustupHome: [],
    sysroot: [],
    cargoHome: ['C:\\home\\dev\\.cargo'],
    repoRoot: ['C:\\work\\project'],
    targetDir: ['C:\\work\\project\\wasm\\target'],
  },
  userNames: ['dev'],
}
const needles = needlesFor(MACHINE, matchersFrom('Jane Example\n'), ['Dev\u32B7'])
// The kinds found in one buffer, in offset order.
const labels = (buffer: Buffer) => scanBuffer(buffer, 'f', needles).map((finding) => finding.label)

test('finds a machine folder in UTF-8 bytes, with its byte offset', () => {
  const findings = scanBuffer(Buffer.from('panic at C:\\work\\project\\src\\lib.rs'), 'f', needles)
  assert.deepEqual(findings.map((f) => [f.label, f.offset, f.encoding]), [['repository root', 9, 'UTF-8']])
})

test('matches any separator spelling, case-insensitively (escaped JSON, forward slashes)', () => {
  assert.deepEqual(labels(Buffer.from('"c:\\\\WORK\\\\project\\\\x"')), ['repository root'])
  assert.deepEqual(labels(Buffer.from('C:/work/project/x')), ['repository root'])
})

test('reports the most specific folder only (target inside the checkout, user inside home)', () => {
  assert.deepEqual(labels(Buffer.from('C:\\work\\project\\wasm\\target\\release')), ['target folder'])
  assert.deepEqual(labels(Buffer.from('C:\\home\\dev\\notes')), ['home folder'])
})

test('finds UTF-16LE text at both byte alignments', () => {
  const wide = Buffer.from('C:\\work\\project', 'utf16le')
  const even = scanBuffer(Buffer.concat([Buffer.from([0, 0]), wide]), 'f', needles)
  assert.deepEqual(even.map((f) => [f.label, f.offset, f.encoding]), [['repository root', 2, 'UTF-16LE']])
  // An odd prefix (and an odd total length) must neither hide the text nor crash the decoder.
  const odd = scanBuffer(Buffer.concat([Buffer.from([7]), wide, Buffer.from([7, 7])]), 'f', needles)
  assert.deepEqual(odd.map((f) => [f.label, f.offset, f.encoding]), [['repository root', 1, 'UTF-16LE']])
})

test('finds text inside a zip, a zip in a zip, and entry names', () => {
  const inner = zipSync({ 'lib.txt': strToU8('at C:\\work\\project\\lib.rs') })
  const outer = Buffer.from(zipSync({ 'readme.txt': strToU8('clean'), 'nested/inner.zip': inner, 'dev/name.txt': strToU8('') }))
  const findings = scanBuffer(outer, 'r.zip', needles)
  // Entry order follows the archive; compare as a set.
  assert.deepEqual(findings.map((f) => [f.where, f.label]).sort(), [
    ['r.zip!dev/name.txt (name)', 'user name'],
    ['r.zip!nested/inner.zip!lib.txt', 'repository root'],
  ])
})

test('decodes inlined base64 data URIs (the wasm in the release page)', () => {
  const payload = Buffer.from(`${'\0'.repeat(80)}C:\\home\\dev\\.cargo\\registry\\src`).toString('base64')
  const findings = scanBuffer(Buffer.from(`x="data:application/wasm;base64,${payload}"`), 'page.html', needles)
  assert.deepEqual(findings.map((f) => f.label).sort(), ['cargo home', 'cargo registry path'])
  assert.ok(findings.every((f) => f.where.startsWith('page.html#data-uri@')))
})

test('the user name counts as a whole word only, and not inside a public name', () => {
  assert.deepEqual(labels(Buffer.from('a developer of devices')), [])
  assert.deepEqual(labels(Buffer.from('built by dev.')), ['user name'])
  assert.deepEqual(labels(Buffer.from('Made by Dev\u32B7')), [])
})

test('finds absolute cargo-registry and rustup paths of any machine, not remapped ones', () => {
  assert.deepEqual(labels(Buffer.from('/home/runner/.cargo/registry/src/x')), ['cargo registry path'])
  assert.deepEqual(labels(Buffer.from('D:\\rust\\.rustup\\toolchains\\stable')), ['rustup toolchain path'])
  assert.deepEqual(labels(Buffer.from('/cargo\\registry\\src\\x /rustc/abc/library')), [])
})

test('finds private patterns', () => {
  assert.deepEqual(labels(Buffer.from('by jane example')), ['private pattern private-patterns.txt:1'])
})

test('reports place, offset and kind only, never the matched text', () => {
  const findings = [
    ...scanBuffer(Buffer.from('C:\\work\\project and dev and Jane Example'), 'f', needles),
    ...scanName('dev/x', 'd/dev/x', needles),
  ]
  assert.ok(findings.length >= 3)
  for (const line of findings.map(formatFinding)) {
    assert.match(line, /: offset \d+: /)
    assert.ok(!/work|project|Jane/i.test(line), line)
  }
})

test('public names come from the repository URL: the account and its enclosed-number form', () => {
  assert.deepEqual(publicNamesOf('https://github.com/Dev42/Project'), ['Dev42', 'Dev\u32B7'])
  assert.deepEqual(publicNamesOf('https://github.com/Dev25/Project'), ['Dev25', 'Dev\u3255'])
  assert.deepEqual(publicNamesOf('https://github.com/dev/Project'), ['dev'])
  assert.deepEqual(publicNamesOf(undefined), [])
})

test('a data URI payload is searched decoded only, not for chance base64 forms in its text', () => {
  // The payload text holds the base64 form of the private literal; its decoded bytes do not.
  const form = base64Forms('Jane Example')[0] ?? ''
  // One extra character shifts the form off its 4-character grid, so it decodes to other bytes.
  const body = `${'A'.repeat(65)}${form}`
  const payload = body + 'A'.repeat(4 - (body.length % 4)) + 'A'.repeat(64)
  assert.deepEqual(labels(Buffer.from(`x="data:application/wasm;base64,${payload}"`)), [])
})

test('an allow line of the private list cancels the release findings inside it', () => {
  const allowing = needlesFor(MACHINE, matchersFrom('Jane Example\n!Jane Example Public\n'), [])
  assert.deepEqual(scanBuffer(Buffer.from('by Jane Example Public'), 'f', allowing), [])
  assert.equal(scanBuffer(Buffer.from('by Jane Example'), 'f', allowing).length, 1)
})
