/**
 * defaults.ts
 *
 * What the recipe builder resets to, and when a recipe counts as being at those defaults.
 */
import { arraysEqual } from '../../lib/array'
import { createFactoryBuilderDefaults } from '../../lib/builderDefaults'
import { BUILDER_USER_DEFAULTS_KEY } from '../../lib/constants'
import { areArtifactSetSelectionsEqual } from '../../lib/gearSets/selection'
import { normalizeExportModeFields, type BuilderRecipe } from '../../lib/hsfBuilder'

// Re-export the shared defaults so the builder panel stays aligned with other consumers.
export { createFactoryBuilderDefaults }

/** The recipe a reset produces: the user's saved defaults over the factory ones, if readable. */
export const loadRecipeBuilderDefaults = (): BuilderRecipe => {
  const factory = createFactoryBuilderDefaults()
  try {
    const raw = localStorage.getItem(BUILDER_USER_DEFAULTS_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    if (!parsed || typeof parsed !== 'object') return factory
    // Older saves spell the export mode differently, so they go through the shared migration.
    return { ...factory, ...normalizeExportModeFields(parsed as Record<string, unknown>) } as BuilderRecipe
  } catch {
    return factory
  }
}

// Same picks? Order carries no meaning in these lists, so both sides are sorted copies.
const sameMembers = (
  left: ReadonlyArray<number | string> | undefined,
  right: ReadonlyArray<number | string> | undefined,
): boolean => arraysEqual([...(left ?? [])].sort(), [...(right ?? [])].sort())

const hasEntries = (value: object | undefined): boolean => Object.keys(value ?? {}).length > 0

/** Does the recipe match these defaults? Absent fields count as the value the builder shows. */
export const matchesBuilderDefaults = (recipe: BuilderRecipe, target: BuilderRecipe): boolean => {
  return (
    (recipe.appearance?.name ?? '') === (target.appearance?.name ?? '') &&
    (recipe.appearance?.fgColor ?? '') === (target.appearance?.fgColor ?? '') &&
    recipe.keep === Boolean(target.keep) &&
    recipe.exportMode === target.exportMode &&
    Number(recipe.rankCode) === Number(target.rankCode) &&
    Number(recipe.rarityCode ?? 0) === Number(target.rarityCode ?? 0) &&
    (recipe.rarityMode ?? 'code') === (target.rarityMode ?? 'code') &&
    (recipe.autoRaritySupplementsThreshold ?? 'rare') === (target.autoRaritySupplementsThreshold ?? 'rare') &&
    Number(recipe.factionCode ?? 0) === Number(target.factionCode ?? 0) &&
    sameMembers(recipe.mainStatsV, target.mainStatsV) &&
    recipe.minLevel === target.minLevel &&
    recipe.maxLevel === target.maxLevel &&
    (recipe.earlyKeepMode ?? 'early') === (target.earlyKeepMode ?? 'early') &&
    sameMembers(recipe.substatsV, target.substatsV) &&
    sameMembers(recipe.fixedSubstatsV, target.fixedSubstatsV) &&
    Number(recipe.minCount) === Number(target.minCount) &&
    Boolean(recipe.autoMinCount) === Boolean(target.autoMinCount) &&
    Boolean(recipe.autoSubstatFlex ?? false) === Boolean(target.autoSubstatFlex ?? false) &&
    Number(recipe.minRequiredRolls ?? 0) === Number(target.minRequiredRolls ?? 0) &&
    Boolean(recipe.autoMinRequiredRolls ?? true) === Boolean(target.autoMinRequiredRolls ?? true) &&
    hasEntries(recipe.substatRollBoundsV) === hasEntries(target.substatRollBoundsV) &&
    sameMembers(recipe.artifactTypes, target.artifactTypes) &&
    areArtifactSetSelectionsEqual(recipe.artifactSets, target.artifactSets) &&
    sameMembers(recipe.artifactMetaSets, target.artifactMetaSets)
  )
}
