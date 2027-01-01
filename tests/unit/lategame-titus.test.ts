// The Titus rules of presets/lategame.sfc stay wired to the Note's dynamic overrides.
//
// The overrides address rules by tag only, so a Titus rule that loses its tag would silently
// ignore the account level: 5★ gear would stay kept after the user switched it off.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import '../setup/wasm-warmup.js'
import { loadLategameRecipes, loadLategameSafeguardRules, loadLategameSfc } from '../setup/presetFixtures.js'

const RECIPE_NAME = 'Damage - Limited Sets (Titus)'
const SAFEGUARD_NAME = 'Protect: Damage - No Speed (Titus)'
const SETS = ['Merciless', 'Zeal']

test('every Titus recipe carries the limited tag and covers Merciless and Zeal only', () => {
  const recipes = loadLategameRecipes().filter((r) => r.appearance?.name === RECIPE_NAME)
  assert.ok(recipes.length > 0, 'the preset ships Titus recipes')
  for (const recipe of recipes) {
    assert.deepEqual(recipe.Tags, ['limited'])
    const names = (recipe.artifactSetNames ?? []).map((s) => (typeof s === 'string' ? s : s.name))
    assert.deepEqual(names.sort(), SETS)
    assert.deepEqual(recipe.artifactMetaSetNames, [])
  }
})

test('every Titus safeguard loads and carries only the damage tag', () => {
  // The raw entries hold the tags as authored; the loader must accept every one of them.
  const raw = (loadLategameSfc().Safeguards as Array<{ appearance?: { name?: string }; tags?: string[] }>)
    .filter((entry) => entry.appearance?.name === SAFEGUARD_NAME)
  assert.ok(raw.length > 0, 'the preset ships Titus safeguards')
  for (const entry of raw) assert.deepEqual(entry.tags, ['damage'])
  const loaded = loadLategameSafeguardRules().filter((rule) => rule.appearance?.name === SAFEGUARD_NAME)
  assert.equal(loaded.length, raw.length)
})
