import { stableSerialize } from './stableSerialize'
import { isAccessorySlot, ACCESSORY_SLOT_IDS } from './gearInspectorDomain'
import { normalizeGearInspectorSortWeight, GEAR_INSPECTOR_SORT_WEIGHT_DEFAULT } from './gearInspectorSort'
import { substatNormalizedContribution, mainStatRankRatio, unselectedSubstatEpsilonBonus } from './substatRollNormalization'
import { retainAllowedSubstats, substatMatchesMainVariant } from './statCompatibility'
import type { GearInspectorPreviewRow } from '../types/gearInspectorPreview'
import type {
  ArtifactSetId,
  ArtifactTypeId,
  FactionId,
  LevelMilestone,
  RankValue,
  StatVariant,
} from './types'
import {
  ALLOWED_MAIN_BY_SLOT,
  PREFERRED_ARTIFACT_TYPE_ORDER,
  RankCode,
  RarityCode,
  StatVariant as StatVariantEnum,
  artifactTypeNames,
  compareArtifactSets,
  compareArtifactTypes,
  factionNames,
  findArtifactSetIdByName,
  foldSetName,
  getArtifactFixedSetIds,
  getArtifactVariableSetIds,
  getAccessorySlotsCompatibleSetIds,
  rarityNames,
  variantFromLabel,
} from './types'
import { resolveAutoRarityCode } from './hsfBuilder'
import type { BuilderRecipe, SellfileExportMode } from './hsfBuilder'
import type { HsfRuleWithRecipe } from './merge'
import type { NormalizedGearArtifact } from './importers/gearDbNormalizer'
import type { Metaset } from './metasets'
import { normalizeRecipeName } from './ruleRecipeIndex'
import type { ArtifactSetSelectionEntry } from './gearSets/selection'
import type { SafeguardWasmCountMode } from './wasm/generated/rust-types/SafeguardWasmCountMode'
import { normalizeArtifactSetSelections, splitArtifactSetSelections } from './gearSets/selection'
import { normalizeTagList } from './tagHelpers'
import { isIgnoredBySafeguards } from './recipeFlags'
import type { NameAppearance } from './nameAppearance'
import { readAppearanceFromRecord } from './nameAppearance'
import type {
  ImprovementChanceWasmEntry,
  WasmArtifactStoreInput,
  WasmArtifactStoreRow,
  WasmImprovementChanceInput,
  WasmRuleEngineEvaluateOptions,
  WasmSafeguardCandidateInput,
  WasmSafeguardCollectRowInput,
} from './wasm/wasmRuleEngine'
import {
  collectAndComputeSafeguardProtectionWithLoadedWasm,
  collectSafeguardCandidatesWithLoadedWasm,
  computeSafeguardProtectionWithLoadedWasm,
  computeImprovementChanceWithLoadedWasm,
  evaluateAndCollectSafeguardProtectionWithLoadedWasm,
  storeArtifactRowsWithLoadedWasm,
  getSafeguardGroupKeyWithLoadedWasm,
  getSafeguardItemKeyWithLoadedWasm,
  getSafeguardCountKeyWithLoadedWasm,
  hashSafeguardCombinationWithLoadedWasm,
  normalizeSafeguardExpectedBucketDomainWithLoadedWasm,
  resolveSafeguardRulesWithMetasetsWithLoadedWasm,
  sortSafeguardCombinationWithLoadedWasm,
  sortSafeguardSubstatsWithLoadedWasm,
  scoreSafeguardCandidatesWithLoadedWasm,
  // toWasmTestItem SSOT moved here; re-exported below for downstream consumers.
  toWasmTestItem,
} from './wasm/wasmRuleEngine'
import type { WasmEvaluateAndCollectSnapshot, SafeguardWasmArtifactIn } from './wasm/wasmRuleEngine'
export { ensureWasmRuleEngineReady } from './wasm/wasmRuleEngine'
import {
  SAFEGUARD_ACTIVATION_ANTICIPATE_GAPS,
  SAFEGUARD_ACTIVATION_ANTICIPATE_IMPROVEMENTS,
  SAFEGUARD_ACTIVATION_OFF,
  SAFEGUARD_ACTIVATION_PROTECT_EXISTING,
  SAFEGUARD_DEFAULT_COUNT_MODE_PER_FACTION,
  SAFEGUARD_DEFAULT_COUNT_MODE_PER_MAIN_STAT,
  SAFEGUARD_DEFAULT_COUNT_MODE_PER_RULE,
  SAFEGUARD_DEFAULT_COUNT_MODE_PER_SET,
  SAFEGUARD_DEFAULT_COUNT_MODE_PER_SLOT,
  SAFEGUARD_DEFAULT_IGNORE_EQUIPPED_IN_COLLECTION as SAFEGUARD_DEFAULT_IGNORE_EQUIPPED_IN_COLLECTION_CONST,
  SAFEGUARD_DEFAULT_IGNORE_EQUIPPED_IN_VAULT as SAFEGUARD_DEFAULT_IGNORE_EQUIPPED_IN_VAULT_CONST,
  SAFEGUARD_DEFAULT_IGNORE_PREVIOUS_SAFEGUARDS as SAFEGUARD_DEFAULT_IGNORE_PREVIOUS_SAFEGUARDS_CONST,
  SAFEGUARD_WEIGHT_DEFAULT,
  SAFEGUARD_MAIN_STAT_RANK_WEIGHT,
  SAFEGUARD_MAIN_STAT_RANK_WEIGHT_FACTOR_DEFAULT,
  SAFEGUARD_MAIN_STAT_RANK_WEIGHT_FACTOR_MIN,
  SAFEGUARD_MAIN_STAT_RANK_WEIGHT_FACTOR_MAX,
  SAFEGUARD_MAIN_STAT_RANK_WEIGHT_FACTOR_STEP,
  SAFEGUARD_SUBSTAT_ALL,
  SAFEGUARD_SUBSTAT_PER_SUBSTAT,
  RANK_VALUE_MAX,
  RANK_VALUE_MIN,
  SFC_SAFEGUARD_FIELD_REQUIRED_COUNT_BY_SET,
} from './generated/domainConstants'

// Cache faction IDs for placeholder enumeration (skip the 0 "any" sentinel).
const ALL_FACTION_IDS = Object.freeze(
  Object.keys(factionNames)
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value) && value > 0)
    .sort((a, b) => a - b)
    .map((value) => value as FactionId),
)

export const buildIgnoreSafeguardRecipeIndices = (recipes: readonly BuilderRecipe[]): ReadonlySet<number> => {
  // Track indices so we can skip only flagged recipes during detection.
  const ignored = new Set<number>()
  // Maintain index alignment with rule-building recipe order.
  for (let idx = 0; idx < recipes.length; idx += 1) {
    // Only add when the recipe opts out of safeguard coverage.
    if (isIgnoredBySafeguards(recipes[idx])) {
      ignored.add(idx)
    }
  }
  // Return the set so callers can reuse it across scans.
  return ignored
}

export type SafeguardCombination = {
  slots: ArtifactTypeId[]
  sets: ArtifactSetSelectionEntry[]
  metaSetNames: string[]
  ranks: RankValue[]
  rarities: RankValue[]
  mainStats: StatVariant[]
  factions: FactionId[]
}

// Count mode decides whether the required total is per rule or enforced per set/faction/main tuple.
// Pure alias of the ts-rs generated Rust wire type (the five booleans are plain, unbranded
// scalars, so unlike the other detection mirrors there is nothing to narrow) — one shape
// definition, and Rust-side field changes surface as TS compile errors at every consumer.
export type SafeguardRuleCountMode = SafeguardWasmCountMode

// Re-export the tunable main-stat rank factor bounds so rule-seeding callers (App draft,
// tutorials, factory defaults) import them from the same module as the other rule defaults.
export {
  SAFEGUARD_MAIN_STAT_RANK_WEIGHT_FACTOR_DEFAULT,
  SAFEGUARD_MAIN_STAT_RANK_WEIGHT_FACTOR_MIN,
  SAFEGUARD_MAIN_STAT_RANK_WEIGHT_FACTOR_MAX,
  SAFEGUARD_MAIN_STAT_RANK_WEIGHT_FACTOR_STEP,
} from './generated/domainConstants'

// Mirrors the default scope-chip state (slot+set+faction+main) so SFC imports and tutorials stay aligned.
export const SAFEGUARD_DEFAULT_COUNT_MODE: SafeguardRuleCountMode = {
  perRule: SAFEGUARD_DEFAULT_COUNT_MODE_PER_RULE,
  perSet: SAFEGUARD_DEFAULT_COUNT_MODE_PER_SET,
  perFaction: SAFEGUARD_DEFAULT_COUNT_MODE_PER_FACTION,
  perMainStat: SAFEGUARD_DEFAULT_COUNT_MODE_PER_MAIN_STAT,
  perSlot: SAFEGUARD_DEFAULT_COUNT_MODE_PER_SLOT,
}

/**
 * Bounds on a required count, for the rule's own quota and for a group's. One definition so the
 * JS clamp and the number field's DOM `max` can never disagree — a larger `max` would let the
 * input accept a value the commit silently rewrites. The note DSL's `count =` override resolves
 * to the same field and re-exports these as its own apply-side clamp.
 */
export const SAFEGUARD_REQUIRED_COUNT_MIN = 1
export const SAFEGUARD_REQUIRED_COUNT_MAX = 9999

/** Clamp an arbitrary number to a valid required count (floored, bounded, NaN-safe). */
export const clampSafeguardRequiredCount = (raw: number): number => Math.min(
  SAFEGUARD_REQUIRED_COUNT_MAX,
  Math.max(SAFEGUARD_REQUIRED_COUNT_MIN, Math.floor(raw || SAFEGUARD_REQUIRED_COUNT_MIN)),
)

/**
 * Per-set counts: set id → the count that replaces a rule's (or a group's) count for that set's
 * buckets. 0 is allowed and keeps none of that set. The engine reads them only while the rule
 * counts per set (see `safeguard_required_for_set` in Rust); absent or empty = every set keeps
 * the plain count. Persisted keyed by set name, like every set in the SFC.
 */
export type SafeguardSetCounts = Partial<Record<ArtifactSetId, number>>

/** Lowest per-set count: unlike a rule's own count, 0 is meaningful ("keep none of this set"). */
export const SAFEGUARD_SET_COUNT_MIN = 0

/** Clamp an arbitrary number to a valid per-set count (floored, 0..max, NaN → 0). */
export const clampSafeguardSetCount = (raw: number): number => Math.min(
  SAFEGUARD_REQUIRED_COUNT_MAX,
  Math.max(SAFEGUARD_SET_COUNT_MIN, Math.floor(Number.isFinite(raw) ? raw : SAFEGUARD_SET_COUNT_MIN)),
)

/**
 * Read a per-set count map from any persisted or in-memory form: keys may be set names (the SFC)
 * or numeric ids (the in-memory model). An unknown name or a non-numeric count is skipped, as the
 * Rust reader does; an empty result is `undefined` so the rule stays byte-identical on save.
 */
export const parseSafeguardSetCounts = (value: unknown): SafeguardSetCounts | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out: SafeguardSetCounts = {}
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    // Numeric keys are ids already; anything else is a set name.
    const id = /^-?\d+$/.test(key.trim()) ? Number(key) : resolveArtifactSetIdByName(key)
    const count = typeof raw === 'number' ? raw : Number.NaN
    if (id === undefined || !Number.isFinite(count)) continue
    out[id as ArtifactSetId] = clampSafeguardSetCount(count)
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** Equality of two per-set count maps; absent and empty are the same. */
export const safeguardSetCountsEqual = (
  left: SafeguardSetCounts | undefined,
  right: SafeguardSetCounts | undefined,
): boolean => stableSerialize(left ?? {}) === stableSerialize(right ?? {})

/** `{ requiredCountBySet }` (a detached copy) when the map has entries, else `{}`. */
export const safeguardSetCountsField = (
  counts: SafeguardSetCounts | undefined,
): { requiredCountBySet?: SafeguardSetCounts } => (
  counts && Object.keys(counts).length > 0 ? { requiredCountBySet: { ...counts } } : {}
)

/** Chip-by-chip equality of two count modes — the one comparison every scope consumer shares. */
export const areSafeguardCountModesEqual = (
  left: SafeguardRuleCountMode,
  right: SafeguardRuleCountMode,
): boolean => (
  left.perRule === right.perRule
    && left.perSet === right.perSet
    && left.perFaction === right.perFaction
    && left.perMainStat === right.perMainStat
    && left.perSlot === right.perSlot
)

// Default toggle keeps rule evaluation independent from earlier safeguards.
export const SAFEGUARD_DEFAULT_IGNORE_PREVIOUS_SAFEGUARDS =
  SAFEGUARD_DEFAULT_IGNORE_PREVIOUS_SAFEGUARDS_CONST
// Equipped-ignore toggles default off so current behavior is preserved.
export const SAFEGUARD_DEFAULT_IGNORE_EQUIPPED_IN_COLLECTION =
  SAFEGUARD_DEFAULT_IGNORE_EQUIPPED_IN_COLLECTION_CONST
export const SAFEGUARD_DEFAULT_IGNORE_EQUIPPED_IN_VAULT =
  SAFEGUARD_DEFAULT_IGNORE_EQUIPPED_IN_VAULT_CONST
// Improvement-chance threshold disabled by default; users opt in per rule.
export const SAFEGUARD_DEFAULT_IMPROVEMENT_CHANCE_THRESHOLD: SafeguardImprovementChanceLevelThresholds | null = null

// Seed value used when the user first enables the improvement-chance threshold; also the
// cascade-root fallback when atLevel0 is absent on legacy data.
export const SAFEGUARD_IMPROVEMENT_CHANCE_DEFAULT_THRESHOLD = 25

/** Per-upgrade-stage improvement-chance thresholds. atLevel0 is always required (the
 *  cascade root). Each subsequent level inherits the resolved value of the previous
 *  stage when its own value is null, so leaving later stages empty is equivalent to
 *  repeating the atLevel0 value. When the outer field is null the feature is disabled. */
export type SafeguardImprovementChanceLevelThresholds = {
  // Items at levels 0–3; all 4 roll events are still ahead.
  atLevel0: number
  // Items at levels 4–7 (after 1st upgrade). null = inherit atLevel0.
  atLevel4: number | null
  // Items at levels 8–11 (after 2nd upgrade). null = inherit resolved atLevel4.
  atLevel8: number | null
  // Items at levels 12–15 (after 3rd upgrade). null = inherit resolved atLevel8.
  atLevel12: number | null
}

/** Resolves inherited nulls to concrete values for all 4 upgrade stages.
 *  Call this before passing thresholds to WASM so Rust always sees concrete values. */
export function resolveImprovementChanceThresholds(
  t: SafeguardImprovementChanceLevelThresholds,
): [number, number, number, number] {
  const l0 = t.atLevel0
  const l4 = t.atLevel4 ?? l0
  const l8 = t.atLevel8 ?? l4
  const l12 = t.atLevel12 ?? l8
  return [l0, l4, l8, l12]
}

/** Converts a legacy single-number threshold (or unknown payload) to the per-level form.
 *  A bare number is expanded with all later stages null (inherit from atLevel0). */
export function normalizeLegacyImprovementChanceThreshold(
  v: number | SafeguardImprovementChanceLevelThresholds | null | undefined,
): SafeguardImprovementChanceLevelThresholds | null {
  if (v == null) return null
  if (typeof v === 'number') {
    return {
      atLevel0: Math.max(0, Math.min(100, Math.round(v * 10) / 10)),
      atLevel4: null,
      atLevel8: null,
      atLevel12: null,
    }
  }
  return v
}

// IDs for the four named improvement-chance presets.
export type SafeguardImprovementChancePresetId = 'lenient' | 'harsh' | 'graduated' | 'soft'

export type SafeguardImprovementChancePreset = {
  id: SafeguardImprovementChancePresetId
  thresholds: SafeguardImprovementChanceLevelThresholds
}

/** Named improvement-chance presets. Lenient/Harsh inherit all later stages from
 *  atLevel0 (null slots); Graduated and Soft set each stage explicitly. */
export const IMPROVEMENT_CHANCE_PRESETS: readonly SafeguardImprovementChancePreset[] = [
  // All stages at 25% — catches almost all non-junk at every upgrade stage.
  { id: 'lenient', thresholds: { atLevel0: 25, atLevel4: null, atLevel8: null, atLevel12: null } },
  // All stages at 65% — suitable for max-roll drops across all stages.
  { id: 'harsh', thresholds: { atLevel0: 65, atLevel4: null, atLevel8: null, atLevel12: null } },
  // Looser for fresh items, stricter as upgrades accumulate — moderate ramp.
  { id: 'graduated', thresholds: { atLevel0: 25, atLevel4: 35, atLevel8: 50, atLevel12: 65 } },
  // Lenient flat 10%: keep anything that isn't junk. Measured against real accounts,
  // chances cluster at 0 / ~25 / ~50, so 10% sells only the ~0% (desired substats never
  // rolled) while keeping everything with a genuine shot. (Old 3% floor was a no-op filter.)
  { id: 'soft', thresholds: { atLevel0: 10, atLevel4: null, atLevel8: null, atLevel12: null } },
]

/** Returns the matching preset ID if the thresholds exactly match a builtin preset,
 *  or null when the configuration is custom. */
export function detectImprovementChancePresetId(
  t: SafeguardImprovementChanceLevelThresholds,
): SafeguardImprovementChancePresetId | null {
  for (const preset of IMPROVEMENT_CHANCE_PRESETS) {
    const p = preset.thresholds
    if (
      p.atLevel0 === t.atLevel0 &&
      p.atLevel4 === t.atLevel4 &&
      p.atLevel8 === t.atLevel8 &&
      p.atLevel12 === t.atLevel12
    ) {
      return preset.id
    }
  }
  return null
}

// localStorage key for the last-used improvement-chance threshold configuration.
export const IMPROVEMENT_CHANCE_LAST_USED_KEY =
  'sellfileCreator.improvementChanceLastUsed.v1'

export const SafeguardRuleActivation = {
  Off: SAFEGUARD_ACTIVATION_OFF,
  ProtectExisting: SAFEGUARD_ACTIVATION_PROTECT_EXISTING,
  AnticipateGaps: SAFEGUARD_ACTIVATION_ANTICIPATE_GAPS,
  // Improvement watch: like AnticipateGaps, but placeholders persist at zero deficit
  // so fresh drops stay protected from autosell until the next sync re-ranks them.
  AnticipateImprovements: SAFEGUARD_ACTIVATION_ANTICIPATE_IMPROVEMENTS,
} as const

// eslint-disable-next-line no-redeclare -- allow constant/type pair
export type SafeguardRuleActivation =
  (typeof SafeguardRuleActivation)[keyof typeof SafeguardRuleActivation]

// SafeguardSubstatMatch controls how multiple picked substats are matched.
// Min1–Min4 set a numeric "at least N" threshold; PerSubstat applies the quota
// independently to each substat. Legacy "any"/"all" tokens are migrated on load.
export const SafeguardSubstatMatch = {
  Min1: '1',
  Min2: '2',
  Min3: '3',
  Min4: '4',
  PerSubstat: SAFEGUARD_SUBSTAT_PER_SUBSTAT,
} as const

// eslint-disable-next-line no-redeclare -- allow constant/type pair
export type SafeguardSubstatMatch =
  (typeof SafeguardSubstatMatch)[keyof typeof SafeguardSubstatMatch]

// SafeguardSubstatMinCount is the subset of SafeguardSubstatMatch values that
// represent numeric thresholds (used by the UI chip row).
export type SafeguardSubstatMinCount = '1' | '2' | '3' | '4'

// SAFEGUARD_SUBSTAT_MIN_COUNTS is the ordered list of valid numeric threshold tokens.
export const SAFEGUARD_SUBSTAT_MIN_COUNTS: SafeguardSubstatMinCount[] = ['1', '2', '3', '4']

// Maps activation → i18n label key. SSOT for the mode label shown by the builder
// toggle/badge, the rule chips, and history descriptors (short = compact badge form,
// long = full toggle/history label). Unknown values fall back to Protect like
// normalizeSafeguardActivation does.
export const safeguardActivationShortLabelKey = (
  activation: SafeguardRuleActivation,
) => {
  if (activation === SafeguardRuleActivation.Off) return 'safeguardsRuleModeOffShort'
  if (activation === SafeguardRuleActivation.AnticipateGaps) return 'safeguardsRuleModeAnticipateShort'
  if (activation === SafeguardRuleActivation.AnticipateImprovements) {
    return 'safeguardsRuleModeAnticipateImprovementsShort'
  }
  return 'safeguardsRuleModeProtectShort'
}

// Long-form counterpart of safeguardActivationShortLabelKey (same fallback rules).
export const safeguardActivationLabelKey = (
  activation: SafeguardRuleActivation,
) => {
  if (activation === SafeguardRuleActivation.Off) return 'safeguardsRuleModeOff'
  if (activation === SafeguardRuleActivation.AnticipateGaps) return 'safeguardsRuleModeAnticipate'
  if (activation === SafeguardRuleActivation.AnticipateImprovements) {
    return 'safeguardsRuleModeAnticipateImprovements'
  }
  return 'safeguardsRuleModeProtect'
}

// normalizeSafeguardActivation keeps activation parsing consistent across keep-override rules.
export const normalizeSafeguardActivation = (
  value: unknown,
): SafeguardRuleActivation => {
  const token = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (token === SafeguardRuleActivation.Off.toLowerCase()) {
    return SafeguardRuleActivation.Off
  }
  if (token === SafeguardRuleActivation.AnticipateGaps.toLowerCase()) {
    return SafeguardRuleActivation.AnticipateGaps
  }
  if (token === SafeguardRuleActivation.AnticipateImprovements.toLowerCase()) {
    return SafeguardRuleActivation.AnticipateImprovements
  }
  if (token === SafeguardRuleActivation.ProtectExisting.toLowerCase()) {
    return SafeguardRuleActivation.ProtectExisting
  }
  return SafeguardRuleActivation.ProtectExisting
}

// normalizeSafeguardSubstatMatch keeps matching choices stable and case-insensitive.
// substatCount is used to migrate legacy "all" tokens to the correct numeric threshold.
export const normalizeSafeguardSubstatMatch = (
  value: unknown,
  substatCount?: number,
): SafeguardSubstatMatch => {
  const token = typeof value === 'string' ? value.trim().toLowerCase() : ''
  // Pass-through numeric min-count tokens "1"–"4".
  if (token === '1') return SafeguardSubstatMatch.Min1
  if (token === '2') return SafeguardSubstatMatch.Min2
  if (token === '3') return SafeguardSubstatMatch.Min3
  if (token === '4') return SafeguardSubstatMatch.Min4
  // perSubstat stays as-is.
  if (token === SafeguardSubstatMatch.PerSubstat.toLowerCase()) {
    return SafeguardSubstatMatch.PerSubstat
  }
  // Legacy "all" → migrate to the numeric count of the selected substats.
  if (token === SAFEGUARD_SUBSTAT_ALL.toLowerCase()) {
    const count = Math.min(Math.max(substatCount ?? 4, 1), 4)
    return String(count) as SafeguardSubstatMinCount
  }
  // Legacy "any" and unknown values → at-least-one default.
  return SafeguardSubstatMatch.Min1
}

// SSOT for "what kind of entry is this". The Safeguards array holds two kinds and every
// consumer must branch on this one discriminator rather than testing the marker flag inline —
// a second `rule.separator === true` somewhere is how the two kinds drift apart. Rules are the
// editable, protecting entries; separators are inert dividers.
export type SafeguardEntryKind = 'rule' | 'separator'

export const safeguardEntryKind = (rule: SafeguardRule): SafeguardEntryKind => (
  rule.separator === true ? 'separator' : 'rule'
)

/**
 * The group settings a member carries inline. A GROUP is a contiguous run of rules that share
 * one `id`; it is not an entry of its own. Each member evaluates exactly as if ungrouped and its
 * own `requiredCount` sizes the gear it FEEDS the group; the group then merges those feeds into
 * buckets keyed by ITS `countMode` and keeps ITS `requiredCount` out of each bucket.
 *
 * Every member of a run carries an identical copy (the normalizer in lib/safeguardGroups.ts
 * enforces it, and the engine reads the run's first member), so a single member pasted elsewhere
 * still knows what its group promised.
 */
export type SafeguardGroupSettings = {
  // Opaque unique id. Membership is "adjacent AND same id" — never the id alone.
  id: string
  // How many pieces the group keeps per merged bucket. A plain editable number.
  requiredCount: number
  // The scope chips that define the merged buckets.
  countMode: SafeguardRuleCountMode
  // Per-set room per merged bucket, replacing `requiredCount` for the sets it names (0 = none).
  requiredCountBySet?: SafeguardSetCounts
}

/** True when the entry belongs to a group (carries inline group settings). */
export const isSafeguardGrouped = (rule: SafeguardRule): boolean => (
  safeguardEntryKind(rule) === 'rule' && rule.group !== undefined
)

/** The entry's group id, or null when ungrouped. Separators never carry one. */
export const safeguardGroupIdOf = (rule: SafeguardRule): string | null => (
  isSafeguardGrouped(rule) ? (rule.group as SafeguardGroupSettings).id : null
)

// Group ids are opaque and only have to be unique within one Safeguards array; a short random
// token is plenty and keeps the persisted file readable.
export const createSafeguardGroupId = (): string => (
  `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
)

/** Structural equality of two group settings (id, count and every chip). */
export const safeguardGroupSettingsEqual = (
  left: SafeguardGroupSettings | undefined,
  right: SafeguardGroupSettings | undefined,
): boolean => {
  if (left === right) return true
  if (!left || !right) return false
  return left.id === right.id
    && left.requiredCount === right.requiredCount
    && areSafeguardCountModesEqual(left.countMode, right.countMode)
    && safeguardSetCountsEqual(left.requiredCountBySet, right.requiredCountBySet)
}

/**
 * Returns `rule` carrying the given group settings, or with its membership dropped when
 * `settings` is null. Omitting rather than assigning `undefined` is required by
 * exactOptionalPropertyTypes; identity is preserved when nothing changes so memos hold.
 */
export const withSafeguardGroup = (rule: SafeguardRule, settings: SafeguardGroupSettings | null): SafeguardRule => {
  if (settings === null) {
    if (rule.group === undefined) return rule
    const { group: previous, ...rest } = rule
    void previous
    return rest
  }
  if (safeguardGroupSettingsEqual(rule.group, settings)) return rule
  return { ...rule, group: cloneSafeguardGroupSettings(settings) }
}

/** Detached copy of group settings so edits to a clone never mutate a live rule. */
export const cloneSafeguardGroupSettings = (settings: SafeguardGroupSettings): SafeguardGroupSettings => ({
  id: settings.id,
  requiredCount: settings.requiredCount,
  countMode: { ...settings.countMode },
  ...safeguardSetCountsField(settings.requiredCountBySet),
})

/**
 * Parses the persisted `Group` settings block of a nested group entry. Returns null only when the
 * value is not an object — there is no id on disk to reject it by.
 *
 * **Ids are runtime-only.** The SFC identifies a group by SHAPE (a group entry holds its members),
 * so nothing on disk needs to be unique and no id is written. Each load mints a fresh one via
 * `createSafeguardGroupId`, which the in-memory model uses to answer "same run?" cheaply.
 * Mirrored by `parse_sfc_safeguard_entries` in Rust for the native DLL path — that is where the
 * group entry is unnested there; `parse_sfc_safeguard_rule` no longer reads membership at all.
 */
export const normalizeSafeguardGroupSettings = (value: unknown): SafeguardGroupSettings | null => {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  return {
    // Minted per load: the persisted shape carries no id and never did after the positional change.
    id: createSafeguardGroupId(),
    // Clamped like every other required count — 0 would mean "keep nothing".
    requiredCount: Math.max(1, toFiniteFloor(record.requiredCount) ?? 1),
    countMode: Object.prototype.hasOwnProperty.call(record, 'countMode')
      ? normalizeSafeguardCountMode(record.countMode)
      : sanitizeCountMode(SAFEGUARD_DEFAULT_COUNT_MODE),
    ...safeguardSetCountsField(parseSafeguardSetCounts(record[SFC_SAFEGUARD_FIELD_REQUIRED_COUNT_BY_SET])),
  }
}

/**
 * The activation the ENGINE gives this entry, which is not always the one it stores: a separator
 * is projected to `off` before the rules are built. Every consumer that asks "is this entry on"
 * must go through this rather than `rule.activation`, so the divider case lives in one place.
 */
export const safeguardEntryEffectiveActivation = (rule: SafeguardRule): SafeguardRuleActivation => (
  // Dividers structure the list; they never protect anything.
  safeguardEntryKind(rule) === 'separator' ? SafeguardRuleActivation.Off : rule.activation
)

export const isSafeguardRuleActive = (rule: SafeguardRule): boolean => (
  // Separators are inert — resolved by the shared accessor rather than by testing the stored
  // activation, which lies for that kind.
  safeguardEntryEffectiveActivation(rule) !== SafeguardRuleActivation.Off
)

// First selectable rule index for load-time selection: separators are list dividers,
// not editable content, so fresh loads land on the first real rule. Falls back to
// index 0 when the list holds only separators (still selectable).
export const firstSelectableSafeguardIndex = (rules: readonly SafeguardRule[]): number | null => {
  if (rules.length === 0) return null
  const idx = rules.findIndex((r) => safeguardEntryKind(r) !== 'separator')
  return idx >= 0 ? idx : 0
}

const sanitizeCountMode = (raw: Partial<SafeguardRuleCountMode> | null | undefined): SafeguardRuleCountMode => {
  const parsed = raw ?? SAFEGUARD_DEFAULT_COUNT_MODE
  const perRule = parsed.perRule === true
  const perSet = parsed.perSet === true
  const perFaction = parsed.perFaction === true
  const perMainStat = parsed.perMainStat === true
  const perSlot = parsed.perSlot === true
  if (perRule) {
    return {
      perRule: true,
      perSet: false,
      perFaction: false,
      perMainStat: false,
      perSlot: false,
    }
  }
  if (!perSet && !perFaction && !perMainStat && !perSlot) {
    return {
      perRule: true,
      perSet: false,
      perFaction: false,
      perMainStat: false,
      perSlot: false,
    }
  }
  return {
    perRule: false,
    perSet,
    perFaction,
    perMainStat,
    perSlot,
  }
}

// normalizeSafeguardCountMode parses legacy payloads into the canonical scope-chip shape.
export const normalizeSafeguardCountMode = (value: unknown): SafeguardRuleCountMode => {
  if (typeof value === 'string') {
    const token = value.trim().toLowerCase()
    if (token === 'perrule' || token === 'rule') {
      return {
        perRule: true,
        perSet: false,
        perFaction: false,
        perMainStat: false,
        perSlot: false,
      }
    }
  }
  return sanitizeCountMode(value as Partial<SafeguardRuleCountMode> | null | undefined)
}

export const isPerRuleCountMode = (mode: SafeguardRuleCountMode): boolean => mode.perRule
export const sanitizeSafeguardCountMode = (mode: SafeguardRuleCountMode): SafeguardRuleCountMode => sanitizeCountMode(mode)

// Returns which per-X dimensions are no-ops for the given combination.
// A dimension is redundant when the combination already restricts it to a single
// value — the candidate pool is already uniform, so splitting by it changes nothing.
// Used by safeguardEffectiveCountModeForDisplay (chip rendering) and the builder
// panel (chip disabled state) so both surfaces share one definition.
export function safeguardRedundantCountModeDimensions(combination: SafeguardCombination): {
  perSlot: boolean; perSet: boolean; perFaction: boolean; perMainStat: boolean
} {
  const includedSets = splitArtifactSetSelections(combination.sets).included
  return {
    perSlot: combination.slots.length === 1,
    perSet: includedSets.length === 1 && (combination.metaSetNames?.length ?? 0) === 0,
    perFaction: combination.factions.length === 1,
    perMainStat: combination.mainStats.length === 1,
  }
}

// Returns a count mode with redundant per-X flags suppressed for display purposes.
export function safeguardEffectiveCountModeForDisplay(
  combination: SafeguardCombination,
  countMode: SafeguardRuleCountMode,
): SafeguardRuleCountMode {
  const sanitized = sanitizeSafeguardCountMode(countMode)
  const redundant = safeguardRedundantCountModeDimensions(combination)
  return {
    ...sanitized,
    perSlot: sanitized.perSlot && !redundant.perSlot,
    perSet: sanitized.perSet && !redundant.perSet,
    perFaction: sanitized.perFaction && !redundant.perFaction,
    perMainStat: sanitized.perMainStat && !redundant.perMainStat,
  }
}

export const cloneSafeguardCombination = (combination: SafeguardCombination): SafeguardCombination => ({
  slots: [...combination.slots],
  // Clone entries so excluded flags survive but references do not.
  sets: combination.sets.map((entry) => (entry.excluded ? { id: entry.id, excluded: true } : { id: entry.id })),
  metaSetNames: [...(combination.metaSetNames ?? [])],
  ranks: [...combination.ranks],
  rarities: [...combination.rarities],
  mainStats: [...(combination.mainStats ?? [])],
  factions: [...(combination.factions ?? [])],
})

// createEmptySafeguardCombination returns an "any" combination for new rule drafts.
export const createEmptySafeguardCombination = (): SafeguardCombination => ({
  slots: [],
  sets: [],
  metaSetNames: [],
  ranks: [],
  rarities: [],
  mainStats: [],
  factions: [],
})

// cloneSafeguardRule keeps history snapshots isolated from live edits.
export const cloneSafeguardRule = (rule: SafeguardRule): SafeguardRule => ({
  // Preserve all scalar fields.
  ...rule,
  // Clone appearance so edits to the copy don't mutate the source.
  ...(rule.appearance ? { appearance: { ...rule.appearance } } : {}),
  // Clone group settings so a member's copy never shares the object with the source.
  ...(rule.group ? { group: cloneSafeguardGroupSettings(rule.group) } : {}),
  // Detach the per-set counts so an edit to the copy never reaches the source.
  ...safeguardSetCountsField(rule.requiredCountBySet),
  // Preserve cascade toggle with explicit default for legacy snapshots.
  ignorePreviousSafeguards: rule.ignorePreviousSafeguards !== false,
  // Preserve equipped filters with explicit defaults for legacy snapshots.
  ignoreEquippedInCollection: rule.ignoreEquippedInCollection === true,
  ignoreEquippedInVault: rule.ignoreEquippedInVault === true,
  // Clone the combination payload so arrays are detached.
  combination: cloneSafeguardCombination(rule.combination),
  // Clone the count mode flags to avoid shared references.
  countMode: { ...rule.countMode },
  // Clone substat selections so edits don't mutate the snapshot.
  substats: [...(rule.substats ?? [])],
  // Keep the substat match scalar aligned with the stored rule.
  substatMatch: rule.substatMatch,
  // Copy weights so ranking edits are isolated.
  substatWeights: { ...(rule.substatWeights ?? {}) },
  // Carry the tunable main-stat rank factor (default when absent on legacy rules).
  mainStatRankWeightFactor: rule.mainStatRankWeightFactor ?? SAFEGUARD_MAIN_STAT_RANK_WEIGHT_FACTOR_DEFAULT,
  // Preserve per-level thresholds; null means feature disabled.
  improvementChanceThreshold: rule.improvementChanceThreshold ?? null,
  // Detach tags array so edits to the clone do not mutate the source.
  tags: [...(rule.tags ?? [])],
})

// cloneSafeguardRules clones a list into detached rule objects.
export const cloneSafeguardRules = (rules: readonly SafeguardRule[]): SafeguardRule[] => (
  // Reuse the per-rule clone so behavior stays consistent.
  rules.map((rule) => cloneSafeguardRule(rule))
)

export type SafeguardRule = {
  // Optional display appearance (name + foreground color). Absent means unnamed and unstyled.
  appearance?: NameAppearance
  // True marks a visual list divider (the safeguard analogue of a recipe's
  // exportMode='separator'). Separators never match/protect gear — they exist only to
  // structure the chip list. Persisted minimally: `{ appearance?, Separator: true }`
  // with NO other fields; all other rule fields below are display-time defaults.
  separator?: boolean
  // Group membership, carried inline. Present on every member of a group and absent on an
  // ungrouped rule; adjacent entries with the same `group.id` form one run. Which entries make
  // up a run is DERIVED — see lib/safeguardGroups.ts, which delegates to the Rust authority.
  group?: SafeguardGroupSettings
  // Optional tags for identifying this rule in safeguard-overrides DSL and note display.
  tags?: string[]
  combination: SafeguardCombination
  requiredCount: number
  // Per-set counts replacing `requiredCount` for the sets they name (0 = keep none of that set).
  // Only read while the rule counts per set; absent = every set keeps `requiredCount`.
  requiredCountBySet?: SafeguardSetCounts
  activation: SafeguardRuleActivation
  countMode: SafeguardRuleCountMode
  // True keeps this rule independent from earlier safeguard safeguards.
  ignorePreviousSafeguards: boolean
  // True excludes artifacts equipped on collection champions from matching.
  ignoreEquippedInCollection: boolean
  // True excludes artifacts equipped in vault/reserve-vault from matching.
  ignoreEquippedInVault: boolean
  // Optional substat filters (empty array = any substat).
  substats: StatVariant[]
  // Match behavior for multiple selected substats.
  substatMatch: SafeguardSubstatMatch
  // Per-substat weights for ranked scoring (only non-default values are stored).
  substatWeights: Partial<Record<StatVariant, number>>
  // "Weight by Rank": when true, scoring adds a main-stat rank bonus so a higher-rank piece
  // (e.g. 6★) outscores a same-main near-equal lower-rank (5★). New rules default ON; rules
  // loaded from an SFC without this field default OFF to preserve their prior scoring.
  weightMainStatByRank: boolean
  // Tunable multiplier on the "Weight by Rank" main-stat bonus (default 1.0). Lets the main-stat
  // term compete with weighted substats: raising it makes a higher-rank piece's main-stat edge
  // outweigh a lower-rank piece's heavier substat roll. Inert while weightMainStatByRank is off;
  // absent in older SFC files → default 1.0 (unchanged scoring).
  mainStatRankWeightFactor: number
  // Per-upgrade-stage improvement-chance thresholds. When set, a piece must meet the
  // threshold for its current level range to be expanded beyond the standard top-N.
  // null = feature disabled; use resolveImprovementChanceThresholds before passing to WASM.
  improvementChanceThreshold: SafeguardImprovementChanceLevelThresholds | null
}

// SSOT for "which fields of a safeguard rule change the generated/exported rules".
// The worker's rules-cache key (composeRuleCacheKey via ruleCacheWorker) folds this in,
// which in turn drives the rulesUnchanged send-skip and the export-fingerprint memo —
// historically two hand-maintained field lists diverged here and the export-dirty side
// was MISSING substatMatch and improvementChanceThreshold, so changing either left the
// "needs export/push" badge falsely clean and the user could ship a stale sell-file.
// Defining the set once here makes every consumer track the same fields by construction.
//
// Every field that affects rule generation, safeguard detection, or candidate matching is
// included. `appearance.name` IS included: projectRuleForWasm maps it to the WASM `name`
// field, which becomes RecipeName in the generated HsfRuleWithRecipe rows — a name change
// must bust the worker's rulesUnchanged fast-path so mergedRules gets re-sent with the new
// RecipeName. `appearance.fgColor` and `tags` are excluded (display/DSL only, no rule
// output). Order-independent via stableSerialize (sorts object keys; combination/weights
// maps serialize canonically).
export const safeguardRuleContentFingerprint = (rule: SafeguardRule): string => stableSerialize({
  // Flipping a rule to a separator (or back) changes what WASM receives (separators
  // project as activation=off), so the flag must bust the rules cache.
  separator: rule.separator === true,
  // Group membership changes the emitted rule set: the id decides which run the entry feeds and
  // the count/chips decide what that run keeps. Null when ungrouped, so pre-group files fingerprint
  // exactly as before.
  group: rule.group ?? null,
  combination: rule.combination,
  requiredCount: rule.requiredCount,
  // Changes what a set keeps, so it changes the protected gear → must bust the cache key.
  requiredCountBySet: rule.requiredCountBySet ?? null,
  activation: rule.activation,
  countMode: rule.countMode,
  ignorePreviousSafeguards: rule.ignorePreviousSafeguards,
  ignoreEquippedInCollection: rule.ignoreEquippedInCollection,
  ignoreEquippedInVault: rule.ignoreEquippedInVault,
  substats: rule.substats,
  substatMatch: rule.substatMatch,
  substatWeights: rule.substatWeights,
  weightMainStatByRank: rule.weightMainStatByRank,
  // Scales the main-stat rank bonus, so it changes generated ranking → must bust the cache key.
  mainStatRankWeightFactor: rule.mainStatRankWeightFactor,
  improvementChanceThreshold: rule.improvementChanceThreshold,
  // Empty string and absent name both produce RecipeName='' in WASM output — treat as equivalent.
  name: rule.appearance?.name || null,
})

// Fingerprint of a full safeguard rule list (enabled flag + each rule's content). Stable
// across recomputes for identical content; the single string both consumers compare/hash.
export const safeguardRulesContentFingerprint = (
  enabled: boolean,
  rules: readonly SafeguardRule[],
): string => `${enabled ? 1 : 0}:${rules.length}:${rules.map(safeguardRuleContentFingerprint).join('|')}`

// SSOT for “does any safeguard rule use an improvement-chance threshold” — the gate that
// decides whether the (expensive) WASM improvement-chance pass must run before detection.
// Consumed by both detection entry points below and the rule-cache worker.
export const safeguardRulesHaveImprovementThreshold = (rules: readonly SafeguardRule[]): boolean =>
  rules.some((r) => r.improvementChanceThreshold !== null && r.improvementChanceThreshold !== undefined)

/** Build the default Safeguard rule list for new sessions (empty by design). */
export function buildDefaultSafeguardRules(): SafeguardRule[] {
  // Keep the list empty so users opt into Safeguard combinations explicitly.
  return []
}

// Returns the factory (shipping) default field values for the safeguard builder
// draft. Used to seed user-defaults logic (save / reset).
export const createFactorySafeguardBuilderDefaults = (): SafeguardRule =>
  // Normalize at the source so every consumer receives a consistent rule regardless
  // of how individual fields are set — field combinations that conflict (e.g. improvement
  // threshold without substats) are resolved here rather than at each callsite.
  normalizeSafeguardSubstatDependents({
    combination: { slots: [], sets: [], metaSetNames: [], ranks: [], rarities: [], mainStats: [], factions: [] },
    // No appearance by default; users set name/color via the builder.
    // Tags default to empty; users add them to enable safeguard-overrides targeting.
    tags: [],
    requiredCount: 1,
    activation: SafeguardRuleActivation.ProtectExisting,
    countMode: { ...SAFEGUARD_DEFAULT_COUNT_MODE },
    ignorePreviousSafeguards: SAFEGUARD_DEFAULT_IGNORE_PREVIOUS_SAFEGUARDS,
    ignoreEquippedInCollection: SAFEGUARD_DEFAULT_IGNORE_EQUIPPED_IN_COLLECTION,
    ignoreEquippedInVault: SAFEGUARD_DEFAULT_IGNORE_EQUIPPED_IN_VAULT,
    substats: [],
    substatMatch: SafeguardSubstatMatch.Min1,
    substatWeights: {},
    // New rules opt into rank-aware main-stat scoring by default (UI default ON).
    weightMainStatByRank: true,
    // Neutral factor by default: the toggle behaves exactly as before until the user tunes it.
    mainStatRankWeightFactor: SAFEGUARD_MAIN_STAT_RANK_WEIGHT_FACTOR_DEFAULT,
    improvementChanceThreshold: SAFEGUARD_DEFAULT_IMPROVEMENT_CHANCE_THRESHOLD,
  })

// Extracts the content fields of a SafeguardRule in the same stable key order as
// createFactorySafeguardBuilderDefaults. Used as the SSOT for equality checks:
// isDefaultRule (vs effective defaults) and dirty detection (vs selected rule).
export const createSafeguardRuleContentSnapshot = (rule: SafeguardRule): SafeguardRule => ({
  combination: rule.combination,
  // appearance included so equality checks detect name/color changes correctly.
  ...(rule.appearance ? { appearance: rule.appearance } : {}),
  // Separator flag included (absent on normal rules — matches the factory default shape).
  ...(rule.separator === true ? { separator: true } : {}),
  // Group settings are edited from the builder form (the group strip beside the count), so
  // the dirty check must see them. Absent when ungrouped, matching the factory default shape.
  ...(rule.group ? { group: rule.group } : {}),
  // Tags included so equality checks detect tag changes correctly.
  tags: rule.tags ?? [],
  requiredCount: rule.requiredCount,
  // Per-set counts, absent when none (matches the factory default shape).
  ...safeguardSetCountsField(rule.requiredCountBySet),
  activation: rule.activation,
  countMode: rule.countMode,
  // Included so equality/dirty checks react to the "Weight by Rank" toggle.
  weightMainStatByRank: rule.weightMainStatByRank,
  // Included so equality/dirty checks react to the tunable main-stat rank factor.
  mainStatRankWeightFactor: rule.mainStatRankWeightFactor,
  ignorePreviousSafeguards: rule.ignorePreviousSafeguards,
  ignoreEquippedInCollection: rule.ignoreEquippedInCollection,
  ignoreEquippedInVault: rule.ignoreEquippedInVault,
  substats: rule.substats ?? [],
  substatMatch: rule.substatMatch ?? SafeguardSubstatMatch.Min1,
  substatWeights: rule.substatWeights ?? {},
  improvementChanceThreshold: rule.improvementChanceThreshold ?? null,
})

export type SafeguardDetectionArtifact = {
  itemKey: number
  slot: ArtifactTypeId
  set: ArtifactSetId
  rank: RankValue
  rarity: RankValue
  level: LevelMilestone
  exactLevel: number | null
  faction: FactionId
  mainStat: StatVariant
  substats: SafeguardDetectionSubstat[]
}

export type SafeguardDetectionSubstat = {
  variant: StatVariant
  isFlat: boolean
  value: number
}

// Stable identifier for the bucket an artifact belongs to under a given effective count mode.
// Mirrors how WASM buckets candidates: only dimensions active in `effectiveCountMode` participate,
// so two artifacts share a key iff they would share a quota bucket. Each segment is prefixed so
// values from different dimensions can never collide (e.g. a set id equal to a faction id).
//
// `substatVariant` adds a `substat:X` segment for `perSubstat` rules: those score each substat
// independently, so the true quota bucket is (bucket × substat). Passing a variant scopes the
// key to that substat's sub-bucket. A substat segment alone is a valid focus target even when no
// count dimension is active (per-rule mode still splits by substat), so the null-guard only fires
// when NO segment of any kind was produced.
//
// Returns null when no per-bucket dimension AND no substat is active — every candidate is then one
// global bucket and focusing would be a no-op (callers hide the focus control in that case).
export function safeguardFocusBucketKeyFor(
  artifact: SafeguardDetectionArtifact,
  effectiveCountMode: SafeguardRuleCountMode,
  substatVariant?: StatVariant,
): string | null {
  // Collect the active-dimension segments in the same display order as the cutoff label.
  const segments: string[] = []
  if (effectiveCountMode.perSlot) segments.push(`slot:${artifact.slot}`)
  if (effectiveCountMode.perSet) segments.push(`set:${artifact.set}`)
  if (effectiveCountMode.perFaction) segments.push(`faction:${artifact.faction}`)
  if (effectiveCountMode.perMainStat) segments.push(`main:${artifact.mainStat}`)
  // Per-substat sub-bucket dimension: appended last so the label reads "…faction · DEF%".
  if (substatVariant != null) segments.push(`substat:${substatVariant}`)
  // No active dimension of any kind → single global bucket; signal "no focus possible".
  if (segments.length === 0) return null
  return segments.join('|')
}

// Parse the substat variant out of a focus-bucket key produced with a `substat:X` segment, or null
// when the key has none. SSOT so the flyout list and the focus chip label read the substat back the
// same way they wrote it (avoids a second, drifting parser).
export function safeguardFocusBucketSubstatVariant(focusBucketKey: string | null): StatVariant | null {
  if (focusBucketKey == null) return null
  for (const seg of focusBucketKey.split('|')) {
    if (seg.startsWith('substat:')) {
      const v = Number(seg.slice('substat:'.length))
      return Number.isFinite(v) ? (v as StatVariant) : null
    }
  }
  return null
}

// Per-candidate scoring output from the WASM detection pass or live preview.
// Pure mirror of SafeguardWasmCandidateOut (Rust) — imported from the ts-rs
// generated rust-types/ directory and re-exported under the legacy name so
// downstream consumers (gear-inspector overlay, safeguard popover) don't move.
import type { SafeguardWasmCandidateOut } from './wasm/generated/rust-types/SafeguardWasmCandidateOut'
export type SafeguardCandidateOut = SafeguardWasmCandidateOut

// One rule's candidacy for a piece in the gear-inspector rank overlay: its global rank
// across the whole rule, its bucket rank, quota membership, and whether the
// rule is in the current selection. Shared numeric fields; `ruleOrdinal` nullability differs
// between the primary entry and the tooltip "other rules" (see below).
type SafeguardRankRuleFields = {
  rank: number
  bucketRank: number
  isWithinQuota: boolean
  inSelection: boolean
}

// The winning (primary) candidacy for an artifact. `ruleOrdinal` is 1-based, null only for
// un-ordinalled entries.
export type SafeguardRankRuleEntry = SafeguardRankRuleFields & {
  ruleOrdinal: number | null
}

// An OTHER applicable rule in the tooltip list. The App memo drops any entry without a
// numeric ordinal, so here `ruleOrdinal` is always present (the chip uses it to jump).
export type SafeguardRankOtherRuleEntry = SafeguardRankRuleFields & {
  ruleOrdinal: number
}

// The rank overlay for a single artifact: its winning (primary) rule's rank/bucket/quota,
// plus every OTHER applicable rule's rank (sorted best-first) for the tooltip. Single
// definition of the overlay value shape — the App memo that builds it, the grid prop that
// consumes it, and the gear-diff baseline snapshot all reference this one type.
export type SafeguardRankOverlayEntry = SafeguardRankRuleEntry & {
  otherRules: SafeguardRankOtherRuleEntry[]
}

// Artifact-id → rank overlay. The gear inspector reads it to draw rank chips; the gear-diff
// baseline captures a frozen copy so the "before" pane can show the pinned-state ranks.
export type SafeguardRankByArtifactId = ReadonlyMap<number, SafeguardRankOverlayEntry>

export type SafeguardDetectionEntry = {
  hash: string
  combination: SafeguardCombination
  // 1-based ordinal of the rule that generated this entry; null for unmatched entries.
  ruleOrdinal: number | null
  ruleActivation: SafeguardRuleActivation
  // Carry the scope metadata so the UI can explain how totals were derived.
  countMode: SafeguardRuleCountMode
  perBucketRequiredCount: number
  bucketsTracked: number
  requiredCount: number
  currentCount: number
  projectedCount: number
  deficit: number
  coveredByExisting: boolean
  itemKeys: number[]
  artifacts: SafeguardDetectionArtifact[]
  // Placeholder requests stay WASM-RESIDENT (they number in the hundreds of thousands
  // on large accounts — rules × expected-bucket domain — and were the dominant wasm→JS
  // materialization + retention cost; see docs/technical/pipeline-memory.md). JS only
  // sees their count plus a Rust-computed fingerprint; merge-time rule emission
  // rehydrates the actual objects inside the engine via the snapshot's
  // placeholderStateId. Both fields are stamped by the engine's stash pass.
  placeholderCount: number
  placeholderFingerprint: string
  // Scored candidates from the detection pass (present when substats are configured).
  // Populated by WASM; absent on older snapshots (treated as empty array).
  candidates?: SafeguardCandidateOut[]
}

export type SafeguardDetectionSnapshot = {
  scannedAt: number
  entries: SafeguardDetectionEntry[]
  // Id of the engine-resident placeholder store backing this snapshot's entries.
  // Round-tripped verbatim into merge calls so the engine can validate it still holds
  // THIS snapshot's placeholders (stale stores fail the merge loudly). Absent when no
  // entry carries placeholders.
  placeholderStateId?: number
}

export type SafeguardCandidate = {
  row: GearInspectorPreviewRow
  artifact: NormalizedGearArtifact
  itemKey: number
  bucketKey: SafeguardGroupKey
  isSold: boolean
}

export type SafeguardCandidateSnapshot = {
  candidates: SafeguardCandidate[]
  uniqueItemKeys: ReadonlySet<number>
}

export type SafeguardsMergeInput = {
  enabled: boolean
  rules: readonly SafeguardRule[]
  detection?: SafeguardDetectionSnapshot | null
}

/**
 * True when the master toggle is on and at least one rule is enabled.
 * Used by pipeline callers to avoid unnecessary detection passes.
 */
export const hasActiveSafeguardRules = (input: SafeguardsMergeInput | null | undefined): boolean => {
  if (!input || input.enabled !== true) return false
  if (!Array.isArray(input.rules) || input.rules.length === 0) return false
  return input.rules.some((rule) => rule && isSafeguardRuleActive(rule))
}

export type SafeguardDetectionParams = {
  candidates: readonly SafeguardCandidate[]
  rules: readonly SafeguardRule[]
  enabled: boolean
  now?: number
}

export type SafeguardCollectAndDetectParams = {
  rows: readonly GearInspectorPreviewRow[]
  baseRules: readonly HsfRuleWithRecipe[]
  recipeModes: SellfileExportMode[]
  rules: readonly SafeguardRule[]
  enabled: boolean
  now?: number
  ignoreSafeguardRecipeIndices?: ReadonlySet<number>
}

export type SafeguardCollectAndDetectSnapshot = {
  candidates: SafeguardCandidateSnapshot
  detection: SafeguardDetectionSnapshot
}

/** Canonical hash for combination comparisons and metadata lookups. */
export function hashSafeguardCombination(combination: SafeguardCombination): string {
  // Delegate canonical hash construction to wasm so TS does not duplicate rules.
  return hashSafeguardCombinationWithLoadedWasm(combination)
}

// Name lookups keep SFC tuple fields readable while still resolving back to
// enum IDs from TS domain constants (single source of truth for label -> id).
const artifactTypeIdByName = new Map<string, ArtifactTypeId>(
  Object.entries(artifactTypeNames).map(([id, label]) => [label.trim().toLowerCase(), Number(id) as ArtifactTypeId]),
)

// The only capability the named-or-numeric parser needs from a catalog: fold a label to an id.
// Structural, so a plain lowercase-keyed Map (slots, factions) and the gear-set resolver
// function both satisfy it without a wrapper object.
type NameLookup = (name: string) => number | undefined

/** Adapt a lowercase-keyed Map to the NameLookup shape (slots, factions). */
const lookupFromMap = (map: ReadonlyMap<string, number>): NameLookup => (name) => map.get(name)

// The note-overrides DSL (recipe + safeguard gearsets fields), the note icon tokens and the SFC
// tuple readers all resolve set display names through findArtifactSetIdByName — one definition
// for name -> id. It knows the "no set" sentinel (-99) and any runtime set added after module
// load, which a snapshotted table would miss, and a miss here silently drops a user's set.
export const resolveArtifactSetIdByName: NameLookup = (name) => findArtifactSetIdByName(name) ?? undefined

export const factionIdByName = new Map<string, FactionId>(
  Object.entries(factionNames)
    .filter(([, name]) => Boolean(name && name.trim()))
    .map(([id, name]) => [name.trim().toLowerCase(), Number(id) as FactionId]),
)

// Rarity labels in readable SFC payloads and the DSL resolve through this reverse map.
export const rarityCodeByName = new Map<string, RankValue>(
  Object.entries(rarityNames)
    .filter(([, name]) => Boolean(name && name.trim()))
    .map(([id, name]) => [name.trim().toLowerCase(), Math.max(RANK_VALUE_MIN, Math.min(RANK_VALUE_MAX, Number(id))) as RankValue]),
)

// Narrow unknown values before property reads so normalization stays type-safe.
const toRecord = (value: unknown): Record<string, unknown> | null => (
  value && typeof value === 'object' ? value as Record<string, unknown> : null
)

// Floor finite number-like values so parsing mirrors JS Number()+floor semantics.
const toFiniteFloor = (value: unknown): number | null => {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return null
  return Math.floor(numeric)
}

// Parse + clamp the tunable main-stat rank factor. SSOT for the absent/invalid → default (1.0)
// fallback and the [min, max] clamp, shared by the loader and any future callers so no site
// re-implements the bounds. Absent/NaN/non-numeric all resolve to the neutral default.
export const parseMainStatRankWeightFactor = (value: unknown): number => {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return SAFEGUARD_MAIN_STAT_RANK_WEIGHT_FACTOR_DEFAULT
  // Clamp into the UI-exposed bounds so an out-of-range persisted value can never skew scoring.
  return Math.min(
    SAFEGUARD_MAIN_STAT_RANK_WEIGHT_FACTOR_MAX,
    Math.max(SAFEGUARD_MAIN_STAT_RANK_WEIGHT_FACTOR_MIN, numeric),
  )
}

// Bump the main-stat rank factor by a signed number of UI steps, honoring the SSOT step size
// and clamping into [min, max]. Shared by the builder's +/- controls so the increment and bounds
// live in one place (mirrors bumpGearInspectorSortWeight, but on the factor's own SSOT scale).
export const bumpMainStatRankWeightFactor = (current: number, deltaSteps: number): number => {
  const base = parseMainStatRankWeightFactor(current)
  // Round to the step grid so repeated bumps never accumulate floating-point drift.
  const stepped = base + deltaSteps * SAFEGUARD_MAIN_STAT_RANK_WEIGHT_FACTOR_STEP
  const snapped = Math.round(stepped / SAFEGUARD_MAIN_STAT_RANK_WEIGHT_FACTOR_STEP)
    * SAFEGUARD_MAIN_STAT_RANK_WEIGHT_FACTOR_STEP
  // Re-clamp through the shared parser so bounds stay defined once.
  return parseMainStatRankWeightFactor(snapped)
}

// Legacy safeguard toggles treated non-empty strings as true in snapshots.
const toBoolish = (value: unknown): boolean | null => {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value !== 0
  if (typeof value === 'string') return value.trim().length > 0
  return null
}

// Rank/rarity coercion accepts readable labels, starred labels, or numeric ids.
const parseRankOrRarity = (value: unknown): RankValue | null => {
  if (value == null) return null
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    const mapped = rarityCodeByName.get(trimmed.toLowerCase())
    if (mapped != null) return mapped
    const digits = trimmed.match(/\d+/g)?.join('') ?? ''
    if (digits) {
      const parsedDigits = Number(digits)
      if (Number.isFinite(parsedDigits)) {
        return Math.max(RANK_VALUE_MIN, Math.min(RANK_VALUE_MAX, Math.floor(parsedDigits))) as RankValue
      }
    }
    const parsedNumeric = toFiniteFloor(trimmed)
    if (parsedNumeric != null) {
      return Math.max(RANK_VALUE_MIN, Math.min(RANK_VALUE_MAX, parsedNumeric)) as RankValue
    }
    return RANK_VALUE_MAX as RankValue
  }
  const parsed = toFiniteFloor(value)
  if (parsed != null) return Math.max(RANK_VALUE_MIN, Math.min(RANK_VALUE_MAX, parsed)) as RankValue
  return RANK_VALUE_MAX as RankValue
}

// Parse readable/legacy stat labels first, then numeric variants.
const parseStatVariant = (value: unknown): StatVariant => {
  if (typeof value === 'string') {
    const fromLabel = variantFromLabel(value)
    if (fromLabel != null) return fromLabel
  }
  const numeric = toFiniteFloor(value)
  if (numeric == null || numeric < 0) return StatVariantEnum.Any as StatVariant
  return numeric as StatVariant
}

// Dedup + lexical ordering keeps metaset names stable for hashing and exports.
const sortUniqueMetaSetNames = (values: string[]): string[] => {
  return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b))
}

// Shared recursive walker keeps legacy nested-array payload support centralized.
const collectRecursive = (value: unknown, collectLeaf: (leaf: unknown) => void): void => {
  if (Array.isArray(value)) {
    for (const nested of value) collectRecursive(nested, collectLeaf)
    return
  }
  collectLeaf(value)
}

// Named-or-numeric parser is reused by slot/set/faction readers.
const parseNamedOrNumeric = (value: unknown, lookup: NameLookup): number | null => {
  if (typeof value === 'string') {
    // Fold once here for the Map-backed lookups; the gear-set resolver folds its own input too,
    // so passing an already-folded key is harmless either way.
    const folded = foldSetName(value)
    if (!folded) return null
    const mapped = lookup(folded)
    if (mapped != null) return mapped
  }
  return toFiniteFloor(value)
}

// Parse readable set selections while preserving include/exclude precedence.
const parseSetSelections = (value: unknown): ArtifactSetSelectionEntry[] => {
  const collected: ArtifactSetSelectionEntry[] = []
  collectRecursive(value, (leaf) => {
    const record = toRecord(leaf)
    if (record) {
      const source = record.id ?? record.setId ?? record.name ?? record.label
      const parsedId = parseNamedOrNumeric(source, resolveArtifactSetIdByName)
      if (parsedId == null) return
      collected.push(record.excluded === true
        ? { id: parsedId as ArtifactSetId, excluded: true }
        : { id: parsedId as ArtifactSetId })
      return
    }
    const parsed = parseNamedOrNumeric(leaf, resolveArtifactSetIdByName)
    if (parsed == null) return
    collected.push({ id: parsed as ArtifactSetId })
  })
  return normalizeArtifactSetSelections(collected)
}

// Normalized weight helper keeps legacy values clamped to the canonical range.
// Delegates to normalizeGearInspectorSortWeight (already imported) so the two-tier step
// (0.01 for ≤ 0.10, 0.05 above) and minimum (0.01) stay in sync with the UI controls.
const normalizeSubstatWeight = (value: unknown): number => {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return SAFEGUARD_WEIGHT_DEFAULT
  return normalizeGearInspectorSortWeight(numeric)
}

// Parse optional substat weighting maps from readable or legacy rule payloads.
const parseSubstatWeights = (value: unknown): Partial<Record<StatVariant, number>> => {
  const record = toRecord(value)
  if (!record) return {}
  const out: Partial<Record<StatVariant, number>> = {}
  for (const [rawKey, rawValue] of Object.entries(record)) {
    const variant = parseStatVariant(rawKey)
    if (variant === StatVariantEnum.Any || variant === StatVariantEnum.RollCount) continue
    const normalized = normalizeSubstatWeight(rawValue)
    if (normalized === SAFEGUARD_WEIGHT_DEFAULT) continue
    out[variant] = normalized
  }
  return out
}

// Readable exports may wrap rules as `{ kind: 'safeguardRule', rule: {...} }`.
const unwrapSafeguardRuleRecord = (value: unknown): Record<string, unknown> | null => {
  const record = toRecord(value)
  if (!record) return null
  const hasRuleShape = (
    'combination' in record
    || 'tuple' in record
    || 'requiredCount' in record
    || 'countMode' in record
  )
  if (!hasRuleShape) {
    const nestedRule = toRecord(record.rule)
    if (nestedRule) return nestedRule
  }
  return record
}

// sortSafeguardSubstats keeps substat selections aligned with app-wide stat priority.
export const sortSafeguardSubstats = (values: readonly StatVariant[]): StatVariant[] => (
  // Delegate sorting to wasm so TS does not duplicate priority/dedupe behavior.
  sortSafeguardSubstatsWithLoadedWasm(values).map((value) => Number(value) as StatVariant)
)

// Score and rank candidate artifacts with the given substats/weights for live
// popover preview. Delegates to WASM to preserve SSOT on the scoring formula.
// countMode is forwarded so isWithinQuota bucketing (perSet/perFaction/perMain/
// perSlot) matches the detection pass that produced the popover's initial view.
export const scoreSafeguardCandidates = (params: {
  // Serialized artifacts from SafeguardDetectionEntry.artifacts.
  artifacts: SafeguardDetectionArtifact[]
  // Substat variant IDs active in the rule.
  substats: StatVariant[]
  // Per-variant weight multipliers (variant → weight).
  weights: Record<number, number>
  // How many items the rule intends to keep.
  requiredCount: number
  // Editing rule's "Weight by Rank" toggle so the preview ranking matches detection.
  weightMainStatByRank: boolean
  // Editing rule's tunable main-stat rank factor so the preview scaling matches detection.
  mainStatRankWeightFactor: number
  // Editing rule's count-mode flags; optional so legacy callers pre-dating the
  // partitioning fix keep working (Rust resolves to the canonical default).
  countMode?: SafeguardRuleCountMode
  // Editing rule's substat-match token. `perSubstat` (with >1 substat) makes the preview emit
  // per-substat sub-buckets for the flyout's per-substat focus buttons; omit for combined-only.
  substatMatch?: string
}): SafeguardCandidateOut[] =>
  // Map to the WASM wire type explicitly so tsc catches field renames on either side.
  // SafeguardDetectionArtifact.itemKey → SafeguardWasmArtifactIn.id (camelCase of Rust `id`).
  // equippedInCollection/equippedInVault default to false; rolls default to null.
  scoreSafeguardCandidatesWithLoadedWasm({
    artifacts: params.artifacts.map(({ itemKey, slot, set, rank, rarity, level, exactLevel, faction, mainStat, substats }): SafeguardWasmArtifactIn => ({
      id: itemKey,
      slot,
      set,
      rank,
      rarity,
      level,
      exactLevel,
      faction,
      mainStat,
      equippedInCollection: false,
      equippedInVault: false,
      substats: substats.map(({ variant, isFlat, value }) => ({ variant, isFlat, value, rolls: null })),
    })),
    substats: params.substats,
    weights: params.weights,
    weightMainStatByRank: params.weightMainStatByRank,
    mainStatRankWeightFactor: params.mainStatRankWeightFactor,
    requiredCount: params.requiredCount,
    // Pass-through only when caller supplied a mode; undefined drops the field
    // entirely so the wasm wrapper substitutes its `countMode: null` default.
    ...(params.countMode ? { countMode: params.countMode } : {}),
    // Pass-through the substat-match token so perSubstat rules get sub-buckets in the preview.
    ...(params.substatMatch ? { substatMatch: params.substatMatch } : {}),
  })

// sortSafeguardCombination enforces stable ordering across every safeguard filter.
export const sortSafeguardCombination = (combination: SafeguardCombination): SafeguardCombination => ({
  // Delegate full combination sorting to wasm so TS does not duplicate rules.
  ...(sortSafeguardCombinationWithLoadedWasm(combination)),
})

/** Normalize combination payloads loaded from SFC/autosave. */
export function normalizeSafeguardCombination(value: unknown): SafeguardCombination | null {
  const record = toRecord(value)
  if (!record) return null
  const slots: ArtifactTypeId[] = []
  const ranks: RankValue[] = []
  const rarities: RankValue[] = []
  const mainStats: StatVariant[] = []
  const factions: FactionId[] = []
  const metaSetNames: string[] = []

  collectRecursive(record.slots, (leaf) => {
    const parsed = parseNamedOrNumeric(leaf, lookupFromMap(artifactTypeIdByName))
    if (parsed == null) return
    slots.push(parsed as ArtifactTypeId)
  })
  collectRecursive(record.ranks, (leaf) => {
    const parsed = parseRankOrRarity(leaf)
    if (parsed == null) return
    ranks.push(parsed)
  })
  collectRecursive(record.rarities, (leaf) => {
    const parsed = parseRankOrRarity(leaf)
    if (parsed == null) return
    rarities.push(parsed)
  })
  collectRecursive(record.mainStats, (leaf) => {
    const parsed = parseStatVariant(leaf)
    if (parsed === StatVariantEnum.Any) return
    mainStats.push(parsed)
  })
  collectRecursive(record.factions, (leaf) => {
    if (typeof leaf === 'string' && leaf.trim().length === 0) return
    const parsed = parseNamedOrNumeric(leaf, lookupFromMap(factionIdByName))
    if (parsed == null) return
    factions.push(parsed as FactionId)
  })
  collectRecursive(record.metaSetNames, (leaf) => {
    if (typeof leaf !== 'string') return
    const trimmed = leaf.trim()
    if (!trimmed) return
    metaSetNames.push(trimmed)
  })
  // Legacy: metaSetIds was the field name before migration to name-as-primary-key.
  collectRecursive(record.metaSetIds, (leaf) => {
    if (typeof leaf !== 'string') return
    const trimmed = leaf.trim()
    if (!trimmed) return
    metaSetNames.push(trimmed)
  })
  // Older legacy: metaSets predates both metaSetIds and metaSetNames.
  collectRecursive(record.metaSets, (leaf) => {
    if (typeof leaf !== 'string') return
    const trimmed = leaf.trim()
    if (!trimmed) return
    metaSetNames.push(trimmed)
  })

  // Faction wins: if factions are set, restrict slots to accessories only.
  // Artifact pieces cannot carry faction, so including them would be misleading.
  const dedupedFactions = Array.from(new Set(factions)).sort((a, b) => a - b)
  const dedupedSlots = Array.from(new Set(slots)).sort((left, right) => compareArtifactTypes(left, right))
  let normalizedSlots = dedupedSlots
  if (dedupedFactions.length > 0) {
    const accessoryOnly = dedupedSlots.filter((s) => isAccessorySlot(s))
    normalizedSlots = accessoryOnly.length > 0
      ? accessoryOnly
      : (ACCESSORY_SLOT_IDS as typeof dedupedSlots)
  }
  return {
    slots: normalizedSlots,
    sets: parseSetSelections(record.sets),
    metaSetNames: sortUniqueMetaSetNames(metaSetNames),
    ranks: Array.from(new Set(ranks)).sort((a, b) => a - b),
    rarities: Array.from(new Set(rarities)).sort((a, b) => a - b),
    mainStats: sortSafeguardSubstats(Array.from(new Set(mainStats))),
    factions: dedupedFactions,
  }
}

/** Normalize rule payloads; returns null when combination data is invalid. */
export function normalizeSafeguardRule(value: unknown): SafeguardRule | null {
  const record = unwrapSafeguardRuleRecord(value)
  if (!record) return null
  // Separator entries persist minimally (`{ appearance?, Separator: true }`) — no
  // combination or count fields exist to normalize; everything else is a factory default.
  if (toBoolish(record['Separator'] ?? record['separator']) === true) {
    const separatorAppearance = readAppearanceFromRecord(record)
    return {
      ...createFactorySafeguardBuilderDefaults(),
      ...(separatorAppearance ? { appearance: separatorAppearance } : {}),
      separator: true,
    }
  }
  // Membership is NOT a field of a persisted rule any more: the SFC nests members inside a group
  // entry, so only the caller that walks the array (`parseReadableSafeguardEntries`) can see it,
  // and it stamps `group` onto the members it unnests. A lone rule record is therefore ungrouped,
  // which is why nothing below ever writes a `group` field onto the returned rule.
  const combinationSource = record.combination ?? record.tuple ?? value
  const combination = normalizeSafeguardCombination(combinationSource)
  if (!combination) return null

  // IDs are not persisted; the `id` field on legacy payloads is ignored.
  // Appearance is resolved via the shared helper: trusts nested `appearance` when present,
  // otherwise falls back to flat `name`/`fgcolor` with legacy [#RRGGBB] directive parsing.
  const appearance = readAppearanceFromRecord(record)
  const requiredCount = Math.max(1, toFiniteFloor(record.requiredCount) ?? 1)
  const countMode = (
    Object.prototype.hasOwnProperty.call(record, 'countMode')
      ? normalizeSafeguardCountMode(record.countMode)
      : sanitizeCountMode(SAFEGUARD_DEFAULT_COUNT_MODE)
  )

  const parsedSubstats = (() => {
    const out: StatVariant[] = []
    const collectFrom = (source: unknown): void => {
      collectRecursive(source, (leaf) => {
        const parsed = parseStatVariant(leaf)
        if (parsed === StatVariantEnum.Any || parsed === StatVariantEnum.RollCount) return
        out.push(parsed)
      })
    }
    collectFrom(record.substats)
    if (out.length === 0) collectFrom(record.substatTargets)
    if (out.length === 0) collectFrom(record.substat)
    return sortSafeguardSubstats(Array.from(new Set(out)))
  })()
  const parsedSubstatMatch = (
    Object.prototype.hasOwnProperty.call(record, 'substatMatch')
      // Pass substat count so legacy "all" migrates to the correct numeric threshold.
      ? normalizeSafeguardSubstatMatch(record.substatMatch, parsedSubstats.length)
      : SafeguardSubstatMatch.Min1
  )
  const substatMatch = parsedSubstats.length === 0 ? SafeguardSubstatMatch.Min1 : parsedSubstatMatch

  const weightsSource = (
    Object.prototype.hasOwnProperty.call(record, 'substatWeights')
      ? record.substatWeights
      : record.substatWeighting
  )
  // Parse optional per-level threshold block; accepts both the legacy single-number form
  // and the current object form. Falls back to null (disabled) on invalid/absent values.
  const improvementChanceThreshold = normalizeLegacyImprovementChanceThreshold(
    record.improvementChanceThreshold as number | SafeguardImprovementChanceLevelThresholds | null | undefined,
  )
  // Normalize tags using the shared tag helper so invalid values are filtered out.
  const tags = normalizeTagList(record.tags) ?? []
  // Run the substat-dependents gate so no caller receives a rule where
  // improvement-chance or weights are set without any substats to back them.
  // Also enforce the faction→accessory-slots invariant so loaded payloads
  // cannot smuggle in a faction filter with empty slots.
  return normalizeSafeguardFactionSlotScope(normalizeSafeguardSubstatDependents({
    ...(appearance ? { appearance } : {}),
    tags,
    combination,
    requiredCount,
    ...safeguardSetCountsField(parseSafeguardSetCounts(record[SFC_SAFEGUARD_FIELD_REQUIRED_COUNT_BY_SET])),
    activation: normalizeSafeguardActivation(record.activation),
    countMode,
    // v2 is the current field. Old field: ranking path (substats set) was a no-op before
    // fc80d5ef, so downgrade to false; non-ranking path was correct, so preserve the value.
    ignorePreviousSafeguards: 'ignorePreviousSafeguards_v2' in record
      ? (toBoolish(record['ignorePreviousSafeguards_v2']) ?? SAFEGUARD_DEFAULT_IGNORE_PREVIOUS_SAFEGUARDS)
      : parsedSubstats.length > 0
        ? false
        : (toBoolish(record.ignorePreviousSafeguards) ?? SAFEGUARD_DEFAULT_IGNORE_PREVIOUS_SAFEGUARDS),
    ignoreEquippedInCollection: toBoolish(record.ignoreEquippedInCollection) ?? SAFEGUARD_DEFAULT_IGNORE_EQUIPPED_IN_COLLECTION,
    ignoreEquippedInVault: toBoolish(record.ignoreEquippedInVault) ?? SAFEGUARD_DEFAULT_IGNORE_EQUIPPED_IN_VAULT,
    substats: parsedSubstats,
    substatMatch,
    substatWeights: parseSubstatWeights(weightsSource),
    // Absent in older SFC payloads → false, preserving their original (substat-only) scoring.
    weightMainStatByRank: toBoolish(record.weightMainStatByRank) ?? false,
    // Absent in older SFC payloads → neutral default (1.0), so their scoring is unchanged.
    mainStatRankWeightFactor: parseMainStatRankWeightFactor(record.mainStatRankWeightFactor),
    improvementChanceThreshold,
  }))
}

/**
 * normalizeSafeguardFactionSlotScope
 *
 * Faction filters only apply to accessory artifacts (ring/amulet/banner). A rule
 * with `factions` set but `slots = []` ("Any slot") would silently target artifact
 * pieces that can never satisfy the faction filter. This mirrors
 * normalizeFactionSlotScope on the recipe side: when factions are non-empty and
 * slots are empty, fill slots with all three accessory ids so the saved rule is
 * internally consistent. Called by the multi-edit apply pipeline and by the
 * single-edit insert/apply handlers in App.tsx.
 */
export function normalizeSafeguardFactionSlotScope(rule: SafeguardRule): SafeguardRule {
  const factions = rule.combination.factions ?? []
  if (factions.length === 0) return rule
  const slots = rule.combination.slots ?? []
  if (slots.length > 0) return rule
  return {
    ...rule,
    combination: {
      ...rule.combination,
      slots: [...ACCESSORY_SLOT_IDS] as typeof rule.combination.slots,
    },
  }
}

/**
 * normalizeSafeguardSubstatDependents
 *
 * Post-parse gate called by normalizeSafeguardRule (covering all load paths) and
 * re-used by the multi-edit apply pipeline in safeguardMultiEditDraft.ts.
 * - Zero substats: clears improvement-chance, substat-match, and substat-weights.
 * - One substat: coerces Min2–Min4 to Min1 (impossible thresholds for a single substat).
 */
export function normalizeSafeguardSubstatDependents(rule: SafeguardRule): SafeguardRule {
  const substats = rule.substats ?? []
  let next = rule

  // With N substats, a numeric threshold > N can never be satisfied — clamp to N.
  // Covers all cases: 1 substat with >=2, 2 substats with >=3, etc.
  // PerSubstat is a non-numeric token so Number() returns NaN and is left untouched.
  if (substats.length >= 1) {
    const threshold = Number(next.substatMatch)
    if (Number.isFinite(threshold) && threshold > substats.length) {
      next = { ...next, substatMatch: String(substats.length) as SafeguardSubstatMatch }
    }
    return next
  }
  // Improvement-chance requires at least one substat to be meaningful.
  if (next.improvementChanceThreshold !== SAFEGUARD_DEFAULT_IMPROVEMENT_CHANCE_THRESHOLD) {
    next = { ...next, improvementChanceThreshold: SAFEGUARD_DEFAULT_IMPROVEMENT_CHANCE_THRESHOLD }
  }
  // substatMatch reverts to Min1 (at-least-one default) with no substats to match against.
  if (next.substatMatch !== SafeguardSubstatMatch.Min1) {
    next = { ...next, substatMatch: SafeguardSubstatMatch.Min1 }
  }
  // Prune any stale weight entries (none should remain without substats).
  const pruned = pruneSafeguardsSubstatWeights(next.substatWeights, substats)
  if (pruned !== next.substatWeights) {
    next = { ...next, substatWeights: pruned }
  }
  return next
}

// Read finite positive value for one substat variant from the artifact.
// Shared by both the scoring helper below and safeguardImprovementChance.ts.
const getArtifactSubstatValue = (artifact: NormalizedGearArtifact, variant: number): number => {
  for (const substat of artifact.substats ?? []) {
    if (Number(substat.variant) !== variant) continue
    const value = Number(substat.totalValue)
    if (!Number.isFinite(value) || value <= 0) return 0
    return value
  }
  return 0
}

// How many of `variants` can actually roll as substats on this piece? A substat that duplicates
// the piece's concrete main stat can never appear, which is exactly why the substat filter admits
// such gear VACUOUSLY. The per-variant conflict rule comes from the shared SSOT predicate
// substatMatchesMainVariant (flat-vs-percent aware for HP/ATK/DEF). Mirrors the Rust
// safeguard_possible_substat_count.
const possibleSubstatCount = (
  artifact: NormalizedGearArtifact,
  variants: readonly number[],
): number => {
  // No concrete main stat means nothing is excluded.
  const mainVariant = artifact.mainStat ? Number(artifact.mainStat.variant) : StatVariantEnum.Any
  return variants.filter((variant) => !substatMatchesMainVariant(variant, mainVariant)).length
}

// The `> 0` case of the counting rule above: is a presence gate meaningful for this piece at all?
// A pass ranking only by an impossible variant is vacuous and must not be gated on presence.
const anyRankedSubstatPossible = (
  artifact: NormalizedGearArtifact,
  rankedSubstats: readonly number[],
): boolean => possibleSubstatCount(artifact, rankedSubstats) > 0

// Compute safeguard ranking score using weighted normalized selected substats.
// Each present substat contributes via the shared substatNormalizedContribution helper:
// its weighted normalized current value plus rank-limited glyph potential (stronger glyphs
// at higher ranks), so higher-rank gear scores above an equal-substat lower-rank piece on
// glyphable stats. The main-stat rank bonus is added after the per-substat sum.
// This is a TS parity/diagnostic mirror of the authoritative Rust safeguard_compute_score
// (wasm/rule_engine_core/src/safeguards/mod.rs), which drives the live keep/sell decision and
// improvement chance. This TS copy is not on the runtime path — its only callers are the
// instrument-safeguard-piece tooling script and unit tests; keep it byte-for-byte in step
// with the Rust formula so those parity checks stay meaningful.
export const computeSafeguardScoreFromArtifact = (
  artifact: NormalizedGearArtifact,
  selectedSubstats: readonly number[],
  weights: ReadonlyMap<number, number>,
  // "Weight by Rank" toggle; defaults off so non-passing callers keep substat-only scoring.
  weightMainStatByRank = false,
  // Tunable multiplier on the main-stat rank bonus; defaults to the neutral SSOT default (1.0).
  mainStatRankWeightFactor = SAFEGUARD_MAIN_STAT_RANK_WEIGHT_FACTOR_DEFAULT,
  // The rule's FULL substat selection, when it differs from the slice being ranked. Only the
  // perSubstat path passes both: each pass ranks by one variant while the rule selects several,
  // and the epsilon ladder must classify against the rule's selection so the rule's other picks
  // are never scored as "unselected" padding. Defaults to the ranked slice for every other caller.
  // Mirrors ranked_substats / rule_substats in Rust safeguard_compute_score_for_pass.
  ruleSubstats: readonly number[] = selectedSubstats,
): number => {
  const rank = Number(artifact.rank)
  let total = 0
  // Whether any RANKED substat is actually present — the membership gate mirrored from Rust.
  let hasRankedSubstat = false
  for (const variant of selectedSubstats) {
    const raw = getArtifactSubstatValue(artifact, variant)
    const weight = Number(weights.get(variant) ?? 1)
    if (raw > 0) hasRankedSubstat = true
    // Shared SSOT contribution: normalized current value + rank-limited glyph potential.
    total += substatNormalizedContribution(rank, variant as StatVariant, raw, weight)
  }
  // Presence gate: substats selected but none of the RANKED ones on the piece scores exactly
  // zero, so callers' `score <= 0` filters exclude it. Without this the pass-independent terms
  // below lift a piece lacking the ranked substat above zero, which on the perSubstat path let
  // gear with no DEF% into the DEF% sub-bucket and made that bucket's membership move whenever
  // an unrelated substat's weight changed. Mirrors the Rust gate exactly.
  if (selectedSubstats.length > 0 && !hasRankedSubstat
    && anyRankedSubstatPossible(artifact, selectedSubstats)) return 0
  // Epsilon tie-break ladder for present-but-unselected substats (non-flat lines, then
  // relevance-aligned flats), classified against the rule's full selection. Gated like the
  // main-stat bonus on a non-empty selection (mirrors the Rust scorer's gate exactly).
  if (ruleSubstats.length > 0) {
    total += unselectedSubstatEpsilonBonus(
      (artifact.substats ?? []).map((substat) => ({
        variant: Number(substat.variant),
        value: Number(substat.totalValue),
      })),
      ruleSubstats,
      // Main alignment keys off the piece's own main stat; absent mains disable the tier.
      artifact.mainStat ? Number(artifact.mainStat.variant) : undefined,
      // Slot drives the twin-rollability check (amulet flats count as useful lines).
      Number(artifact.slot),
    )
  }
  // Add the per-artifact main-stat rank bonus. Mirrors safeguard_main_stat_rank_bonus in Rust:
  // gated by the toggle and by having at least one selected substat (constant across levels),
  // scaled by the tunable factor (WEIGHT * factor * ratio). Reaching here means the presence
  // gate passed, so this only tie-breaks gear that genuinely carries a ranked substat.
  if (weightMainStatByRank && ruleSubstats.length > 0 && artifact.mainStat) {
    total += SAFEGUARD_MAIN_STAT_RANK_WEIGHT
      * mainStatRankWeightFactor
      * mainStatRankRatio(rank, Number(artifact.slot), Number(artifact.mainStat.variant))
  }
  return Number.isFinite(total) ? total : 0
}

// Normalize a rule's substatWeights map into a numeric variant→weight map.
// Exported so safeguardImprovementChance.ts imports this instead of duplicating.
export const normalizeRuleWeights = (weights: Partial<Record<number, number>>): ReadonlyMap<number, number> => {
  const out = new Map<number, number>()
  for (const [rawVariant, rawWeight] of Object.entries(weights ?? {})) {
    const variant = Number(rawVariant)
    const weight = Number(rawWeight)
    if (!Number.isFinite(variant) || !Number.isFinite(weight)) continue
    if (variant <= 0) continue
    out.set(Math.floor(variant), weight)
  }
  return out
}

// Empty selection means wildcard; otherwise candidate must be explicitly listed.
// Exported so safeguardImprovementChance.ts shares the same semantics (SSOT).
export const matchesCombinationFilter = (selection: readonly number[], candidate: number): boolean => (
  selection.length === 0 || selection.includes(candidate)
)

// Resolve include/exclude set ID sets from a combination's sets array.
// Excluded entries take priority over included ones; duplicates collapse.
// Exported so safeguardImprovementChance.ts reuses this logic instead of duplicating.
export function resolveSetIdFilter(sets: readonly ArtifactSetSelectionEntry[]): {
  includeSetIds: ReadonlySet<number>
  excludeSetIds: ReadonlySet<number>
} {
  const includeSetIds = new Set<number>()
  const excludeSetIds = new Set<number>()
  for (const entry of sets ?? []) {
    const setId = Number(entry?.id)
    if (!Number.isFinite(setId)) continue
    // Excluded entries win; remove from include if it was already there.
    if (entry?.excluded === true) {
      excludeSetIds.add(setId)
      includeSetIds.delete(setId)
      continue
    }
    // Skip if already in the exclude list.
    if (excludeSetIds.has(setId)) continue
    includeSetIds.add(setId)
  }
  return { includeSetIds, excludeSetIds }
}

/** Shared helper for mapping Gear Inspector artifacts to the detection item key. */
export function getSafeguardItemKey(artifact: NormalizedGearArtifact): number {
  // Delegate item-key derivation to wasm so TS does not duplicate fallback rules.
  return getSafeguardItemKeyWithLoadedWasm(artifact)
}

export type SafeguardGroupKey = string

/** Hash representing the slot+set+main+faction group used for uniqueness filtering. */
export function getSafeguardGroupKey(artifact: NormalizedGearArtifact): SafeguardGroupKey {
  // Delegate group-key derivation to wasm so TS does not duplicate slot/faction rules.
  return getSafeguardGroupKeyWithLoadedWasm(artifact)
}

type SafeguardCountKey = string

export const getSafeguardCountKey = (artifact: NormalizedGearArtifact, mode: SafeguardRuleCountMode): SafeguardCountKey => {
  // Keep key derivation in wasm so JS cannot drift from detection semantics.
  const normalizedMode = sanitizeCountMode(mode)
  // Slot drives faction normalization because non-accessories always use faction 0.
  const slot = Number(artifact.slot)
  const faction = isAccessorySlot(slot) ? Number(artifact.faction ?? 0) : 0
  // Main stat is encoded as StatVariant number; missing maps to Any sentinel.
  const mainStat = Number(artifact.mainStat?.variant ?? StatVariantEnum.Any)
  // Delegate final key construction to wasm (single source of truth).
  return getSafeguardCountKeyWithLoadedWasm({
    slot,
    set: Number(artifact.set),
    faction,
    mainStat,
    countMode: normalizedMode,
  })
}

// resolveArtifactCompatibleSetIds keeps accessory-only sets out of artifact pools.
const resolveArtifactCompatibleSetIds = (): readonly ArtifactSetId[] => {
  // Merge fixed + variable artifact sets while keeping numeric order stable.
  const combined = [
    ...getArtifactFixedSetIds(),
    ...getArtifactVariableSetIds(),
  ]
  // Deduplicate the merged pool without changing numeric ordering.
  const deduped = Array.from(new Set<number>(combined.map((value) => Number(value))))
    .sort(compareArtifactSets)
    .map((value) => value as ArtifactSetId)
  return deduped
}

type SafeguardWasmExpectedGroupDomainPayload = {
  slotOrder: ArtifactTypeId[]
  accessoryCompatibleSetIds: ArtifactSetId[]
  artifactCompatibleSetIds: ArtifactSetId[]
  allowedMainBySlot: Record<string, StatVariant[]>
  allFactionIds: FactionId[]
}

// Build a compact domain payload so wasm can enumerate expected scope groups
// without duplicating TS-only catalogs or runtime set expansion logic.
// Returns the normalized domain as an opaque wire object (short field names) for WASM consumption.
const buildSafeguardExpectedBucketDomain = (): Record<string, unknown> => {
  // Serialize slot->main map as plain arrays so wasm can normalize ordering.
  const allowedMainBySlot: Record<string, StatVariant[]> = {}
  for (const [slotKey, allowed] of Object.entries(ALLOWED_MAIN_BY_SLOT)) {
    allowedMainBySlot[String(slotKey)] = Array.from(allowed) as StatVariant[]
  }
  // Build a raw domain snapshot and let wasm apply canonical sorting/dedupe.
  const rawDomain: SafeguardWasmExpectedGroupDomainPayload = {
    slotOrder: PREFERRED_ARTIFACT_TYPE_ORDER.map((value) => Number(value) as ArtifactTypeId),
    accessoryCompatibleSetIds: getAccessorySlotsCompatibleSetIds().map((value) => Number(value) as ArtifactSetId),
    artifactCompatibleSetIds: resolveArtifactCompatibleSetIds().map((value) => Number(value) as ArtifactSetId),
    allowedMainBySlot,
    allFactionIds: ALL_FACTION_IDS.slice(),
  }
  return normalizeSafeguardExpectedBucketDomainWithLoadedWasm(rawDomain)
}

const isSafeguardDetectionSnapshot = (value: unknown): value is SafeguardDetectionSnapshot => (
  value != null
  && typeof value === 'object'
  && Array.isArray((value as { entries?: unknown }).entries)
)

export function collectSafeguardCandidates(params: {
  rows: readonly GearInspectorPreviewRow[]
  baseRules: readonly HsfRuleWithRecipe[]
  recipeModes: SellfileExportMode[]
  ignoreSafeguardRecipeIndices?: ReadonlySet<number>
}): SafeguardCandidateSnapshot {
  const { rows, baseRules, recipeModes } = params
  // Allow safeguard detection to skip recipes that only protect rework fodder.
  const ignoreRecipeSet = params.ignoreSafeguardRecipeIndices && params.ignoreSafeguardRecipeIndices.size > 0
    ? params.ignoreSafeguardRecipeIndices
    : null
  if (!rows.length) return { candidates: [], uniqueItemKeys: new Set() }
  const baseRuleList: HsfRuleWithRecipe[] = Array.isArray(baseRules) ? [...baseRules] : []
  // Pass canonical preview rows and let wasm derive matcher keys/flags.
  // WASM-first candidate snapshot keeps collection semantics in Rust.
  try {
    const snapshot = collectSafeguardCandidatesWithLoadedWasm({
      rows,
      rules: baseRuleList,
      recipeModes,
      ...(ignoreRecipeSet ? { ignoreSafeguardRecipeIndices: ignoreRecipeSet } : {}),
    })
    const candidates: SafeguardCandidate[] = snapshot.candidates.map((entry) => {
      const row = rows[entry.rowIndex]!
      return {
        row,
        artifact: row.artifact,
        itemKey: entry.itemKey,
        bucketKey: entry.bucketKey,
        isSold: entry.isSold === true,
      }
    })
    const uniqueItemKeys = new Set<number>(snapshot.uniqueItemKeys.map((value) => Number(value)))
    return { candidates, uniqueItemKeys }
  } catch (error) {
    // Keep the error actionable so callers know warmup/compat requirements.
    throw new Error(`WASM safeguard candidate collection is unavailable: ${String(error)}`, { cause: error })
  }
}

// Combined safeguard helper runs collect + detect in one wasm roundtrip.
// Callers that need both outputs should prefer this over two separate calls.
export function collectAndComputeSafeguardProtection(
  params: SafeguardCollectAndDetectParams,
): SafeguardCollectAndDetectSnapshot {
  const { rows, baseRules, recipeModes, rules, enabled, now } = params
  const ignoreRecipeSet = params.ignoreSafeguardRecipeIndices && params.ignoreSafeguardRecipeIndices.size > 0
    ? params.ignoreSafeguardRecipeIndices
    : null
  const timestamp = Number.isFinite(now) ? Number(now) : Date.now()
  if (!rows.length) {
    return {
      candidates: { candidates: [], uniqueItemKeys: new Set() },
      detection: { scannedAt: timestamp, entries: [] },
    }
  }
  const baseRuleList: HsfRuleWithRecipe[] = Array.isArray(baseRules) ? [...baseRules] : []
  // Pre-compute improvement chances when any rule uses improvementChanceThreshold; the results
  // are passed to the detection WASM call so ranking can gate on the threshold.
  const hasThreshold = safeguardRulesHaveImprovementThreshold(rules)
  // Unwrap the { entries, diag } wrapper; diag is only used in the worker dev-tracing path.
  const improvementChances = hasThreshold ? (computeImprovementChanceWithLoadedWasm({ rules, enabled })?.entries ?? []) : []
  // Pass canonical rows/rules and let wasm produce the detection payload.
  const combined = collectAndComputeSafeguardProtectionWithLoadedWasm({
    rows,
    rules: baseRuleList,
    recipeModes,
    ...(ignoreRecipeSet ? { ignoreSafeguardRecipeIndices: ignoreRecipeSet } : {}),
    safeguardRules: rules,
    improvementChances,
    expectedBucketDomain: buildSafeguardExpectedBucketDomain(),
    enabled,
    now: timestamp,
  })
  // Reattach UI row references on the TS side for compatibility.
  const candidates: SafeguardCandidate[] = combined.candidates.map((entry) => {
    const row = rows[entry.rowIndex]!
    return {
      row,
      artifact: row.artifact,
      itemKey: entry.itemKey,
      bucketKey: entry.bucketKey,
      isSold: entry.isSold === true,
    }
  })
  const uniqueItemKeys = new Set<number>(combined.uniqueItemKeys.map((value) => Number(value)))
  if (!isSafeguardDetectionSnapshot(combined.detection)) {
    throw new Error('WASM safeguard combined pipeline returned an invalid detection payload.')
  }
  return {
    candidates: { candidates, uniqueItemKeys },
    detection: combined.detection,
  }
}

// toWasmTestItem now lives in ./wasm/wasmRuleEngine.ts (SSOT moved alongside the
// evaluate wrappers that depend on it).  Re-exported here so downstream callers
// importing from './safeguards' keep working without changing their import paths,
// and so the toWasmSafeguardCandidate helper below can keep calling it locally.
// See the canonical definition for the full rationale (drift gate +
// heap-fragmentation mitigation).
export { toWasmTestItem }

// Build a compact WASM artifact payload from a NormalizedGearArtifact.
// Includes only the fields SafeguardWasmArtifactRawIn reads, eliminating
// serde_wasm_bindgen overhead from iterating ignored properties — which is
// catastrophically slow in Firefox for 8k+ artifacts with 9-field NormalizedStat substats.
// mainStat is passed as a plain variant number so serde immediately matches Variant(i64),
// skipping the failed object-attempt of the untagged enum fallback path.
// Reused by both toWasmArtifactStoreRow (store path) and toWasmSafeguardCandidate
// (compute_safeguard_protection_value path) to keep the projection SSOT.
export const toWasmArtifactStoreInput = (artifact: NormalizedGearArtifact): WasmArtifactStoreInput => ({
  id: artifact.id,
  slot: artifact.slot,
  set: artifact.set,
  rank: artifact.rank,
  rarity: artifact.rarity,
  level: artifact.level,
  exactLevel: artifact.exactLevel ?? null,
  faction: artifact.faction,
  mainStat: artifact.mainStat?.variant ?? null,
  substats: artifact.substats.map((s) => ({
    variant: s.variant,
    isFlat: s.isFlat,
    // `value` is the engine-canonical value (== totalValue for normalized substats);
    // SafeguardWasmSubstatRawIn declares both, so the projection must populate both
    // to keep ts-rs's strict `T | null` contract satisfied. Runtime Rust treats
    // either as a fallback via #[serde(default)], so the duplication is harmless.
    value: s.totalValue ?? null,
    totalValue: s.totalValue ?? null,
    rolls: s.rolls ?? null,
  })),
  // Forward the nested champion reference so the WASM safeguard parser can read
  // `equippedChampion.location` (collection/vault). null when the artifact has no
  // equipped-champion link or the location is unknown.
  equippedChampion: artifact.equippedChampion?.location != null
    ? { location: artifact.equippedChampion.location }
    : null,
  // Trim gearInspectorItem via toWasmTestItem — see that function's comment for why.
  gearInspectorItem: toWasmTestItem(artifact.gearInspectorItem),
})

// Wrap the artifact projection in the row shape SafeguardCollectRowFastIn expects.
// Thin wrapper around toWasmArtifactStoreInput so both call sites share the projection.
export const toWasmArtifactStoreRow = (artifact: NormalizedGearArtifact): WasmArtifactStoreRow => ({
  artifact: toWasmArtifactStoreInput(artifact),
})

// ── Artifact content fold (SSOT) ────────────────────────────────────────────────────────
// SSOT for "which artifact fields affect pipeline output": exactly the fields that cross to
// WASM and affect matching/merge/detection — i.e. the projection in toWasmArtifactStoreInput
// / toWasmTestItem: id, slot, set, rank, rarity, level, exactLevel, faction, mainStat.variant,
// each substat's (variant, isFlat, totalValue, rolls), and equippedChampion.location. It must
// NOT fold fields that are display-only or never reach the engine — `lastUseLocalTimestamp`
// (changes every game round → would defeat round-trip hits), `rerollCount`, `ascension`,
// `source`, `isLocked`, and champion id/name/rarity — none of which are in the WASM projection.
// Any output-affecting field omitted here = a stale cache hit / skipped re-store; any display
// field included = missed hits. Keep this in lockstep with toWasmArtifactStoreInput.
//
// Note on gearInspectorItem: toWasmArtifactStoreInput also forwards `gearInspectorItem`, but
// toWasmTestItem reads only `previewExtras.id` from it — and that id is `row.ID`, the same value
// as `artifact.id` (see gearDbNormalizer) — so folding `a.id` covers it. No separate term needed.
//
// Shared by BOTH artifact-content fingerprints so they cannot diverge on field coverage:
//   - computeArtifactSetContentHash (pipeline result cache key, App.tsx)
//   - the rule-cache worker's store-rows skip fingerprint (ruleCacheWorker.ts)

// Two independent 32-bit FNV-ish lanes, combined → effectively ~53 bits of key space —
// collision probability negligible at ~8k artifacts, far better than a single 32-bit hash.
export type ArtifactContentFold = { h1: number; h2: number }

// Fresh fold state seeded with the FNV offset/prime constants.
export const createArtifactContentFold = (): ArtifactContentFold => ({ h1: 0x811c9dc5 | 0, h2: 0x1000193 | 0 })

// Mix one integer into both lanes (mutates state; hoisted so the per-artifact fold below
// does not allocate a closure per artifact).
const mixArtifactFold = (state: ArtifactContentFold, n: number): void => {
  const v = n | 0
  state.h1 = Math.imul(state.h1 ^ v, 0x01000193) | 0
  state.h2 = Math.imul(state.h2 ^ v, 0x85ebca6b) | 0
}

// Fold ONE artifact's WASM-projected content into the running state (mutates).
// Order matters: callers fold artifacts in pipeline consumption order (no sort).
export const foldArtifactWasmProjection = (state: ArtifactContentFold, a: NormalizedGearArtifact): void => {
  mixArtifactFold(state, a.id)
  mixArtifactFold(state, a.slot); mixArtifactFold(state, a.set)
  mixArtifactFold(state, a.rank); mixArtifactFold(state, a.rarity); mixArtifactFold(state, a.level)
  mixArtifactFold(state, a.exactLevel ?? -1)
  mixArtifactFold(state, a.faction)
  mixArtifactFold(state, a.mainStat?.variant ?? -1)
  mixArtifactFold(state, a.substats.length)
  for (const s of a.substats) {
    mixArtifactFold(state, s.variant)
    mixArtifactFold(state, s.isFlat ? 1 : 0)
    // totalValue can be fractional; scale + round so equal values fold identically.
    mixArtifactFold(state, Math.round((s.totalValue ?? 0) * 1000))
    mixArtifactFold(state, s.rolls ?? -1)
  }
  // equippedChampion.location (collection/vault) drives safeguard ignore-equipped logic; it is
  // the only champion-derived field in the WASM projection. Fold its string deterministically.
  const loc = a.equippedChampion?.location ?? ''
  mixArtifactFold(state, loc.length)
  for (let i = 0; i < loc.length; i += 1) mixArtifactFold(state, loc.charCodeAt(i))
  // Per-artifact terminator so [A,B] and [AB] (boundary-ambiguous folds) can't collide.
  mixArtifactFold(state, 0x9e3779b9)
}

// Render the fold as a compact string key: unsigned base-36 lanes + element count
// (the count term is extra safety on top of the per-artifact terminator).
export const artifactContentFoldKey = (state: ArtifactContentFold, count: number): string =>
  `${(state.h1 >>> 0).toString(36)}.${(state.h2 >>> 0).toString(36)}.${count}`

// Content fingerprint of the artifact dataset for the pipeline result cache (App.tsx). Two
// datasets with the same fingerprint produce byte-identical pipeline output (matches, merged
// rules, detection), so a cache keyed on it lets an add-then-remove endpoint round-trip reuse
// a prior result instead of recomputing (~3.9 s on large accounts).
export const computeArtifactSetContentHash = (artifacts: readonly NormalizedGearArtifact[]): string => {
  const state = createArtifactContentFold()
  for (const a of artifacts) foldArtifactWasmProjection(state, a)
  return artifactContentFoldKey(state, artifacts.length)
}

// Project a SafeguardCandidate into the WASM wire shape declared by
// SafeguardWasmCandidateFastIn. Drops the TS-side `row: GearInspectorPreviewRow`
// reference (Rust does not read it) and projects the artifact down to only the
// fields SafeguardWasmArtifactRawIn declares.  Required by the JSON-string path of
// compute_safeguard_protection_value: deny_unknown_fields would otherwise reject
// the payload because of the extra `row` key.
export const toWasmSafeguardCandidate = (candidate: SafeguardCandidate): WasmSafeguardCandidateInput => ({
  itemKey: candidate.itemKey,
  bucketKey: candidate.bucketKey,
  isSold: candidate.isSold,
  artifact: toWasmArtifactStoreInput(candidate.artifact),
})

// Project a GearInspectorPreviewRow into the WASM wire shape declared by
// SafeguardCollectRowFastIn (wasm/rule_engine_core/src/safeguards/fast_path_types.rs).
// Required by the JSON-string path of collect_safeguard_candidates_value and
// collect_and_compute_safeguard_protection_value: deny_unknown_fields rejects the
// preview row's `match` / `matchingRecipeIndices` / `matchingRecipeDecisions` fields
// (Rust derives base-match presence from baseMatch alone — the row's
// `match` field is the post-safeguard outcome, intentionally not mirrored).
// baseMatch is trimmed to SafeguardCandidateResolveBaseMatchIn's exact field
// set (`keep` + `recipeIdx`) — display-only extras like recipeName / ruleIndex /
// ruleLabel / ruleSource / safeguardRuleId / safeguardRuleOrdinal are stripped.
export const toWasmSafeguardCollectRow = (row: GearInspectorPreviewRow): WasmSafeguardCollectRowInput => ({
  artifact: toWasmArtifactStoreInput(row.artifact),
  // `item` is optional on the wire: Rust falls back to artifact.gearInspectorItem
  // when missing. The TS row carries gearInspectorItem on the artifact already,
  // so we never need to send a separate item — always null.
  item: null,
  // Let Rust derive base-match presence from baseMatch alone (the existing
  // unwrap_or(base_match.is_some()) path).
  baseMatchDefined: null,
  // Trim baseMatch to the exact fields Rust declares
  // (SafeguardCandidateResolveBaseMatchIn: keep + recipeIdx). Display-only extras
  // on GearInspectorPreviewMatch (recipeName / ruleIndex / ruleLabel / ruleSource /
  // safeguardRuleId / safeguardRuleOrdinal) are stripped.
  baseMatch: row.baseMatch != null
    ? { keep: row.baseMatch.keep, recipeIdx: row.baseMatch.recipeIdx }
    : null,
})

// Strip ImprovementChanceWasmEntry to the Rust wire shape declared by
// ImprovementChanceInput in rule_engine_wasm/src/lib.rs.  chancePercent /
// hasMatchingSafeguard / matchedRuleId / ruleOrdinal / debug are display-only
// fields the Rust struct does NOT declare; deny_unknown_fields rejects them now
// that compute_safeguard_protection_value parses via serde_json::from_str.
export const toWasmImprovementChanceInput = (entry: ImprovementChanceWasmEntry): WasmImprovementChanceInput => ({
  artifactId: entry.artifactId,
  chancesByRuleOrdinal: entry.chancesByRuleOrdinal,
})

// Store pre-parsed artifact rows in WASM engine state for the combined evaluate+collect path.
// Must be called after configureWasmRuleEngine and before evaluateAndCollectSafeguardProtection.
// Re-call whenever the artifact DB changes. Rows must include artifact.gearInspectorItem.
export function storeArtifactRows(rows: readonly WasmArtifactStoreRow[]): void {
  storeArtifactRowsWithLoadedWasm({ rows })
}

// Combined evaluate + safeguard-detect helper — replaces the detection phase's
// buildPipelineMatches + collectAndComputeSafeguardProtection two-step sequence.
// Caller must configure the WASM engine via configureWasmRuleEngine and store artifact
// rows via storeArtifactRows before calling this function.
//
// `precomputedImprovementChances` may be supplied by callers that already computed
// improvement-chance entries for the same stored rows and rules (e.g. the rule-cache
// worker computes once for the payload and passes the result here for threshold gating,
// avoiding a second WASM call that would double peak memory pressure).
// When omitted and any rule carries an improvementChanceThreshold, the computation is
// performed internally.
export function evaluateAndCollectSafeguardProtection(params: {
  options?: WasmRuleEngineEvaluateOptions
  rules: readonly SafeguardRule[]
  ignoreSafeguardRecipeIndices?: ReadonlySet<number>
  enabled: boolean
  now?: number
  precomputedImprovementChances?: readonly ImprovementChanceWasmEntry[]
}): { evaluateResults: WasmEvaluateAndCollectSnapshot['evaluateResults']; detection: SafeguardDetectionSnapshot } {
  const { options, rules, enabled } = params
  const timestamp = Number.isFinite(params.now) ? Number(params.now) : Date.now()
  // Use pre-computed entries when the caller already has them; otherwise compute internally
  // only when a threshold rule is present. This prevents a second WASM computation (and
  // second peak-allocation for the result Vec) when the worker supplies entries for the
  // payload alongside this detection call.
  const hasThreshold = safeguardRulesHaveImprovementThreshold(rules)
  let improvementChances: readonly ImprovementChanceWasmEntry[]
  // Treat an EMPTY precomputed array as "not supplied" when a threshold rule is present:
  // threshold-driven keep-list expansion needs real chances, and a caller that has a threshold
  // but passes [] (the worker does this whenever its UI improvement-chance overlay/sort is off)
  // must not silently disable expansion — that made the protected set depend on a display flag.
  // Only a NON-empty precomputed array (or no threshold) skips the recompute.
  if (params.precomputedImprovementChances !== undefined
    && (params.precomputedImprovementChances.length > 0 || !hasThreshold)) {
    improvementChances = params.precomputedImprovementChances
  } else {
    // Unwrap the { entries, diag } wrapper; diag is only used in the worker dev-tracing path.
    improvementChances = hasThreshold ? (computeImprovementChanceWithLoadedWasm({ rules, enabled })?.entries ?? []) : []
  }
  // Rows are read from WASM engine state (stored via storeArtifactRows); no row param needed.
  const result = evaluateAndCollectSafeguardProtectionWithLoadedWasm({
    ...(options !== undefined ? { options } : {}),
    ...(params.ignoreSafeguardRecipeIndices !== undefined ? { ignoreSafeguardRecipeIndices: params.ignoreSafeguardRecipeIndices } : {}),
    safeguardRules: rules,
    improvementChances,
    expectedBucketDomain: buildSafeguardExpectedBucketDomain(),
    enabled,
    now: timestamp,
  })
  if (!isSafeguardDetectionSnapshot(result.detection)) {
    throw new Error('WASM evaluate-and-collect safeguard pipeline returned an invalid detection payload.')
  }
  return { evaluateResults: result.evaluateResults, detection: result.detection }
}

/** Compute Safeguard combination coverage against the candidate sold rows. */
/** Compute Safeguard combination coverage against the candidate sold rows. */
export function computeSafeguardProtection(params: SafeguardDetectionParams): SafeguardDetectionSnapshot {
  const { candidates, rules, enabled, now } = params
  const timestamp = Number.isFinite(now) ? Number(now) : Date.now()
  // Wasm derives expected buckets from the shared domain payload (SSOT path).
  const wasmSnapshot = computeSafeguardProtectionWithLoadedWasm({
    candidates,
    rules,
    expectedBucketDomain: buildSafeguardExpectedBucketDomain(),
    enabled,
    now: timestamp,
  })
  if (isSafeguardDetectionSnapshot(wasmSnapshot)) {
    return wasmSnapshot
  }
  throw new Error('WASM safeguard detection returned an invalid payload.')
}

export function resolveSafeguardRulesWithMetasets<T extends { combination: SafeguardCombination }>(
  rules: readonly T[],
  metasets: readonly Metaset[],
): T[] {
  // Delegate metaset expansion to wasm so include/exclude precedence is SSOT.
  return resolveSafeguardRulesWithMetasetsWithLoadedWasm(rules, metasets)
}

type SafeguardLabelSource = SafeguardRule | HsfRuleWithRecipe | null | undefined

/**
 * Resolve the label to display for a Safeguard rule or injected row.
 * Prefers trimmed rule names, then falls back to a `#id` sentinel when blank.
 */
// Lookup tables map HSF rank/rarity codes to arrays of discrete RankValues.
// Using explicit tables avoids arithmetic that breaks for non-sequential rarity codes.
// Keys use the RankCode/RarityCode named constants (SSOT from types.ts).
const RANK_CODE_TO_VALUES: Readonly<Partial<Record<number, readonly RankValue[]>>> = {
  [RankCode.Any]:     [],
  [RankCode.One]:     [1],
  [RankCode.Two]:     [2],
  [RankCode.Three]:   [3],
  [RankCode.Four]:    [4],
  [RankCode.Five]:    [5],
  [RankCode.Six]:     [6],
  [RankCode.GTE_One]:   [1,2,3,4,5,6],
  [RankCode.GTE_Two]:   [2,3,4,5,6],
  [RankCode.GTE_Three]: [3,4,5,6],
  [RankCode.GTE_Four]:  [4,5,6],
  [RankCode.GTE_Five]:  [5,6],
  [RankCode.LTE_Two]:   [1,2],
  [RankCode.LTE_Three]: [1,2,3],
  [RankCode.LTE_Four]:  [1,2,3,4],
  [RankCode.LTE_Five]:  [1,2,3,4,5],
  [RankCode.LTE_Six]:   [1,2,3,4,5,6],
}

const RARITY_CODE_TO_VALUES: Readonly<Partial<Record<number, readonly RankValue[]>>> = {
  [RarityCode.Any]:           [],
  [RarityCode.Common]:        [1],
  [RarityCode.Uncommon]:      [2],
  [RarityCode.Rare]:          [3],
  [RarityCode.Epic]:          [4],
  [RarityCode.Legendary]:     [5],
  [RarityCode.Mythical]:      [6],
  [RarityCode.GTE_Common]:    [1,2,3,4,5,6],
  [RarityCode.GTE_Uncommon]:  [2,3,4,5,6],
  [RarityCode.GTE_Rare]:      [3,4,5,6],
  [RarityCode.GTE_Epic]:      [4,5,6],
  [RarityCode.GTE_Legendary]: [5,6],
  [RarityCode.LTE_Uncommon]:  [1,2],
  [RarityCode.LTE_Rare]:      [1,2,3],
  [RarityCode.LTE_Epic]:      [1,2,3,4],
  [RarityCode.LTE_Legendary]: [1,2,3,4,5],
  [RarityCode.LTE_Mythical]:  [1,2,3,4,5,6],
}

/**
 * Derive a SafeguardCombination from an existing BuilderRecipe.
 * Rank/rarity codes are expanded to discrete RankValue arrays;
 * factionCode is lifted into a single-element factions array (or empty if Any).
 * Substat and roll-bounds info is intentionally not mapped — safeguards work
 * by slot/set/stat presence, not by roll requirements.
 */
export function buildSafeguardCombinationFromRecipe(recipe: BuilderRecipe): SafeguardCombination {
  // Expand single rank code to an array of matching star values.
  const ranks = [...(RANK_CODE_TO_VALUES[recipe.rankCode] ?? [])] as RankValue[]
  // Resolve effective rarity: auto mode derives the code from substat requirements.
  const effectiveRarityCode = (recipe.rarityMode === 'auto') ? resolveAutoRarityCode(recipe) : recipe.rarityCode
  const rarities = [...(RARITY_CODE_TO_VALUES[effectiveRarityCode] ?? [])] as RankValue[]
  // Faction 0 means Any; lift non-zero codes to a single-element array.
  const factions: FactionId[] = (recipe.factionCode && recipe.factionCode > 0)
    ? [recipe.factionCode]
    : []
  return sortSafeguardCombination({
    slots: [...(recipe.artifactTypes ?? [])],
    sets: [...(recipe.artifactSets ?? [])],
    metaSetNames: [...(recipe.artifactMetaSets ?? [])],
    ranks,
    rarities,
    mainStats: [...(recipe.mainStatsV ?? [])],
    factions,
  })
}

export function resolveSafeguardRuleLabel(source: SafeguardLabelSource): string | null {
  if (!source) return null
  // SafeguardRule carries appearance.name; HsfRuleWithRecipe carries RecipeName.
  const rawName = 'RecipeName' in source
    ? (source as HsfRuleWithRecipe).RecipeName
    : (source as SafeguardRule).appearance?.name
  const normalizedName = normalizeRecipeName(rawName ?? null)
  if (normalizedName) return normalizedName
  const ordinal = ((): number | null => {
    if (typeof source !== 'object' || source === null) return null
    if ('__safeguardRuleOrdinal' in source) {
      const value = Number((source as { __safeguardRuleOrdinal?: number }).__safeguardRuleOrdinal)
      if (Number.isFinite(value) && value > 0) return value
    }
    return null
  })()
  if (ordinal) return `#${ordinal}`
  // Fall back to the legacy __safeguardRuleId stamp on injected HSF rows (HsfRuleWithRecipe).
  const fallbackId = 'RecipeName' in source ? (source as HsfRuleWithRecipe).__safeguardRuleId : null
  if (typeof fallbackId === 'string') {
    const trimmed = fallbackId.trim()
    if (trimmed.length > 0) return `#${trimmed}`
  }
  return null
}

// ── Shared safeguard substat constraint helpers ───────────────────────────────
// These are SSOT exports consumed by both SafeguardBuilderPanel and SafeguardsTab.
// Keeping them here avoids duplicating the logic across component files.

/** Compares two numeric arrays element-wise without allocating new copies. */
export function areArraysEqual(left: readonly number[], right: readonly number[]): boolean {
  // Fast path: shared reference means equal.
  if (left === right) return true
  // Different lengths can never match.
  if (left.length !== right.length) return false
  // Walk in order so position changes are detected.
  for (let i = 0; i < left.length; i++) {
    if (Number(left[i]) !== Number(right[i])) return false
  }
  return true
}

/** Compares two substat weight maps by key-value pairs (order-independent). */
export function areWeightMapsEqual(
  left: Partial<Record<StatVariant, number>> | null | undefined,
  right: Partial<Record<StatVariant, number>> | null | undefined,
): boolean {
  // Fast path: same reference.
  if (left === right) return true
  const leftKeys = Object.keys(left ?? {})
  const rightKeys = Object.keys(right ?? {})
  // Different key counts → cannot match.
  if (leftKeys.length !== rightKeys.length) return false
  for (const key of leftKeys) {
    if (!Object.prototype.hasOwnProperty.call(right ?? {}, key)) return false
    // Normalize to number for a stable comparison across coercion.
    if (Number((left ?? {})[key as unknown as StatVariant]) !== Number((right ?? {})[key as unknown as StatVariant])) {
      return false
    }
  }
  return true
}

/** Drops weight entries for substats that are not in the current selection. */
export function pruneSafeguardsSubstatWeights(
  weights: Partial<Record<StatVariant, number>> | null | undefined,
  selected: readonly StatVariant[],
): Partial<Record<StatVariant, number>> {
  // Nothing to prune when weights are empty.
  if (!weights || Object.keys(weights).length === 0) return {}
  if (!selected.length) return {}
  const allowed = new Set(selected.map((v) => Number(v)))
  const next: Partial<Record<StatVariant, number>> = {}
  for (const [key, raw] of Object.entries(weights)) {
    const variant = Number(key)
    // Skip non-numeric keys and unselected variants.
    if (!Number.isFinite(variant) || !allowed.has(variant)) continue
    const normalized = normalizeGearInspectorSortWeight(Number(raw))
    // Omit entries that equal the default so the map stays compact.
    if (normalized === GEAR_INSPECTOR_SORT_WEIGHT_DEFAULT) continue
    next[variant as StatVariant] = normalized
  }
  return next
}

/**
 * Applies slot/main-stat constraints to the rule's substat selection and
 * updates the substat match + weights accordingly. Returns the same reference
 * when nothing changed so callers can do cheap identity checks.
 */
export function constrainSafeguardSubstats(
  rule: SafeguardRule,
  combination: SafeguardRule['combination'],
): SafeguardRule {
  // Sort the combination first so exports and comparisons stay deterministic.
  const sortedCombination = sortSafeguardCombination(combination)
  // Determine which substats are still valid for the updated slot/main scope.
  const filtered = sortSafeguardSubstats(retainAllowedSubstats(
    rule.substats ?? [],
    (v) => v,
    { slots: sortedCombination.slots, mainStats: sortedCombination.mainStats },
  ))
  // Substat match only applies when a selection exists; reset otherwise.
  const nextMatch = filtered.length > 0 ? rule.substatMatch : SafeguardSubstatMatch.Min1
  // Drop weight entries that no longer have a corresponding substat.
  const nextWeights = pruneSafeguardsSubstatWeights(rule.substatWeights, filtered)
  // Bail early when only the combination changed; avoids a needless re-render.
  const substatsUnchanged = areArraysEqual(filtered, rule.substats ?? [])
  const matchUnchanged = nextMatch === rule.substatMatch
  const weightsUnchanged = areWeightMapsEqual(nextWeights, rule.substatWeights)
  if (substatsUnchanged && matchUnchanged && weightsUnchanged) {
    return { ...rule, combination: sortedCombination }
  }
  return { ...rule, combination: sortedCombination, substats: filtered, substatMatch: nextMatch, substatWeights: nextWeights }
}

/**
 * Returns true when substat weight controls should be available for a rule.
 * Weights apply to Any and All modes: relative weighting shifts which substats
 * score higher when ranking drops. Per Substat forces equal weighting by design
 * since each stat is evaluated independently. This is the single source of
 * truth used by both SafeguardBuilderPanel and SafeguardsTab.
 */
export function safeguardWeightsEnabled(
  substatMatch: SafeguardRule['substatMatch'],
  hasSubstatSelection: boolean,
): boolean {
  // Short-circuit: weights are irrelevant with no substats regardless of mode.
  if (!hasSubstatSelection) return false
  // Per Substat evaluates each stat independently with equal weighting.
  return normalizeSafeguardSubstatMatch(substatMatch) !== SafeguardSubstatMatch.PerSubstat
}
