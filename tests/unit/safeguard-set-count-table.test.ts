/* eslint import/no-unused-modules: off */
/**
 * safeguard-set-count-table.test.ts
 *
 * A table question (`col` columns, a `rows "…"` line) sets per-set safeguard counts: each filled
 * cell runs its column's blocks with `$value` = the cell and the cell's row as the set that
 * `setcount` / `group.setcount` write. These tests pin the parse, the answer codec, the
 * resolution into `requiredCountBySet` (0 included, other sets untouched), clamping, and that
 * the visual editor writes the same block back.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applySafeguardOverrides,
  formatTableCellAnswer,
  parseTableCellAnswer,
  resolveNoteSafeguardOverridesTags,
  withTableCellAnswer,
} from '../../src/lib/noteSafeguardOverrides.js'
import { parseOverridesBlockDraft } from '../../src/lib/overridesDraft.js'
import { serializeOverridesBlock } from '../../src/lib/overridesSerializer.js'
import {
  createFactorySafeguardBuilderDefaults,
  resolveArtifactSetIdByName,
  type SafeguardRule,
} from '../../src/lib/safeguards.js'
import type { ArtifactSetId } from '../../src/lib/types.js'

const PROTECTION = resolveArtifactSetIdByName('Protection') as ArtifactSetId
const MERCURIAL = resolveArtifactSetIdByName('Mercurial') as ArtifactSetId

// Two columns, two rows; only the DEF-ring column targets the tagged rule.
const block = [
  '<!-- safeguard-overrides',
  'q "Accessories per set" id=acc_sets',
  'rows "Protection, Mercurial"',
  'col "DEF ring" id=ring_def min=0 max=5 { @tag=ring_def { setcount=$value } }',
  'col "CDMG amulet" id=amu_cdmg min=0 max=5 { @tag=amu_cdmg { setcount=$value } }',
  '-->',
].join('\n')

const ringRule: SafeguardRule = { ...createFactorySafeguardBuilderDefaults(), tags: ['ring_def'] }
const amuletRule: SafeguardRule = { ...createFactorySafeguardBuilderDefaults(), tags: ['amu_cdmg'] }

// A cell is keyed by its column option's id, as the dialog stores it.
const columnId = (token: string): string => resolveNoteSafeguardOverridesTags(block).questions
  .flatMap((q) => q.options).find((o) => o.token === token)!.id
const cellAnswer = (token: string, row: string, value: number): string => (
  formatTableCellAnswer({ optionId: columnId(token), row, value })
)

const resolveWith = (cells: string[]) => {
  const resolution = resolveNoteSafeguardOverridesTags(block, { acc_sets: cells })
  return applySafeguardOverrides([ringRule, amuletRule], resolution.instructions)
}

test('a table question parses its columns and its rows', () => {
  const { questions } = resolveNoteSafeguardOverridesTags(block)
  const question = questions.find((q) => q.id === 'acc_sets')!
  assert.deepEqual(question.tableRows, ['Protection', 'Mercurial'])
  assert.deepEqual(question.options.map((o) => o.groupType), ['table', 'table'])
})

test('a cell answer round-trips through its codec and replaces the same cell', () => {
  const cell = { optionId: 'ring_def', row: 'Protection', value: 2 }
  assert.deepEqual(parseTableCellAnswer(formatTableCellAnswer(cell)), cell)
  assert.equal(parseTableCellAnswer('ring_def'), null)
  const once = withTableCellAnswer([], cell.optionId, cell.row, cell.value)
  const twice = withTableCellAnswer(once, cell.optionId, cell.row, 4)
  assert.deepEqual(twice.map(parseTableCellAnswer), [{ ...cell, value: 4 }])
  // An emptied cell is removed, not stored as 0.
  assert.deepEqual(withTableCellAnswer(twice, cell.optionId, cell.row, null), [])
})

test('an empty table changes no rule', () => {
  const [ring, amulet] = resolveWith([])
  assert.equal(ring!.requiredCountBySet, undefined)
  assert.equal(amulet!.requiredCountBySet, undefined)
})

test('each filled cell sets the count for its row\'s set on its column\'s rules only', () => {
  const [ring, amulet] = resolveWith([
    cellAnswer('ring_def', 'Protection', 2),
    cellAnswer('amu_cdmg', 'Mercurial', 3),
    cellAnswer('ring_def', 'Mercurial', 0),
  ])
  // 0 is kept: it means "keep none of this set", not "no value".
  assert.deepEqual(ring!.requiredCountBySet, { [PROTECTION]: 2, [MERCURIAL]: 0 })
  assert.deepEqual(amulet!.requiredCountBySet, { [MERCURIAL]: 3 })
})

test('a cell above its column\'s max is clamped; an unknown row or column is dropped', () => {
  const [ring] = resolveWith([
    cellAnswer('ring_def', 'Protection', 9),
    cellAnswer('ring_def', 'Speed', 1),
    formatTableCellAnswer({ optionId: 'nope', row: 'Protection', value: 1 }),
  ])
  assert.deepEqual(ring!.requiredCountBySet, { [PROTECTION]: 5 })
})

test('the visual editor writes a table block back to the same draft', () => {
  const first = parseOverridesBlockDraft(block)
  assert.equal(first.diagnostics.length, 0)
  const second = parseOverridesBlockDraft(serializeOverridesBlock(first.draft!))
  assert.equal(second.diagnostics.length, 0)
  const strip = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (k, v) => (k === 'key' ? undefined : v)))
  assert.deepEqual(strip(second.draft), strip(first.draft))
})
