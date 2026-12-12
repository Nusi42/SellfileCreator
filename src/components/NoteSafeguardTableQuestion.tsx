/**
 * NoteSafeguardTableQuestion
 *
 * The number table of a safeguard-overrides `table` question: one column per `col` option, one
 * row per name in the question's `rows` line, one small number field per cell. An empty cell
 * stores nothing and leaves the rules as they are; a filled cell stores `<column>@<row>=<n>`
 * (see formatTableCellAnswer) and resolves the column's blocks with `$value` = n for that row.
 *
 * A cell commits on blur or Enter, not per keystroke, so typing "12" never runs the pipeline
 * for "1" first. Rows that name a gear set show its icon.
 *
 * A column label `Group: Name` (e.g. "Rings: HP") is split: neighbouring columns of one group
 * share a spanning header above their short names, and a divider runs between groups.
 *
 * With `info` (view mode), an empty cell shows in grey what its column's rules keep of that set
 * today, and — once gear is loaded — a Kept column and row count the pieces those rules keep
 * right now (see safeguardSetTable.ts). Both follow every change, so a typed number shows its
 * effect after the preview reruns.
 */
import { useMemo } from 'react'
import { Box, InputBase, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material'
import { useI18n } from '../lib/i18n'
import {
  countSafeguardTableKept,
  safeguardTableCellCurrentCount,
  safeguardTableRowSets,
  type SafeguardKeptPiece,
} from '../lib/safeguardSetTable'
import type { SafeguardRule } from '../lib/safeguards'
import {
  buildSafeguardAnswerParts,
  parseTableCellAnswer,
  withTableCellAnswer,
  type SafeguardNoteQuestionGroup,
} from '../lib/noteSafeguardOverrides'
import { findArtifactSetIdByName } from '../lib/types'
import { SetIcon } from './SetIcon'

type NoteSafeguardTableQuestionProps = {
  // The question's table group: its options are the columns, in order.
  group: SafeguardNoteQuestionGroup
  // Row names from the question's `rows` line.
  rows: readonly string[]
  // The question's whole stored answer (cells plus anything else it holds).
  answer: readonly string[]
  editable: boolean
  // Receives the whole next answer, with only the edited cell changed.
  onChange: (next: string[]) => void
  // View mode only: what the rules do today. Absent in the editor preview.
  info?: SafeguardTableInfo
}

/** What the table needs to explain its cells: the rules each column writes, the rules as they are
 *  now (overrides applied), and the pieces safeguards keep (null until gear is loaded). */
export type SafeguardTableInfo = {
  columnRules: ReadonlyMap<string, readonly number[]>
  effectiveRules: readonly SafeguardRule[]
  keptPieces: readonly SafeguardKeptPiece[] | null
}

// Compact cell typography shared by headers, row labels and inputs.
const CELL_SX = { px: 0.5, py: 0.25, fontSize: '0.75rem', borderColor: 'divider' } as const
// Divider at the left edge of a column group.
const GROUP_EDGE_SX = { borderLeft: 1, borderLeftColor: 'divider' } as const
// Shown in an empty cell: the column keeps the rules' own count there.
const EMPTY_CELL_PLACEHOLDER = '–'

/** Split a column label `Group: Name` into its group and short name (no colon → no group). */
const splitColumnLabel = (label: string): { group: string | null; name: string } => {
  const at = label.indexOf(': ')
  return at < 0 ? { group: null, name: label } : { group: label.slice(0, at), name: label.slice(at + 2) }
}

// Kept counts read as secondary info beside the editable cells.
const KEPT_SX = { ...CELL_SX, color: 'text.secondary', fontVariantNumeric: 'tabular-nums' } as const

export function NoteSafeguardTableQuestion({ group, rows, answer, editable, onChange, info }: NoteSafeguardTableQuestionProps) {
  const { t } = useI18n()
  const rowSets = useMemo(() => safeguardTableRowSets(rows), [rows])
  const setByRow = useMemo(() => new Map(rowSets.map(({ row, set }) => [row, set])), [rowSets])
  // Grey hint per empty cell: what the column's rules keep of that row's set today.
  const hintFor = (optionId: string, row: string): string => {
    const set = setByRow.get(row)
    const indices = info?.columnRules.get(optionId)
    if (!info || set === undefined || !indices) return EMPTY_CELL_PLACEHOLDER
    const current = safeguardTableCellCurrentCount(info.effectiveRules, indices, set)
    if (!current) return EMPTY_CELL_PLACEHOLDER
    return current.min === current.max ? String(current.min) : `${current.min}–${current.max}`
  }
  // Pieces these rules keep right now; null without gear.
  const kept = useMemo(
    () => (info?.keptPieces ? countSafeguardTableKept(info.keptPieces, info.columnRules, rowSets) : null),
    [info, rowSets],
  )
  // Current cell values keyed by `<option id>@<row>`.
  const values = new Map<string, number>()
  for (const raw of buildSafeguardAnswerParts(answer).tableCells) {
    const cell = parseTableCellAnswer(raw)
    if (cell) values.set(`${cell.optionId}@${cell.row}`, cell.value)
  }
  // Read a typed cell: empty clears it, anything unreadable keeps the stored value, a number is
  // rounded and clamped to its column's range.
  const commit = (optionId: string, row: string, text: string, min: number, max: number, stored: number | undefined) => {
    const trimmed = text.trim()
    const parsed = trimmed === '' ? null : Number(trimmed)
    if (parsed !== null && !Number.isFinite(parsed)) return
    const next = parsed === null ? null : Math.min(max, Math.max(min, Math.round(parsed)))
    if (next === (stored ?? null)) return
    onChange(withTableCellAnswer(answer, optionId, row, next))
  }
  const columns = group.options.map((option) => ({ option, ...splitColumnLabel(option.label) }))
  // A column starts a group when its group differs from the column before it.
  const startsGroup = columns.map((column, index) => index > 0 && column.group !== columns[index - 1]!.group)
  // Spanning header cells: one per run of neighbouring columns that share a group.
  const groupSpans: Array<{ group: string | null; span: number; start: number }> = []
  columns.forEach((column, index) => {
    const last = groupSpans[groupSpans.length - 1]
    if (last && !startsGroup[index]) last.span += 1
    else groupSpans.push({ group: column.group, span: 1, start: index })
  })
  const hasGroups = columns.some((column) => column.group !== null)
  return (
    <Box sx={{ overflowX: 'auto', mt: 0.5 }}>
      <Table size="small" sx={{ width: 'auto' }}>
        <TableHead>
          {hasGroups && (
            <TableRow>
              {/* Corner cell above the row names, spanning both header rows. */}
              <TableCell rowSpan={2} sx={CELL_SX} />
              {groupSpans.map((span) => (
                <TableCell
                  key={span.start}
                  colSpan={span.span}
                  align="center"
                  sx={{ ...CELL_SX, fontWeight: 700, whiteSpace: 'nowrap', ...(span.start > 0 ? GROUP_EDGE_SX : null) }}
                >
                  {span.group ?? ''}
                </TableCell>
              ))}
              {kept && <TableCell rowSpan={2} align="center" sx={{ ...KEPT_SX, ...GROUP_EDGE_SX, fontWeight: 700 }}>{t('noteSafeguardTableKeptHeader')}</TableCell>}
            </TableRow>
          )}
          <TableRow>
            {!hasGroups && <TableCell sx={CELL_SX} />}
            {columns.map((column, index) => (
              <TableCell
                key={column.option.id}
                align="center"
                sx={{ ...CELL_SX, fontWeight: hasGroups ? 400 : 700, color: hasGroups ? 'text.secondary' : undefined, lineHeight: 1.2, ...(startsGroup[index] ? GROUP_EDGE_SX : null) }}
              >
                {column.name}
              </TableCell>
            ))}
            {kept && !hasGroups && <TableCell align="center" sx={{ ...KEPT_SX, ...GROUP_EDGE_SX, fontWeight: 700 }}>{t('noteSafeguardTableKeptHeader')}</TableCell>}
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row) => {
            const setId = findArtifactSetIdByName(row)
            return (
              <TableRow key={row}>
                <TableCell sx={{ ...CELL_SX, whiteSpace: 'nowrap' }}>
                  <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}>
                    {setId !== null ? <SetIcon setId={setId} size={13} /> : null}
                    <Typography component="span" sx={{ fontSize: 'inherit' }}>{row}</Typography>
                  </Box>
                </TableCell>
                {columns.map(({ option: column }, index) => {
                  const key = `${column.id}@${row}`
                  const stored = values.get(key)
                  const min = column.sliderMin ?? 0
                  const max = column.sliderMax ?? 9
                  return (
                    <TableCell
                      key={column.id}
                      align="center"
                      title={kept ? t('noteSafeguardTableCellTitle', { count: kept.cells.get(key) ?? 0 }) : undefined}
                      sx={{ ...CELL_SX, ...(startsGroup[index] ? GROUP_EDGE_SX : null) }}
                    >
                      <InputBase
                        // Re-mount when the stored value changes so the field shows it again.
                        key={`${key}|${stored ?? ''}`}
                        defaultValue={stored ?? ''}
                        placeholder={hintFor(column.id, row)}
                        disabled={!editable}
                        inputProps={{ inputMode: 'numeric', 'aria-label': `${row} · ${column.label}`, style: { textAlign: 'center', padding: 0 } }}
                        sx={{ width: '2.2em', fontSize: 'inherit' }}
                        onBlur={(event) => commit(column.id, row, event.target.value, min, max, stored)}
                        onKeyDown={(event) => { if (event.key === 'Enter') (event.target as HTMLInputElement).blur() }}
                      />
                    </TableCell>
                  )
                })}
                {kept && <TableCell align="center" sx={{ ...KEPT_SX, ...GROUP_EDGE_SX }}>{kept.rows.get(row) ?? 0}</TableCell>}
              </TableRow>
            )
          })}
          {/* Totals per column, and in all, of the pieces these rules keep right now. */}
          {kept && (
            <TableRow>
              <TableCell sx={{ ...KEPT_SX, fontWeight: 700 }}>{t('noteSafeguardTableKeptHeader')}</TableCell>
              {columns.map(({ option }, index) => (
                <TableCell key={option.id} align="center" sx={{ ...KEPT_SX, ...(startsGroup[index] ? GROUP_EDGE_SX : null) }}>
                  {kept.columns.get(option.id) ?? 0}
                </TableCell>
              ))}
              <TableCell align="center" sx={{ ...KEPT_SX, ...GROUP_EDGE_SX, fontWeight: 700 }}>{kept.total}</TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
      {info && (
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.5 }}>
          {kept ? t('noteSafeguardTableKeptCaption', { count: kept.total }) : t('noteSafeguardTableNoGearCaption')}
        </Typography>
      )}
    </Box>
  )
}
