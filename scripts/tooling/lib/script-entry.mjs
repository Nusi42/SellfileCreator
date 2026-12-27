/**
 * Tells a script that was started directly from one that was imported as a library.
 */
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

/**
 * Is the module behind `metaUrl` (its `import.meta.url`) the script Node was started with?
 * Node resolves links in `import.meta.url` but leaves `process.argv[1]` as typed, so both go
 * through realpath: compared as they are, a script started through a linked folder does
 * nothing and still exits 0.
 */
export function isScriptEntry(metaUrl, startedPath = process.argv[1]) {
  // No script file at all: `node -e`, the REPL.
  if (startedPath === undefined || !fs.existsSync(startedPath)) return false
  return fs.realpathSync.native(startedPath) === fs.realpathSync.native(fileURLToPath(metaUrl))
}
