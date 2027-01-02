/**
 * safeguardBuilderDefaults.ts
 *
 * The defaults the safeguard builder resets to: the user's saved ones, or the factory rule.
 * Reading, saving and comparing live together so the Reset button, the reset action and the
 * "save as my defaults" menu entry always mean the same rule.
 */
import { SAFEGUARD_BUILDER_USER_DEFAULTS_KEY } from './constants'
import {
  areSafeguardRuleContentsEqual,
  createFactorySafeguardBuilderDefaults,
  createSafeguardRuleContentSnapshot,
  normalizeSafeguardRule,
  type SafeguardRule,
} from './safeguards'

/** The rule a reset produces. Unreadable saved defaults fall back to the factory rule. */
export const loadSafeguardBuilderDefaults = (): SafeguardRule => {
  const factory = createFactorySafeguardBuilderDefaults()
  try {
    const raw = localStorage.getItem(SAFEGUARD_BUILDER_USER_DEFAULTS_KEY)
    const saved = raw ? normalizeSafeguardRule(JSON.parse(raw)) : null
    return saved ? { ...factory, ...saved } : factory
  } catch {
    return factory
  }
}

/** Save a rule as the user's defaults, or drop the saved ones when it equals the factory rule. */
export const saveSafeguardBuilderDefaults = (rule: SafeguardRule): void => {
  // Group and divider state belong to one place in the list, never to a default. Tags are left
  // out like in the recipe builder: a default tag would pull every new rule into an override.
  const { group: _group, separator: _separator, tags: _tags, ...content } = createSafeguardRuleContentSnapshot(rule)
  try {
    if (areSafeguardRuleContentsEqual(content, createFactorySafeguardBuilderDefaults())) {
      localStorage.removeItem(SAFEGUARD_BUILDER_USER_DEFAULTS_KEY)
      return
    }
    localStorage.setItem(SAFEGUARD_BUILDER_USER_DEFAULTS_KEY, JSON.stringify({
      ...content,
      // The reader treats the plain field of a rule with substats as the old, ineffective
      // setting and turns it off. Files mark the current meaning with this name, so do the same.
      ignorePreviousSafeguards_v2: content.ignorePreviousSafeguards,
    }))
  } catch {
    // Storage may be full or blocked; the builder keeps working without saved defaults.
  }
}
