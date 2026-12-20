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
} from '../../src/lib/multiEditArrayPatch'
import { applyMultiEditFieldToRecipe, type MultiEditFieldState } from '../../src/lib/recipeMultiEditDraft'
import { createHistoryBuilderBaseline } from '../../src/history/builderUpdateDescriptor'
import type { ArtifactSetId } from '../../src/lib/types'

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
