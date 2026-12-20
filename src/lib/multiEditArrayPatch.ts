/**
 * multiEditArrayPatch.ts
 *
 * THE application of a multi-edit array patch (`clear` / `replace` / `add` + `remove`) to
 * one rule's field. The recipe and the safeguard multi-edit drafts both apply their staged
 * patches through these, so a field edited in either builder follows the same semantics:
 *
 *   clear   — always wins and empties the field.
 *   replace — when present, becomes the new value (deduplicated).
 *   remove  — dropped from the current value first, then `add` is merged in.
 */
import type { MultiEditArrayPatch } from './recipeMultiEditDraft'
import { normalizeArtifactSetSelections, type ArtifactSetSelectionEntry } from './gearSets/selection'
import { mergeTags } from './tagHelpers'

type NumberArrayPatchOptions = {
  // Ascending sort of the result; on unless a caller opts out.
  sort?: boolean
  // When given, only values in this set survive (e.g. the substats a slot can roll).
  filter?: ReadonlySet<number>
}

// Numeric id fields (slots, ranks, rarities, mains, substats, factions): set semantics.
export function applyNumberArrayPatch(
  source: readonly number[],
  patch: MultiEditArrayPatch<number>,
  options: NumberArrayPatchOptions = {},
): number[] {
  let result: number[]
  if (patch.clear) {
    result = []
  } else if (patch.replace) {
    // Replace is the new value; the Set drops duplicates.
    result = Array.from(new Set(patch.replace.map(Number)))
  } else {
    const set = new Set<number>(source.map(Number))
    if (patch.remove) {
      for (const value of patch.remove) set.delete(Number(value))
    }
    if (patch.add) {
      for (const value of patch.add) set.add(Number(value))
    }
    result = Array.from(set)
  }
  const { filter } = options
  if (filter) {
    result = result.filter((value) => filter.has(Number(value)))
  }
  if (options.sort !== false) {
    result.sort((a, b) => a - b)
  }
  return result
}

// String id fields whose order carries no meaning (metaset names): set semantics, sorted.
export function applyStringArrayPatch(
  source: readonly string[],
  patch: MultiEditArrayPatch<string>,
): string[] {
  let result: string[]
  if (patch.clear) {
    result = []
  } else if (patch.replace) {
    result = Array.from(new Set(patch.replace.map(String)))
  } else {
    const set = new Set<string>(source.map(String))
    if (patch.remove) {
      for (const value of patch.remove) set.delete(String(value))
    }
    if (patch.add) {
      for (const value of patch.add) set.add(String(value))
    }
    result = Array.from(set)
  }
  result.sort((a, b) => a.localeCompare(b))
  return result
}

// Tags: the user's own order is meaningful, so the result is NOT sorted. Existing tags keep
// their place and new ones append, through the same `mergeTags` single-edit uses.
export function applyTagListPatch(
  source: readonly string[],
  patch: MultiEditArrayPatch<string>,
): string[] {
  if (patch.clear) return []
  // Replace: deduplicated in order of first appearance.
  if (patch.replace) return mergeTags([], patch.replace.map(String))
  const removeSet = new Set<string>((patch.remove ?? []).map(String))
  const kept = source.map(String).filter((tag) => !removeSet.has(tag))
  return mergeTags(kept, (patch.add ?? []).map(String))
}

// Set selections: entries carry an exclusion flag, so they merge by id through the shared
// normalizer (exclusions win over includes, result sorted by id).
export function applyArtifactSetSelectionPatch(
  current: readonly ArtifactSetSelectionEntry[],
  patch: MultiEditArrayPatch<ArtifactSetSelectionEntry>,
): ArtifactSetSelectionEntry[] {
  if (patch.clear) return []
  if (patch.replace) return normalizeArtifactSetSelections(patch.replace)
  // Removes match by id, whatever their exclusion flag.
  const removeIds = new Set(
    normalizeArtifactSetSelections(patch.remove ?? []).map((entry) => Number(entry.id)),
  )
  const filtered = current.filter((entry) => !removeIds.has(Number(entry.id)))
  return normalizeArtifactSetSelections([...filtered, ...(patch.add ?? [])])
}
