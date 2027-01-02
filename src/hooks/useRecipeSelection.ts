/**
 * useRecipeSelection.ts
 *
 * Thin wrapper over useItemListManager for BuilderRecipe lists.
 * All selection state, move, duplicate, delete, and reorder logic lives in the
 * generic hook; this file adds recipe-specific multi-edit field handlers,
 * history descriptor emission, hover tracking, and typed multiEditHandle.
 */
import {
  useCallback,
  useMemo,
  type Dispatch,
  type MouseEvent,
  type MutableRefObject,
  type SetStateAction,
} from 'react'
import type { BuilderRecipe } from '../lib/hsfBuilder'
import {
  createMultiEditDraft,
  syncMultiEditDraft,
  commitBuilderField,
  resetBuilderField,
  BUILDER_FIELD_KEYS,
  applyMultiEditFieldsToRecipe,
  getDirtyBuilderFieldKeys,
  cloneBuilderRecipe,
  type MultiEditDraftState,
  type BuilderFieldKey,
  type BuilderFieldValue,
  type MultiEditFieldCommit,
  type MultiEditDraftHandle,
  type MultiEditFields,
} from '../lib/recipeMultiEditDraft'
import { SELECTION_SCROLL_SOURCE_USER, type SelectionScrollSource } from '../lib/constants'
import type { DescribeNextChangeFn } from '../hooks/useSfcHistory'
import {
  createRecipesDuplicatedDescriptor,
  createRecipesMovedDescriptor,
  createMultiEditAppliedDescriptor,
} from '../history/recipeCollectionDescriptors'
import { buildInsertionLocation, snapshotRecipeLabel } from '../history/historyLabelUtils'
import { collectChangedFields } from '../history/builderUpdateDescriptor'
import { setChipHover } from '../lib/chipHoverBridge'
// Recipe chip/row hover feeds the shared chip-hover bridge as a recipe-kind target.
const setRecipeHoverIndex = (idx: number | null): void =>
  setChipHover(idx === null ? null : { kind: 'recipe', id: idx })
import { useItemListManager, type ItemMutationOp } from './useItemListManager'

// ── param / result types ──────────────────────────────────────────────────────

type UseRecipeSelectionParams = {
  customRecipes: BuilderRecipe[]
  setCustomRecipes: Dispatch<SetStateAction<BuilderRecipe[]>>
  selectedRecipeIdx: number | null
  setSelectedRecipeIdx: Dispatch<SetStateAction<number | null>>
  setBuilder: Dispatch<SetStateAction<BuilderRecipe>>
  onWillChangeSelection?: ((previous: number[], next: number[]) => void) | undefined
  onSelectionScrollRequest?: ((source: SelectionScrollSource, targetRecipeIdx: number | null) => void) | undefined
  requestDeleteSingle: (idx: number) => void
  requestDeleteMulti: (targets: number[]) => void
  describeNextChange: DescribeNextChangeFn
  suppressSelectionDraft: <T>(fn: () => T) => T
  visibleRecipeIndicesRef: MutableRefObject<ReadonlySet<number> | null>
}

type UseRecipeSelectionResult = {
  selectedRecipeIndices: number[]
  setSelectedRecipeIndices: (next: number[], options?: { suppressWillChange?: boolean }) => void
  multiselectActive: boolean
  selectionAnchor: number | null
  prepareDragSelection: (idx: number) => number[]
  handleRecipeHoverIdx: (idx: number | null) => void
  multiSelectedRecipes: BuilderRecipe[]
  multiEditDraftState: MultiEditDraftState | null
  setMultiEditDraftState: Dispatch<SetStateAction<MultiEditDraftState | null>>
  multiEditHandle: MultiEditDraftHandle | null
  applyMultiEditDraft: () => void
  handleRecipeSelect: (event: MouseEvent, idx: number) => void
  handleRecipeDelete: (idx: number) => void
  handleRecipeDuplicate: (idx: number) => void
  handleRecipeMoveUp: (idx: number) => void
  handleRecipeMoveDown: (idx: number) => void
  handleRecipeMoveTop: (idx: number) => void
  handleRecipeMoveBottom: (idx: number) => void
  handleRecipeReorder: (movingIndices: number[], targetIndex: number, options?: { mode?: 'move' | 'copy' }) => void
  handleSelectAllRecipes: () => void
  handleClearSelection: () => void
  updateSelectionAnchor: Dispatch<SetStateAction<number | null>>
}

// ── hook ──────────────────────────────────────────────────────────────────────

/**
 * useRecipeSelection
 *
 * Wraps useItemListManager with BuilderRecipe-specific multi-edit field logic
 * and history descriptor emission.
 */
export function useRecipeSelection({
  customRecipes,
  setCustomRecipes,
  selectedRecipeIdx,
  setSelectedRecipeIdx,
  setBuilder,
  onWillChangeSelection,
  onSelectionScrollRequest,
  requestDeleteSingle,
  requestDeleteMulti,
  describeNextChange,
  suppressSelectionDraft,
  visibleRecipeIndicesRef,
}: UseRecipeSelectionParams): UseRecipeSelectionResult {
  // ── history descriptor emission ───────────────────────────────────────

  // Translates a generic mutation op into a recipe history descriptor and
  // forwards it to describeNextChange. Called by the generic hook for every
  // structural mutation (move, duplicate, reorder).
  const onDescribeNextChange = useCallback((op: ItemMutationOp<BuilderRecipe> | null) => {
    if (!op) { describeNextChange(null); return }

    // Helper: snapshot recipe labels at the new positions for the descriptor.
    const labelAt = (newIdx: number, arr: readonly BuilderRecipe[]) => {
      const r = arr[newIdx]
      return r ? snapshotRecipeLabel(newIdx, r) : null
    }
    const toLabels = (indices: readonly number[], arr: readonly BuilderRecipe[]) =>
      indices.map((i) => labelAt(i, arr)).filter((l) => l !== null) as ReturnType<typeof snapshotRecipeLabel>[]

    if (op.kind === 'move') {
      describeNextChange(createRecipesMovedDescriptor({
        direction: op.direction,
        labels: toLabels(op.newIndices, op.next),
      }))
      return
    }
    if (op.kind === 'duplicate') {
      describeNextChange(createRecipesDuplicatedDescriptor({
        labels: toLabels(op.newIndices, op.next),
        location: buildInsertionLocation(op.insertIdx, Array.from(op.prev)),
      }))
      return
    }
    if (op.kind === 'reorder-move') {
      describeNextChange(createRecipesMovedDescriptor({
        direction: op.direction,
        labels: toLabels(op.newIndices, op.next),
      }))
      return
    }
    if (op.kind === 'reorder-copy') {
      describeNextChange(createRecipesDuplicatedDescriptor({
        labels: toLabels(op.newIndices, op.next),
        location: buildInsertionLocation(op.insertIdx, Array.from(op.prev)),
      }))
      return
    }
    describeNextChange(null)
  }, [describeNextChange])

  // Adapt the recipe scroll callback (source + nullable idx) to the generic
  // (plain idx: number) interface expected by useItemListManager.
  const adaptedScrollRequest = useCallback((idx: number) => {
    onSelectionScrollRequest?.(SELECTION_SCROLL_SOURCE_USER, idx)
  }, [onSelectionScrollRequest])

  // ── generic core ────────────────────────────────────────────────────────

  const mgr = useItemListManager<BuilderRecipe, MultiEditDraftState>({
    items: customRecipes,
    applyItemsChange: setCustomRecipes,
    selectedIdx: selectedRecipeIdx,
    setSelectedIdx: setSelectedRecipeIdx,
    setBuilder,
    cloneItem: cloneBuilderRecipe,
    onWillChangeSelection,
    onSelectionScrollRequest: adaptedScrollRequest,
    visibleIndicesRef: visibleRecipeIndicesRef,
    createDraft: createMultiEditDraft,
    syncDraft: syncMultiEditDraft,
    requestDeleteSingle,
    requestDeleteMulti,
    suppressSelectionDraft,
    onDescribeNextChange,
    // Recipe: only scroll when selection changes and collapses to a single item.
    scrollOnlyOnSingleSelectionChange: true,
  })

  const {
    multiEditDraftState,
    setMultiEditDraftState,
  } = mgr

  // ── hover state (recipe chip → shared chip-hover bridge) ──────────────

  const handleRecipeHoverIdx = useCallback((idx: number | null) => {
    setRecipeHoverIndex(idx)
  }, [])

  // ── multi-edit field handlers ──────────────────────────────────────────

  const updateMultiEditField = useCallback(<K extends BuilderFieldKey>(
    key: K,
    commit: MultiEditFieldCommit<BuilderFieldValue<K>, K>,
  ) => {
    setMultiEditDraftState((prev) => {
      const currentField = prev?.fields[key]
      if (!prev || !currentField) return prev
      // An unchanged field keeps the draft object, so React skips the render.
      const nextField = commitBuilderField(key, currentField, commit)
      if (nextField === currentField) return prev
      return { ...prev, fields: { ...prev.fields, [key]: nextField } }
    })
  }, [setMultiEditDraftState])

  const resetMultiEditField = useCallback((key: BuilderFieldKey) => {
    setMultiEditDraftState((prev) => {
      const currentField = prev?.fields[key]
      if (!prev || !currentField) return prev
      const nextField = resetBuilderField(key, currentField)
      if (nextField === currentField) return prev
      return { ...prev, fields: { ...prev.fields, [key]: nextField } }
    })
  }, [setMultiEditDraftState])

  const resetAllMultiEditFields = useCallback(() => {
    setMultiEditDraftState((prev) => {
      if (!prev) return prev
      const nextFields: MultiEditFields = { ...prev.fields }
      let changed = false
      for (const key of BUILDER_FIELD_KEYS) {
        const currentField = prev.fields[key]
        if (!currentField) continue
        nextFields[key] = resetBuilderField(key, currentField)
        // Clean fields come back as the same object, so only real resets count.
        if (nextFields[key] !== currentField) changed = true
      }
      return changed ? { ...prev, fields: nextFields } : prev
    })
  }, [setMultiEditDraftState])

  // ── multi-edit apply (recipe-specific: emits history descriptor) ──────

  const applyMultiEditDraft = useCallback(() => {
    if (!multiEditDraftState) return
    if (multiEditDraftState.selection.length < 2) return
    const dirtyKeys = getDirtyBuilderFieldKeys(multiEditDraftState.fields)
    if (dirtyKeys.length === 0) return
    // Selection stores numeric indices directly for recipe multi-edit.
    const selectionSet = new Set(multiEditDraftState.selection)
    const fields = multiEditDraftState.fields
    setCustomRecipes(prev => {
      let changed = false
      const entries: Array<{ index: number; previous: BuilderRecipe; next: BuilderRecipe }> = []
      const next = prev.map((recipe, idx) => {
        if (!selectionSet.has(idx)) return recipe
        const updated = applyMultiEditFieldsToRecipe(recipe, fields, dirtyKeys)
        if (updated !== recipe) {
          changed = true
          entries.push({ index: idx, previous: recipe, next: updated })
          return updated
        }
        return recipe
      })
      if (!changed) {
        describeNextChange(null)
        return prev
      }
      const fieldKeySet = new Set<BuilderFieldKey>(dirtyKeys)
      for (const entry of entries) {
        const changedKeys = collectChangedFields(entry.previous, entry.next)
        for (const key of changedKeys) fieldKeySet.add(key)
      }
      const labels = entries.map((entry) => snapshotRecipeLabel(entry.index, entry.next))
      const descriptor = createMultiEditAppliedDescriptor({
        labels,
        fieldKeys: Array.from(fieldKeySet),
      })
      describeNextChange(descriptor)
      return next
    })
    resetAllMultiEditFields()
  }, [describeNextChange, multiEditDraftState, resetAllMultiEditFields, setCustomRecipes])

  // ── multi-edit handle ─────────────────────────────────────────────────

  const multiEditHandle = useMemo<MultiEditDraftHandle | null>(() => {
    if (!multiEditDraftState) return null
    return {
      state: multiEditDraftState,
      updateField: updateMultiEditField,
      resetField: resetMultiEditField,
      resetAll: resetAllMultiEditFields,
    }
  }, [multiEditDraftState, resetAllMultiEditFields, resetMultiEditField, updateMultiEditField])

  // ── result ────────────────────────────────────────────────────────────

  return {
    selectedRecipeIndices: mgr.selectedIndices,
    setSelectedRecipeIndices: mgr.setSelectedIndices,
    multiselectActive: mgr.multiselectActive,
    selectionAnchor: mgr.selectionAnchor,
    prepareDragSelection: mgr.prepareDragSelection,
    handleRecipeHoverIdx,
    multiSelectedRecipes: mgr.multiSelectedItems,
    multiEditDraftState,
    setMultiEditDraftState,
    multiEditHandle,
    applyMultiEditDraft,
    handleRecipeSelect: mgr.handleItemSelect,
    handleRecipeDelete: mgr.handleItemDelete,
    handleRecipeDuplicate: mgr.handleItemDuplicate,
    handleRecipeMoveUp: mgr.handleItemMoveUp,
    handleRecipeMoveDown: mgr.handleItemMoveDown,
    handleRecipeMoveTop: mgr.handleItemMoveTop,
    handleRecipeMoveBottom: mgr.handleItemMoveBottom,
    handleRecipeReorder: mgr.handleReorder,
    handleSelectAllRecipes: mgr.handleSelectAll,
    handleClearSelection: mgr.handleClearSelection,
    updateSelectionAnchor: mgr.updateSelectionAnchor,
  }
}
