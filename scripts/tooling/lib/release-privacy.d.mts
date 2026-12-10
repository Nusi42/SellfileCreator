/**
 * Type surface of release-privacy.mjs for TS consumers (unit tests). Keep in sync with
 * the runtime exports.
 */
import type { MachinePaths } from './build-paths.mjs'
import type { Matcher } from './private-patterns.mjs'

export interface Needle {
  label: string
  /** Pattern for the single-byte view (UTF-8 bytes as latin1 characters). */
  bytes: RegExp
  /** Pattern for decoded text (UTF-16LE, UTF-8, names). */
  text: RegExp
  /** Also searched in the UTF-8 decoding. */
  utf8?: boolean
  /** A public name: cancels the findings inside it, never reported. */
  allowed?: boolean
}
export interface PrivacyFinding {
  /** File, zip entry (`zip!entry`) or data URI (`file#data-uri@offset`) of the finding. */
  where: string
  /** Byte offset within `where` (character offset for names). */
  offset: number
  length: number
  /** Kind of finding; never the matched text. */
  label: string
  allowed: boolean
  encoding: 'UTF-8' | 'UTF-16LE' | 'name' | 'zip' | 'base64'
}
export declare const MAX_DEPTH: number
export declare const STRUCTURAL_NEEDLES: readonly { label: string; regex: RegExp }[]
export declare const PUBLIC_NAMES: readonly string[]
export declare function publicNamesOf(repositoryUrl: string | undefined): string[]
export declare function needlesFor(machine: MachinePaths, privateMatchers?: Matcher[], publicNames?: readonly string[]): Needle[]
export declare function scanBuffer(buffer: Buffer, where: string, needles: Needle[], depth?: number): PrivacyFinding[]
export declare function scanName(name: string, where: string, needles: Needle[]): PrivacyFinding[]
export declare function formatFinding(finding: PrivacyFinding): string
