# Release Privacy (no build-machine details in shipped files)

Decision record: no file the project ships may reveal the computer it was built on. The release process enforces this; it does not depend on anyone's care.

## Context

Shipped means everything a user can download: the release zip (the single-file `SellfileCreator.html` with its inlined wasm, the decision DLL `dev/decision-dll/sfc_engine.dll`, docs, presets, generated sellfiles), the GitHub release text, and the `dist.web/` tree of a web deployment.

The builds embed build-machine paths unless told otherwise:

- **rustc** records absolute source paths in panic locations and debug info: the project's crates (the checkout), crates from the cargo registry (`~/.cargo/registry/...`) and the toolchain (`~/.rustup/toolchains/...`). This reaches both the wasm (base64-inlined into the page) and the DLL.
- **The MSVC linker** writes the absolute PDB path (in the target folder) into the DLL's debug directory.
- **Vite** would leak module paths through source maps; release builds have `sourcemap: false`.

A scan of v1.0.49 found the user name, cargo-registry, toolchain and checkout paths in both the DLL and the inlined wasm. The project has no C/C++ compiled into shipped output (the decision-DLL sample ships as source), no installer, and no `CARGO_MANIFEST_DIR` / `OUT_DIR` / `file!()` paths in shipped code (`CARGO_MANIFEST_DIR` is used only in an `sfc_engine` test).

## Decision

### Remap at build time

`scripts/tooling/lib/build-paths.mjs` is the one definition of the machine folders and their neutral names. `cargoBuildEnv(target)` works out the folders on the build machine every time (nothing absolute is committed). It returns the environment for a cargo build with `CARGO_ENCODED_RUSTFLAGS` set to the existing flags plus:

| Folder | Shipped as |
|---|---|
| home folder (fallback) | `/home` |
| `RUSTUP_HOME` (default `~/.rustup`) | `/rustup` |
| rust sysroot (`rustc --print sysroot`) | `/rustc` |
| `CARGO_HOME` (default `~/.cargo`) | `/cargo` |
| repository root | `/sfc` |
| target folder (`wasm/target` or `CARGO_TARGET_DIR`) | `/sfc/target` |

Each folder is passed as given, with junctions resolved (`realpath`), and on Windows with both drive-letter cases. rustc lets the last matching `--remap-path-prefix` win, so folders nested in others come later. For `*-windows-msvc` targets, `-Clink-arg=/PDBALTPATH:%_PDB%` reduces the PDB entry to the file name. With an explicit `--target` (all shipped builds use one), cargo does not pass these flags to build scripts and proc macros. Neither ships.

Every cargo build that makes shipped output goes through `cargoBuildEnv`: `scripts/tooling/build-rule-engine-wasm.mjs`, `scripts/tooling/build-rule-engine-dsim-wasm.mjs` and `scripts/tooling/build-sfc-engine.mjs` (`npm run sfc-engine:build`). A new shipped cargo build must use it too. Test and bench builds (`cargo test`, `sfc-engine:bench`) do not ship and keep the plain environment.

### Scan everything that ships

`scripts/tooling/check-release-privacy.mjs` (`npm run check:release-privacy -- <file-or-folder>...`) scans files and folders. Its matching core is `scripts/tooling/lib/release-privacy.mjs`:

- It reads every byte as single bytes (UTF-8, ASCII, binaries) and as UTF-16LE at both alignments. It decodes inlined base64 data URIs and unpacks zips, nested ones included.
- It searches for this machine's folders from `build-paths.mjs` (including the temp folder) with any separator spelling, `\`, `/` or escaped `\\`, case-insensitively. It also searches for the user name (`USERNAME`, `USER`, the home folder's last part) as a whole word. It also finds absolute `.cargo/registry` and `.rustup/toolchains` paths from any machine, Windows `X:\Users\<name>` paths, and both private pattern lists, the shared one and this repository's (see [Git Hooks and Repository Checks](build-and-tooling.md#git-hooks-and-repository-checks)).
- A finding inside a longer one is reported once, as the more specific kind: a user name inside the cargo home path counts as `cargo home`. The project's public identity (`PUBLIC_NAMES`: the GitHub account and author name) may ship and cancels the findings inside it.
- It reports place, byte offset and kind only, never the matched text. Exit code 0 means clean, 1 means findings, 2 means a usage error.

The release scripts call it through `Assert-ReleasePrivacy` (`scripts/release/release-common.ps1`) and stop on any finding:

- `release:win` / `release:win-dev`: the staged files before packing, then the finished zip.
- `release:web`: the `dist.web/` tree.
- `release:publish`: the zip and the release text, before anything is tagged, pushed or uploaded.

## Alternatives

- **Strip all debug info and symbols instead of remapping**: rejected. Panic location strings are data, not debug info, so they survive stripping.
- **Commit the remap flags in `wasm/.cargo/config.toml`**: rejected. The paths differ per machine, and committing them would publish the very paths being hidden.
- **Check by hand before publishing**: rejected. Leaks were found in releases that went through the manual zip check.

## Consequences

- Release builds show `/cargo/...`, `/rustc/...` and `/sfc/...` in panic locations instead of real paths.
- A release fails if anything shipped reveals the build machine, including user docs, presets or generated sellfiles. The fix is to remove the detail, never to skip the check.
- Earlier GitHub releases built before this rule do contain build-machine paths. The maintainer decides whether to replace them; the scanner does not change anything published.
