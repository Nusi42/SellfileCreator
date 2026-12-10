/**
 * build-paths — the build machine's own folders, and how shipped builds hide them.
 *
 * rustc embeds absolute source paths (panic locations, debug info) of the project's
 * crates, the cargo registry and the toolchain, and the MSVC linker records the absolute
 * PDB path in a DLL's debug directory. Every command that produces shipped output builds
 * through `cargoBuildEnv`, which remaps those folders to neutral names at build time
 * (nothing absolute is ever committed). The release privacy scanner
 * (scripts/tooling/check-release-privacy.mjs) searches shipped files for the same
 * folders, so both sides share the one definition below.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

/** The repository root (this file lives in scripts/tooling/lib). */
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

/**
 * The machine folders, in remap order: rustc lets the LAST matching
 * --remap-path-prefix win, so broader folders come first and the folders nested in
 * them (cargo home in the home folder, target in the repository) come later.
 * `neutral` is what a shipped build shows instead; `null` = searched for, never remapped.
 */
export const MACHINE_FOLDERS = [
  { kind: 'home', label: 'home folder', neutral: '/home' },
  { kind: 'temp', label: 'temp folder', neutral: null },
  { kind: 'rustupHome', label: 'rustup home', neutral: '/rustup' },
  { kind: 'sysroot', label: 'rust toolchain', neutral: '/rustc' },
  { kind: 'cargoHome', label: 'cargo home', neutral: '/cargo' },
  { kind: 'repoRoot', label: 'repository root', neutral: '/sfc' },
  { kind: 'targetDir', label: 'target folder', neutral: '/sfc/target' },
]

/** The cargo target folder of the wasm workspace (all shipped crates build there). */
export const targetDirOf = (repoRoot) => path.join(repoRoot, 'wasm', 'target')

/**
 * The spellings of one folder that a build can record: as given, through junctions
 * resolved (`realpath`), and on Windows with either drive-letter case. Deduplicated.
 */
export function pathVariants(folder, realpath = safeRealpath) {
  if (!folder) return []
  const forms = new Set()
  for (const base of [folder, realpath(folder)]) {
    if (!base) continue
    const trimmed = base.replace(/[\\/]+$/, '')
    forms.add(trimmed)
    // A Windows drive letter can arrive in either case (cwd vs. environment).
    const drive = /^([A-Za-z]):/.exec(trimmed)
    if (drive) {
      forms.add(drive[1].toUpperCase() + trimmed.slice(1))
      forms.add(drive[1].toLowerCase() + trimmed.slice(1))
    }
  }
  return [...forms].filter((form) => form !== '')
}

/**
 * The machine's folders and user names, from plain inputs (so tests can pass neutral
 * paths): `{ folders: { [kind]: string[] }, userNames: string[] }`.
 */
export function machinePaths({ env, home, repoRoot, sysroot, tempDir, realpath = safeRealpath }) {
  const cargoHome = env.CARGO_HOME || path.join(home, '.cargo')
  const rustupHome = env.RUSTUP_HOME || path.join(home, '.rustup')
  const raw = {
    home,
    temp: tempDir,
    rustupHome,
    sysroot,
    cargoHome,
    repoRoot,
    targetDir: env.CARGO_TARGET_DIR || targetDirOf(repoRoot),
  }
  const folders = {}
  for (const { kind } of MACHINE_FOLDERS) folders[kind] = pathVariants(raw[kind], realpath)
  // The account name as the environment knows it and as the home folder spells it.
  const names = [env.USERNAME, env.USER, path.basename(home ?? '')]
  const userNames = [...new Set(names.filter((name) => name && name.length > 1).map((name) => name.toLowerCase()))]
  return { folders, userNames }
}

/** The --remap-path-prefix flags that replace every remapped machine folder with its neutral name. */
export function remapFlags(folders) {
  const flags = []
  for (const { kind, neutral } of MACHINE_FOLDERS) {
    if (neutral === null) continue
    for (const form of folders[kind] ?? []) flags.push(`--remap-path-prefix=${form}=${neutral}`)
  }
  return flags
}

/**
 * Extra flags for one target: the MSVC linker otherwise records the absolute PDB path
 * in the DLL's debug directory; `%_PDB%` keeps only the file name.
 */
export const targetFlags = (target) => (/-windows-msvc$/.test(target ?? '') ? ['-Clink-arg=/PDBALTPATH:%_PDB%'] : [])

/**
 * CARGO_ENCODED_RUSTFLAGS (0x1f-separated) with `flags` appended to the flags the
 * caller already set. CARGO_ENCODED_RUSTFLAGS overrides RUSTFLAGS and config rustflags,
 * so an existing RUSTFLAGS is carried over. (The workspace config sets no rustflags.)
 */
export function encodedRustflags(env, flags) {
  const existing = env.CARGO_ENCODED_RUSTFLAGS
    ? env.CARGO_ENCODED_RUSTFLAGS.split('\x1f')
    : (env.RUSTFLAGS ?? '').trim().split(/\s+/)
  return [...existing, ...flags].filter((flag) => flag !== '').join('\x1f')
}

/**
 * The toolchain folder of the active rustc (`rustc --print sysroot`). Throws when rustc
 * cannot be run: a shipped build must not silently go without its remapping.
 */
export function detectSysroot(env = process.env) {
  const cargoHome = env.CARGO_HOME || path.join(os.homedir(), '.cargo')
  const exe = process.platform === 'win32' ? '.exe' : ''
  for (const rustc of ['rustc', path.join(cargoHome, 'bin', `rustc${exe}`)]) {
    const probe = spawnSync(rustc, ['--print', 'sysroot'], { encoding: 'utf8', shell: false, env })
    if (probe.status === 0 && probe.stdout.trim() !== '') return probe.stdout.trim()
  }
  throw new Error('build-paths: `rustc --print sysroot` failed; install Rust via rustup')
}

/**
 * This machine's folders and user names (see machinePaths). The scanner passes
 * `sysrootOptional` so it still runs where no Rust toolchain is installed.
 */
export function detectMachinePaths(env = process.env, { sysrootOptional = false } = {}) {
  let sysroot
  try {
    sysroot = detectSysroot(env)
  } catch (error) {
    if (!sysrootOptional) throw error
  }
  return machinePaths({ env, home: os.homedir(), repoRoot: REPO_ROOT, sysroot, tempDir: os.tmpdir() })
}

/**
 * The environment for a cargo build whose output ships: the caller's environment plus
 * the remapping of this machine's folders (and the target's linker flags).
 * Flags reach every crate built for `target`; with an explicit --target, cargo keeps
 * them away from build scripts and proc macros, which never ship.
 */
export function cargoBuildEnv(target, env = process.env) {
  const { folders } = detectMachinePaths(env)
  return { ...env, CARGO_ENCODED_RUSTFLAGS: encodedRustflags(env, [...remapFlags(folders), ...targetFlags(target)]) }
}

// realpath that tolerates missing folders (a test path, an unset temp folder).
function safeRealpath(folder) {
  try {
    return fs.realpathSync.native(folder)
  } catch {
    return undefined
  }
}
