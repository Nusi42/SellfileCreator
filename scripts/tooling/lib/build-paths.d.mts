/**
 * Type surface of build-paths.mjs for TS consumers (unit tests). Keep in sync with
 * the runtime exports.
 */
export type FolderKind = 'home' | 'temp' | 'rustupHome' | 'sysroot' | 'cargoHome' | 'repoRoot' | 'targetDir'
export interface MachineFolder {
  kind: FolderKind
  /** Kind of finding the scanner reports for this folder. */
  label: string
  /** What a shipped build shows instead; null = searched for, never remapped. */
  neutral: string | null
}
export interface MachinePaths {
  folders: Record<FolderKind, string[]>
  userNames: string[]
}
export interface MachinePathsInput {
  env: Record<string, string | undefined>
  home: string
  repoRoot: string
  sysroot: string | undefined
  tempDir: string | undefined
  realpath?: (folder: string) => string | undefined
}
export declare const REPO_ROOT: string
export declare const MACHINE_FOLDERS: readonly MachineFolder[]
export declare function targetDirOf(repoRoot: string): string
export declare function pathVariants(folder: string | undefined, realpath?: (folder: string) => string | undefined): string[]
export declare function machinePaths(input: MachinePathsInput): MachinePaths
export declare function remapFlags(folders: Partial<Record<FolderKind, string[]>>): string[]
export declare function targetFlags(target: string | undefined): string[]
export declare function encodedRustflags(env: Record<string, string | undefined>, flags: string[]): string
export declare function detectSysroot(env?: Record<string, string | undefined>): string
export declare function detectMachinePaths(
  env?: Record<string, string | undefined>,
  options?: { sysrootOptional?: boolean },
): MachinePaths
export declare function cargoBuildEnv(
  target: string,
  env?: Record<string, string | undefined>,
): Record<string, string | undefined>
