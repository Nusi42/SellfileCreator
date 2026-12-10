/* eslint import/no-unused-modules: off */
// Build-machine path remapping (scripts/tooling/lib/build-paths.mjs). Neutral paths
// only — never a real machine's folders or user name.
import { strict as assert } from 'node:assert'
import path from 'node:path'
import test from 'node:test'
import {
  encodedRustflags,
  machinePaths,
  pathVariants,
  remapFlags,
  targetFlags,
} from '../../scripts/tooling/lib/build-paths.mjs'

// A neutral Windows machine: home, checkout and toolchain under made-up folders.
const identity = (folder: string) => folder
const machine = () =>
  machinePaths({
    env: { USERNAME: 'dev' },
    home: 'C:\\home\\dev',
    repoRoot: 'C:\\work\\project',
    sysroot: 'C:\\home\\dev\\.rustup\\toolchains\\stable',
    tempDir: 'C:\\home\\dev\\tmp',
    realpath: identity,
  })

test('machine folders default cargo, rustup and target folders from home and checkout', () => {
  const { folders, userNames } = machine()
  assert.ok(folders.cargoHome.includes(path.join('C:\\home\\dev', '.cargo')))
  assert.ok(folders.rustupHome.includes(path.join('C:\\home\\dev', '.rustup')))
  assert.ok(folders.targetDir.includes(path.join('C:\\work\\project', 'wasm', 'target')))
  assert.deepEqual(userNames, ['dev'])
})

test('explicit CARGO_HOME, RUSTUP_HOME and CARGO_TARGET_DIR win over the defaults', () => {
  const { folders } = machinePaths({
    env: { CARGO_HOME: 'D:\\cargo', RUSTUP_HOME: 'D:\\rustup', CARGO_TARGET_DIR: 'D:\\out' },
    home: '/home/dev',
    repoRoot: '/work/project',
    sysroot: undefined,
    tempDir: undefined,
    realpath: identity,
  })
  assert.ok(folders.cargoHome.includes('D:\\cargo'))
  assert.ok(folders.rustupHome.includes('D:\\rustup'))
  assert.ok(folders.targetDir.includes('D:\\out'))
  assert.deepEqual(folders.sysroot, [])
})

test('path variants add the resolved junction and both drive-letter cases, without trailing separators', () => {
  const variants = pathVariants('C:\\link\\project\\', (folder) => folder.replace('C:\\link', 'C:\\work'))
  assert.deepEqual(variants.sort(), ['C:\\link\\project', 'C:\\work\\project', 'c:\\link\\project', 'c:\\work\\project'].sort())
  assert.deepEqual(pathVariants('/home/dev', identity), ['/home/dev'])
  assert.deepEqual(pathVariants(undefined, identity), [])
})

test('remap flags go broad to narrow (rustc lets the last match win) and never remap the temp folder', () => {
  const flags = remapFlags({
    home: ['/home/dev'],
    temp: ['/tmp'],
    cargoHome: ['/home/dev/.cargo'],
    repoRoot: ['/work/project'],
    targetDir: ['/work/project/wasm/target'],
  })
  assert.deepEqual(flags, [
    '--remap-path-prefix=/home/dev=/home',
    '--remap-path-prefix=/home/dev/.cargo=/cargo',
    '--remap-path-prefix=/work/project=/sfc',
    '--remap-path-prefix=/work/project/wasm/target=/sfc/target',
  ])
})

test('the MSVC target hides the PDB path; other targets get no linker flags', () => {
  assert.deepEqual(targetFlags('x86_64-pc-windows-msvc'), ['-Clink-arg=/PDBALTPATH:%_PDB%'])
  assert.deepEqual(targetFlags('wasm32-unknown-unknown'), [])
  assert.deepEqual(targetFlags(undefined), [])
})

test('encoded rustflags keep the flags already set', () => {
  const add = ['--remap-path-prefix=/a=/b']
  assert.equal(encodedRustflags({}, add), '--remap-path-prefix=/a=/b')
  // CARGO_ENCODED_RUSTFLAGS is 0x1f-separated and may hold spaces inside one flag.
  assert.equal(
    encodedRustflags({ CARGO_ENCODED_RUSTFLAGS: '-Cfoo=a b\x1f-Cbar' }, add),
    '-Cfoo=a b\x1f-Cbar\x1f--remap-path-prefix=/a=/b',
  )
  // RUSTFLAGS would be ignored once the encoded variable is set, so it is carried over.
  assert.equal(encodedRustflags({ RUSTFLAGS: ' -Cfoo  -Cbar ' }, add), '-Cfoo\x1f-Cbar\x1f--remap-path-prefix=/a=/b')
})

test('the remapping built for a machine covers every remapped folder', () => {
  const flags = remapFlags(machine().folders)
  for (const neutral of ['/home', '/rustup', '/rustc', '/cargo', '/sfc', '/sfc/target']) {
    assert.ok(flags.some((flag) => flag.endsWith(`=${neutral}`)), neutral)
  }
  assert.ok(!flags.some((flag) => flag.includes('tmp')))
})
