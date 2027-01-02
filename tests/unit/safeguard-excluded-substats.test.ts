/* eslint import/no-unused-modules: off */
/**
 * safeguard-excluded-substats.test.ts
 *
 * The safeguard "must not have" substats outside the engine: the save file, the last-choice-wins
 * rule between the two lists, multi-edit patches, the overrides text field `notsubstats`, and the
 * content fingerprint. What the engine does with them is covered by the Rust tests.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildReadableSafeguardRuleEntry } from '../../src/lib/sfcIO.js'
import {
  createFactorySafeguardBuilderDefaults,
  normalizeSafeguardRule,
  normalizeSafeguardSubstatDependents,
  safeguardRuleContentFingerprint,
  withSafeguardExcludedSubstats,
  withSafeguardSubstats,
  type SafeguardRule,
} from '../../src/lib/safeguards.js'
import { applyMultiEditFieldToSafeguardRule } from '../../src/lib/safeguardMultiEditDraft.js'
import { applySafeguardOverrides, resolveNoteSafeguardOverridesTags } from '../../src/lib/noteSafeguardOverrides.js'
import { StatVariant } from '../../src/lib/types.js'

const { HP, HP_FLAT, SPD, CDMG } = StatVariant

// A rule with the two substat lists set directly.
const makeRule = (substats: StatVariant[], excludedSubstats: StatVariant[]): SafeguardRule => ({
  ...createFactorySafeguardBuilderDefaults(), substats, excludedSubstats,
})
// Both lists as sorted id arrays, so the checks do not depend on display order.
const lists = (rule: SafeguardRule) => [rule.substats, rule.excludedSubstats ?? []]
  .map((list) => [...list].sort((a, b) => a - b))

test('the save file keeps forbidden substats and stays unchanged without them', () => {
  const entry = buildReadableSafeguardRuleEntry(makeRule([CDMG], [HP, HP_FLAT]))
  const reloaded = normalizeSafeguardRule(JSON.parse(JSON.stringify(entry)))
  assert.ok(reloaded)
  assert.deepEqual(lists(reloaded), [[CDMG], [HP, HP_FLAT]])
  // No key at all when nothing is forbidden: older files re-save byte for byte.
  assert.equal('excludedSubstats' in buildReadableSafeguardRuleEntry(makeRule([CDMG], [])), false)
})

test('a substat is wanted or forbidden, never both: the last choice wins', () => {
  const rule = makeRule([SPD, CDMG], [HP])
  assert.deepEqual(lists(withSafeguardExcludedSubstats(rule, [HP, SPD])), [[CDMG], [HP, SPD]])
  assert.deepEqual(lists(withSafeguardSubstats(rule, [HP])), [[HP], []])
  // An overlap from a hand-edited file resolves to wanted, as in the engine.
  assert.deepEqual(lists(normalizeSafeguardSubstatDependents(makeRule([HP], [HP, SPD]))), [[HP], [SPD]])
})

test('multi-edit adds and removes forbidden substats and leaves the rest of each rule alone', () => {
  // The edited field as the panel stages it: a patch, applied to every selected rule.
  const field = (patch: { add?: StatVariant[]; remove?: StatVariant[] }) => ({
    status: 'common' as const, value: [], dirty: true, initialStatus: 'common' as const,
    initialValue: [], mixedValues: null, initialMixedValues: null, patch,
  })
  const added = applyMultiEditFieldToSafeguardRule(makeRule([CDMG], [SPD]), 'excludedSubstats', field({ add: [HP] }))
  assert.deepEqual(lists(added), [[CDMG], [HP, SPD]])
  const removed = applyMultiEditFieldToSafeguardRule(added, 'excludedSubstats', field({ remove: [SPD] }))
  assert.deepEqual(lists(removed), [[CDMG], [HP]])
})

test('overrides text: notsubstats replaces, mutates, clears, and the later field wins', () => {
  // One always-on option whose block carries the given fields.
  const apply = (body: string, rule: SafeguardRule) => {
    const { instructions } = resolveNoteSafeguardOverridesTags(
      `<!-- safeguard-overrides\n  q "q" id=q_sg\n  rb "opt" id=opt * { @all { ${body} } }\n-->`)
    return lists(applySafeguardOverrides([rule], instructions)[0]!)
  }
  const rule = makeRule([CDMG], [SPD])
  assert.deepEqual(apply('notsubstats=HP,HP%', rule), [[CDMG], [HP, HP_FLAT]])
  assert.deepEqual(apply('notsubstats=+HP%,-SPD', rule), [[CDMG], [HP]])
  assert.deepEqual(apply('notsubstats=any', rule), [[CDMG], []])
  // Order decides between the two lists.
  assert.deepEqual(apply('substats=+SPD', rule), [[SPD, CDMG], []])
  assert.deepEqual(apply('substats=SPD notsubstats=SPD', rule), [[], [SPD]])
  // `-X` in substats= keeps its old meaning: un-select, not forbid.
  assert.deepEqual(apply('substats=-CDMG%', rule), [[], [SPD]])
})

test('forbidding a substat marks the exported rules as changed', () => {
  assert.notEqual(
    safeguardRuleContentFingerprint(makeRule([CDMG], [])),
    safeguardRuleContentFingerprint(makeRule([CDMG], [HP])),
  )
})
