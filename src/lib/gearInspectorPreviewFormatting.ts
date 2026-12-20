import type { NormalizedGearArtifact, NormalizedStat } from './importers/gearDbNormalizer'
import { determineGearInspectorSourceCategory, type GearInspectorSourceFilter } from './rulesFilter'

type TranslateFn = (key: string, params?: Record<string, string | number>) => string

type ItemSourceDescriptor = {
  category: GearInspectorSourceFilter
  label: string
  tooltip?: string
} | null

export const formatStatPreGlyph = (stat: NormalizedStat | null): string => {
  const value = resolveStatPreGlyphValue(stat)
  if (value == null) return ''
  if (Math.abs(value % 1) < 0.01) {
    return String(Math.round(value))
  }
  return value.toFixed(2).replace(/\.?0+$/, '')
}

export const formatStatNumber = (value?: number | null): string => {
  if (value == null) return ''
  if (!Number.isFinite(value)) return ''
  if (Math.abs(value % 1) < 0.01) {
    return String(Math.round(value))
  }
  return value.toFixed(2).replace(/\.?0+$/, '')
}

export function getItemSourceDescriptor(artifact: NormalizedGearArtifact, translate: TranslateFn): ItemSourceDescriptor {
  const category = determineGearInspectorSourceCategory(artifact)
  if (category === 'manual') {
    return { category, label: translate('gearInspectorSourceManual') }
  }
  if (category === 'inbox') {
    return { category, label: translate('gearInspectorSourceInbox') }
  }
  if (artifact.equippedChampion?.id != null) {
    const tooltip = artifact.equippedChampion?.name && artifact.equippedChampion?.name.trim().length > 0
      ? artifact.equippedChampion?.name.trim()
      : translate('gearInspectorEquippedLabel', { id: artifact.equippedChampion?.id })
    return {
      category,
      label: category === 'vault'
        ? translate('gearInspectorSourceEquippedVault')
        : translate('gearInspectorSourceEquippedCollection'),
      tooltip,
    }
  }
  return { category, label: translate('gearInspectorSourceInventory') }
}

const resolveStatPreGlyphValue = (stat: NormalizedStat | null): number | null => {
  if (!stat) return null
  const base = Number(stat.baseValue) || 0
  const myth = Number(stat.mythValue) || 0
  const combined = base + myth
  if (!Number.isFinite(combined)) return null
  return combined
}
