/**
 * lategame-unique-floors.test.ts
 *
 * The lategame preset's `Unique:` accessory floors follow the account tier. One toggle slider
 * (`min_unique_pieces`) drives them: rings keep its value, amulets one more, banners two more,
 * and switching it off turns all four floors off. Each tier pre-answers that slider, so this
 * suite resolves every tier end to end — tier answer → seeded slider → effective rules — and
 * checks what the floors actually do under it.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadLategameNote, loadLategameSafeguardRules } from '../setup/presetFixtures.js'
import {
  recipeAnswersSelectingToken,
  resolveRecipeOverridesTags,
  seedSafeguardAnswersFromRecipeDefaults,
} from '../../src/lib/noteRecipeOverrides.js'
import { applySafeguardOverrides, resolveNoteSafeguardOverridesTags } from '../../src/lib/noteSafeguardOverrides.js'
import { SafeguardRuleActivation, type SafeguardRule } from '../../src/lib/safeguards.js'

const note = loadLategameNote()

// The four floors by name; the 1-per-main floor keeps its own fixed count.
const FLOORS = ['Unique: Rings (min 4)', 'Unique: Amulets (min 5)', 'Unique: Banners (min 6)', 'Unique: Accessories (1 per Main & Slot)'] as const

// Effective rules under one account tier, the way a fresh load with that tier picked seeds them.
const rulesUnder = (tier: string): readonly SafeguardRule[] => {
  const recipeAnswers = recipeAnswersSelectingToken(resolveRecipeOverridesTags(note).questions, tier)
  const safeguardAnswers = seedSafeguardAnswersFromRecipeDefaults(note, recipeAnswers)
  const { instructions } = resolveNoteSafeguardOverridesTags(note, safeguardAnswers)
  return applySafeguardOverrides(loadLategameSafeguardRules(), instructions)
}

// Each floor's count, or `off` when the tier switched it off.
const floorsUnder = (tier: string): Record<string, number | 'off'> => {
  const rules = rulesUnder(tier)
  return Object.fromEntries(FLOORS.map((name) => {
    const rule = rules.find((r) => r.appearance?.name === name)
    assert.ok(rule, `${name} missing from the preset`)
    return [name, rule.activation === SafeguardRuleActivation.Off ? 'off' : rule.requiredCount]
  }))
}

// Expected floors per tier: rings / amulets / banners / 1 per main.
const floors = (rings: number | 'off', amulets: number | 'off', banners: number | 'off', perMain: number | 'off') =>
  Object.fromEntries(FLOORS.map((name, index) => [name, [rings, amulets, banners, perMain][index]]))

test('Midgame and Lategame keep the floors at 4 rings, 5 amulets, 6 banners', () => {
  for (const tier of ['midgame', 'lategame']) {
    assert.deepEqual(floorsUnder(tier), floors(4, 5, 6, 1), tier)
  }
})

test('Endgame lowers the floors to 3 rings, 4 amulets, 5 banners and keeps 1 per main', () => {
  assert.deepEqual(floorsUnder('endgame'), floors(3, 4, 5, 1))
})

test('Endgame+ switches all four floors off', () => {
  assert.deepEqual(floorsUnder('endgameplus'), floors('off', 'off', 'off', 'off'))
})

test('the accessory slider no longer reaches the floors', () => {
  // `min_acc_pieces` writes every `div1` accessory rule; the ring floor carries `div1` for its own
  // slider, so the accessory slider must exclude it or last-block-wins would overwrite it.
  const sg = resolveNoteSafeguardOverridesTags(note)
  const accQ = sg.questions.find((q) => q.options.some((o) => o.token === 'min_acc_pieces'))!
  const unique = sg.questions.find((q) => q.options.some((o) => o.token === 'min_unique_pieces'))!
  const seeded = seedSafeguardAnswersFromRecipeDefaults(note)
  const answers = { ...seeded, [accQ.id]: ['9'], [unique.id]: ['2'] }
  const rules = applySafeguardOverrides(loadLategameSafeguardRules(), resolveNoteSafeguardOverridesTags(note, answers).instructions)
  assert.equal(rules.find((r) => r.appearance?.name === 'Unique: Rings (min 4)')!.requiredCount, 2)
})
