/* eslint import/no-unused-modules: off */

// The recipe and safeguard multi-edit drafts apply their staged array patches through one
// module. These tests pin the shared semantics, and that both builders keep a rule's tags in
// the user's order instead of re-sorting them.

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  applyArtifactSetSelectionPatch,
  applyNumberArrayPatch,
  applyStringArrayPatch,
  applyTagListPatch,
  areArtifactSetPatchesEqual,
  isArrayPatchEmpty,
} from '../../src/lib/multiEditArrayPatch'
import {
  commitSafeguardField,
  createSafeguardMultiEditDraft,
  resetSafeguardField,
} from '../../src/lib/safeguardMultiEditDraft'
import { createFactorySafeguardBuilderDefaults } from '../../src/lib/safeguards'
import { applyMultiEditFieldToRecipe, type MultiEditFieldState } from '../../src/lib/recipeMultiEditDraft'
import { createHistoryBuilderBaseline } from '../../src/history/builderUpdateDescriptor'
import type { ArtifactSetId } from '../../src/lib/types'
import { selectionHoldsAnyValue } from '../../src/components/builderPanel/recipeMultiEditHelpers'

test('number patches use set semantics and sort the result', () => {
  assert.deepEqual(applyNumberArrayPatch([3, 1], { add: [2, 1], remove: [3] }), [1, 2])
  // Replace wins over add/remove and drops duplicates.
  assert.deepEqual(applyNumberArrayPatch([3], { replace: [5, 4, 5], add: [9] }), [4, 5])
  // Clear wins over everything.
  assert.deepEqual(applyNumberArrayPatch([3], { clear: true, add: [9] }), [])
  // A filter keeps only the selectable values.
  assert.deepEqual(applyNumberArrayPatch([], { add: [1, 2, 3] }, { filter: new Set([2]) }), [2])
})

test('string patches sort, tag patches keep the user order', () => {
  assert.deepEqual(applyStringArrayPatch(['b'], { add: ['a'] }), ['a', 'b'])
  // Existing tags keep their place, new ones append, duplicates collapse.
  assert.deepEqual(applyTagListPatch(['speed', 'acc'], { add: ['crit', 'speed'] }), ['speed', 'acc', 'crit'])
  assert.deepEqual(applyTagListPatch(['speed', 'acc', 'crit'], { remove: ['acc'] }), ['speed', 'crit'])
  assert.deepEqual(applyTagListPatch(['x'], { replace: ['b', 'a', 'b'] }), ['b', 'a'])
})

test('set selection patches merge by id and let exclusions win', () => {
  const lifesteal = 3 as ArtifactSetId
  const speed = 4 as ArtifactSetId
  const next = applyArtifactSetSelectionPatch(
    [{ id: lifesteal }],
    { remove: [{ id: lifesteal }], add: [{ id: lifesteal, excluded: true }, { id: speed }] },
  )
  assert.deepEqual(next, [{ id: lifesteal, excluded: true }, { id: speed }])
})

test('recipe multi-edit adds a tag without re-sorting the existing ones', () => {
  const recipe = createHistoryBuilderBaseline({ tags: ['speed', 'acc'] })
  const field: MultiEditFieldState = {
    status: 'common',
    value: [],
    dirty: true,
    initialStatus: 'common',
    initialValue: [],
    mixedValues: null,
    initialMixedValues: null,
    patch: { add: ['crit'] },
  }
  assert.deepEqual(applyMultiEditFieldToRecipe(recipe, 'tags', field).tags, ['speed', 'acc', 'crit'])
})

test('an empty replace counts as a change, an empty add or remove does not', () => {
  // Replacing with nothing empties the field, so the patch must survive normalization.
  assert.equal(isArrayPatchEmpty({ replace: [] }), false)
  assert.equal(isArrayPatchEmpty({ clear: true }), false)
  assert.equal(isArrayPatchEmpty({ add: [], remove: [] }), true)
  assert.equal(isArrayPatchEmpty(null), true)
})

test('set patches compare by id and exclusion, not by object identity', () => {
  const speed = 4 as ArtifactSetId
  // Two clicks build separate entry objects; the staged change is still the same one.
  assert.equal(areArtifactSetPatchesEqual({ add: [{ id: speed }] }, { add: [{ id: speed }] }), true)
  assert.equal(areArtifactSetPatchesEqual({ add: [{ id: speed }] }, { add: [{ id: speed, excluded: true }] }), false)
  // An empty replace clears the field while an absent one leaves it alone.
  assert.equal(areArtifactSetPatchesEqual({ replace: [] }, {}), false)
})

test('re-staging the same safeguard set edit keeps the field object', () => {
  const rule = createFactorySafeguardBuilderDefaults()
  const speed = 4 as ArtifactSetId
  const clean = createSafeguardMultiEditDraft([rule, rule], ['0', '1']).fields.sets
  const stage = (): Parameters<typeof commitSafeguardField<'sets'>>[2] => ({ value: [], patch: { add: [{ id: speed }] } })
  const staged = commitSafeguardField('sets', clean, stage())
  assert.equal(staged.dirty, true)
  // The same object tells React that nothing changed.
  assert.equal(commitSafeguardField('sets', staged, stage()), staged)
  // Dropping the edit restores the clean state.
  assert.deepEqual(resetSafeguardField('sets', staged), clean)
})

test('a section counts as filled until the staged patch empties every selected entry', () => {
  // Value 1 is held by one of two entries.
  const counts = new Map([[1, 1]])
  const holds = (patch: Parameters<typeof selectionHoldsAnyValue<number>>[3]) => (
    selectionHoldsAnyValue(counts.keys(), (value) => counts.get(value) ?? 0, 2, patch)
  )
  assert.equal(holds(null), true, 'one entry holding a value is enough')
  assert.equal(holds({ clear: true }), false)
  assert.equal(holds({ remove: [1] }), false)
  // A value that only the staged edit brings in counts too.
  assert.equal(holds({ remove: [1], add: [2] }), true)
  assert.equal(holds({ replace: [3] }), true)
})
