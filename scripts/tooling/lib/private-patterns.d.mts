/**
 * Type surface of private-patterns.mjs for TS consumers (unit tests). Keep in sync with
 * the runtime exports.
 */
export interface Matcher {
  regex: RegExp
  /** 1-based line of the patterns file the matcher comes from. */
  line: number
  /** The patterns file, as findings name it (`~/...` below the home folder). */
  source: string
  /** A pattern of the file, the base64 form of a literal one, or an allow pattern (`!` line, or its base64 forms). */
  kind: 'pattern' | 'base64' | 'allow'
}
export interface Finding {
  line: number
  column: number
  /** The matched text, masked (first character + asterisks). */
  masked: string
  matcher: Matcher
}
export declare const PATTERNS_ENV: string
export declare const MIN_ENCODED_LENGTH: number
export declare const PATTERN_FOLDERS: readonly string[]
export declare const patternsPaths: (env?: Record<string, string | undefined>, home?: string) => string[]
export declare function sourceName(file: string, home?: string): string
export declare function loadMatchers(files: string | readonly string[]): Matcher[] | undefined
export declare function matchersFrom(text: string, source?: string, seen?: Set<string>): Matcher[]
export declare const patternPlace: (matcher: Matcher) => string
export declare const matcherLabel: (matcher: Matcher) => string
export declare const escapeRegExp: (text: string) => string
export declare function literalOf(source: string): string | undefined
export declare function base64Forms(literal: string): string[]
export declare function scanText(text: string, matchers: readonly Matcher[]): Finding[]
export declare const mask: (text: string) => string
export declare function maskAll(text: string, matchers: readonly Matcher[]): string
export declare function describe(where: string, finding: Finding): string
export declare const PUSH_LOG_FORMAT: string
export declare function pushSections(log: string): Array<{ where: string; text: string }>
