#!/usr/bin/env node
/**
 * check-release-privacy — refuses shipped files that reveal the build machine.
 *
 *   node scripts/tooling/check-release-privacy.mjs <file-or-folder>...
 *   npm run check:release-privacy -- <file-or-folder>...
 *
 * Scans every file (folders recursively, zips unpacked, inlined data URIs decoded) for
 * this machine's home folder, user name, repository root, cargo and rustup homes, rust
 * toolchain, target and temp folders, absolute cargo-registry / rustup paths, and the
 * private patterns, shared and this repository's (matching core:
 * scripts/tooling/lib/release-privacy.mjs). The release scripts run it on everything they ship and stop on any finding. Exit codes: 0 clean,
 * 1 findings, 2 usage error. Output names place, offset and kind only, never the value.
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { detectMachinePaths } from './lib/build-paths.mjs'
import { loadMatchers, patternsPaths } from './lib/private-patterns.mjs'
import { formatFinding, needlesFor, scanBuffer, scanName } from './lib/release-privacy.mjs'

const targets = process.argv.slice(2)
if (targets.length === 0) {
  console.error('usage: check-release-privacy <file-or-folder>...')
  process.exit(2)
}

// What to look for: this machine's values plus both private lists (those that exist).
const needles = needlesFor(detectMachinePaths(process.env, { sysrootOptional: true }), loadMatchers(patternsPaths()) ?? [])

// Every file below a folder, as paths relative to it (sorted for a stable report).
const filesBelow = (dir, prefix = '') =>
  fs
    .readdirSync(path.join(dir, prefix), { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      return entry.isDirectory() ? filesBelow(dir, relative) : [relative]
    })

const findings = []
let scanned = 0
for (const target of targets) {
  if (!fs.existsSync(target)) {
    console.error(`check-release-privacy: not found: ${path.basename(target)}`)
    process.exit(2)
  }
  // Report places relative to the argument's own name: the full path is the machine's.
  const label = path.basename(path.resolve(target))
  const isDir = fs.statSync(target).isDirectory()
  for (const relative of isDir ? filesBelow(target) : ['']) {
    const where = relative === '' ? label : `${label}/${relative}`
    if (relative !== '') findings.push(...scanName(relative, where, needles))
    findings.push(...scanBuffer(fs.readFileSync(isDir ? path.join(target, relative) : target), where, needles))
    scanned++
  }
}

for (const finding of findings) console.error(formatFinding(finding))
if (findings.length > 0) {
  console.error(`check-release-privacy: ${findings.length} finding(s) in ${scanned} file(s); shipped files must not reveal the build machine`)
  process.exit(1)
}
console.log(`check-release-privacy: ${scanned} file(s) clean`)
