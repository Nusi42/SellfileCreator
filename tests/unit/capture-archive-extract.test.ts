import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, truncateSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { archivePathFor, extractCaptureArchive } from '../../scripts/test/capture-fixtures.mjs'

// The committed session whose archive ends in a way that used to abort the decompressor.
// Everyday runs reuse an already unpacked copy, so only this test extracts it every time.
const SESSION = 'session_260715_212027.627'

test('a committed capture archive extracts completely', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sfc-capture-'))
  try {
    await extractCaptureArchive(archivePathFor(SESSION), dir)
    const files = readdirSync(join(dir, SESSION), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    assert.equal(files.length, 13)
    // A file cut off in the middle would not parse.
    for (const file of files.filter((entry) => entry.name.endsWith('.json'))) {
      assert.doesNotThrow(() => JSON.parse(readFileSync(join(file.parentPath, file.name), 'utf8')), file.name)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a damaged capture archive is reported, not accepted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sfc-capture-'))
  try {
    const damaged = join(dir, 'damaged.tar.zst')
    copyFileSync(archivePathFor(SESSION), damaged)
    truncateSync(damaged, 300_000)
    await assert.rejects(extractCaptureArchive(damaged, dir))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
