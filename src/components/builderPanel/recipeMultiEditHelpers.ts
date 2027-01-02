import type { MultiEditArrayPatch } from '../../lib/multiEditArrayPatch'
import type {
  MultiEditRollPatch,
  MultiEditRollPatchEntry,
  MultiEditTargetPatch,
} from '../../lib/recipeMultiEditDraft'
import type { SubstatRollTargetEntry } from '../../lib/hsfBuilder'
import type { ArtifactSetSelectionEntry } from '../../lib/gearSets/selection'
import { normalizeArtifactSetSelections, splitArtifactSetSelections } from '../../lib/gearSets/selection'

// Multi-edit tri-state helpers keep toggles deterministic when several recipes
// are patched at once; the UI needs a canonical "all/mixed/none" baseline.
export type TriStateBase = 'all' | 'mixed' | 'none'

/**
 * applyArrayPatchCount
 *
 * Given a base count (how many of the N selected entries include `element`), applies a staged
 * array patch and returns the effective count. Used for id and name lists in both builders.
 */
export const applyArrayPatchCount = <T extends number | string>(
  baseCount: number,
  total: number,
  patch: MultiEditArrayPatch<T> | null | undefined,
  element: T,
): number => {
  if (!patch) return baseCount
  if (patch.clear) return 0
  if (patch.replace) return patch.replace.includes(element) ? total : 0
  let count = baseCount
  if (patch.remove?.includes(element)) count = 0
  else if (patch.add?.includes(element)) count = total
  return Math.max(0, Math.min(total, count))
}

/**
 * True when at least one selected entry still holds a value once the staged patch is applied.
 * Drives a section's highlight and clear button in multi-edit, in both builders.
 */
export const selectionHoldsAnyValue = <T extends number | string>(
  // Values held by any selected entry, and how many entries hold each one.
  baseValues: Iterable<T>,
  baseCountOf: (value: T) => number,
  total: number,
  patch: MultiEditArrayPatch<T> | null | undefined,
): boolean => (
  // Added and replacing values are not in the base values yet, so look at all three.
  [...baseValues, ...(patch?.add ?? []), ...(patch?.replace ?? [])]
    .some((value) => applyArrayPatchCount(baseCountOf(value), total, patch, value) > 0)
)

export const deriveBaseTriState = (count: number, total: number): TriStateBase => {
  if (total <= 0 || count <= 0) return 'none'
  if (count >= total) return 'all'
  return 'mixed'
}

export const toTriStateBase = (state: 'none' | 'partial' | 'all'): TriStateBase => (
  state === 'partial' ? 'mixed' : state
)

// Toggle helpers translate checkbox clicks into additive patches so multi-edit
// previews stay faithful even when several controls touch the same arrays.
const computeArrayPatchToggle = <T extends number | string>(
  patch: MultiEditArrayPatch<T> | null | undefined,
  value: T,
  baseState: TriStateBase,
  target: 'all' | 'none',
  compare: (left: T, right: T) => number,
): MultiEditArrayPatch<T> | null => {
  const on = target === 'all'
  // After a clear the field holds nothing, so switching one value on makes it the whole list.
  if (patch?.clear) return on ? { replace: [value] } : { clear: true }
  if (patch?.replace) {
    const values = new Set(patch.replace)
    if (on) values.add(value)
    else values.delete(value)
    return values.size === 0 ? { clear: true } : { replace: Array.from(values).sort(compare) }
  }
  const addSet = new Set(patch?.add ?? [])
  const removeSet = new Set(patch?.remove ?? [])
  // The newest click wins over an opposite one staged earlier.
  addSet.delete(value)
  removeSet.delete(value)
  // Only stage what differs from the current state of the selection.
  if (on && baseState !== 'all') addSet.add(value)
  if (!on && baseState !== 'none') removeSet.add(value)
  const nextPatch: MultiEditArrayPatch<T> = {}
  if (addSet.size > 0) nextPatch.add = Array.from(addSet)
  if (removeSet.size > 0) nextPatch.remove = Array.from(removeSet)
  return (nextPatch.add || nextPatch.remove) ? nextPatch : null
}

export const computeNumberPatchToggle = (
  patch: MultiEditArrayPatch<number> | null | undefined,
  variant: number,
  baseState: TriStateBase,
  target: 'all' | 'none',
): MultiEditArrayPatch<number> | null => (
  computeArrayPatchToggle(patch, variant, baseState, target, (a, b) => a - b)
)

export const computeStringPatchToggle = (
  patch: MultiEditArrayPatch<string> | null | undefined,
  token: string,
  baseState: TriStateBase,
  target: 'all' | 'none',
): MultiEditArrayPatch<string> | null => (
  computeArrayPatchToggle(patch, token, baseState, target, (a, b) => a.localeCompare(b))
)

// Set selection toggles operate on entry objects to preserve exclusion metadata.
export const computeArtifactSetPatchToggle = (
  patch: MultiEditArrayPatch<ArtifactSetSelectionEntry> | null | undefined,
  setId: number,
  baseState: TriStateBase,
  target: 'all' | 'none',
): MultiEditArrayPatch<ArtifactSetSelectionEntry> | null => {
  // Keep mutations local so callers never edit the incoming patch in place.
  const draft = patch ?? null
  if (draft?.clear) {
    // Clear overrides everything; only restore the set when toggling on.
    if (target === 'all') {
      return { replace: [{ id: setId }] }
    }
    return { clear: true }
  }
  if (draft?.replace) {
    // Replace arrays override the baseline; merge new toggle into that list.
    const normalized = normalizeArtifactSetSelections(draft.replace)
    const filtered = normalized.filter((entry) => Number(entry.id) !== setId)
    if (target === 'all') {
      filtered.push({ id: setId })
    }
    const next = normalizeArtifactSetSelections(filtered)
    if (next.length === 0) {
      return { clear: true }
    }
    return { replace: next }
  }
  // Strip any prior entry for this id from both arrays so the toggle is clean.
  const addEntries = normalizeArtifactSetSelections(draft?.add ?? [])
  const removeEntries = normalizeArtifactSetSelections(draft?.remove ?? [])
  const nextAdd = addEntries.filter((entry) => Number(entry.id) !== setId)
  const nextRemove = removeEntries.filter((entry) => Number(entry.id) !== setId)
  if (target === 'all') {
    // Toggling include ON: re-add the set, and also stage a remove so any
    // existing exclusion is cleared first (apply removes by id, then adds).
    // Without this the per-rule "exclusion wins" normalization would swallow the
    // include and the set would stay NOT-ed — so left-click could never un-NOT.
    nextAdd.push({ id: setId })
    nextRemove.push({ id: setId })
  } else {
    // Toggling include OFF: only remove when not already "none".
    if (baseState !== 'none') {
      nextRemove.push({ id: setId })
    }
  }
  const nextPatch: MultiEditArrayPatch<ArtifactSetSelectionEntry> = {}
  // Commit only the deltas we actually touched.
  if (nextAdd.length > 0) nextPatch.add = nextAdd
  if (nextRemove.length > 0) nextPatch.remove = nextRemove
  return (nextPatch.add || nextPatch.remove) ? nextPatch : null
}

// Exclusion toggle mirrors computeArtifactSetPatchToggle but flips the *excluded*
// flag instead of inclusion membership. Right-click "NOT a set" in multi-edit
// stages {id, excluded:true} on add and a bare {id} on remove so every selected
// recipe/safeguard converges on the same exclusion state — SSOT for both panels.
export const computeArtifactSetExclusionToggle = (
  patch: MultiEditArrayPatch<ArtifactSetSelectionEntry> | null | undefined,
  setId: number,
  // Tri-state baseline of the *exclusion*: 'all' = every selected rule excludes id.
  baseState: TriStateBase,
  // 'all' = exclude on every rule; 'none' = clear the exclusion everywhere.
  target: 'all' | 'none',
): MultiEditArrayPatch<ArtifactSetSelectionEntry> | null => {
  const draft = patch ?? null
  if (draft?.clear) {
    // Clear wipes everything; only restore the entry when toggling exclusion on.
    if (target === 'all') {
      return { replace: [{ id: setId, excluded: true }] }
    }
    return { clear: true }
  }
  if (draft?.replace) {
    // Merge the exclusion toggle into the replace snapshot.
    const normalized = normalizeArtifactSetSelections(draft.replace)
    // Drop any prior entry (include or exclude) for this id so the toggle is clean.
    const filtered = normalized.filter((entry) => Number(entry.id) !== setId)
    if (target === 'all') {
      filtered.push({ id: setId, excluded: true })
    }
    const next = normalizeArtifactSetSelections(filtered)
    if (next.length === 0) {
      return { clear: true }
    }
    return { replace: next }
  }
  // Add/remove branch. Strip ANY prior add/remove entry for this id (include or
  // exclude) so a staged include never lingers alongside a fresh exclusion.
  const addEntries = normalizeArtifactSetSelections(draft?.add ?? [])
  const removeEntries = normalizeArtifactSetSelections(draft?.remove ?? [])
  const nextAdd = addEntries.filter((entry) => Number(entry.id) !== setId)
  const nextRemove = removeEntries.filter((entry) => Number(entry.id) !== setId)
  if (target === 'all') {
    // Stage the exclusion only when not already excluded everywhere.
    if (baseState !== 'all') {
      nextAdd.push({ id: setId, excluded: true })
    }
  } else {
    // Stage a remove (keyed by id) only when there is an exclusion to clear.
    if (baseState !== 'none') {
      nextRemove.push({ id: setId })
    }
  }
  const nextPatch: MultiEditArrayPatch<ArtifactSetSelectionEntry> = {}
  if (nextAdd.length > 0) nextPatch.add = nextAdd
  if (nextRemove.length > 0) nextPatch.remove = nextRemove
  return (nextPatch.add || nextPatch.remove) ? nextPatch : null
}

// Resolve how many selected rules will INCLUDE setId after the staged patch
// applies. Only non-excluded add/remove entries move inclusion presence (an
// add of {id, excluded} is an exclusion, not an include). SSOT for both panels.
export const resolveInclusionPresence = (
  baseIncludedCount: number,
  total: number,
  patch: MultiEditArrayPatch<ArtifactSetSelectionEntry> | null | undefined,
  setId: number,
): number => {
  if (!patch) return baseIncludedCount
  if (patch.clear) return 0
  if (patch.replace) {
    const split = splitArtifactSetSelections(normalizeArtifactSetSelections(patch.replace))
    return split.included.map(Number).includes(setId) ? total : 0
  }
  let next = baseIncludedCount
  // Only non-excluded entries move inclusion presence on either side.
  const addIncluded = new Set(
    normalizeArtifactSetSelections(patch.add ?? [])
      .filter((entry) => !entry.excluded)
      .map((entry) => Number(entry.id)),
  )
  const removeIncluded = new Set(
    normalizeArtifactSetSelections(patch.remove ?? [])
      .filter((entry) => !entry.excluded)
      .map((entry) => Number(entry.id)),
  )
  if (removeIncluded.has(setId)) next = 0
  if (addIncluded.has(setId)) next = total
  return Math.max(0, Math.min(total, next))
}

// Resolve how many selected rules will EXCLUDE setId after the staged patch
// applies. Mirrors the include-side resolveSetPresence pattern (remove-then-add)
// so recipe + safeguard derive exclusion tri-state from one definition.
export const resolveExclusionPresence = (
  baseExcludedCount: number,
  total: number,
  patch: MultiEditArrayPatch<ArtifactSetSelectionEntry> | null | undefined,
  setId: number,
): number => {
  if (!patch) return baseExcludedCount
  if (patch.clear) return 0
  if (patch.replace) {
    // Replace overrides the baseline; the set is excluded iff it is in the snapshot.
    const split = splitArtifactSetSelections(normalizeArtifactSetSelections(patch.replace))
    return split.excluded.map(Number).includes(setId) ? total : 0
  }
  let next = baseExcludedCount
  // Only adds that carry the excluded flag count toward exclusion presence.
  const addExcluded = new Set(
    normalizeArtifactSetSelections(patch.add ?? [])
      .filter((entry) => entry.excluded)
      .map((entry) => Number(entry.id)),
  )
  const removeIds = new Set(
    normalizeArtifactSetSelections(patch.remove ?? []).map((entry) => Number(entry.id)),
  )
  // Apply removes first (clears everywhere), then adds (excludes everywhere).
  if (removeIds.has(setId)) next = 0
  if (addExcluded.has(setId)) next = total
  return Math.max(0, Math.min(total, next))
}

// ── Centralized multi-edit tri-state resolvers ───────────────────────────────
// The recipe and safeguard panels share the SAME tri-state derivation; only the
// data sources (their summary maps, staged patches, and single-edit fallback)
// differ. These resolvers take those sources as plain inputs so each panel binds
// them once instead of re-deriving 'none'/'partial'/'all' inline. SSOT.

export type SetTriState = 'none' | 'partial' | 'all'

// Collapse a post-patch presence count into a tri-state given the selection size.
const presenceToTriState = (count: number, total: number): SetTriState => {
  if (count <= 0) return 'none'
  if (count >= total) return 'all'
  return 'partial'
}

// Tri-state for an INCLUDED set across the selection (multi-edit) or a binary
// include in single-edit (fallback drives the result when no summary is active).
export const resolveSetTriState = (opts: {
  active: boolean
  total: number
  baseCount: number
  patch: MultiEditArrayPatch<ArtifactSetSelectionEntry> | null | undefined
  setId: number
  singleEditIncluded: boolean
}): SetTriState => {
  if (!opts.active) return opts.singleEditIncluded ? 'all' : 'none'
  return presenceToTriState(resolveInclusionPresence(opts.baseCount, opts.total, opts.patch, opts.setId), opts.total)
}

// Tri-state for an EXCLUDED set across the selection (parallel to resolveSetTriState).
export const resolveSetExclusionTriState = (opts: {
  active: boolean
  total: number
  baseCount: number
  patch: MultiEditArrayPatch<ArtifactSetSelectionEntry> | null | undefined
  setId: number
  singleEditExcluded: boolean
}): SetTriState => {
  if (!opts.active) return opts.singleEditExcluded ? 'all' : 'none'
  return presenceToTriState(resolveExclusionPresence(opts.baseCount, opts.total, opts.patch, opts.setId), opts.total)
}

// Tri-state for a metaset across the selection (string-keyed presence).
export const resolveMetasetTriState = (opts: {
  active: boolean
  total: number
  baseCount: number
  patch: MultiEditArrayPatch<string> | null | undefined
  name: string
  singleEditSelected: boolean
}): SetTriState => {
  if (!opts.active) return opts.singleEditSelected ? 'all' : 'none'
  return presenceToTriState(applyArrayPatchCount(opts.baseCount, opts.total, opts.patch, opts.name), opts.total)
}

// Union of set ids excluded on ANY selected rule (or the staged patch). Drives
// the menu's red NOT ring + the closed-label "not X" entries in multi-edit.
export const resolveExcludedSetUnion = (opts: {
  total: number
  excludedCounts: ReadonlyMap<number, number>
  patch: MultiEditArrayPatch<ArtifactSetSelectionEntry> | null | undefined
}): number[] => {
  const ids = new Set<number>()
  // Any set a rule already excludes and the patch hasn't cleared.
  for (const [id, count] of opts.excludedCounts) {
    if (resolveExclusionPresence(count, opts.total, opts.patch, id) > 0) ids.add(id)
  }
  // Sets newly excluded by the staged patch (no prior rule excluded them).
  for (const entry of normalizeArtifactSetSelections(opts.patch?.add ?? [])) {
    if (entry.excluded) ids.add(Number(entry.id))
  }
  return Array.from(ids).sort((a, b) => a - b)
}

// Merge functions compose per-variant roll edits so typing in the context menu
// never stomps over pending entries queued by other interactions.
export const mergeRollPatchForVariant = (
  source: MultiEditRollPatch | null | undefined,
  variant: number,
  delta: MultiEditRollPatchEntry,
): MultiEditRollPatch | null => {
  const result: MultiEditRollPatch = {}
  if (source) {
    for (const [key, value] of Object.entries(source)) {
      const idx = Number(key)
      if (!Number.isFinite(idx)) continue
      result[idx] = value ? { ...value } : {}
    }
  }
  const previous = result[variant] ? { ...result[variant]! } : {}
  if (Object.prototype.hasOwnProperty.call(delta, 'not')) {
    const nextNot = delta.not
    if (nextNot === undefined) {
      delete previous.not
    } else {
      previous.not = nextNot
    }
  }
  if (Object.prototype.hasOwnProperty.call(delta, 'any')) {
    const nextAny = delta.any
    if (nextAny === undefined) {
      delete previous.any
    } else {
      previous.any = nextAny
    }
  }
  if (Object.prototype.hasOwnProperty.call(delta, 'min')) {
    const nextMin = delta.min
    if (nextMin === undefined) {
      delete previous.min
    } else {
      previous.min = nextMin
    }
  }
  if (Object.prototype.hasOwnProperty.call(delta, 'max')) {
    const nextMax = delta.max
    if (nextMax === undefined) {
      delete previous.max
    } else {
      previous.max = nextMax
    }
  }
  if (Object.keys(previous).length === 0) {
    delete result[variant]
  } else {
    result[variant] = previous
  }
  return Object.keys(result).length > 0 ? result : null
}

const cloneTargetPatchValue = (entry: SubstatRollTargetEntry | null): SubstatRollTargetEntry | null => {
  if (!entry) return entry
  const clone: SubstatRollTargetEntry = {}
  if (typeof entry.base === 'number' && Number.isFinite(entry.base)) {
    clone.base = entry.base
  }
  if (Array.isArray(entry.increments)) {
    clone.increments = entry.increments.map((value) => (
      typeof value === 'number' && Number.isFinite(value) ? value : null
    ))
  }
  return clone
}

export const mergeTargetPatchForVariant = (
  source: MultiEditTargetPatch | null | undefined,
  variant: number,
  value: SubstatRollTargetEntry | null,
): MultiEditTargetPatch | null => {
  const result: MultiEditTargetPatch = {}
  if (source) {
    for (const [key, entry] of Object.entries(source)) {
      const idx = Number(key)
      if (!Number.isFinite(idx)) continue
      if (entry) {
        const nextEntry: { value?: SubstatRollTargetEntry | null } = {}
        if (Object.prototype.hasOwnProperty.call(entry, 'value')) {
          const entryValue = (entry as { value?: SubstatRollTargetEntry | null }).value
          if (entryValue === undefined) {
            delete nextEntry.value
          } else {
            nextEntry.value = entryValue === null ? null : cloneTargetPatchValue(entryValue)
          }
        }
        if (Object.keys(nextEntry).length > 0) {
          result[idx] = nextEntry
        }
      }
    }
  }
  result[variant] = {
    value: value == null ? value : cloneTargetPatchValue(value),
  }
  return Object.keys(result).length > 0 ? result : null
}

// Preview builders let the UI render the "effective" selection while the user
// hovers a menu without committing the patch to BuilderRecipe yet.
export const applyNumberPatchPreview = (
  source: readonly number[],
  patch: MultiEditArrayPatch<number> | null | undefined,
): number[] => {
  if (!patch || (!patch.clear && !patch.replace && !patch.add && !patch.remove)) {
    return [...source]
  }
  if (patch.clear) return []
  if (patch.replace && patch.replace.length >= 0) {
    return Array.from(new Set(patch.replace.map(Number))).sort((a, b) => a - b)
  }
  const set = new Set(source.map(Number))
  if (patch.remove) {
    for (const value of patch.remove) set.delete(Number(value))
  }
  if (patch.add) {
    for (const value of patch.add) set.add(Number(value))
  }
  return Array.from(set).sort((a, b) => a - b)
}

export const applyArtifactSetPatchPreview = (
  source: readonly ArtifactSetSelectionEntry[],
  patch: MultiEditArrayPatch<ArtifactSetSelectionEntry> | null | undefined,
): ArtifactSetSelectionEntry[] => {
  // Normalize first so preview output always uses canonical entries.
  const normalizedSource = normalizeArtifactSetSelections(source)
  // No patch -> just return the normalized source.
  if (!patch || (!patch.clear && !patch.replace && !patch.add && !patch.remove)) {
    return normalizeArtifactSetSelections(normalizedSource)
  }
  // Clear wipes all selections immediately.
  if (patch.clear) return []
  if (patch.replace) {
    // Replace snapshots override everything else.
    return normalizeArtifactSetSelections(patch.replace)
  }
  // Apply removals before additions so toggles behave predictably.
  const removeIds = new Set(normalizeArtifactSetSelections(patch.remove ?? []).map((entry) => Number(entry.id)))
  const filtered = normalizedSource.filter((entry) => !removeIds.has(Number(entry.id)))
  // Merge any add entries onto the filtered baseline.
  const addEntries = normalizeArtifactSetSelections(patch.add ?? [])
  return normalizeArtifactSetSelections([...filtered, ...addEntries])
}

export const applyStringPatchPreview = (
  source: readonly string[],
  patch: MultiEditArrayPatch<string> | null | undefined,
): string[] => {
  if (!patch || (!patch.clear && !patch.replace && !patch.add && !patch.remove)) {
    return [...source]
  }
  if (patch.clear) return []
  if (patch.replace && patch.replace.length >= 0) {
    return Array.from(new Set(patch.replace.map(String))).sort((a, b) => a.localeCompare(b))
  }
  const set = new Set(source.map(String))
  if (patch.remove) {
    for (const value of patch.remove) set.delete(String(value))
  }
  if (patch.add) {
    for (const value of patch.add) set.add(String(value))
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b))
}
