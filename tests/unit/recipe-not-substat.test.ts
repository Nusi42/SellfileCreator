/* eslint import/no-unused-modules: off */

import test from 'node:test'
import assert from 'node:assert/strict'

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildHsfRules, defaultSubstatTargets, type BuilderRecipe } from '../../src/lib/hsfBuilder.js'
import { parseSfcText } from '../../src/lib/sfcIO.js'
import { resolveAllowedSubstatsForSlotsAndMains } from '../../src/lib/statCompatibility.js'
import { normalizeRollBoundsEntry, rollBoundsEqual } from '../../src/components/builderPanel/substatMenuHelpers.js'
import { RankCode, RarityCode, StatVariant, ArtifactSet, ArtifactType, type RankValue, type LevelMilestone } from '../../src/lib/types.js'
import { isMilestoneThresholdsActive } from '../../src/lib/recipeNormalization.js'
import {
  configureWasmRuleEngineWithLoadedWasm,
  evaluateWasmRuleEngineItemsWithLoadedWasm,
  warmupWasmRuleEngine,
} from '../../src/lib/wasm/wasmRuleEngine.js'
import { evaluateMatchesByRecipe, type TestItem } from '../../src/lib/ruleEval.js'
import type { HsfRuleWithRecipe } from '../../src/lib/merge.js'

// ─── helpers ──────────────────────────────────────────────────────────────────

const base = (overrides: Partial<BuilderRecipe> = {}): BuilderRecipe => ({
  keep: true,
  exportMode: 'active',
  rankCode: RankCode.Six,
  rarityCode: RarityCode.Any,
  rarityMode: 'auto',
  minCount: 1,
  autoSubstatFlex: false,
  ...overrides,
})

// ─── normalizeRollBoundsEntry ──────────────────────────────────────────────────

test('normalizeRollBoundsEntry clears min/max/any when not is true', () => {
  assert.deepEqual(normalizeRollBoundsEntry({ not: true }), { not: true })
  assert.deepEqual(normalizeRollBoundsEntry({ not: true, min: 2 }), { not: true })
  assert.deepEqual(normalizeRollBoundsEntry({ not: true, max: 3 }), { not: true })
  assert.deepEqual(normalizeRollBoundsEntry({ not: true, any: true }), { not: true })
  assert.deepEqual(normalizeRollBoundsEntry({ not: true, min: 1, max: 2, any: true }), { not: true })
})

test('normalizeRollBoundsEntry does not set not when false/absent', () => {
  assert.equal(normalizeRollBoundsEntry({ not: false }), null)
  assert.equal(normalizeRollBoundsEntry({}), null)
  assert.deepEqual(normalizeRollBoundsEntry({ min: 1 }), { min: 1 })
})

// ─── rollBoundsEqual ──────────────────────────────────────────────────────────

test('rollBoundsEqual treats not field correctly', () => {
  assert.equal(rollBoundsEqual({ not: true }, { not: true }), true)
  assert.equal(rollBoundsEqual({ not: false }, { not: false }), true)
  assert.equal(rollBoundsEqual({ not: true }, { not: false }), false)
  assert.equal(rollBoundsEqual({ not: true }, null), false)
  assert.equal(rollBoundsEqual(null, { not: true }), false)
  assert.equal(rollBoundsEqual({ min: 1 }, { not: true }), false)
})

// ─── isMilestoneThresholdsActive (exercises hasSubstatThresholds internally) ──

test('isMilestoneThresholdsActive returns true when any bound has not:true', () => {
  const recipe = base({
    substatsV: [StatVariant.SPD, StatVariant.CR],
    substatRollBoundsV: { [StatVariant.CR]: { not: true } },
  })
  assert.equal(isMilestoneThresholdsActive(recipe), true)
})

test('isMilestoneThresholdsActive returns false for wildcard-only bounds', () => {
  const recipe = base({
    substatsV: [StatVariant.SPD],
    substatRollBoundsV: { [StatVariant.SPD]: { any: true } },
  })
  assert.equal(isMilestoneThresholdsActive(recipe), false)
})

// ─── rule generation ──────────────────────────────────────────────────────────

test('recipe with not substat emits Condition ¬ in generated rules', async () => {
  await warmupWasmRuleEngine()
  const recipe = base({
    substatsV: [StatVariant.SPD, StatVariant.CR],
    fixedSubstatsV: [StatVariant.SPD],
    substatRollBoundsV: {
      [StatVariant.CR]: { not: true },
    },
    minCount: 1,
  })
  const rules = buildHsfRules(recipe)
  assert(rules.length > 0, 'expected at least one rule to be generated')
  for (const rule of rules) {
    const notSubs = rule.Substats?.filter(s => s.Condition === '¬') ?? []
    assert(notSubs.length >= 1, `rule has no ¬ substat: ${JSON.stringify(rule.Substats)}`)
    const crSub = notSubs.find(s => s.IsFlat === false && s.ID !== -1)
    assert(crSub != null, 'expected CR-variant ¬ entry in substats')
  }
})

test('not substat is excluded from combination pool — other combos still emit', async () => {
  await warmupWasmRuleEngine()
  // Two positive substats (SPD, HP%) + one not (ATK%) → every rule has SPD+HP% (or just one if minCount=2)
  // and all rules have ATK% ¬.
  const recipe = base({
    substatsV: [StatVariant.SPD, StatVariant.HP, StatVariant.ATK],
    fixedSubstatsV: [],
    substatRollBoundsV: {
      [StatVariant.ATK]: { not: true },
    },
    minCount: 2,
  })
  const rules = buildHsfRules(recipe)
  assert(rules.length > 0, 'expected rules')
  for (const rule of rules) {
    // Every rule must include the ¬ ATK% constraint.
    const notSubs = rule.Substats?.filter(s => s.Condition === '¬') ?? []
    assert(notSubs.length >= 1, 'every rule must have ¬ constraint')
    // No positive ATK entry (>=) should appear.
    const posSubs = rule.Substats?.filter(s => s.Condition === '>=' && s.ID !== -1) ?? []
    const hasATK = posSubs.some(s => s.IsFlat === true && s.ID === 1 /* ATK flat */)
    assert(!hasATK, 'ATK% should not appear as a positive >= substat')
  }
})

test('not substat excluded from minCount accounting', async () => {
  await warmupWasmRuleEngine()
  // minCount=1, substatsV=[SPD, ATK%¬] — ATK% must not raise the effective minCount
  const recipe = base({
    substatsV: [StatVariant.SPD, StatVariant.ATK],
    fixedSubstatsV: [],
    substatRollBoundsV: {
      [StatVariant.ATK]: { not: true },
    },
    minCount: 1,
  })
  const rules = buildHsfRules(recipe)
  // Should generate rules (SPD must appear, ATK¬ appended)
  assert(rules.length > 0, 'expected at least one rule')
  for (const rule of rules) {
    const geSubstats = rule.Substats?.filter(s => s.Condition === '>=') ?? []
    // Only SPD >= threshold; not ATK
    assert(geSubstats.length >= 1, 'should have at least one >= substat (SPD)')
  }
})

test('not substat disqualifies factory collapse', async () => {
  await warmupWasmRuleEngine()
  const recipe = base({
    substatsV: [StatVariant.SPD, StatVariant.CR],
    fixedSubstatsV: [StatVariant.SPD],
    substatRollBoundsV: {
      [StatVariant.CR]: { not: true },
    },
    minCount: 1,
  })
  const rules = buildHsfRules(recipe)
  // Factory collapse would produce presence-only rules; ¬ rules are not factory-collapsed
  // (they carry explicit conditions). We simply assert rules are generated with conditions.
  assert(rules.length > 0)
  const hasConditioned = rules.some(r => r.Substats?.some(s => s.Condition && s.Condition !== ''))
  assert(hasConditioned, 'expected conditioned (non-presence-only) rules due to ¬ substat')
})

test('recipe with ALL substats as "not" emits only ¬ rules (no positive >= substats)', async () => {
  await warmupWasmRuleEngine()
  // Exercises the presence-only WASM path: selectedPoolV=[], notSubstatsV=[SPD].
  const recipe = base({
    substatsV: [StatVariant.SPD],
    substatRollBoundsV: { [StatVariant.SPD]: { not: true } },
    minCount: 1,
    autoMinCount: true,
  })
  const rules = buildHsfRules(recipe)
  assert(rules.length > 0, 'expected rules to be generated')
  for (const rule of rules) {
    const notSub = rule.Substats?.find((s: { Condition?: string }) => s.Condition === '¬')
    assert(notSub != null, `expected ¬ substat in rule: ${JSON.stringify(rule.Substats)}`)
    const posSubs = rule.Substats?.filter((s: { Condition?: string; ID?: number }) => s.Condition === '>=' && s.ID !== -1) ?? []
    assert.equal(posSubs.length, 0, `unexpected positive substats: ${JSON.stringify(posSubs)}`)
  }
})

test('has_substat_thresholds returns true when any bound has not:true (WASM path)', async () => {
  await warmupWasmRuleEngine()
  // Verify the WASM path honours "not" for Auto-rarity determination.
  // A recipe with only ¬ bounds (no min rolls) should still produce rules
  // because hasSubstatThresholds is true and can influence rarity resolution.
  const recipe = base({
    substatsV: [StatVariant.SPD, StatVariant.CR],
    fixedSubstatsV: [StatVariant.SPD],
    substatRollBoundsV: {
      [StatVariant.CR]: { not: true },
    },
    minCount: 1,
  })
  const rules = buildHsfRules(recipe)
  assert(rules.length > 0, 'recipe with ¬ bound should produce rules')
})

// ─── end-to-end: generate rules then evaluate items (gear inspector path) ──────

test('¬ recipe: item WITH the forbidden stat does NOT match any rule', async () => {
  await warmupWasmRuleEngine()
  const recipe = base({
    keep: false,
    substatsV: [StatVariant.SPD],
    substatRollBoundsV: { [StatVariant.SPD]: { not: true } },
    minCount: 1,
    autoMinCount: true,
    rarityMode: 'auto',
    rankCode: RankCode.Six,
  })
  const rules = buildHsfRules(recipe) as HsfRuleWithRecipe[]
  assert(rules.length > 0, 'expected rules to be generated')
  const itemWithSPD: TestItem = {
    slot: ArtifactType.Helmet,
    set: ArtifactSet.Speed,
    rank: 6 as RankValue,
    rarity: 5 as RankValue,    // legendary
    level: 16 as LevelMilestone,
    subValues: { [StatVariant.SPD]: 20 },
  }
  const result = evaluateMatchesByRecipe(rules, itemWithSPD)
  assert.equal(result.firstMatch, null, 'item WITH SPD should not match the ¬ SPD recipe')
})

test('¬ recipe: item WITHOUT the forbidden stat matches a rule', async () => {
  await warmupWasmRuleEngine()
  const recipe = base({
    keep: false,
    substatsV: [StatVariant.SPD],
    substatRollBoundsV: { [StatVariant.SPD]: { not: true } },
    minCount: 1,
    autoMinCount: true,
    rarityMode: 'auto',
    rankCode: RankCode.Six,
  })
  const rules = buildHsfRules(recipe) as HsfRuleWithRecipe[]
  assert(rules.length > 0, 'expected rules to be generated')
  const itemWithoutSPD: TestItem = {
    slot: ArtifactType.Helmet,
    set: ArtifactSet.Speed,
    rank: 6 as RankValue,
    rarity: 5 as RankValue,    // legendary
    level: 16 as LevelMilestone,
    subValues: { [StatVariant.ATK_FLAT]: 200 },  // has ATK but not SPD
  }
  const result = evaluateMatchesByRecipe(rules, itemWithoutSPD)
  assert.notEqual(result.firstMatch, null, 'item WITHOUT SPD should match the ¬ SPD recipe')
  assert.equal(result.firstMatch!.keep, false, 'matched recipe should be a sell recipe')
})

// ─── slot-budget enforcement ──────────────────────────────────────────────────

// A recipe can ask for more than the four substat slots an HSF rule has. The builder then
// rewrites it into several plain rows. Each case is checked against its own definition: the
// same recipe WITHOUT the "not" stats keeps the piece, and the piece has none of them.

const subsets = (pool: readonly number[], size: number): number[][] =>
  size === 0 ? [[]] : pool.flatMap((v, i) => subsets(pool.slice(i + 1), size - 1).map((rest) => [v, ...rest]))

// Substats a piece shows: its rarity's starting count, raised by level steps (Epic: 3, then 4 at +16).
const substatCount = (rarity: number, level: number): number => Math.max(Math.min(rarity - 1, 4), level / 4)

// Rolls per substat position; enough spread to sit on both sides of every roll floor.
const ROLL_SPREADS = [[0, 0, 0, 0], [1, 0, 0, 0], [0, 0, 1, 1], [1, 1, 1, 0], [0, 1, 1, 1], [3, 0, 0, 0], [0, 2, 2, 0], [2, 1, 0, 1]]

const everyPiece = (slot: number, main: number, rank: number): TestItem[] => {
  const minima = defaultSubstatTargets()
  const values = (rank === 5 ? minima.five : minima.six) as Record<number, number>
  const pool = resolveAllowedSubstatsForSlotsAndMains({ slots: [slot as never], mainStats: [main as never] })
  return [1, 2, 3, 4, 5, 6].flatMap((rarity) => [0, 4, 8, 12, 16].flatMap((level) =>
    subsets(pool, substatCount(rarity, level)).flatMap((subs) =>
      ROLL_SPREADS.slice(0, level === 0 ? 2 : undefined).map((rolls) => ({
        slot, set: ArtifactSet.Merciless, rank, rarity, level, main,
        subValues: Object.fromEntries(subs.map((v, i) => [v, (values[v] ?? 1) * (1 + (rolls[i] ?? 0))])),
      } as unknown as TestItem)))))
}

// Compares the recipe with its definition over every piece; returns how many it kept and refused.
const assertMatchesDefinition = (recipe: BuilderRecipe, pieces: TestItem[]): { kept: number; refused: number } => {
  const bounds = recipe.substatRollBoundsV ?? {}
  const isNot = (v: number): boolean => bounds[v]?.not === true
  const forbidden = (recipe.substatsV ?? []).filter(isNot)
  const positive: BuilderRecipe = {
    ...recipe,
    substatsV: (recipe.substatsV ?? []).filter((v) => !isNot(v)),
    substatRollBoundsV: Object.fromEntries(Object.entries(bounds).filter(([v]) => !isNot(Number(v)))),
  }
  const rules = buildHsfRules(recipe)
  for (const rule of rules) assert.equal(rule.Substats?.length, 4, 'an HSF rule has exactly four substat slots')
  const evaluate = (list: ReturnType<typeof buildHsfRules>) => {
    configureWasmRuleEngineWithLoadedWasm({
      rules: list.map((rule) => ({ ...rule, RecipeID: 1 })) as HsfRuleWithRecipe[],
      recipeModes: ['active'],
    })
    return evaluateWasmRuleEngineItemsWithLoadedWasm({ items: pieces.map((item, itemId) => ({ itemId, item })) as never })
      .map((row) => row.firstMatch != null)
  }
  const wanted = evaluate(buildHsfRules(positive))
  const actual = evaluate(rules)
  let kept = 0
  let refused = 0
  pieces.forEach((piece, i) => {
    const has = forbidden.some((v) => (piece.subValues?.[v as never] ?? 0) > 0)
    assert.equal(actual[i], Boolean(wanted[i]) && !has, JSON.stringify(piece))
    if (actual[i]) kept += 1
    else if (wanted[i]) refused += 1
  })
  return { kept, refused }
}

const nots = (...variants: number[]): Record<number, { not: true }> =>
  Object.fromEntries(variants.map((v) => [v, { not: true as const }]))

test('recipes that need more than four slots still follow their definition', async () => {
  await warmupWasmRuleEngine()
  const { SPD, CR, HP, HP_FLAT, DEF, ATK, CDMG, RES } = StatVariant
  const cases: Array<[string, Partial<BuilderRecipe>, number, number]> = [
    ['5 not, no positive', { substatsV: [SPD, CR, HP, DEF, ATK], substatRollBoundsV: nots(SPD, CR, HP, DEF, ATK), rarityMode: 'manual' as never }, ArtifactType.Chestplate, StatVariant.ATK_FLAT],
    ['4 not + 1 positive', { substatsV: [SPD, CR, HP, DEF, ATK], substatRollBoundsV: nots(CR, HP, DEF, ATK) }, ArtifactType.Boots, StatVariant.ATK_FLAT],
    ['3 not + 2 positives', { substatsV: [SPD, ATK, CR, HP, DEF], substatRollBoundsV: nots(CR, HP, DEF), minCount: 2 }, ArtifactType.Gauntlets, StatVariant.ATK_FLAT],
    ['2 not + 3 auto-counted positives', { substatsV: [CDMG, DEF, SPD, HP, HP_FLAT], substatRollBoundsV: nots(HP, HP_FLAT), minCount: 3, autoMinCount: true }, ArtifactType.Shield, StatVariant.DEF_FLAT],
    ['2 not + 4 positives', { substatsV: [CDMG, DEF, SPD, RES, HP, HP_FLAT], substatRollBoundsV: nots(HP, HP_FLAT), minCount: 4 }, ArtifactType.Shield, StatVariant.DEF_FLAT],
  ]
  for (const [name, overrides, slot, main] of cases) {
    const recipe = base({ ...overrides, artifactTypes: [slot as never] })
    const { kept } = assertMatchesDefinition(recipe, everyPiece(slot, main, 6))
    assert.ok(kept > 0, `${name}: keeps something`)
  }
})

test('every Titus recipe of the lategame preset refuses HP and HP%', async () => {
  await warmupWasmRuleEngine()
  const text = readFileSync(resolve(process.cwd(), 'presets/lategame.sfc'), 'utf-8')
  const titus = parseSfcText(text, { metasets: [], substatTargets: defaultSubstatTargets() }).recipes.filter((r) => r.appearance?.name === 'Damage - Limited Sets (Titus)' && r.exportMode !== 'separator')
  assert.ok(titus.length > 0, 'the preset ships Titus recipes')
  // The main stat each slot is checked with; the recipes name one only where it can vary.
  const fixedMain: Record<number, number> = {
    [ArtifactType.Helmet]: StatVariant.HP_FLAT,
    [ArtifactType.Shield]: StatVariant.DEF_FLAT,
    [ArtifactType.Weapon]: StatVariant.ATK_FLAT,
  }
  for (const recipe of titus) {
    for (const v of [StatVariant.HP, StatVariant.HP_FLAT]) {
      assert.equal(recipe.substatRollBoundsV?.[v]?.not, true, 'the recipe forbids both HP stats')
    }
    for (const slot of recipe.artifactTypes ?? []) {
      const main = recipe.mainStatsV?.[0] ?? fixedMain[slot]
      assert.ok(main != null, 'a main stat to check with')
      const { kept, refused } = assertMatchesDefinition(recipe, everyPiece(slot, main, recipe.rankCode))
      assert.ok(kept > 0 && refused > 0, `slot ${slot}: keeps and refuses something`)
    }
  }
})

test('3 not + 2 positives with minCount=1 generate valid rules (1 positive + 3 not each)', async () => {
  await warmupWasmRuleEngine()
  const recipe = base({
    substatsV: [StatVariant.SPD, StatVariant.ATK, StatVariant.CR, StatVariant.HP, StatVariant.DEF],
    substatRollBoundsV: {
      [StatVariant.CR]: { not: true },
      [StatVariant.HP]: { not: true },
      [StatVariant.DEF]: { not: true },
    },
    minCount: 1,
  })
  const rules = buildHsfRules(recipe)
  assert(rules.length > 0, 'expected rules to be generated')
  for (const rule of rules) {
    const positives = rule.Substats?.filter(s => s.Condition === '>=' && s.ID !== -1) ?? []
    const nots = rule.Substats?.filter(s => s.Condition === '¬') ?? []
    assert(positives.length <= 1, `at most 1 positive per rule (budget = 4 - 3): ${JSON.stringify(rule.Substats)}`)
    assert.equal(nots.length, 3, `all 3 "not" substats must appear: ${JSON.stringify(rule.Substats)}`)
  }
})

// Flex also builds combinations wider than minCount. Those can overflow the four slots while the
// narrowest ones fit, so each rule is rewritten on its own and no combination may get lost.
test('flex combinations wider than the free slots still follow the definition', async () => {
  await warmupWasmRuleEngine()
  const { SPD, CR, HP, HP_FLAT, DEF, ATK, CDMG, RES } = StatVariant
  // The roll floor is what makes wide combinations matter: three stats with one extra roll
  // each reach it although no two of them do.
  const flex: Partial<BuilderRecipe> = { autoSubstatFlex: true, autoMinRequiredRolls: false, minRequiredRolls: 3 }
  const cases: Array<[string, Partial<BuilderRecipe>, number, number]> = [
    ['2 not + at least 2 of 4', { substatsV: [CDMG, DEF, SPD, RES, HP, HP_FLAT], substatRollBoundsV: nots(HP, HP_FLAT), minCount: 2 }, ArtifactType.Shield, StatVariant.DEF_FLAT],
    ['3 not + at least 1 of 2', { substatsV: [SPD, ATK, CR, HP, DEF], substatRollBoundsV: nots(CR, HP, DEF), minCount: 1 }, ArtifactType.Gauntlets, StatVariant.ATK_FLAT],
    ['1 not + at least 2 of 4, one locked', { substatsV: [SPD, CR, CDMG, ATK, HP], fixedSubstatsV: [SPD], substatRollBoundsV: nots(HP), minCount: 2 }, ArtifactType.Boots, StatVariant.ATK_FLAT],
  ]
  for (const [name, overrides, slot, main] of cases) {
    const recipe = base({ ...flex, ...overrides, artifactTypes: [slot as never] })
    const { kept, refused } = assertMatchesDefinition(recipe, everyPiece(slot, main, 6))
    assert.ok(kept > 0 && refused > 0, `${name}: keeps and refuses something`)
  }
})

test('flex keeps the compact "not" form for every combination that fits', async () => {
  await warmupWasmRuleEngine()
  const { SPD, ATK, CR, HP, DEF } = StatVariant
  // Without a roll floor one wanted stat decides alone, so wider rows would only repeat it.
  const recipe = base({
    substatsV: [SPD, ATK, CR, HP, DEF],
    substatRollBoundsV: nots(CR, HP, DEF),
    minCount: 1,
    autoSubstatFlex: true,
  })
  const rules = buildHsfRules(recipe)
  assert(rules.length > 0, 'expected rules to be generated with flex enabled')
  for (const rule of rules) {
    const notEntries = rule.Substats?.filter(s => s.Condition === '¬') ?? []
    assert.equal(notEntries.length, 3, `all 3 "not" substats must appear: ${JSON.stringify(rule.Substats)}`)
  }
})

// ─── autoMinCount excludes "not" substats ────────────────────────────────────

test('autoMinCount=true with 2 not + 1 positive generates rules (SPD/CR¬ + CDMG any)', async () => {
  // Regression for: autoMinCount counting all substatsV.length=3 as minCount=3,
  // which combined with 2 "not" substats produced 0 rules (3+2=5>4 budget violation).
  await warmupWasmRuleEngine()
  const recipe = base({
    keep: false,
    substatsV: [StatVariant.SPD, StatVariant.CR, StatVariant.CDMG],
    substatRollBoundsV: {
      [StatVariant.SPD]: { not: true },
      [StatVariant.CR]: { not: true },
      [StatVariant.CDMG]: { any: true },
    },
    minCount: 3,      // stored as autoMinCount auto-value (wrong: should be 1)
    autoMinCount: true,
    autoSubstatFlex: false,
  })
  // Even with the stale minCount=3 stored, the builder re-evaluates from recipe.minCount
  // and the WASM prep takes minCount=3 — this test verifies the budget check
  // does NOT reject valid recipes when autoMinCount is true and only 1 positive exists.
  // The fix is in the UI (autoMinCount stores 1, not 3); the WASM path sees minCount=1.
  // For now: minCount STORED as 1 (after the fix), so override here:
  const fixedRecipe = { ...recipe, minCount: 1 as 0 | 1 | 2 | 3 | 4 }
  const rules = buildHsfRules(fixedRecipe)
  assert(rules.length > 0, 'expected rules: 1 positive + 2 not = 3 slots, valid')
  for (const rule of rules) {
    const nots = rule.Substats?.filter(s => s.Condition === '¬') ?? []
    assert.equal(nots.length, 2, `both SPD¬ and CR¬ must appear: ${JSON.stringify(rule.Substats)}`)
  }
})

export {}
