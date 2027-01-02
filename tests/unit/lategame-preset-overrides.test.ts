import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadLategameRecipes, loadLategameSafeguardRules, loadLategameSfc } from '../setup/presetFixtures.js'
import { findArtifactSetIdByName } from '../../src/lib/types.js'
import {
  findRecipeOptionByToken,
  resolveRecipeOverridesTags,
  collectRecipeOverridesDiagnostics,
  resolveRecipeOverridesEffectiveRecipe,
  seedSafeguardAnswersFromRecipeDefaults,
} from '../../src/lib/noteRecipeOverrides.js'
import { createFactoryBuilderDefaults } from '../../src/lib/builderDefaults.js'
import { buildSafeguardAnswerParts, resolveNoteSafeguardOverridesTags } from '../../src/lib/noteSafeguardOverrides.js'
import { listOverrideBlocks, parseOverridesBlockDraft } from '../../src/lib/overridesDraft.js'

// Load the real shipped preset note so we validate the actual authored markup.
const sfc = loadLategameSfc()
const note: string = (sfc.Note as string[]).join('\n')

const seed = resolveRecipeOverridesTags(note)
const rankQ = seed.questions.find((q) => q.options.some((o) => o.token === 'keep_general'))!
// The account-tier question, addressed by an option's DSL id (question ids are content hashes).
const acctQ = findRecipeOptionByToken(seed.questions, 'endgame')!.question

// Tokens checked in the 5★ card after a tier (or raw answer set) is resolved.
const keepTokens = (r: ReturnType<typeof resolveRecipeOverridesTags>) => {
  const q = r.questions.find((x) => x.id === rankQ.id)!
  return q.answer.map((id) => q.options.find((o) => o.id === id)?.token).filter(Boolean)
}
const tier = (token: string) => {
  const oid = acctQ.options.find((o) => o.token === token)!.id
  return resolveRecipeOverridesTags(note, { [acctQ.id]: [oid] }, oid)
}
const hasRankSix = (r: ReturnType<typeof resolveRecipeOverridesTags>, tag: string) =>
  r.instructions.some((b) => b.selector.kind === 'tag' && (b.selector.values ?? []).includes(tag)
    && b.operations.some((o) => o.kind === 'rank' && o.value === 6))
const hasSafeguardClamp = (r: ReturnType<typeof resolveRecipeOverridesTags>, tag: string) =>
  r.safeguardInstructions.some((b) => b.selector.kind === 'tag' && (b.selector.values ?? []).includes(tag))

test('the 5★ card parses with no diagnostics', () => {
  let count = 0
  const re = /<!--\s*recipe-overrides[\s\S]*?-->/g
  let m: RegExpExecArray | null
  while ((m = re.exec(note))) { const ds: { from: number; to: number; message: string }[] = []; collectRecipeOverridesDiagnostics(m[0], m.index, ds); count += ds.length }
  assert.equal(count, 0, 'recipe-overrides markers must have no syntax diagnostics')
  for (const tok of ['keep_general', 'keep_limited', 'keep_acc', 'keep_spd', 'keep_safeguards', 'midgame', 'lategame', 'endgame']) {
    assert.ok([...rankQ.options, ...acctQ.options].some((o) => o.token === tok), `${tok} should parse`)
  }
})

test('tier defaults match the pre-change behavior', () => {
  // Midgame keeps everything (general + scarce + safeguards), nothing tightened.
  const mid = tier('midgame')
  assert.deepEqual(keepTokens(mid), ['keep_general', 'keep_limited', 'keep_acc', 'keep_spd', 'keep_safeguards'])
  assert.ok(!hasRankSix(mid, 'limited') && !hasSafeguardClamp(mid, 'debuffer'), 'Midgame sells nothing')

  // Lategame: keep scarce 5★ + full safeguards, no general 5★ (= original Lategame base).
  const late = resolveRecipeOverridesTags(note) // ships as Lategame
  assert.deepEqual(keepTokens(late), ['keep_limited', 'keep_acc', 'keep_spd', 'keep_safeguards'])
  assert.ok(!hasRankSix(late, 'limited') && !hasSafeguardClamp(late, 'debuffer'), 'Lategame keeps 5★ recipes + safeguards')

  // Endgame: keep 5★ recipes, but clamp safeguards (= original rank_stricter behavior).
  const end = tier('endgame')
  assert.deepEqual(keepTokens(end), ['keep_limited', 'keep_acc', 'keep_spd'])
  assert.ok(!hasRankSix(end, 'limited'), 'Endgame still keeps 5★ recipes by default')
  assert.ok(hasSafeguardClamp(end, 'debuffer'), 'Endgame clamps safeguards to 6★')
})

test('per-option else: unchecking a keep toggle tightens only that category', () => {
  const base = resolveRecipeOverridesTags(note)
  const full: Record<string, string[]> = {}
  for (const q of base.questions) full[q.id] = q.answer
  const keepLim = rankQ.options.find((o) => o.token === 'keep_limited')!.id
  const without = full[rankQ.id]!.filter((id) => id !== keepLim)
  const r = resolveRecipeOverridesTags(note, { ...full, [rankQ.id]: without }, undefined, keepLim)
  assert.ok(hasRankSix(r, 'limited'), 'unchecking keep_limited must sell 5★ limited (else fires)')
  assert.ok(!hasRankSix(r, 'acc5') && !hasRankSix(r, 'spd_any'), 'other categories stay kept')
})

test('keep_general forces the scarce toggles on (set directive)', () => {
  const keepGen = rankQ.options.find((o) => o.token === 'keep_general')!.id
  const r = resolveRecipeOverridesTags(note, { [rankQ.id]: [keepGen] }, keepGen)
  assert.deepEqual(keepTokens(r), ['keep_general', 'keep_limited', 'keep_acc', 'keep_spd', 'keep_safeguards'])
})

test('switching account tiers resets the 5★ toggles deterministically', () => {
  const full = (r: ReturnType<typeof resolveRecipeOverridesTags>) => {
    const map: Record<string, string[]> = {}; for (const q of r.questions) map[q.id] = q.answer; return map
  }
  const pick = (prev: ReturnType<typeof resolveRecipeOverridesTags>, t: string) => {
    const oid = acctQ.options.find((o) => o.token === t)!.id
    return resolveRecipeOverridesTags(note, { ...full(prev), [acctQ.id]: [oid] }, oid)
  }
  const load = resolveRecipeOverridesTags(note)
  assert.deepEqual(keepTokens(pick(pick(load, 'midgame'), 'lategame')), keepTokens(load), 'Midgame→Lategame == fresh load')
  assert.deepEqual(keepTokens(pick(pick(load, 'endgame'), 'lategame')), keepTokens(load), 'Endgame→Lategame == fresh load')
})

// ── Account modes set both improvement-chance sliders via setval (persist-on-select) ──
// The cross-domain WRITE is done in the NoteDialog handler; here we assert each mode carries the
// right setval directives, and that the target sliders exist with the ids those directives name.

test('the improvement-chance sliders carry the setval target ids', () => {
  const sg = resolveNoteSafeguardOverridesTags(note)
  const sliderTokens = sg.questions
    .flatMap((q) => q.options.filter((o) => o.groupType === 'slider').map((o) => o.token))
  assert.ok(sliderTokens.includes('impr_art'), 'artifact slider has id=impr_art')
  assert.ok(sliderTokens.includes('impr_acc'), 'accessory slider has id=impr_acc')
})

test('each account mode forces the same set of keep-piece + improvement-chance sliders', () => {
  // The mode radios live in the account-tier question (acctQ); read each option's setval.
  // A tier forces a slider either with a value (`setval`) or by switching it off (`-TOKEN`), as
  // Endgame+ does for the unique floors; both count, since both seed the slider's answer.
  const sliderIds = new Set(resolveNoteSafeguardOverridesTags(note).questions
    .flatMap((q) => q.options.filter((o) => o.groupType === 'slider').map((o) => o.token)))
  const setvalTokens = (token: string): string[] => {
    const opt = acctQ.options.find((o) => o.token === token)!
    const toggled = [...opt.setTokens, ...opt.unsetTokens].filter((t) => sliderIds.has(t))
    return [...opt.setValueDirectives.map((d) => d.token), ...toggled].sort()
  }
  // Structural contract (not the exact authored numbers, which are content): every tier forces
  // the full slider set so switching modes / loading a preset always seeds all of them.
  const expectedTokens = ['impr_acc', 'impr_art', 'min_acc_pieces', 'min_catchrest_pieces', 'min_utility_pieces', 'min_debuffer_pieces', 'min_dmgsurv_pieces', 'min_spd_pieces', 'min_spdbanner_pieces', 'min_unique_pieces'].sort()
  for (const tier of ['midgame', 'lategame', 'endgame', 'endgameplus']) {
    assert.deepEqual(setvalTokens(tier), expectedTokens, `${tier} forces every keep-piece/improv slider`)
  }
  // Spot-check the default Lategame values (the seeding-relevant mode) are concrete + finite.
  const lategame = Object.fromEntries(
    acctQ.options.find((o) => o.token === 'lategame')!.setValueDirectives.map((d) => [d.token, d.value]),
  )
  for (const [token, value] of Object.entries(lategame)) {
    assert.ok(Number.isFinite(value) && value > 0, `lategame ${token} is a positive number (${value})`)
  }
})

test('loading the preset seeds every slider from the default Lategame mode (not slider defaults)', () => {
  // Fresh load (empty answers) → the `*` default Lategame is selected; its setval forces must seed
  // the safeguard sliders to the FORCED values, NOT leave them at each slider's own `default=`.
  // Expected values are read from the resolved Lategame option so the test tracks the authored
  // preset rather than hardcoding numbers the author keeps tuning.
  const lategameForces = new Map(
    acctQ.options.find((o) => o.token === 'lategame')!.setValueDirectives.map((d) => [d.token, d.value]),
  )
  const seeded = seedSafeguardAnswersFromRecipeDefaults(note)
  const sg = resolveNoteSafeguardOverridesTags(note, seeded)
  const seededValue = (token: string): string | undefined => {
    const q = sg.questions.find((x) => x.options.some((o) => o.token === token))!
    // A card that sits at its defaults stores nothing, so read its effective slider value.
    const slider = q.options.find((o) => o.token === token)!
    return buildSafeguardAnswerParts(q.answer).sliderValue ?? String(slider.sliderDefault)
  }
  // Every forced token must be seeded to exactly its forced value, and must DIFFER from the
  // slider's own default for at least one token (else the test couldn't catch the original bug).
  let differsFromDefault = false
  for (const [token, value] of lategameForces) {
    assert.equal(seededValue(token), String(value), `${token} seeded to Lategame force ${value}`)
    const slider = sg.questions.flatMap((q) => q.options).find((o) => o.token === token)!
    if (value !== (slider.sliderDefault ?? slider.sliderMin)) differsFromDefault = true
  }
  assert.ok(differsFromDefault, 'at least one forced value differs from the slider default (guards the original bug)')
})

test('"Reset Options to Defaults" re-applies the default-mode forces over a dirtied state', () => {
  // Reproduce the reset handler: it clears recipe answers and computes safeguard answers via
  // seedSafeguardAnswersFromRecipeDefaults(note) with NO `existing` map — so prior user edits
  // (e.g. a dragged-away slider) are discarded and every default-mode force is re-applied.
  const spdQ = resolveNoteSafeguardOverridesTags(note).questions
    .find((x) => x.options.some((o) => o.token === 'min_spd_pieces'))!
  // Simulate a user who dragged the speed-set slider to a non-default, non-forced value.
  const dirtied = { [spdQ.id]: ['64'] }
  // The reset call (matches NoteDialog.handleResetRecipeOverridesAnswers) ignores `dirtied`.
  const afterReset = seedSafeguardAnswersFromRecipeDefaults(note)
  const resetValue = buildSafeguardAnswerParts(afterReset[spdQ.id] ?? []).sliderValue
  assert.notEqual(resetValue, dirtied[spdQ.id]?.[0], 'reset discards the dragged value')
  // It lands on the authored Lategame force, not the slider default.
  const lategameForce = acctQ.options.find((o) => o.token === 'lategame')!
    .setValueDirectives.find((d) => d.token === 'min_spd_pieces')!.value
  assert.equal(resetValue, String(lategameForce), 'reset applies the Lategame speed-set force')
})

// Every non-spacer question's id, frozen to its v1.0.34 hash. These literals ARE the ids
// v1.0.34 produced — never "fix" them to a freshly-derived hash, or every override set saved
// before the corresponding question was edited stops loading. Each question carries an explicit
// `id=` pin (see the "all questions are pinned" test below) so the id is stable regardless of
// later prompt/option edits. Order follows the note (recipe first, then safeguard).
// 2026-07 preset rework: three questions added (q_utility, q_catchrest, q_acc_guard) and the
// safeguard group split into artifacts (Optional 3) / accessories (Optional 4), which moved
// q_ta25kl + q_nfb217 to the end. Every pre-existing id is unchanged — only order + additions.
// "Optional 5 — Gear-set scope" added three more: the recipe-domain q_ore6sets + q_ore5sets
// (one Chaos Ore set card per rank) land after q_6aowi9 because the recipe markers are walked
// before the safeguard ones, and the safeguard-domain q_catchsets lands last. Again: additions
// + order only, every pre-existing id untouched.
// Mercurial lost its 9-piece bonus and is now handled like Stoneskin by the general rules, so its
// two cards (q_muougk artifacts, q_mercacc accessories) are gone; no remaining id changed.
// q_unique (the `Unique:` accessory floors, after q_acc_guard) was added later, ids untouched.
const EXPECTED_QUESTION_IDS = [
  'q_2tq5i', 'q_kkcisb', 'q_evol16', 'q_y3oudu', 'q_ie2b4p', 'q_tfgi84', 'q_903a0o',
  'q_2ye83x', 'q_62mbb3', 'q_wmwi89', 'q_gs7912', 'q_6df61p', 'q_6aowi9',
  'q_ore5sets', 'q_ore6sets',
  'q_bk3r8j', 'q_416mju', 'q_tk0vqr', 'q_utility', 'q_catchrest', 'q_uiw6og',
  'q_ta25kl', 'q_acc_guard', 'q_unique', 'q_nfb217', 'q_catchsets',
] as const

test('every lategame question carries a v1.0.34-compatible pinned id= (regression: saved-set rescue)', () => {
  // The safeguard count cards gained an activation-mode radio group after v1.0.34, which
  // re-hashed their derived ids and orphaned sets saved with the older (slider-only) ids.
  // To prevent the whole class of breakage, EVERY question is pinned to its v1.0.34 hash via
  // an explicit `id=`. This test enforces two properties on the shipped preset:
  //   (1) each non-spacer question parses with a non-null explicitId (i.e. it IS pinned), and
  //   (2) the full set of resolved question ids equals the frozen v1.0.34 set.
  // A future author who adds an unpinned question, or whose edit drifts an id, trips this.

  // (1) Every non-spacer question block carries an explicit id= pin.
  const questionDrafts = listOverrideBlocks(note)
    .map((block) => parseOverridesBlockDraft(block.raw).draft)
    .filter((draft): draft is Extract<NonNullable<typeof draft>, { kind: 'question' }> =>
      draft != null && draft.kind === 'question')
  for (const draft of questionDrafts) {
    assert.notEqual(draft.explicitId, null,
      `question "${draft.prompt.base.slice(0, 48)}…" must carry an explicit id= pin`)
  }

  // (2) The resolved ids across both domains match the frozen v1.0.34 set exactly.
  const resolvedIds = [
    ...resolveRecipeOverridesTags(note).questions,
    ...resolveNoteSafeguardOverridesTags(note).questions,
  ].filter((q) => !q.id.startsWith('spacer')).map((q) => q.id)
  assert.deepEqual(resolvedIds, [...EXPECTED_QUESTION_IDS],
    'the shipped question ids must equal (and stay in the order of) the frozen v1.0.34 set')
})

test('the FW-Hard question carries no option-write coupling; its safeguard effect is data-only (Daze)', () => {
  // The FW question once forced the utility card (`set util_off`/`set util_gaps`) and
  // carried a hidden rank/rarity safeguard cross block; both were removed on purpose —
  // the safeguard CARDS stay under the user's sole control. What remains deliberate:
  // Yes/Yes! carry a data-only `safeguard @tag=utility { gearsets=+-Daze }` block that
  // excludes the Daze set from utility protection once FW Hard no longer needs it
  // (the baseline rules carry no Daze exclusion, so `No` keeps Daze protected).
  const fwQ = seed.questions.find((q) => q.id === 'q_tfgi84')!
  for (const option of fwQ.options) {
    assert.deepEqual(option.setTokens, [], `${option.token} must not force other options`)
    assert.deepEqual(option.unsetTokens, [], `${option.token} must not unset other options`)
    assert.deepEqual(option.excludedTokens, [], `${option.token} must not exclude other options`)
    // Cross blocks are allowed ONLY for the Daze gear-set exclusion — nothing may touch
    // activation/count/rank/rarity (that is the utility card's domain).
    for (const block of option.safeguardBlocks) {
      assert.deepEqual(block.operations.map((op) => op.kind), ['sets'],
        `${option.token} safeguard cross block must only carry gear-set ops`)
    }
  }
  const yesTokens = fwQ.options.filter((o) => o.safeguardBlocks.length > 0).map((o) => o.token)
  assert.deepEqual(yesTokens, ['fwh_yes16', 'fwh_yes'], 'exactly Yes and Yes! carry the Daze exclusion')
  // The preset baseline must NOT pre-exclude Daze — the exclusion exists only through
  // the question, so the default `No` answer keeps Daze utility pieces protected.
  // Read through the shared loader, not the raw array: the utility family is partly GROUPED,
  // and a grouped entry nests its members (tags and all), so a flat scan of the file would
  // silently miss them and pass this test vacuously.
  const utilityRules = loadLategameSafeguardRules().filter((r) => (r.tags ?? []).includes('utility'))
  assert.ok(utilityRules.length >= 6, 'the utility safeguard family must exist')
  // Loaded rules carry numeric set ids, so resolve the name once through the shared lookup.
  const dazeId = findArtifactSetIdByName('Daze')
  assert.notEqual(dazeId, null, 'the Daze gear set must resolve to an id')
  for (const rule of utilityRules) {
    assert.ok(!rule.combination.sets.some((entry) => entry.id === dazeId),
      'baseline utility rules must not carry a Daze sets entry')
  }
  // And the utility card does not write back into the FW question either.
  const utilQ = resolveNoteSafeguardOverridesTags(note).questions.find((q) => q.id === 'q_utility')!
  for (const option of utilQ.options) {
    assert.deepEqual([...option.setTokens, ...option.unsetTokens, ...option.excludedTokens], [],
      `${option.token} must not carry cross-domain option writes`)
  }
})

// ── The Chaos Ore master-sell must stay inside the Chaos Ore family ───────────
// "Actually, just sell all weak Chaos Ore pieces?" (q_6aowi9) used to select on the bare
// `@ignoredbysafeguards=on` flag. That flag is not exclusive to Chaos Ore: the "Anomalous"
// rule carries it too, so answering Yes also flipped Anomalous to sell — a rule the question
// never mentions. The selector now names the seven `ore*` tags, which cover exactly the
// Chaos Ore rules and nothing else. These tests pin both halves of that: the tag family
// still spans only Chaos Ore in the shipped file, and the answer only sells those rules.

// The tags the master-sell selector enumerates.
const ORE_TAGS = [
  'ore5epic', 'ore5legendary', 'ore5mythical',
  'ore6epic', 'ore6legendary', 'ore6mythical', 'ore6legendary_allsets',
] as const

test('the ore* tag family covers exactly the Chaos Ore rules', () => {
  // If a future edit tags a non-Chaos-Ore rule with an ore* token, the master-sell selector
  // would silently widen again — so assert the family's membership, not just its size.
  const recipes = loadLategameRecipes()
  const tagged = recipes.filter((r) => (r.Tags ?? []).some((t) => (ORE_TAGS as readonly string[]).includes(t)))
  assert.ok(tagged.length > 0, 'the preset must ship Chaos Ore rules')
  for (const recipe of tagged) {
    assert.equal(recipe.appearance?.name, 'Chaos Ore',
      'only rules named "Chaos Ore" may carry an ore* tag')
  }
  // And every Chaos Ore rule is reachable by the selector — no untagged straggler survives Yes.
  const chaosRules = recipes.filter((r) => r.appearance?.name === 'Chaos Ore')
  assert.equal(tagged.length, chaosRules.length, 'every Chaos Ore rule carries an ore* tag')
})

test('answering "sell them all" sells Chaos Ore rules but spares Anomalous (regression)', () => {
  // Resolve the real question from the shipped note and pick the "Yes, sell them all" option.
  const found = findRecipeOptionByToken(resolveRecipeOverridesTags(note).questions, 'ore_chaos_master_sell')!
  const { question, option: sellOption } = found
  const { instructions } = resolveRecipeOverridesTags(note, { [question.id]: [sellOption.id] }, sellOption.id)

  // rarityMode:'code' keeps the resolver off the WASM auto-rarity path, as elsewhere in the suite.
  const recipe = (fields: { tags?: string[]; ignoredBySafeguards?: boolean }) => ({
    ...createFactoryBuilderDefaults(), rarityMode: 'code' as const, keep: true, ...fields,
  })

  // Every Chaos Ore tag flips to sell — the question's actual job.
  for (const tag of ORE_TAGS) {
    const effective = resolveRecipeOverridesEffectiveRecipe(recipe({ tags: [tag], ignoredBySafeguards: true }), instructions)
    assert.equal(effective.keep, false, `${tag} must be sold when the master-sell is chosen`)
  }

  // "Anomalous" shares the IgnoredBySafeguards flag but carries no ore* tag: it must be untouched.
  const anomalous = loadLategameRecipes().find((r) => r.appearance?.name === 'Anomalous')!
  assert.deepEqual(anomalous.Tags ?? [], [], 'the Anomalous rule is untagged in the shipped preset')
  const effectiveAnomalous = resolveRecipeOverridesEffectiveRecipe(
    recipe({ tags: [], ignoredBySafeguards: true }), instructions)
  assert.equal(effectiveAnomalous.keep, true,
    'a flagged-but-untagged rule (Anomalous) must survive the Chaos Ore master-sell')
})
