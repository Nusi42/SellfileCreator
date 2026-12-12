/**
 * lategame-accessory-set-table.test.ts
 *
 * The lategame preset's per-set accessory table (`q_acc_sets`): one row per gear set that offers
 * accessories, one column per accessory kind, each column reaching its rules through an
 * `accessory_*` column tag. These tests pin that the rows are exactly the "Accessory Specific"
 * sets, that every column reaches only per-set rules (a rule across sets has no set to count), and
 * that a filled cell changes that set's count on that column's rules and nothing else.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadLategameMetasets, loadLategameNote, loadLategameSafeguardRules } from '../setup/presetFixtures.js'
import {
  applySafeguardOverrides,
  formatTableCellAnswer,
  resolveNoteSafeguardOverridesTags,
} from '../../src/lib/noteSafeguardOverrides.js'
import { resolveArtifactSetIdByName } from '../../src/lib/safeguards.js'

const note = loadLategameNote()
const rules = loadLategameSafeguardRules()
const question = resolveNoteSafeguardOverridesTags(note).questions.find((q) => q.id === 'q_acc_sets')!

// Column option token → the column tag its block selects on.
const columnTag = (token: string): string => `accessory_${token.replace(/^acc_/, '')}`

test('the table lists exactly the sets that offer accessories', () => {
  assert.ok(question, 'q_acc_sets missing from the preset')
  const accessorySets = loadLategameMetasets().find((m) => m.name === 'Accessory Specific')!.setNames
  assert.deepEqual(question.tableRows, accessorySets)
})

test('every column reaches at least one rule, and only rules counted per set', () => {
  for (const option of question.options) {
    assert.equal(option.groupType, 'table')
    const reached = rules.filter((r) => r.tags?.includes(columnTag(option.token!)))
    assert.ok(reached.length > 0, `${option.token} reaches no rule`)
    for (const rule of reached) {
      assert.ok(rule.countMode.perSet && !rule.countMode.perRule, `${option.token} reaches "${rule.appearance?.name}", which is not counted per set`)
    }
  }
})

test('a filled cell sets that set\'s count on its column\'s rules only', () => {
  const ringDef = question.options.find((o) => o.token === 'acc_ring_def')!
  const { instructions } = resolveNoteSafeguardOverridesTags(note, {
    q_acc_sets: [formatTableCellAnswer({ optionId: ringDef.id, row: 'Protection', value: 2 })],
  })
  const protection = resolveArtifactSetIdByName('Protection')!
  const after = applySafeguardOverrides(rules, instructions)
  after.forEach((rule, index) => {
    const tagged = rules[index]!.tags?.includes('accessory_ring_def') ?? false
    assert.deepEqual(rule.requiredCountBySet, tagged ? { [protection]: 2 } : rules[index]!.requiredCountBySet,
      `"${rule.appearance?.name}" #${index}`)
  })
})
