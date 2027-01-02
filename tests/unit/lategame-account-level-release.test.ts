/* eslint import/no-unused-modules: off */
/**
 * lategame-account-level-release.test.ts
 *
 * An account level in the lategame preset stands for a fixed set of answers. It must untick as
 * soon as the user changes an answer it sets and leave every other answer alone. Every level sets
 * every question of the note, so this clicks every answer and moves every slider under every level
 * and expects each of them to untick it. A small note of its own covers answers no level sets.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { loadLategameSfc } from '../setup/presetFixtures.js'
import {
  applyQuestionSelectionRules,
  applyRecipeOverridesAnswerChange,
  findRecipeOptionByToken,
  releaseRecipeOptionsContradictedBySafeguards,
  resolveRecipeOverridesTags,
  seedSafeguardAnswersFromRecipeDefaults,
  type NoteRecipeOverridesAnswers,
} from '../../src/lib/noteRecipeOverrides.js'
import { resolveNoteSafeguardOverridesTags, SLIDER_TOGGLE_OFF } from '../../src/lib/noteSafeguardOverrides.js'

const note = (loadLategameSfc().Note as string[]).join('\n')
const LEVELS = ['midgame', 'lategame', 'endgame', 'endgameplus'] as const
const { question: levelQuestion } = findRecipeOptionByToken(resolveRecipeOverridesTags(note).questions, 'lategame')!
const levelOption = (level: string) => levelQuestion.options.find((option) => option.token === level)!

const questionsOf = (answers: NoteRecipeOverridesAnswers) => resolveRecipeOverridesTags(note, answers).questions
const selectedOf = (answers: NoteRecipeOverridesAnswers) => new Set(questionsOf(answers).flatMap((q) => q.answer))

// One click on an option, through the same two steps the dialog takes.
const click = (answers: NoteRecipeOverridesAnswers, questionId: string, optionId: string) => {
  const question = questionsOf(answers).find((q) => q.id === questionId)!
  const option = question.options.find((o) => o.id === optionId)!
  const wasOn = question.answer.includes(optionId)
  // A radio replaces its group's answer, a checkbox toggles.
  const group = question.groups.find((g) => g.options.some((o) => o.id === optionId))!
  const kept = question.answer.filter((id) => id !== optionId
    && !(option.groupType === 'single' && group.options.some((o) => o.id === id)))
  const preferred = wasOn ? undefined : optionId
  const removed = wasOn ? optionId : undefined
  const ruled = applyQuestionSelectionRules(wasOn ? kept : [...kept, optionId], question, preferred, removed)
  return applyRecipeOverridesAnswerChange(note, answers, question, ruled, preferred, removed)
}

// Untouched document first (Lategame ticked by default, nothing stored), then each level clicked.
const starts: Array<{ name: string; level: string; answers: NoteRecipeOverridesAnswers }> = [
  { name: 'fresh document', level: 'lategame', answers: {} },
  ...LEVELS.map((level) => ({ name: level, level, answers: click({}, levelQuestion.id, levelOption(level).id) })),
]
// Clicking the already ticked default would untick it, so that start comes from another level.
starts.find((start) => start.name === 'lategame')!.answers = click(
  click({}, levelQuestion.id, levelOption('midgame').id), levelQuestion.id, levelOption('lategame').id,
)

for (const { name, level, answers } of starts) {
  test(`${name}: changing any answer unticks the level and nothing else`, () => {
    const levelId = levelOption(level).id
    const before = selectedOf(answers)
    assert.ok(before.has(levelId), 'the level starts ticked')
    for (const question of questionsOf(answers)) {
      if (question.id === levelQuestion.id) continue
      for (const option of question.options) {
        const wasOn = before.has(option.id)
        // A picked radio cannot be unpicked by clicking it.
        if (wasOn && option.groupType === 'single') continue
        const after = selectedOf(click(answers, question.id, option.id))
        const label = `${name}: ${option.token}`
        assert.equal(after.has(option.id), !wasOn, `${label} takes effect`)
        assert.equal(after.has(levelId), false, `${label} unticks the level`)
        // Nothing else moves: only the clicked option, what it brings along or depends on, its
        // radio neighbours, and the level itself.
        for (const other of questionsOf(answers).flatMap((q) => q.options)) {
          if (after.has(other.id) === before.has(other.id)) continue
          const expected = other.id === option.id || other.id === levelId
            || option.setOptionIds.includes(other.id)
            || (wasOn && other.setOptionIds.includes(option.id))
            || (option.groupType === 'single' && question.options.some((o) => o.id === other.id))
          assert.ok(expected, `${label} must not change ${other.token}`)
        }
      }
    }
  })

  test(`${name}: changing any slider or safeguard answer unticks the level and nothing else`, () => {
    const levelId = levelOption(level).id
    const safeguardAnswers = seedSafeguardAnswersFromRecipeDefaults(note, answers)
    const before = resolveNoteSafeguardOverridesTags(note, safeguardAnswers).questions
    for (const question of before) {
      for (const option of question.options) {
        const isSlider = option.groupType === 'slider'
        if (!isSlider && question.answer.includes(option.id)) continue
        // Sliders move to a value no level uses; an option is picked in place of the others.
        const others = question.answer.filter((id) => question.options.some((o) => o.id === id))
        const slider = question.answer.filter((id) => !others.includes(id))
        const changed = isSlider ? [...others, '7'] : [option.id, ...slider]
        const after = resolveNoteSafeguardOverridesTags(note, { ...safeguardAnswers, [question.id]: changed }).questions
        const next = releaseRecipeOptionsContradictedBySafeguards(note, answers, before, after)
        // Only the level goes; the recipe answers it had set stay.
        const expected = new Set(selectedOf(answers))
        expected.delete(levelId)
        assert.deepEqual(selectedOf(next), expected, `${name}: ${question.prompt} / ${option.label}`)
      }
    }
    // Saving the same answers again changes nothing.
    assert.equal(releaseRecipeOptionsContradictedBySafeguards(note, answers, before, before), answers)
  })
}

test('switching a slider off unticks a level that gives it a value', () => {
  const before = resolveNoteSafeguardOverridesTags(note, seedSafeguardAnswersFromRecipeDefaults(note)).questions
  const question = before.find((q) => q.options.some((o) => o.token === 'min_unique_pieces'))!
  const after = before.map((q) => (q.id === question.id ? { ...q, answer: [SLIDER_TOGGLE_OFF] } : q))
  const next = releaseRecipeOptionsContradictedBySafeguards(note, {}, before, after)
  assert.equal(selectedOf(next).has(levelOption('lategame').id), false)
})

test('saved answers that already contradict their level load unchanged', () => {
  // Older versions kept the level ticked here. Only a user's own change may untick it, so such a
  // document has to come back as it was saved and keep producing the same rules.
  const { question, option } = findRecipeOptionByToken(questionsOf({}), 'keep_general')!
  const saved = Object.fromEntries(questionsOf({}).map((q) => [q.id, q.answer]))
  saved[question.id] = [option.id, ...saved[question.id]!]
  const loaded = questionsOf(saved)
  assert.deepEqual(Object.fromEntries(loaded.map((q) => [q.id, [...q.answer].sort()])),
    Object.fromEntries(Object.entries(saved).map(([id, answer]) => [id, [...answer].sort()])))
  // The same for the Chaos Ore radio, which the levels did not set when such answers were saved.
  const sell = findRecipeOptionByToken(loaded, 'ore_chaos_master_sell')!
  const withSell = selectedOf({ ...saved, [sell.question.id]: [sell.option.id] })
  assert.ok(withSell.has(sell.option.id) && withSell.has(levelOption('lategame').id))
})

test('an answer the level does not set leaves it ticked', () => {
  const small = [
    '<!-- recipe-overrides', 'q "Level"', 'cb "A" * id=a +x -y setval sl=5 {}', '-->',
    '<!-- recipe-overrides', 'q "Boxes"', 'cb "X" id=x {}', 'cb "Y" id=y {}', 'cb "Free" id=free {}', '-->',
    '<!-- safeguard-overrides', 'q "Set"', 'slider "" id=sl min=1 max=9 default=3 { @all { count=$value } }', '-->',
    '<!-- safeguard-overrides', 'q "Open"', 'slider "" id=open min=1 max=9 default=3 { @all { count=$value } }', '-->',
  ].join('\n')
  const [level, boxes] = resolveRecipeOverridesTags(small).questions
  const levelId = level!.options[0]!.id
  const isTicked = (answers: NoteRecipeOverridesAnswers) => resolveRecipeOverridesTags(small, answers)
    .questions[0]!.answer.includes(levelId)
  // Tick a box: the one the level turns off releases it, the unnamed one does not.
  const tick = (token: string) => {
    const option = boxes!.options.find((o) => o.token === token)!
    return applyRecipeOverridesAnswerChange(small, {}, boxes!, [...boxes!.answer, option.id], option.id)
  }
  assert.equal(isTicked(tick('y')), false)
  assert.equal(isTicked(tick('free')), true)
  // Move a slider: likewise for the one it sets and the one it leaves open.
  const seeded = seedSafeguardAnswersFromRecipeDefaults(small)
  const before = resolveNoteSafeguardOverridesTags(small, seeded).questions
  const move = (index: number) => releaseRecipeOptionsContradictedBySafeguards(small, {}, before,
    resolveNoteSafeguardOverridesTags(small, { ...seeded, [before[index]!.id]: ['8'] }).questions)
  assert.equal(isTicked(move(0)), false)
  assert.equal(isTicked(move(1)), true)
})
