/**
 * safeguardMultiEditHelpers.ts
 *
 * UI-layer helpers for safeguard multi-edit: tri-state derivation, array-patch
 * toggle computation, and patch preview projection. Complements the draft
 * machinery in safeguardMultiEditDraft.ts.
 *
 * The generic helpers (computeNumberPatchToggle, computeStringPatchToggle,
 * applyNumberPatchPreview, applyStringPatchPreview, computeArtifactSetPatchToggle,
 * applyArtifactSetPatchPreview) from recipeMultiEditHelpers are re-exported here so
 * safeguard UI components import from one place.
 */
import type { MultiEditArrayPatch } from '../../lib/multiEditArrayPatch'
import {
  deriveBaseTriState,
  toTriStateBase,
  applyArrayPatchCount,
  selectionHoldsAnyValue,
  computeNumberPatchToggle,
  computeStringPatchToggle,
  computeArtifactSetPatchToggle,
  computeArtifactSetExclusionToggle,
  resolveSetTriState,
  resolveSetExclusionTriState,
  resolveMetasetTriState,
  resolveExcludedSetUnion,
  applyStringPatchPreview,
  applyArtifactSetPatchPreview,
  type TriStateBase,
  type SetTriState,
} from './recipeMultiEditHelpers'
import type { ArtifactTypeId, StatVariant } from '../../lib/types'

// Re-export generic helpers so safeguard panels only need one import path.
export {
  deriveBaseTriState,
  toTriStateBase,
  applyArrayPatchCount,
  selectionHoldsAnyValue,
  computeStringPatchToggle,
  computeArtifactSetPatchToggle,
  computeArtifactSetExclusionToggle,
  resolveSetTriState,
  resolveSetExclusionTriState,
  resolveMetasetTriState,
  resolveExcludedSetUnion,
  applyStringPatchPreview,
  applyArtifactSetPatchPreview,
  type TriStateBase,
  type SetTriState,
}

// ── field-value extraction helpers ───────────────────────────────────────────

// ── typed patch toggle wrappers ───────────────────────────────────────────────
// These narrow the generic computeNumberPatchToggle to the specific element
// types used by safeguard combination fields, avoiding casts at call sites.

export const computeSlotPatchToggle = (
  patch: MultiEditArrayPatch<ArtifactTypeId> | null | undefined,
  slot: ArtifactTypeId,
  baseState: TriStateBase,
  target: 'all' | 'none',
): MultiEditArrayPatch<ArtifactTypeId> | null =>
  computeNumberPatchToggle(
    patch as MultiEditArrayPatch<number> | null | undefined,
    slot as number,
    baseState,
    target,
  ) as MultiEditArrayPatch<ArtifactTypeId> | null

export const computeMainStatPatchToggle = (
  patch: MultiEditArrayPatch<StatVariant> | null | undefined,
  variant: StatVariant,
  baseState: TriStateBase,
  target: 'all' | 'none',
): MultiEditArrayPatch<StatVariant> | null =>
  computeNumberPatchToggle(
    patch as MultiEditArrayPatch<number> | null | undefined,
    variant as number,
    baseState,
    target,
  ) as MultiEditArrayPatch<StatVariant> | null

export const computeSubstatPatchToggle = (
  patch: MultiEditArrayPatch<StatVariant> | null | undefined,
  variant: StatVariant,
  baseState: TriStateBase,
  target: 'all' | 'none',
): MultiEditArrayPatch<StatVariant> | null =>
  computeNumberPatchToggle(
    patch as MultiEditArrayPatch<number> | null | undefined,
    variant as number,
    baseState,
    target,
  ) as MultiEditArrayPatch<StatVariant> | null

