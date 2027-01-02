/* eslint import/no-unused-modules: off */

// The safeguard builder's defaults: what a reset produces, what "save as my defaults" stores,
// and when a draft counts as being at its defaults. Also pins the "Auto" required count, which
// both builders and every loader must read the same way.

import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import { SAFEGUARD_BUILDER_USER_DEFAULTS_KEY } from '../../src/lib/constants'
import { createFactoryBuilderDefaults, matchesBuilderDefaults } from '../../src/components/builderPanel/defaults'
import { resolveAutoMinCount } from '../../src/lib/recipeNormalization'
import { loadSafeguardBuilderDefaults, saveSafeguardBuilderDefaults } from '../../src/lib/safeguardBuilderDefaults'
import {
  areSafeguardRuleContentsEqual,
  createFactorySafeguardBuilderDefaults,
  formatImprovementChanceThresholds,
  type SafeguardRule,
} from '../../src/lib/safeguards'
import { StatVariant } from '../../src/lib/types'
import { createLocalStorageStub } from './helpers/localStorageStub'

beforeEach(() => {
  // A fresh store per test, so no saved defaults leak between them.
  Object.assign(globalThis, { localStorage: createLocalStorageStub() })
})

test('without saved defaults the factory rule is the default', () => {
  assert.equal(areSafeguardRuleContentsEqual(createFactorySafeguardBuilderDefaults(), loadSafeguardBuilderDefaults()), true)
})

test('saving the factory rule drops a saved override', () => {
  saveSafeguardBuilderDefaults({ ...createFactorySafeguardBuilderDefaults(), requiredCount: 3 })
  assert.equal(loadSafeguardBuilderDefaults().requiredCount, 3)
  // Back to the factory content: nothing should stay stored.
  saveSafeguardBuilderDefaults(createFactorySafeguardBuilderDefaults())
  assert.equal(localStorage.getItem(SAFEGUARD_BUILDER_USER_DEFAULTS_KEY), null)
})

test('saved defaults survive a round trip', () => {
  const rule: SafeguardRule = {
    ...createFactorySafeguardBuilderDefaults(),
    appearance: { name: 'Speed gear', fgColor: '#90CAF9' },
    substats: [StatVariant.SPD],
    excludedSubstats: [StatVariant.HP],
    // With substats, the plain stored field is read as the old, ineffective setting.
    ignorePreviousSafeguards: true,
  }
  saveSafeguardBuilderDefaults(rule)
  assert.equal(areSafeguardRuleContentsEqual(rule, loadSafeguardBuilderDefaults()), true)
})

test('a default never carries tags, group membership or divider state', () => {
  const factory = createFactorySafeguardBuilderDefaults()
  saveSafeguardBuilderDefaults({
    ...factory,
    requiredCount: 2,
    tags: ['speed'],
    group: { id: 'g1', requiredCount: 1, countMode: factory.countMode },
  })
  const saved = loadSafeguardBuilderDefaults()
  assert.equal(saved.requiredCount, 2)
  assert.equal(saved.group, undefined)
  assert.deepEqual(saved.tags, [])
})

test('unreadable saved defaults fall back to the factory rule', () => {
  localStorage.setItem(SAFEGUARD_BUILDER_USER_DEFAULTS_KEY, '{broken')
  assert.deepEqual(loadSafeguardBuilderDefaults(), createFactorySafeguardBuilderDefaults())
})

test('the automatic required count ignores forbidden substats and stops at four', () => {
  assert.equal(resolveAutoMinCount([1, 2, 3], { 3: { not: true } }), 2)
  assert.equal(resolveAutoMinCount([1, 2, 3, 4, 5, 6], {}), 4)
  assert.equal(resolveAutoMinCount(undefined, undefined), 0)
})

test('improvement-chance thresholds read the same everywhere', () => {
  const flat = { atLevel0: 25, atLevel4: null, atLevel8: null, atLevel12: null }
  assert.equal(formatImprovementChanceThresholds(flat), '≥25%')
  // The rising preset uses an arrow, a custom mix the plain range.
  assert.equal(formatImprovementChanceThresholds({ atLevel0: 25, atLevel4: 35, atLevel8: 50, atLevel12: 65 }), '25→65%')
  assert.equal(formatImprovementChanceThresholds({ ...flat, atLevel8: 10 }), '10–25%')
})

test('a saved subset of the factory recipe still counts as the factory recipe', () => {
  const factory = createFactoryBuilderDefaults()
  // The save menu stores fewer fields and in another order; that alone is no difference.
  const { tags: _tags, lockedMinRequiredRolls: _locked, keep, ...rest } = factory
  assert.equal(matchesBuilderDefaults({ ...rest, keep }, factory), true)
  assert.equal(matchesBuilderDefaults({ ...factory, minLevel: 8 }, factory), false)
})
