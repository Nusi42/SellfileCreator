#!/usr/bin/env node
// Builds the native decision library (sfc_engine.dll) that ships in the release zip's
// dev/decision-dll folder (`npm run sfc-engine:build`).
//
// The build runs with this machine's folders remapped (scripts/tooling/lib/build-paths.mjs)
// so the DLL carries no absolute source or PDB paths of the build machine.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { cargoBuildEnv, REPO_ROOT } from './lib/build-paths.mjs'

// The one target the shipped DLL is built for.
const TARGET = 'x86_64-pc-windows-msvc'

const result = spawnSync(
  'cargo',
  ['build', '--release', '--manifest-path', path.join(REPO_ROOT, 'wasm', 'Cargo.toml'), '--target', TARGET, '-p', 'sfc_engine'],
  { cwd: REPO_ROOT, stdio: 'inherit', shell: false, env: cargoBuildEnv(TARGET) },
)
// Mirror cargo's outcome exactly so the release script sees the real status.
if (result.error) throw result.error
process.exit(result.status ?? 1)
