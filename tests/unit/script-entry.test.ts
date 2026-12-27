import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isScriptEntry } from '../../scripts/tooling/lib/script-entry.mjs'

// Tests run from the repo root (scripts/test/run-tests.mjs).
const folder = join(process.cwd(), 'scripts', 'test')
const script = join(folder, 'capture-fixtures.mjs')
const metaUrl = pathToFileURL(script).href

test('a script is the entry under its own path and through a linked folder', () => {
  assert.equal(isScriptEntry(metaUrl, script), true)
  const base = mkdtempSync(join(tmpdir(), 'sfc-link-'))
  const link = join(base, 'linked')
  // A junction needs no special rights on Windows; elsewhere the type is ignored.
  symlinkSync(folder, link, 'junction')
  try {
    assert.equal(isScriptEntry(metaUrl, join(link, 'capture-fixtures.mjs')), true)
  } finally {
    unlinkSync(link) // The link alone, never the folder it points to.
    rmSync(base, { recursive: true })
  }
})

test('an imported module is not the entry', () => {
  assert.equal(isScriptEntry(metaUrl, join(folder, 'gear-db-fixtures.mjs')), false)
  assert.equal(isScriptEntry(metaUrl, join(folder, 'no-such-script.mjs')), false)
})
