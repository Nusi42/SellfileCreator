/**
 * safeguardSetTable.ts
 *
 * What a safeguard-overrides table question shows beside its cells: which rules each column
 * writes, what an empty cell keeps today (the grey hint), and how many pieces those rules keep
 * right now (the Kept row and column). Pure functions; the dialog feeds them the effective rules
 * and the preview's per-piece verdicts.
 */
import { splitArtifactSetSelections } from './gearSets/selection'
import {
  applySafeguardOverrides,
  formatTableCellAnswer,
  resolveNoteSafeguardOverridesTags,
  type SafeguardNoteQuestionDefinition,
} from './noteSafeguardOverrides'
import { safeguardGroupSettingsAt } from './safeguardGroups'
import {
  SafeguardRuleActivation,
  type SafeguardRule,
  type SafeguardRuleCountMode,
  type SafeguardSetCounts,
} from './safeguards'
import { findArtifactSetIdByName, type ArtifactSetId } from './types'

/** A table row that names a known gear set. */
export type SafeguardTableRowSet = { row: string; set: ArtifactSetId }

/** The rows of a table question that name a gear set; other rows can never take a count. */
export const safeguardTableRowSets = (rows: readonly string[]): SafeguardTableRowSet[] => rows.flatMap((row) => {
  const set = findArtifactSetIdByName(row)
  return set === null ? [] : [{ row, set }]
})

/**
 * Rule indices each column writes, keyed by the column's option id.
 *
 * Found by probing the resolver instead of re-reading the column's selectors: every column gets
 * one cell in its own row, resolved once at the column's minimum and once one above it. A rule
 * belongs to the column when its count for that row's set follows the probe. Columns beyond the
 * row count are probed in further rounds.
 */
export const findSafeguardTableColumnRules = (
  note: string,
  question: SafeguardNoteQuestionDefinition,
  rules: readonly SafeguardRule[],
): Map<string, number[]> => {
  const columns = question.options
  const result = new Map<string, number[]>(columns.map((column) => [column.id, []]))
  const rowSets = safeguardTableRowSets(question.tableRows)
  if (rowSets.length === 0) return result
  for (let start = 0; start < columns.length; start += rowSets.length) {
    const round = columns.slice(start, start + rowSets.length)
    // Effective rules with every column of this round set to its minimum (+ offset).
    const probe = (offset: number): readonly SafeguardRule[] => {
      const cells = round.map((column, k) => formatTableCellAnswer({
        optionId: column.id,
        row: rowSets[k]!.row,
        value: (column.sliderMin ?? 0) + offset,
      }))
      return applySafeguardOverrides(rules, resolveNoteSafeguardOverridesTags(note, { [question.id]: cells }).instructions)
    }
    const low = probe(0)
    const high = probe(1)
    round.forEach((column, k) => {
      const set = rowSets[k]!.set
      const indices = result.get(column.id)!
      rules.forEach((_, index) => {
        if (low[index]?.requiredCountBySet?.[set] !== high[index]?.requiredCountBySet?.[set]) indices.push(index)
      })
    })
  }
  return result
}

/**
 * The count a rule (or group) keeps for one set: its per-set count when it counts per set and not
 * per rule, else its own count. TS twin of the engine's `safeguard_required_for_set`.
 */
export const safeguardRequiredForSet = (
  countMode: SafeguardRuleCountMode,
  requiredCount: number,
  requiredCountBySet: SafeguardSetCounts | undefined,
  set: ArtifactSetId,
): number => {
  const bySet = requiredCountBySet?.[set]
  if (countMode.perSet && !countMode.perRule && bySet !== undefined) return Math.max(0, bySet)
  return Math.max(1, requiredCount)
}

/** Whether a rule's gear-set scope (metasets already expanded) takes pieces of `set`. */
const ruleCoversSet = (rule: SafeguardRule, set: ArtifactSetId): boolean => {
  const { included, excluded } = splitArtifactSetSelections(rule.combination.sets)
  if (excluded.includes(set)) return false
  // No explicit sets and no metasets means any set.
  if (included.length === 0) return (rule.combination.metaSetNames?.length ?? 0) === 0
  return included.includes(set)
}

/**
 * What a column's rules keep of one set today, as a range over those rules (they can differ, e.g.
 * a set-specific rule beside a general one). A grouped rule reports what its group keeps. Null
 * when no active rule of the column takes that set — a number there would change nothing.
 */
export const safeguardTableCellCurrentCount = (
  rules: readonly SafeguardRule[],
  indices: readonly number[],
  set: ArtifactSetId,
): { min: number; max: number } | null => {
  let min = Infinity
  let max = -Infinity
  for (const index of indices) {
    const rule = rules[index]
    if (!rule || rule.activation === SafeguardRuleActivation.Off || !ruleCoversSet(rule, set)) continue
    const group = safeguardGroupSettingsAt(rules, index)
    const count = group
      ? safeguardRequiredForSet(group.countMode, group.requiredCount, group.requiredCountBySet, set)
      : safeguardRequiredForSet(rule.countMode, rule.requiredCount, rule.requiredCountBySet, set)
    min = Math.min(min, count)
    max = Math.max(max, count)
  }
  return min === Infinity ? null : { min, max }
}

/** One piece a safeguard keeps: the deciding rule's index and the piece's set. */
export type SafeguardKeptPiece = { ruleIndex: number; set: ArtifactSetId }

/** Pieces kept by a table's rules: per cell (`<option id>@<row>`), per row, per column, in all. */
export type SafeguardTableKeptCounts = {
  cells: Map<string, number>
  rows: Map<string, number>
  columns: Map<string, number>
  total: number
}

/**
 * Count the pieces the table's rules keep right now. Each piece has ONE deciding rule, so a piece
 * counts once per column that rule belongs to, and once in its row and in the total.
 */
export const countSafeguardTableKept = (
  pieces: readonly SafeguardKeptPiece[],
  columnRules: ReadonlyMap<string, readonly number[]>,
  rowSets: readonly SafeguardTableRowSet[],
): SafeguardTableKeptCounts => {
  const rowBySet = new Map(rowSets.map(({ row, set }) => [set, row]))
  // Rule index → the columns it belongs to.
  const columnsByRule = new Map<number, string[]>()
  for (const [optionId, indices] of columnRules) {
    for (const index of indices) columnsByRule.set(index, [...(columnsByRule.get(index) ?? []), optionId])
  }
  const counts: SafeguardTableKeptCounts = { cells: new Map(), rows: new Map(), columns: new Map(), total: 0 }
  const bump = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1)
  for (const piece of pieces) {
    const optionIds = columnsByRule.get(piece.ruleIndex)
    const row = rowBySet.get(piece.set)
    if (!optionIds || row === undefined) continue
    for (const optionId of optionIds) {
      bump(counts.cells, `${optionId}@${row}`)
      bump(counts.columns, optionId)
    }
    bump(counts.rows, row)
    counts.total += 1
  }
  return counts
}
