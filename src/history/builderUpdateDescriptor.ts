// builderUpdateDescriptor keeps builder history data separate from localization.
import type { BuilderRecipe } from '../lib/hsfBuilder'
import type { Metaset } from '../lib/metasets'
import { GLYPH_NOT, NBSP } from '../lib/constants'
import { isLockedAggregateScopeActive } from '../lib/recipeNormalization'
import { collectMetasetSnapshotEntries, normalizeNumberArray, type MetasetSnapshotEntry } from './historyDescriptorUtils'
import { formatRecipeLabelFromRecipe } from './historyLabelUtils'
import type { TranslateFn } from './historyI18n'
import type { HistoryEntryDescriptor, ResolvedHistoryEntryDescriptor } from './historyDescriptorTypes'
import { snapshotBuilderRecipe, snapshotMetasets } from './historySnapshotUtils'
import { normalizeArtifactSetSelections, splitArtifactSetSelections } from '../lib/gearSets/selection'
import {
  artifactTypeI18nKey,
  compareArtifactSets,
  compareArtifactTypes,
  compareVariants,
  factionI18nKey,
  statVariantI18nKey,
  getLocalizedGearSetName,
  type ArtifactSetId,
  type ArtifactTypeId,
  type StatVariantLike,
} from '../lib/types'
import {
  BUILDER_FIELD_KEYS,
  areBuilderFieldValuesEqual,
  getRecipeFieldValue,
  type BuilderFieldKey,
} from '../lib/recipeMultiEditDraft'
import { createFactoryBuilderDefaults } from '../lib/builderDefaults'

export type { TranslateFn }

type DescribeBuilderRecipeUpdateParams = {
  previous: BuilderRecipe
  next: BuilderRecipe
  index: number
  t: TranslateFn
  lang: string
  metasets: Metaset[]
}

type SummarizeBuilderRecipeDiffParams = {
  previous: BuilderRecipe
  next: BuilderRecipe
  t: TranslateFn
  lang: string
  metasets: Metaset[]
}

type BuilderRecipeDiffSummary = {
  detailLines: string[]
  changedKeys: Set<BuilderFieldKey>
}

// createBuilderRecipeUpdateDescriptor snapshots builder changes for history.
export const createBuilderRecipeUpdateDescriptor = (params: {
  previous: BuilderRecipe
  next: BuilderRecipe
  index: number
  metasets: Metaset[]
}): HistoryEntryDescriptor | null => {
  const { previous, next, index, metasets } = params
  const changedKeys = collectChangedFields(previous, next)
  if (changedKeys.size === 0) return null
  return {
    kind: 'builderRecipeUpdate',
    previous: snapshotBuilderRecipe(previous),
    next: snapshotBuilderRecipe(next),
    index,
    metasets: snapshotMetasets(metasets),
  }
}

// Produces a plain BuilderRecipe with the same defaults the builder form uses so
// history helpers can normalize snapshots independently of React state.
export function createHistoryBuilderBaseline(overrides: Partial<BuilderRecipe> = {}): BuilderRecipe {
  // Use the shared defaults so history snapshots stay consistent with the builder UI.
  const base = createFactoryBuilderDefaults()
  // Overrides let callers tweak just the fields they need for comparison.
  return { ...base, ...overrides }
}

// describeBuilderRecipeUpdate localizes a builder update descriptor at render time.
export function describeBuilderRecipeUpdate(params: DescribeBuilderRecipeUpdateParams): ResolvedHistoryEntryDescriptor | null {
  const { previous, next, index, t, lang, metasets } = params
  const { detailLines, changedKeys } = summarizeBuilderRecipeDiff({ previous, next, t, lang, metasets })
  if (changedKeys.size === 0) return null

  const label = buildRecipeLabel(index, next, t)
  const title = t('historyBuilderSavedTitle', { label })
  const descriptor: ResolvedHistoryEntryDescriptor = detailLines.length > 0
    ? { title, detailLines }
    : { title }
  return descriptor
}

/**
 * summarizeBuilderRecipeDiff
 *
 * Re-uses the builder preview formatting helpers to describe what changed between
 * two recipes. Shared by the history timeline and snapshot helpers.
 */
function summarizeBuilderRecipeDiff(params: SummarizeBuilderRecipeDiffParams): BuilderRecipeDiffSummary {
  const { previous, next, t, lang, metasets } = params
  const changed = collectChangedFields(previous, next)
  if (changed.size === 0) {
    return { detailLines: [], changedKeys: changed }
  }

  const detailLines: string[] = []
  let slotDiffLine: string | null = null
  let metasetDiffLine: string | null = null
  let artifactSetsDiffLine: string | null = null

  if (changed.has('appearanceName') || changed.has('appearanceFgColor')) {
    pushDiff(detailLines, t, t('builderRecipeName'), formatName(previous, t), formatName(next, t))
  }
  if (changed.has('keep')) {
    pushInlineDiff(detailLines, t, t('builderAction'), formatKeepValue(previous, t), formatKeepValue(next, t))
  }
  if (changed.has('exportMode')) {
    pushInlineDiff(detailLines, t, t('historyBuilderExportModeLabel'), formatExportModeValue(previous, t), formatExportModeValue(next, t))
  }
  if (changed.has('tags')) {
    pushInlineDiff(detailLines, t, t('builderTagsLabel'), formatTagsValue(previous, t), formatTagsValue(next, t))
  }
  if (changed.has('rankCode')) {
    pushDiff(detailLines, t, t('builderRank'), formatRankValue(previous, t), formatRankValue(next, t))
  }
  if (hasAny(changed, ['rarityMode', 'rarityCode', 'autoRaritySupplementsThreshold'])) {
    pushInlineDiff(detailLines, t, t('filterRarity'), formatRarityValue(previous, t), formatRarityValue(next, t))
  }
  if (changed.has('factionCode')) {
    pushInlineDiff(detailLines, t, t('builderFaction'), formatFactionValue(previous, t), formatFactionValue(next, t))
  }
  if (hasAny(changed, ['minLevel', 'maxLevel'])) {
    pushInlineDiff(detailLines, t, t('historyBuilderLevelsLabel'), formatLevelWindowValue(previous, t), formatLevelWindowValue(next, t))
  }
  if (changed.has('artifactTypes')) {
    slotDiffLine = makeSlotsDiffLine(previous, next, t)
  }
  if (changed.has('artifactMetaSets')) {
    metasetDiffLine = makeMetasetsDiffLine(previous, next, metasets, t)
  }
  if (changed.has('artifactSets')) {
    artifactSetsDiffLine = makeArtifactSetsDiffLine(previous, next, t, lang)
  }
  if (changed.has('mainStatsV')) {
    detailLines.push(makeMainStatsDiffLine(previous, next, t))
  }
  if (hasAny(changed, ['substatsV', 'fixedSubstatsV', 'substatRollBoundsV'])) {
    detailLines.push(makeSubstatsDiffLine(previous, next, t))
  }
  if (hasAny(changed, ['minCount', 'autoMinCount', 'autoSubstatFlex'])) {
    pushInlineDiff(detailLines, t, t('builderRequiredSubstats'), formatRequiredSubstatsValue(previous, t), formatRequiredSubstatsValue(next, t))
  }
  if (hasAny(changed, ['minRequiredRolls', 'lockedMinRequiredRolls', 'autoMinRequiredRolls'])) {
    pushInlineDiff(detailLines, t, t('builderMinRequiredRolls'), formatMinRequiredRollsValue(previous, t), formatMinRequiredRollsValue(next, t))
  }
  if (changed.has('earlyKeepMode')) {
    pushInlineDiff(detailLines, t, t('builderMilestoneThresholds'), formatMilestoneModeValue(previous, t), formatMilestoneModeValue(next, t))
  }
  if (slotDiffLine) {
    detailLines.push(slotDiffLine)
  }
  if (metasetDiffLine) {
    detailLines.push(metasetDiffLine)
  }
  if (artifactSetsDiffLine) {
    detailLines.push(artifactSetsDiffLine)
  }
  return { detailLines, changedKeys: changed }
}

/**
 * makeBuilderRecipeSnapshotLines
 *
 * Serializes the current recipe values into the structured JSON blobs consumed by
 * BuilderTooltipContent. Unlike summarizeBuilderRecipeDiff it only emits “after”
 * values so add/delete history entries can re-use the same UI components without
 * implying a change.
 */
export function makeBuilderRecipeSnapshotLines(params: { recipe: BuilderRecipe; metasets: Metaset[]; t: TranslateFn; lang: string }): string[] {
  const { recipe, metasets, t, lang } = params
  const lines: string[] = []
  const tagsLine = makeTagsSnapshotLine(recipe, t)
  if (tagsLine) lines.push(tagsLine)
  const slots = makeSlotsSnapshotLine(recipe, t)
  if (slots) lines.push(slots)
  const metasetsLine = makeMetasetSnapshotLine(recipe, metasets, t)
  if (metasetsLine) lines.push(metasetsLine)
  const setsLine = makeArtifactSetsSnapshotLine(recipe, t, lang)
  if (setsLine) lines.push(setsLine)
  const mainStats = makeMainStatsSnapshotLine(recipe, t)
  if (mainStats) lines.push(mainStats)
  const substats = makeSubstatsSnapshotLine(recipe, t)
  if (substats) lines.push(substats)
  return lines
}

export function collectChangedFields(previous: BuilderRecipe, next: BuilderRecipe): Set<BuilderFieldKey> {
  const changed = new Set<BuilderFieldKey>()
  for (const key of BUILDER_FIELD_KEYS) {
    if (!areBuilderFieldValuesEqual(key, getRecipeFieldValue(previous, key), getRecipeFieldValue(next, key))) {
      changed.add(key)
    }
  }
  return changed
}

function hasAny(set: Set<BuilderFieldKey>, keys: BuilderFieldKey[]): boolean {
  for (const key of keys) {
    if (set.has(key)) return true
  }
  return false
}

function pushDiff(target: string[], t: TranslateFn, label: string, previous: string, next: string) {
  const prevText = normalizeDisplay(previous, t)
  const nextText = normalizeDisplay(next, t)
  if (prevText === nextText) return
  target.push(t('historyDiffLine', { label, previous: prevText, next: nextText }))
}

function pushInlineDiff(target: string[], t: TranslateFn, label: string, previous: string, next: string) {
  const prevText = normalizeDisplay(previous, t)
  const nextText = normalizeDisplay(next, t)
  if (prevText === nextText) return
  target.push(`${label}: ${prevText}${NBSP}→${NBSP}${nextText}`)
}

function makeSlotsDiffLine(previous: BuilderRecipe, next: BuilderRecipe, t: TranslateFn): string {
  const prevTypes = normalizeNumberArray(previous.artifactTypes).map(Number).sort(compareArtifactTypes)
  const nextTypes = normalizeNumberArray(next.artifactTypes).map(Number).sort(compareArtifactTypes)
  return JSON.stringify({
    kind: 'slotsDiff',
    label: t('builderSlots'),
    previous: prevTypes,
    next: nextTypes,
    previousText: formatArtifactTypesValue(previous, t),
    nextText: formatArtifactTypesValue(next, t),
  })
}

// Single-state slot snapshot for add/delete history entries.
function makeSlotsSnapshotLine(recipe: BuilderRecipe, t: TranslateFn): string | null {
  const types = normalizeNumberArray(recipe.artifactTypes).map(Number).sort(compareArtifactTypes)
  return JSON.stringify({
    kind: 'slotsSnapshot',
    label: t('builderSlots'),
    values: types,
    fallbackText: formatArtifactTypesValue(recipe, t),
  })
}

function makeMainStatsDiffLine(previous: BuilderRecipe, next: BuilderRecipe, t: TranslateFn): string {
  const prevStats = normalizeNumberArray(previous.mainStatsV).map(Number).sort(compareVariants)
  const nextStats = normalizeNumberArray(next.mainStatsV).map(Number).sort(compareVariants)
  return JSON.stringify({
    kind: 'mainStatsDiff',
    label: t('builderMain'),
    previous: prevStats,
    next: nextStats,
    previousText: formatMainStatsValue(previous, t),
    nextText: formatMainStatsValue(next, t),
  })
}

// Single-state main stat snapshot for add/delete history entries.
function makeMainStatsSnapshotLine(recipe: BuilderRecipe, t: TranslateFn): string | null {
  const stats = normalizeNumberArray(recipe.mainStatsV).map(Number).sort(compareVariants)
  return JSON.stringify({
    kind: 'mainStatsSnapshot',
    label: t('builderMain'),
    values: stats,
    fallbackText: formatMainStatsValue(recipe, t),
  })
}

function makeSubstatsDiffLine(previous: BuilderRecipe, next: BuilderRecipe, t: TranslateFn): string {
  const prevStats = normalizeNumberArray(previous.substatsV).map(Number).sort(compareVariants)
  const nextStats = normalizeNumberArray(next.substatsV).map(Number).sort(compareVariants)
  const prevLocked = normalizeNumberArray((previous as { fixedSubstatsV?: number[] }).fixedSubstatsV).map(Number).sort(compareVariants)
  const nextLocked = normalizeNumberArray((next as { fixedSubstatsV?: number[] }).fixedSubstatsV).map(Number).sort(compareVariants)
  const prevBounds = normalizeRollBounds((previous as { substatRollBoundsV?: Record<number, { min?: number; max?: number; any?: boolean }> }).substatRollBoundsV)
  const nextBounds = normalizeRollBounds((next as { substatRollBoundsV?: Record<number, { min?: number; max?: number; any?: boolean }> }).substatRollBoundsV)
  return JSON.stringify({
    kind: 'substatsDiff',
    label: t('builderSubstats'),
    previous: prevStats,
    previousLocked: prevLocked,
    previousBounds: prevBounds,
    next: nextStats,
    nextLocked,
    nextBounds,
    autoFlexPrev: previous.autoSubstatFlex === true,
    autoFlexNext: next.autoSubstatFlex === true,
    previousText: formatSubstatsValue(previous, t),
    nextText: formatSubstatsValue(next, t),
  })
}

// Single-state substat snapshot that preserves locked picks and min/max bounds.
function makeSubstatsSnapshotLine(recipe: BuilderRecipe, t: TranslateFn): string | null {
  const stats = normalizeNumberArray(recipe.substatsV).map(Number).sort(compareVariants)
  const locked = normalizeNumberArray((recipe as { fixedSubstatsV?: number[] }).fixedSubstatsV).map(Number).sort(compareVariants)
  const bounds = normalizeRollBounds((recipe as { substatRollBoundsV?: Record<number, { min?: number; max?: number; any?: boolean }> }).substatRollBoundsV)
  return JSON.stringify({
    kind: 'substatsSnapshot',
    label: t('builderSubstats'),
    variants: stats,
    locked,
    bounds,
    autoFlex: recipe.autoSubstatFlex === true,
    fallbackText: formatSubstatsValue(recipe, t),
  })
}

function makeArtifactSetsDiffLine(previous: BuilderRecipe, next: BuilderRecipe, t: TranslateFn, lang: string): string {
  const prevSelection = normalizeSetSelectionEntries(previous.artifactSets)
  const nextSelection = normalizeSetSelectionEntries(next.artifactSets)
  return JSON.stringify({
    kind: 'setListDiff',
    label: t('setsTitle'),
    previous: prevSelection.included,
    next: nextSelection.included,
    previousExcluded: prevSelection.excluded,
    nextExcluded: nextSelection.excluded,
    previousText: formatArtifactSetListFallback(prevSelection, t, lang),
    nextText: formatArtifactSetListFallback(nextSelection, t, lang),
  })
}

// Single-state artifact-set snapshot for add/delete history entries.
function makeArtifactSetsSnapshotLine(recipe: BuilderRecipe, t: TranslateFn, lang: string): string | null {
  const selection = normalizeSetSelectionEntries(recipe.artifactSets)
  return JSON.stringify({
    kind: 'setListSnapshot',
    label: t('setsTitle'),
    values: selection.included,
    excluded: selection.excluded,
    fallbackText: formatArtifactSetListFallback(selection, t, lang),
  })
}

function makeMetasetsDiffLine(previous: BuilderRecipe, next: BuilderRecipe, metasets: Metaset[], t: TranslateFn): string {
  return JSON.stringify({
    kind: 'metasetDiff',
    label: t('menuMetasetsSection'),
    previous: collectMetasetDiffEntries(previous, metasets),
    next: collectMetasetDiffEntries(next, metasets),
    previousFallback: t('any'),
    nextFallback: t('any'),
  })
}

// Single-state metaset snapshot for add/delete history entries.
function makeMetasetSnapshotLine(recipe: BuilderRecipe, metasets: Metaset[], t: TranslateFn): string | null {
  return JSON.stringify({
    kind: 'metasetSnapshot',
    label: t('menuMetasetsSection'),
    entries: collectMetasetDiffEntries(recipe, metasets),
    fallbackText: t('any'),
  })
}

// Snapshot line for tags so recipe summaries preserve recipe overrides metadata.
function makeTagsSnapshotLine(recipe: BuilderRecipe, t: TranslateFn): string | null {
  // Keep tag output stable and compact for history snapshots.
  const tags = Array.isArray(recipe.tags) ? recipe.tags.map(String).filter(Boolean) : []
  if (tags.length === 0) return null
  return `${t('builderTagsLabel')}: ${tags.join(', ')}`
}

function collectMetasetDiffEntries(recipe: BuilderRecipe, metasets: Metaset[]): MetasetSnapshotEntry[] {
  // Reuse the shared snapshot collector so recipe and safeguard paths stay aligned.
  return collectMetasetSnapshotEntries(recipe.artifactMetaSets ?? [], metasets)
}

type NormalizedSetSelection = { included: number[]; excluded: number[] }

function normalizeSetSelectionEntries(value: BuilderRecipe['artifactSets']): NormalizedSetSelection {
  const normalized = normalizeArtifactSetSelections(value ?? [])
  const split = splitArtifactSetSelections(normalized)
  return {
    included: split.included.map(Number).sort(compareArtifactSets),
    excluded: split.excluded.map(Number).sort(compareArtifactSets),
  }
}

function formatArtifactSetListFallback(selection: NormalizedSetSelection, t: TranslateFn, lang: string): string {
  const includedLabels = selection.included
    .map((setId) => getLocalizedGearSetName(Number(setId) as ArtifactSetId, t, lang).trim())
    .filter((label) => label.length > 0)
  const excludedLabels = selection.excluded
    .map((setId) => getLocalizedGearSetName(Number(setId) as ArtifactSetId, t, lang).trim())
    .filter((label) => label.length > 0)
    .map((label) => `${GLYPH_NOT} ${label}`)
  const labels = [...includedLabels, ...excludedLabels]
  if (labels.length === 0) return t('any')
  return labels.join(', ')
}

function normalizeRollBounds(bounds: Record<number, { min?: number; max?: number; any?: boolean }> | undefined): Record<number, { min?: number; max?: number; any?: boolean }> {
  if (!bounds) return {}
  const out: Record<number, { min?: number; max?: number; any?: boolean }> = {}
  for (const [key, value] of Object.entries(bounds)) {
    const k = Number(key)
    if (!Number.isFinite(k)) continue
    const min = typeof value?.min === 'number' ? clampRoll(value.min) : undefined
    const max = typeof value?.max === 'number' ? clampRoll(value.max, { cap: 4 }) : undefined
    const wildcard = value?.any === true
    if (min !== undefined || max !== undefined || wildcard) {
      out[k] = {
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
        ...(wildcard ? { any: true } : {}),
      }
    }
  }
  return out
}

function normalizeDisplay(value: string, t: TranslateFn): string {
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : t('historyValueEmpty')
}

function buildRecipeLabel(index: number, recipe: BuilderRecipe, t: TranslateFn): string {
  return formatRecipeLabelFromRecipe(index, recipe, t)
}

function formatName(recipe: BuilderRecipe, t: TranslateFn): string {
  const raw = (recipe.appearance?.name ?? '').trim()
  return raw ? `"${raw}"` : t('historyValueEmpty')
}

function formatKeepValue(recipe: BuilderRecipe, t: TranslateFn): string {
  return recipe.keep ? t('keepValueKeep') : t('keepValueSell')
}

function formatExportModeValue(recipe: BuilderRecipe, t: TranslateFn): string {
  const mode = recipe.exportMode ?? 'active'
  switch (mode) {
    case 'disabled': return t('builderExportModeDisabled')
    case 'separator': return t('builderExportModeSeparator')
    default: return t('builderExportModeActive')
  }
}

function formatTagsValue(recipe: BuilderRecipe, t: TranslateFn): string {
  // Use the same normalization as snapshot output.
  const tags = Array.isArray(recipe.tags) ? recipe.tags.map(String).filter(Boolean) : []
  return tags.length > 0 ? tags.join(', ') : t('builderTagsEmpty')
}

function formatRankValue(recipe: BuilderRecipe, t: TranslateFn): string {
  const n = Number(recipe.rankCode ?? 0)
  if (n === 0 || Number.isNaN(n)) return t('any')
  const star = (value: number): string => {
    switch (value) {
      case 1: return t('star1')
      case 2: return t('star2')
      case 3: return t('star3')
      case 4: return t('star4')
      case 5: return t('star5')
      case 6: return t('star6')
      default: return `${value}★`
    }
  }
  if (n >= 1 && n <= 6) return star(n)
  if (n >= 7 && n <= 11) return `≥${NBSP}${star(n - 6)}`
  if (n >= 12 && n <= 16) return `≤${NBSP}${star(n - 10)}`
  return String(n)
}

function formatRarityValue(recipe: BuilderRecipe, t: TranslateFn): string {
  if (recipe.rarityMode === 'auto') {
    const threshold = recipe.autoRaritySupplementsThreshold ?? null
    if (!threshold) return t('headerMenuAuto')
    const tierKey = threshold === 'uncommon'
      ? 'rarityUncommon'
      : threshold === 'epic'
        ? 'rarityEpic'
        : 'rarityRare'
    return t('builderAutoGeLabel', { tier: t(tierKey) })
  }
  return formatRarityCode(recipe.rarityCode, t)
}

function formatRarityCode(code: number | undefined, t: TranslateFn): string {
  const n = Number(code ?? 0)
  if (Number.isNaN(n) || n === 0) return t('any')
  const label = (key: 'rarityCommon' | 'rarityUncommon' | 'rarityRare' | 'rarityEpic' | 'rarityLegendary' | 'rarityMythical'): string => t(key)
  switch (n) {
    case 1: return label('rarityCommon')
    case 2: return label('rarityUncommon')
    case 3: return label('rarityRare')
    case 4: return label('rarityEpic')
    case 5: return label('rarityLegendary')
    case 6: return `≥${NBSP}${label('rarityCommon')}`
    case 7: return `≥${NBSP}${label('rarityUncommon')}`
    case 8: return `≥${NBSP}${label('rarityRare')}`
    case 9: return `≥${NBSP}${label('rarityEpic')}`
    case 10: return `≤${NBSP}${label('rarityUncommon')}`
    case 11: return `≤${NBSP}${label('rarityRare')}`
    case 12: return `≤${NBSP}${label('rarityEpic')}`
    case 13: return `≤${NBSP}${label('rarityLegendary')}`
    case 14: return `≤${NBSP}${label('rarityMythical')}`
    case 15: return label('rarityMythical')
    case 16: return `≥${NBSP}${label('rarityLegendary')}`
    default: return String(n)
  }
}

function formatFactionValue(recipe: BuilderRecipe, t: TranslateFn): string {
  const code = recipe.factionCode ?? 0
  if (!code) return t('any')
  return t(factionI18nKey(code))
}

function clampLevel(level: number | undefined): number {
  if (typeof level !== 'number' || Number.isNaN(level)) return 0
  if (level < 0) return 0
  if (level > 16) return 16
  return level
}

function formatLevelWindowValue(recipe: BuilderRecipe, t: TranslateFn): string {
  const min = clampLevel(recipe.minLevel ?? 0)
  const max = clampLevel(recipe.maxLevel ?? 16)
  const minLabel = `+${min}`
  const maxLabel = `+${max}`
  return t('historyBuilderLevelsValue', { min: minLabel, max: maxLabel })
}

function formatArtifactTypesValue(recipe: BuilderRecipe, t: TranslateFn): string {
  const types = normalizeNumberArray(recipe.artifactTypes)
  if (types.length === 0) return t('any')
  const sorted = types.slice().sort(compareArtifactTypes)
  return sorted.map((typeId) => t(artifactTypeI18nKey(typeId as ArtifactTypeId))).join(', ')
}

function formatMainStatsValue(recipe: BuilderRecipe, t: TranslateFn): string {
  const stats = normalizeNumberArray(recipe.mainStatsV)
  if (stats.length === 0) return t('any')
  const sorted = stats.slice().sort(compareVariants)
  return sorted.map((variant) => t(statVariantI18nKey(variant as StatVariantLike))).join(', ')
}

function formatSubstatsValue(recipe: BuilderRecipe, t: TranslateFn): string {
  const substats = normalizeNumberArray(recipe.substatsV)
  if (substats.length === 0) return t('any')
  const fixed = new Set<number>(normalizeNumberArray(recipe.fixedSubstatsV))
  const sorted = substats.slice().sort(compareVariants)
  return sorted
    .map((variant) => {
      const label = t(statVariantI18nKey(variant as StatVariantLike))
      return fixed.has(Number(variant)) ? `${label} 🔒` : label
    })
    .join(', ')
}

function clampRoll(value: number, opts?: { cap?: number }): number {
  const capped = typeof opts?.cap === 'number' ? opts.cap : 5
  if (Number.isNaN(value)) return 0
  return Math.max(0, Math.min(capped, Math.floor(value)))
}

function formatRequiredSubstatsValue(recipe: BuilderRecipe, t: TranslateFn): string {
  const auto = recipe.autoMinCount === true
  const count = typeof recipe.minCount === 'number' ? recipe.minCount : 0
  const base = auto ? t('headerMenuAuto') : String(count)
  const flex = recipe.autoSubstatFlex
    ? t('builderFlexChipOn')
    : t('builderFlexChipOff')
  return `${base} (${flex})`
}

function formatMinRequiredRollsValue(recipe: BuilderRecipe, t: TranslateFn): string {
  const auto = recipe.autoMinRequiredRolls !== false
  const count = typeof recipe.minRequiredRolls === 'number' ? recipe.minRequiredRolls : 0
  const base = auto ? t('headerMenuAuto') : String(count)
  const scope = isLockedAggregateScopeActive(recipe)
    ? t('builderMinRequiredRollsChipLocked')
    : t('builderMinRequiredRollsChipSelected')
  const lockedCount = typeof recipe.lockedMinRequiredRolls === 'number' ? recipe.lockedMinRequiredRolls : 0
  const lockedSuffix = lockedCount > 0
    ? ` • ${t('builderLockedMinRequiredRollsLabel', { count: lockedCount })}`
    : ''
  return `${base} (${scope}${lockedSuffix})`
}

function formatMilestoneModeValue(recipe: BuilderRecipe, t: TranslateFn): string {
  const mode = (recipe.earlyKeepMode ?? 'early') === 'late' ? 'late' : 'early'
  return mode === 'late' ? t('builderLateLabel') : t('builderEarlyLabel')
}

// normalizeNumberArray lives in the shared history descriptor utils.
