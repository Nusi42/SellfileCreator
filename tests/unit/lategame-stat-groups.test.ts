/**
 * lategame-stat-groups.test.ts
 *
 * Intent pins for the lategame preset's per-stat accessory groups (`% Ring` and the stat-first
 * `% Banner` rules). Each group pairs a main-stat rule with a fallback that ranks the same stat on
 * gear of every OTHER main, and the comparison between the two is only fair while three things
 * hold (see docs/technical/lategame-preset-design.md, "Why the `% Ring` rules are grouped per
 * stat" and the banner bullet after it): identical substat weights in both members, a fallback
 * that excludes its group's own main, and the rank-factor lead that credits the main stat.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadLategameSfc } from '../setup/presetFixtures.js'

// The slice of a stored safeguard record this suite reads.
type StoredRule = {
  appearance: { name: string }
  tuple: { slots: string[]; mainStats: string[] }
  substats: string[]
  substatWeights: Record<string, number>
  mainStatRankWeightFactor: number
}
type StoredGroup = { Group: { requiredCount: number }; members: StoredRule[] }

// Per slot: the factor the main-stat member and the fallback carry, and every main the slot rolls.
const EXPECTED = {
  Ring: { main: 4.5, fallback: 2.0, mains: ['HP', 'ATK', 'DEF'] },
  Banner: { main: 9.0, fallback: 1.4, mains: ['ACC', 'RES', 'HP', 'ATK', 'DEF'] },
} as const

// The stored groups whose members all sit in one accessory slot.
const statGroups = (slot: keyof typeof EXPECTED): StoredGroup[] =>
  ((loadLategameSfc().Safeguards ?? []) as Array<Partial<StoredGroup>>)
    .filter((entry): entry is StoredGroup => Array.isArray(entry.members))
    .filter((group) => group.members.every((rule) => rule.tuple.slots.length === 1 && rule.tuple.slots[0] === slot))

for (const slot of ['Ring', 'Banner'] as const) {
  test(`${slot}: six per-stat groups, one main-stat member plus its same-weighted fallback`, () => {
    const groups = statGroups(slot)
    // HP, ATK and DEF, each per set and across sets.
    assert.equal(groups.length, 6)
    const { main: mainFactor, fallback: fallbackFactor, mains } = EXPECTED[slot]
    for (const { members } of groups) {
      assert.equal(members.length, 2)
      const [head, fallback] = members as [StoredRule, StoredRule]
      // The fallback names the stat it ranks and says it is a fallback: it keeps gear whose
      // main is a different stat, which a bare `(ATK%)` would not explain.
      assert.match(fallback.appearance.name, new RegExp(`^${head.appearance.name.replace(/[%()]/g, '\\$&')} \\((HP|ATK|DEF)% - Fallback\\)$`))
      // One yardstick for both, or scores from the two members cannot share a pool.
      assert.deepEqual(fallback.substats, head.substats)
      assert.deepEqual(fallback.substatWeights, head.substatWeights)
      // The fallback covers every other main the slot rolls, never the head's own.
      assert.equal(head.tuple.mainStats.length, 1)
      assert.deepEqual(fallback.tuple.mainStats, mains.filter((stat) => stat !== head.tuple.mainStats[0]))
      // The rank-factor lead is what credits the main stat across members.
      assert.equal(head.mainStatRankWeightFactor, mainFactor)
      assert.equal(fallback.mainStatRankWeightFactor, fallbackFactor)
    }
  })
}
