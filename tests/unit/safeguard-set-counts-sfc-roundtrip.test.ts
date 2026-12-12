/* eslint import/no-unused-modules: off */
/**
 * safeguard-set-counts-sfc-roundtrip.test.ts
 *
 * Per-set counts (`requiredCountBySet`) on a rule and on a group's settings. On disk they are
 * keyed by set NAME, like every set in the SFC; in memory by set id. These tests pin that a save
 * writes names, a load reads them back to ids (0 included — it means "keep none of this set"),
 * an unknown name is skipped, and a rule without per-set counts gains no key at all.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildReadableSafeguardEntries,
  buildReadableSafeguardRuleEntry,
  parseReadableSafeguardEntries,
} from '../../src/lib/sfcIO.js'
import {
  cloneSafeguardRule,
  createFactorySafeguardBuilderDefaults,
  normalizeSafeguardRule,
  resolveArtifactSetIdByName,
  safeguardRuleContentFingerprint,
  type SafeguardRule,
  type SafeguardSetCounts,
} from '../../src/lib/safeguards.js'
import { normalizeSafeguardGroups, safeguardGroupSettingsAt } from '../../src/lib/safeguardGroups.js'
import type { ArtifactSetId } from '../../src/lib/types.js'

const SPEED = resolveArtifactSetIdByName('Speed') as ArtifactSetId
const LIFE = resolveArtifactSetIdByName('Life') as ArtifactSetId
const perSet = { perRule: false, perSet: true, perFaction: false, perMainStat: false, perSlot: false }
const counts: SafeguardSetCounts = { [SPEED]: 3, [LIFE]: 0 }

const roundTrip = (rules: readonly SafeguardRule[]): SafeguardRule[] => normalizeSafeguardGroups(
  parseReadableSafeguardEntries(buildReadableSafeguardEntries(rules)),
)

test('a rule writes its per-set counts by set name and reads them back by id', () => {
  const rule: SafeguardRule = { ...createFactorySafeguardBuilderDefaults(), countMode: perSet, requiredCountBySet: counts }
  const written = buildReadableSafeguardRuleEntry(rule) as Record<string, unknown>
  assert.deepEqual(written.requiredCountBySet, { Life: 0, Speed: 3 }, 'names on disk, 0 kept')
  const [reloaded] = roundTrip([rule])
  assert.deepEqual(reloaded?.requiredCountBySet, counts)
})

test('a group keeps its per-set counts through a save/load cycle', () => {
  const group = { id: 'g', requiredCount: 1, countMode: perSet, requiredCountBySet: counts }
  const reloaded = roundTrip([
    { ...createFactorySafeguardBuilderDefaults(), group },
    { ...createFactorySafeguardBuilderDefaults(), group },
  ])
  assert.deepEqual(safeguardGroupSettingsAt(reloaded, 0)?.requiredCountBySet, counts)
})

test('an unknown set name is skipped and an empty map reads as absent', () => {
  const rule = normalizeSafeguardRule({
    requiredCount: 1,
    tuple: {},
    requiredCountBySet: { NotARealSet: 4 },
  })
  assert.ok(rule)
  assert.equal('requiredCountBySet' in rule, false)
})

test('a rule without per-set counts writes no key for them', () => {
  const written = buildReadableSafeguardRuleEntry(createFactorySafeguardBuilderDefaults())
  assert.equal('requiredCountBySet' in written, false)
})

test('a clone detaches the map and the fingerprint sees a change to it', () => {
  const rule: SafeguardRule = { ...createFactorySafeguardBuilderDefaults(), requiredCountBySet: { [SPEED]: 2 } }
  const copy = cloneSafeguardRule(rule)
  assert.notEqual(copy.requiredCountBySet, rule.requiredCountBySet, 'the copy owns its map')
  const changed = { ...rule, requiredCountBySet: { [SPEED]: 5 } }
  assert.notEqual(safeguardRuleContentFingerprint(changed), safeguardRuleContentFingerprint(rule))
})
