/**
 * safeguard-set-table-info.test.ts
 *
 * What the lategame per-set accessory table shows beside its cells: the rules each column writes
 * (found by probing the resolver), the grey "what an empty cell keeps today" hint, and the Kept
 * counts built from the pieces safeguards keep.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadLategameMetasets, loadLategameNote, loadLategameSafeguardRules } from '../setup/presetFixtures.js'
import {
  applySafeguardOverrides,
  formatTableCellAnswer,
  resolveNoteSafeguardOverridesTags,
} from '../../src/lib/noteSafeguardOverrides.js'
import {
  countSafeguardTableKept,
  findSafeguardTableColumnRules,
  safeguardTableCellCurrentCount,
  safeguardTableRowSets,
} from '../../src/lib/safeguardSetTable.js'
import { resolveArtifactSetIdByName, resolveSafeguardRulesWithMetasets, type SafeguardRule } from '../../src/lib/safeguards.js'
import type { ArtifactSetId } from '../../src/lib/types.js'

const note = loadLategameNote()
const rules = loadLategameSafeguardRules()
const question = resolveNoteSafeguardOverridesTags(note).questions.find((q) => q.id === 'q_acc_sets')!
const columnRules = findSafeguardTableColumnRules(note, question, rules)
const columnId = (token: string): string => question.options.find((o) => o.token === token)!.id
const setId = (name: string): ArtifactSetId => resolveArtifactSetIdByName(name) as ArtifactSetId

// Rules as the preview runs them: metasets expanded, the note's other questions at their defaults
// plus `cells`.
const resolvedRules = resolveSafeguardRulesWithMetasets(rules, loadLategameMetasets().map((m) => ({ name: m.name, sets: m.setNames.map(setId) })))
const effectiveWith = (cells: string[] = []): readonly SafeguardRule[] => applySafeguardOverrides(
  resolvedRules, resolveNoteSafeguardOverridesTags(note, { q_acc_sets: cells }).instructions,
)

test('the probe finds exactly the rules carrying each column\'s tag', () => {
  for (const option of question.options) {
    const tag = `accessory_${option.token!.replace(/^acc_/, '')}`
    const tagged = rules.flatMap((rule, index) => (rule.tags?.includes(tag) ? [index] : []))
    assert.deepEqual(columnRules.get(option.id), tagged, option.token!)
  }
})

test('an empty cell hints what its rules keep of that set today', () => {
  const effective = effectiveWith()
  const hint = (token: string, set: string) => safeguardTableCellCurrentCount(effective, columnRules.get(columnId(token))!, setId(set))
  // A % ring group keeps one per set and faction.
  assert.deepEqual(hint('acc_ring_def', 'Protection'), { min: 1, max: 1 })
  // Merciless CDMG amulets: the general rule keeps 1, the Merciless rule 3.
  assert.deepEqual(hint('acc_amulet_cdmg', 'Merciless'), { min: 1, max: 3 })
  assert.deepEqual(hint('acc_amulet_cdmg', 'Protection'), { min: 1, max: 1 })
})

test('a filled cell moves the hint for its set only', () => {
  const effective = effectiveWith([formatTableCellAnswer({ optionId: columnId('acc_ring_def'), row: 'Protection', value: 4 })])
  const indices = columnRules.get(columnId('acc_ring_def'))!
  assert.deepEqual(safeguardTableCellCurrentCount(effective, indices, setId('Protection')), { min: 4, max: 4 })
  assert.deepEqual(safeguardTableCellCurrentCount(effective, indices, setId('Mercurial')), { min: 1, max: 1 })
})

test('kept pieces count per cell, row, column and in all — only for the table\'s rules', () => {
  const ringDef = columnRules.get(columnId('acc_ring_def'))![0]!
  const amuletCdmg = columnRules.get(columnId('acc_amulet_cdmg'))![0]!
  // A rule outside the table (the first non-table rule) must not count.
  const tableRules = new Set([...columnRules.values()].flat())
  const outside = rules.findIndex((_, index) => !tableRules.has(index))
  const kept = countSafeguardTableKept([
    { ruleIndex: ringDef, set: setId('Protection') },
    { ruleIndex: ringDef, set: setId('Protection') },
    { ruleIndex: amuletCdmg, set: setId('Protection') },
    { ruleIndex: amuletCdmg, set: setId('Merciless') },
    { ruleIndex: outside, set: setId('Protection') },
    // A set with no row in the table is not counted either.
    { ruleIndex: ringDef, set: setId('Speed') },
  ], columnRules, safeguardTableRowSets(question.tableRows))
  assert.equal(kept.cells.get(`${columnId('acc_ring_def')}@Protection`), 2)
  assert.equal(kept.rows.get('Protection'), 3)
  assert.equal(kept.columns.get(columnId('acc_amulet_cdmg')), 2)
  assert.equal(kept.total, 4)
})
