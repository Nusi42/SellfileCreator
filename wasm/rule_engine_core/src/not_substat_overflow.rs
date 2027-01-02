// Lossless rewrite for recipes whose positive + "must not have" substats need more than the
// four substat slots an HSF rule has.
//
// A ¬ entry occupies a slot like any other, so "CDMG% + DEF% + SPD, but neither HP nor HP%"
// needs five. The format cannot grow, but the game's own rules make the ¬ redundant: a piece
// carries at most four substats, and its rarity and level say exactly how many. So
//   - a piece with as many substats as the rule names has no room for a forbidden one, and
//     the rule is right without any ¬;
//   - a piece with more must fill the rest from the substats that are still ALLOWED, and
//     naming those ("... + CR%", "... + ACC") says the same as forbidding the others.
// Each overflowing rule is therefore replaced by plain `>=` rows, split by substat count.
use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;

use crate::auto_rarity_runtime::auto_rarity_present_at_level;
use crate::generated_domain_constants::{
    PREFERRED_ARTIFACT_TYPE_ORDER, RARITY_CODE_ANY, RARITY_CODE_COMMON, RARITY_CODE_EPIC, RARITY_CODE_GTE_EPIC,
    RARITY_CODE_GTE_LEGENDARY, RARITY_CODE_GTE_RARE, RARITY_CODE_GTE_UNCOMMON, RARITY_CODE_LEGENDARY,
    RARITY_CODE_LTE_EPIC, RARITY_CODE_LTE_LEGENDARY, RARITY_CODE_LTE_RARE, RARITY_CODE_LTE_UNCOMMON,
    RARITY_CODE_MYTHICAL, RARITY_CODE_RARE, RARITY_CODE_UNCOMMON,
};
use crate::recipe_builder::resolve_allowed_substats_for_slots_and_mains;
use crate::safeguards::{safeguard_combinations, safeguard_variant_to_sub};
use crate::{
    main_to_variant, rarity_mask, sub_to_variant, RuleRaw, RuleSubRaw, HSF_SUBSTAT_SLOT_COUNT, LEVEL_ANY_SENTINEL,
    LEVEL_MILESTONES, MAIN_STAT_F_DEFAULT_FLAG, STAT_ID_ANY,
};

// The HSF condition that demands a substat's absence.
pub(crate) const CONDITION_NOT: &str = "¬";

// Threshold that only asks "is it there". The matcher reads a missing substat as 0, so 0
// would match everything; every real line is worth at least 1 wire unit at any rank.
const PRESENCE_THRESHOLD: f64 = 1.0;

// Every rarity a piece can have, as its exact code.
const EXACT_RARITY_CODES: [i64; 6] = [
    RARITY_CODE_COMMON,
    RARITY_CODE_UNCOMMON,
    RARITY_CODE_RARE,
    RARITY_CODE_EPIC,
    RARITY_CODE_LEGENDARY,
    RARITY_CODE_MYTHICAL,
];

// Codes that cover several rarities with one row, tried before splitting into exact ones.
const RANGE_RARITY_CODES: [i64; 9] = [
    RARITY_CODE_ANY,
    RARITY_CODE_GTE_UNCOMMON,
    RARITY_CODE_GTE_RARE,
    RARITY_CODE_GTE_EPIC,
    RARITY_CODE_GTE_LEGENDARY,
    RARITY_CODE_LTE_UNCOMMON,
    RARITY_CODE_LTE_RARE,
    RARITY_CODE_LTE_EPIC,
    RARITY_CODE_LTE_LEGENDARY,
];

// Build one substat entry for a variant.
fn substat_entry(variant: i64, condition: &str, value: f64) -> RuleSubRaw {
    let (sub_id, sub_is_flat) = safeguard_variant_to_sub(variant);
    RuleSubRaw {
        ID: Some(sub_id),
        Value: Some(value),
        IsFlat: Some(sub_is_flat),
        NotAvailable: Some(false),
        Condition: Some(Arc::from(condition)),
    }
}

/// The entry that only asks for a variant's presence, whatever its value.
pub(crate) fn presence_substat_entry(variant: i64) -> RuleSubRaw {
    substat_entry(variant, ">=", PRESENCE_THRESHOLD)
}

/// The ¬ entry for a variant.
pub(crate) fn not_substat_entry(variant: i64) -> RuleSubRaw {
    substat_entry(variant, CONDITION_NOT, 0.0)
}

/// Put `entries` into the rule's wildcard slots (ID == -1), keeping the slot total at four.
/// Callers guarantee the room; an entry without a wildcard left would be a lost constraint.
pub(crate) fn fill_wildcard_slots(rule: &mut RuleRaw, entries: &[RuleSubRaw]) {
    if entries.is_empty() {
        return;
    }
    let substats = rule.Substats.get_or_insert_with(Vec::new);
    for entry in entries {
        let wildcard = substats
            .iter()
            .position(|sub| sub.ID.unwrap_or(STAT_ID_ANY) == STAT_ID_ANY);
        debug_assert!(wildcard.is_some(), "no wildcard slot left for a substat entry");
        if let Some(pos) = wildcard {
            substats[pos] = entry.clone();
        }
    }
}

// The substats a rule names, as variants.
fn named_variants(rule: &RuleRaw) -> Vec<i64> {
    rule.Substats
        .iter()
        .flatten()
        .filter(|sub| sub.ID.unwrap_or(STAT_ID_ANY) != STAT_ID_ANY)
        .map(|sub| sub_to_variant(sub.ID.unwrap_or(STAT_ID_ANY), i64::from(sub.IsFlat.unwrap_or(false))))
        .collect()
}

// The fewest rarity codes that together cover exactly `mask`.
fn rarity_codes_for_mask(mask: u8) -> Vec<i64> {
    // One code is enough for a single rarity or a range the format can name.
    let single = EXACT_RARITY_CODES
        .iter()
        .chain(&RANGE_RARITY_CODES)
        .find(|&&code| rarity_mask(code) == mask);
    if let Some(&code) = single {
        return vec![code];
    }
    EXACT_RARITY_CODES
        .iter()
        .copied()
        .filter(|&code| rarity_mask(code) & mask != 0)
        .collect()
}

// (level, rarity code, substats a matching piece has) for each row the rule splits into.
fn split_by_substat_count(rule: &RuleRaw) -> Vec<(i64, i64, usize)> {
    let rule_level = rule.LVLForCheck.unwrap_or(LEVEL_ANY_SENTINEL);
    let rule_mask = rarity_mask(rule.Rarity.unwrap_or(RARITY_CODE_ANY));
    // Rarities grouped by the substat count they have at one level.
    let counts_at = |level: i64| -> BTreeMap<usize, u8> {
        let mut by_count = BTreeMap::<usize, u8>::new();
        for code in EXACT_RARITY_CODES {
            let bit = rarity_mask(code);
            if rule_mask & bit != 0 {
                let count = auto_rarity_present_at_level(code, level) as usize;
                *by_count.entry(count).or_default() |= bit;
            }
        }
        by_count
    };
    // An any-level rule stays one row while the count never changes (Legendary and up);
    // otherwise it has to name each level step.
    let levels: Vec<i64> = if rule_level != LEVEL_ANY_SENTINEL {
        vec![rule_level]
    } else if LEVEL_MILESTONES
        .iter()
        .all(|&level| counts_at(level) == counts_at(LEVEL_MILESTONES[0]))
    {
        vec![LEVEL_ANY_SENTINEL]
    } else {
        LEVEL_MILESTONES.to_vec()
    };
    let mut out = Vec::new();
    for level in levels {
        let count_level = if level == LEVEL_ANY_SENTINEL {
            LEVEL_MILESTONES[0]
        } else {
            level
        };
        for (count, mask) in counts_at(count_level) {
            out.extend(rarity_codes_for_mask(mask).into_iter().map(|code| (level, code, count)));
        }
    }
    out
}

/// Replace one rule by rows that also reject every variant in `not_variants`, each within
/// the four-slot limit. The rule itself must not carry ¬ entries yet.
pub(crate) fn expand_rule_for_not_substats(rule: &RuleRaw, not_variants: &[i64]) -> Vec<RuleRaw> {
    let positives = named_variants(rule);
    let main = main_to_variant(
        rule.MainStatID.unwrap_or(STAT_ID_ANY),
        rule.MainStatF.unwrap_or(MAIN_STAT_F_DEFAULT_FLAG),
    );
    let mains: Vec<i64> = if main == STAT_ID_ANY { Vec::new() } else { vec![main] };
    let slots: Vec<i64> = match rule.ArtifactType.as_deref() {
        Some(types) if !types.is_empty() => types.to_vec(),
        _ => PREFERRED_ARTIFACT_TYPE_ORDER.to_vec(),
    };

    // Group slots by the ¬ stats they can roll at all: a helmet never rolls flat HP (its main
    // stat), so there the ¬ HP entry is wasted and the rest may fit without any rewrite.
    let mut groups = Vec::<(Vec<i64>, Vec<i64>)>::new();
    for &slot in &slots {
        let allowed = resolve_allowed_substats_for_slots_and_mains(&[slot], &mains);
        // A slot that cannot carry the named substats cannot match the rule either.
        if allowed.is_empty() || positives.iter().any(|variant| !allowed.contains(variant)) {
            continue;
        }
        let relevant: Vec<i64> = not_variants.iter().copied().filter(|v| allowed.contains(v)).collect();
        match groups.iter_mut().find(|(nots, _)| *nots == relevant) {
            Some((_, members)) => members.push(slot),
            None => groups.push((relevant, vec![slot])),
        }
    }

    // With room for every ¬ that matters on any of the slots, the rule stays one row: splitting
    // it by slot would only add rows.
    let needed: Vec<i64> = not_variants
        .iter()
        .copied()
        .filter(|v| groups.iter().any(|(nots, _)| nots.contains(v)))
        .collect();
    if !groups.is_empty() && positives.len() + needed.len() <= HSF_SUBSTAT_SLOT_COUNT {
        let mut row = rule.clone();
        let entries: Vec<RuleSubRaw> = needed.iter().map(|&v| not_substat_entry(v)).collect();
        fill_wildcard_slots(&mut row, &entries);
        return vec![row];
    }

    let mut out = Vec::new();
    for (relevant, members) in groups {
        let mut base = rule.clone();
        // Keep an untouched slot filter (absent = any slot) when nothing was split off.
        if members.len() != slots.len() {
            base.ArtifactType = Some(members.clone());
        }
        if positives.len() + relevant.len() <= HSF_SUBSTAT_SLOT_COUNT {
            let entries: Vec<RuleSubRaw> = relevant.iter().map(|&v| not_substat_entry(v)).collect();
            fill_wildcard_slots(&mut base, &entries);
            out.push(base);
            continue;
        }
        // What may still fill a slot the rule does not name.
        let pool: Vec<i64> = resolve_allowed_substats_for_slots_and_mains(&members, &mains)
            .into_iter()
            .filter(|v| !positives.contains(v) && !not_variants.contains(v))
            .collect();
        for (level, rarity, count) in split_by_substat_count(rule) {
            // Fewer substats than the rule names: no such piece can match.
            let Some(open) = count.checked_sub(positives.len()) else {
                continue;
            };
            for fillers in safeguard_combinations(&pool, open) {
                let mut row = base.clone();
                row.LVLForCheck = Some(level);
                row.Rarity = Some(rarity);
                let entries: Vec<RuleSubRaw> = fillers.iter().map(|&v| presence_substat_entry(v)).collect();
                fill_wildcard_slots(&mut row, &entries);
                out.push(row);
            }
        }
    }
    out
}

/// Expand a finished rule list. Returns the rows and whether `limit` cut the list short.
pub(crate) fn expand_rules_for_not_substats(
    rules: &[RuleRaw],
    not_variants: &[i64],
    limit: Option<i64>,
) -> (Vec<RuleRaw>, bool) {
    let mut seen = HashSet::<String>::new();
    let mut out = Vec::new();
    for rule in rules {
        for row in expand_rule_for_not_substats(rule, not_variants) {
            // Different rules can name the same substats in another order; keep the first.
            if !seen.insert(row_identity(&row)) {
                continue;
            }
            out.push(row);
            if limit.is_some_and(|max| out.len() as i64 >= max) {
                return (out, true);
            }
        }
    }
    (out, false)
}

// Everything that differs between the rows of ONE recipe or safeguard. Set, rank, faction and
// bucket hash only vary between a safeguard's rows; a recipe's share one value.
fn row_identity(row: &RuleRaw) -> String {
    let mut substats: Vec<String> = row
        .Substats
        .iter()
        .flatten()
        .map(|sub| format!("{:?}/{:?}/{:?}/{:?}", sub.ID, sub.IsFlat, sub.Condition, sub.Value))
        .collect();
    substats.sort_unstable();
    format!(
        "{:?}|{:?}|{:?}|{:?}|{:?}|{:?}|{:?}|{:?}|{:?}|{}",
        row.LVLForCheck,
        row.Rarity,
        row.ArtifactType,
        row.MainStatID,
        row.MainStatF,
        row.ArtifactSet,
        row.Rank,
        row.Faction,
        row.safeguard_hash,
        substats.join(",")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rarity_codes_cover_exactly_the_mask() {
        // Every possible set of rarities, including ones no single code can name.
        for mask in 1u8..64 {
            let codes = rarity_codes_for_mask(mask);
            let covered = codes.iter().fold(0u8, |acc, &code| acc | rarity_mask(code));
            assert_eq!(covered, mask, "codes {codes:?}");
        }
    }

    #[test]
    fn substat_count_follows_rarity_and_level() {
        // Epic gains its fourth substat only at +16; Legendary always has four.
        for level in [0, 4, 8, 12] {
            assert_eq!(auto_rarity_present_at_level(RARITY_CODE_EPIC, level), 3);
        }
        assert_eq!(auto_rarity_present_at_level(RARITY_CODE_EPIC, 16), 4);
        assert_eq!(auto_rarity_present_at_level(RARITY_CODE_LEGENDARY, 0), 4);
        assert_eq!(auto_rarity_present_at_level(RARITY_CODE_MYTHICAL, 0), 4);
        assert_eq!(auto_rarity_present_at_level(RARITY_CODE_RARE, 12), 3);
        assert_eq!(auto_rarity_present_at_level(RARITY_CODE_COMMON, 0), 0);
    }
}
