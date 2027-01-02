/**
 * multiEditFieldState.ts
 *
 * The state of ONE multi-edit field (shown value, mixed values, staged patch) and the two
 * transitions every field goes through: staging an edit and dropping it again. The recipe and
 * the safeguard drafts only differ in how a field's value and patch are cloned and compared,
 * so they pass those in and share everything else.
 */
export type MultiEditStatus = 'common' | 'mixed'

export interface MultiEditFieldStateOf<TPatch> {
  // Current value shown in the UI (first entry's value if mixed, or the staged value if dirty).
  value: unknown
  // 'common' = every selected entry shares the value; 'mixed' = they differ.
  status: MultiEditStatus
  // True once the user has staged a change that is not applied to the list yet.
  dirty: boolean
  initialStatus: MultiEditStatus
  initialValue: unknown
  // Non-null while mixed: the distinct values across the selection.
  mixedValues: unknown[] | null
  initialMixedValues: unknown[] | null
  // Staged additive change; stays null for fields that are replaced wholesale.
  patch: TPatch | null
}

export interface MultiEditFieldCommitOf<TPatch> {
  value: unknown
  status?: MultiEditStatus
  mixedValues?: unknown[] | null
  patch?: TPatch | null | undefined
}

// How one field's value and patch are copied and compared, bound to its key by the draft.
export interface MultiEditFieldOps<TPatch> {
  cloneValue: (value: unknown) => unknown
  valuesEqual: (left: unknown, right: unknown) => boolean
  // Detached copy of a patch, or null when the patch would change nothing.
  clonePatch: (patch: TPatch | null | undefined) => TPatch | null
  patchesEqual: (left: TPatch | null, right: TPatch | null) => boolean
}

// Distinct values across the selection, in first-seen order; more than one means "mixed".
function collectDistinctValues(
  values: readonly unknown[],
  valuesEqual: (left: unknown, right: unknown) => boolean,
): unknown[] {
  const distinct: unknown[] = []
  for (const candidate of values) {
    if (!distinct.some((existing) => valuesEqual(existing, candidate))) distinct.push(candidate)
  }
  return distinct
}

// Detached copy of a mixed-values list; an empty list means "not mixed" and becomes null.
export function cloneMixedValues(
  values: readonly unknown[] | null | undefined,
  cloneValue: (value: unknown) => unknown,
): unknown[] | null {
  if (!values || values.length === 0) return null
  return values.map((entry) => cloneValue(entry))
}

function areMixedValuesEqual(
  left: readonly unknown[] | null,
  right: readonly unknown[] | null,
  valuesEqual: (left: unknown, right: unknown) => boolean,
): boolean {
  // Both absent: same state. Exactly one absent: different states.
  if (!left || !right) return left === right
  return left.length === right.length && left.every((entry, index) => valuesEqual(entry, right[index]))
}

// Clean state for a field whose selection holds `values`, one per selected entry.
export function createMultiEditFieldState<TPatch>(
  values: readonly unknown[],
  ops: Pick<MultiEditFieldOps<TPatch>, 'cloneValue' | 'valuesEqual'>,
): MultiEditFieldStateOf<TPatch> {
  const distinct = collectDistinctValues(values, ops.valuesEqual)
  const status: MultiEditStatus = distinct.length > 1 ? 'mixed' : 'common'
  const mixedValues = status === 'mixed' ? cloneMixedValues(distinct, ops.cloneValue) : null
  return {
    status,
    // Current and initial values are separate copies so staging never touches the baseline.
    value: ops.cloneValue(values[0]),
    dirty: false,
    initialStatus: status,
    initialValue: ops.cloneValue(values[0]),
    mixedValues,
    initialMixedValues: cloneMixedValues(mixedValues, ops.cloneValue),
    patch: null,
  }
}

/** Drop a field's staged edit. Returns the same object when there is nothing to drop. */
export function resetMultiEditFieldState<TPatch>(
  field: MultiEditFieldStateOf<TPatch>,
  ops: MultiEditFieldOps<TPatch>,
): MultiEditFieldStateOf<TPatch> {
  const alreadyInitial = !field.dirty
    && field.status === field.initialStatus
    && ops.valuesEqual(field.value, field.initialValue)
    && field.patch == null
    && areMixedValuesEqual(field.mixedValues, field.initialMixedValues, ops.valuesEqual)
  if (alreadyInitial) return field
  return {
    ...field,
    status: field.initialStatus,
    value: ops.cloneValue(field.initialValue),
    mixedValues: cloneMixedValues(field.initialMixedValues, ops.cloneValue),
    patch: null,
    dirty: false,
  }
}

/** Stage an edit on a field. Returns the same object when the edit changes nothing. */
export function commitMultiEditFieldState<TPatch>(
  field: MultiEditFieldStateOf<TPatch>,
  commit: MultiEditFieldCommitOf<TPatch>,
  ops: MultiEditFieldOps<TPatch>,
): MultiEditFieldStateOf<TPatch> {
  const status = commit.status ?? 'common'
  const value = ops.cloneValue(commit.value)
  const patch = ops.clonePatch(commit.patch)
  // Editing back to the starting value un-stages the field instead of leaving it dirty.
  const matchesInitial = status === field.initialStatus
    && ops.valuesEqual(value, field.initialValue)
    && patch === null
  if (matchesInitial) return resetMultiEditFieldState(field, ops)
  // A mixed commit without its own list falls back to the committed value alone.
  const mixedSource = commit.mixedValues && commit.mixedValues.length > 0 ? commit.mixedValues : [commit.value]
  const mixedValues = status === 'mixed' ? cloneMixedValues(mixedSource, ops.cloneValue) : null
  const unchanged = field.dirty
    && field.status === status
    && ops.valuesEqual(field.value, value)
    && areMixedValuesEqual(field.mixedValues, mixedValues, ops.valuesEqual)
    && ops.patchesEqual(field.patch, patch)
  if (unchanged) return field
  return { ...field, status, value, mixedValues, patch, dirty: true }
}
