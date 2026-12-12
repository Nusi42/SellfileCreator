// Improvement-watch corner synthesis for `anticipateImprovements` safeguards that carry
// an improvement-chance threshold.
//
// Detection leaves zero-missing "watch" placeholders on quota-satisfied buckets.
// Emitted as-is those would over-protect: the merged HSF rules would keep EVERY
// pattern-matching drop regardless of its improvement chance. This module post-processes
// the detection snapshot instead: for each watch placeholder it searches the minimal
// substat-value "corners" a fresh drop must reach so its improvement chance clears the
// rule's per-level threshold, and attaches them as `watch_corners`. Merge-time emission
// (safeguard_build_placeholder_rules) then pins ONE HSF keep rule per corner. Placeholders
// where even maximal values cannot clear the bar are REMOVED — nothing viable exists, so
// fresh drops fall back to normal selling.
//
// Perf history (measured 2026-07-04 on the reference workload: account-d gear-DB fixture, lategame tier,
// all rules on anticipateImprovements; instrumentation since removed): attach cost went
// 36.2 s → 34.0 s with the value-independent synthetic gains + shared per-cell memo and
// the cross-bucket corner cache (the cross-bucket dedupe ceiling was only 2.2% — 519k of
// 530.7k probed cells were genuinely distinct), then → 25.1 s after skipping the
// redundant d=1 lead profile, coarsening the λ search to 4 iterations and switching the
// integer descent to per-component binary search (total chance recursions 7.09M → 4.50M;
// λ probes 3.66M → 1.61M at ~5 µs each), then → 16.0 s with the multi-boundary probe
// architecture below: the boundary axis is factored OUT of the probe cells (444k probed
// (cell × boundary) pairs collapse onto 38.5k boundary-free cells, avg 11.5 boundary
// lanes each), one recursion traversal answers every lane (bit-identical per lane), and
// a per-cell prepared prober hoists the value-independent prologue; 35% of the 4.18M
// oracle calls become root-level memo hits across lanes. The residual cost is intrinsic
// under this model: lane searches DIVERGE once their integer floors differ, and the
// bushy last tree level enumerates ~63M terminal states of which 78% are genuinely
// distinct — memoizing terminal states was measured strictly WORSE (27 s: ~50M-entry
// memo), so the base case deliberately stays unmemoized.
use super::{
    // Shared chance machinery (improvement_chance.rs, widened to pub(super) for reuse).
    improvement_chance::{
        build_scenarios, extract_synthetic_boundaries, prepare_synthetic_cell_prober, prepare_upgrade_rules,
        resolve_roll_range, synthetic_cell_chance_lane, StateKey, SyntheticBoundaries, UpgradeScenario,
        ROLL_MILESTONES,
    },
    // Wire structs and SSOT helpers from mod.rs.
    safeguard_combinations,
    safeguard_default_bucket_sample,
    safeguard_is_activation_anticipate_improvements,
    safeguard_normalize_substat_match,
    safeguard_placeholder_substat_possible,
    safeguard_slot_substat_filter,
    safeguard_substat_min_count,
    safeguard_threshold_slot_for_level,
    safeguard_variant_to_sub,
    safeguard_weight_for_variant,
    SafeguardWasmBucketSample,
    SafeguardWasmCombination,
    SafeguardWasmPlaceholderOut,
    SafeguardWasmRuleIn,
    SafeguardWasmSnapshotOut,
    SafeguardWatchCornerOut,
    SafeguardWatchCornerSubstatOut,
};
use crate::safeguards::fast_path_types::{SafeguardWasmArtifactIn, SafeguardWasmSubstatIn};
use crate::{
    SafeguardCollectRowIn, HSF_SUBSTAT_SLOT_COUNT, SAFEGUARD_SUBSTAT_PER_SUBSTAT, STAT_VARIANT_ANY,
    STAT_VARIANT_ROLL_COUNT,
};
use std::collections::{BTreeMap, BTreeSet};

// ─── constants ───────────────────────────────────────────────────────────────

// Probed upgrade-stage levels: the milestone boundaries a fresh drop can sit at.
const WATCH_LEVELS: [i64; 5] = [0, 4, 8, 12, 16];
// Rank/rarity windows worth watching; drops below these can never be quota material.
const WATCH_RANK_MIN: i64 = 4;
const WATCH_RANK_MAX: i64 = 6;
const WATCH_RARITY_MIN: i64 = 3;
const WATCH_RARITY_MAX: i64 = 6;
// Fallback axes when the rule combination leaves the dimension unconstrained.
const WATCH_DEFAULT_RANKS: [i64; 2] = [5, 6];
const WATCH_DEFAULT_RARITIES: [i64; 2] = [4, 5]; // epic, legendary
                                                 // Binary-search iterations for the passing scale factor λ. The λ search only needs to
                                                 // land the per-component INTEGER binary descent below in the right neighborhood — the
                                                 // descent re-searches each axis over [domain floor, λ start] in O(log range) probes
                                                 // regardless of how tight λ is, so extra λ precision buys nothing the descent doesn't
                                                 // already get logarithmically. Four iterations resolve λ to 1/16 of each axis (SPD's
                                                 // widest span ≈ 25 raw units → ~2 integers; even flat HP's ≈ 2600-unit span leaves a
                                                 // residual the descent absorbs in ~8 probes) while spending 4 instead of 10 probes
                                                 // per profile. The λ endpoint is still always a PASSING probe (descent start invariant).
const WATCH_LAMBDA_ITERATIONS: u32 = 4;
// Cap on enumerated substat subsets per placeholder — the SSOT
// SAFEGUARD_SUBSTAT_COMBINATION_CAP shared with the deficit-placeholder emission in
// mod.rs (C(8,4) = 70). Subsets are still RANKED by weight-priority before the cap
// (rank_and_cap_subsets), so a future lower cap automatically keeps the most
// discriminating subsets.
use super::SAFEGUARD_SUBSTAT_COMBINATION_CAP as WATCH_SUBSET_CAP;
// Keep-biased rarity-run merging. Improvement chance is monotone non-decreasing in
// rarity at equal current substats (higher rarities reveal their substats earlier, so
// more of the remaining milestones are value rolls) — merging a contiguous rarity run
// with the component-wise MINIMUM floors therefore keeps every higher-rarity piece
// verified; the cost is keeping some lower-margin pieces of the lower rarities. When
// false only the lossless identical-vector merges happen (documented fallback switch).
const WATCH_RARITY_MERGE_KEEP_BIASED: bool = true;
// Keep-biased boundary-quantization dial (normalized-score units; 0.0 = bit-exact path).
// The boundary challenger's projected score is FLOORED onto this grid before it feeds
// both the reduced probe scenario and the cross-bucket cache signature (see
// extract_synthetic_boundaries for why quantizing the probe input itself keeps cache
// sharing sound, and why flooring is keep-biased: lower boundary → easier selection →
// corner floors equal-or-lower → equal-or-more keeps, never extra sells). Coarser values
// collapse more buckets onto shared cache cells at the cost of a slightly wider keep-net.
// Default from the 2026-07-04 coarseness study (account-d fixture + a second account export, lategame,
// all-improve; boundary-score distribution n=17.5k, min 1.0 / median 4.06 / p95 10.8):
// 0.05 ≈ 1.2% of the median is the coarsest grid whose kept-drift stays single-digit on
// both DBs (+1 and +2 pieces, ~2.5–3% detection speedup); 0.08 already drifted +7/+11
// kept and 0.2 reached +18/+25 for ~10% speedup — rejected per the negligible-over-keep
// bar. Finer grids (0.005–0.02) showed no measurable speedup.
const WATCH_BOUNDARY_QUANTUM: f64 = 0.05;

// ─── cross-bucket probe planning ──────────────────────────────────────────────

// Probe context key: everything OUTSIDE the boundary axis and the (rarity, level,
// subset) cell axes that can change a probe's outcome — the owning rule (its scenarios
// carry the weights, count modes, substat gates, required counts; its thresholds are
// level-indexed), the bucket's slot/main (legal substat pools, scoring, tie-breaks) and
// the candidate rank (fallback gains, tie-breaks, boundary extraction). The bucket
// sample's set/faction are deliberately absent: the multi-boundary leaf never consults
// challenger buckets by count key, and nothing else in the recursion reads them.
type WatchContextKey = (i64, i64, i64, i64); // (rule_ordinal, slot, main_stat, rank)

// Per-scenario boundary signature of one bucket at one rank — the triple form
// (projected-score thousandths, main_stat, rank; None = bucket below quota → always
// selected) produced by extract_synthetic_boundaries. Selection depends on the full
// challenger bucket ONLY through the boundary (equivalence argument documented at
// extract_synthetic_boundaries), so buckets with different challenger lists but equal
// signatures share one boundary INDEX below — and therefore every probe result.
type WatchBoundarySignature = Vec<Option<(i64, i64, i64)>>;

// Cell axes within one context: (level, subset, rarity).
type WatchCellAxes = (i64, Vec<i64>, i64);

// All probe work sharing one context: the distinct boundary vectors (indexed, with the
// first-seen extraction as the representative — its exact challenger scores serve every
// signature-equal bucket, the same sub-milli tolerance the signature rounding always
// implied) and the cells each boundary index needs. The probe phase walks `cells` once
// per cell, evaluating ALL needed boundary indices in one traversal via
// compute_synthetic_chance_multi — the boundary axis costs vector lanes, not tree walks.
struct WatchContext<'a> {
    // Scenario refs of the owning rule (the probe leaf reads gates/weights from these).
    scenarios: &'a [&'a UpgradeScenario],
    // First-seen bucket sample: the probe artifact template for every cell in this
    // context (set/faction are inert here — see WatchContextKey).
    sample: SafeguardWasmBucketSample,
    // Rule-scoped per-level thresholds (the context key pins the rule ordinal).
    thresholds: [f64; 4],
    // Distinct boundary vectors in first-seen order + the signature intern map.
    boundary_vecs: Vec<SyntheticBoundaries>,
    sig_to_index: BTreeMap<WatchBoundarySignature, usize>,
    // Cells to probe → the boundary indices that need them.
    cells: BTreeMap<WatchCellAxes, BTreeSet<usize>>,
    // Probe results per (cell, boundary index): per-profile verified integer floor
    // vectors, or None when the cell is unreachable under that boundary.
    // The key spells out the cell axes plus the boundary index; a `type` alias would
    // hide which component is which at the one place that documents them.
    #[allow(clippy::type_complexity)]
    results: BTreeMap<(i64, Vec<i64>, i64, usize), Option<Vec<Vec<i64>>>>,
}

// Per-placeholder assembly inputs, recorded during planning. `probe: None` marks a
// zero-missing watch placeholder with no viable probe basis (no scenarios / empty
// substat pool) — assembly emits no corners and the placeholder is removed, exactly
// like an unreachable frontier.
struct PlaceholderPlan {
    entry_idx: usize,
    placeholder_idx: usize,
    probe: Option<PlaceholderProbePlan>,
}

struct PlaceholderProbePlan {
    rule_ordinal: i64,
    // Context-key dims (slot/main from the bucket sample) to relocate the contexts.
    sample_slot: i64,
    sample_main: i64,
    weights: BTreeMap<i64, f64>,
    subsets: Vec<Vec<i64>>,
    ranks: Vec<i64>,
    rarities: Vec<i64>,
    // Boundary index of this bucket within each rank's context.
    boundary_index_by_rank: BTreeMap<i64, usize>,
}

// ─── watch-rule predicate ────────────────────────────────────────────────────

// A rule participates in corner synthesis only when all three hold: improvements
// activation, a configured chance threshold, and a non-empty substat selection
// (without substats there is no value axis to search along).
pub(super) fn safeguard_rule_is_improvement_watch(rule: &SafeguardWasmRuleIn) -> bool {
    safeguard_is_activation_anticipate_improvements(rule.activation.as_deref().unwrap_or(""))
        && rule.improvement_chance_threshold.is_some()
        && rule.substats.as_ref().is_some_and(|subs| !subs.is_empty())
}

// ─── public entry point ──────────────────────────────────────────────────────

// Post-detection pass: attach corner frontiers to every zero-missing placeholder of an
// improvement-watch rule, removing placeholders for which no viable corner exists.
// `rules` MUST be the full input rule list so prepared rule_order indices align with
// detection rule ordinals (ordinal = rule_order + 1).
//
// Three phases so the boundary axis never multiplies tree traversals:
//   1. PLAN — walk placeholders in order, resolve their probe axes, intern each
//      (placeholder, rank) boundary signature into its context and register the cells
//      each boundary index needs.
//   2. PROBE — per context per cell, run the corner searches for ALL needed boundary
//      indices against ONE shared multi-boundary oracle (one recursion tree per probed
//      value vector, one f64 lane per boundary — see compute_synthetic_chance_multi).
//   3. ASSEMBLE — rebuild every placeholder's corners from the probed floors in the
//      same rank/level/subset/rarity order the previous single-boundary path used, so
//      the emitted corner lists are bit-identical.
pub(super) fn attach_watch_corners(
    detection: &mut SafeguardWasmSnapshotOut,
    rules: &[SafeguardWasmRuleIn],
    rows: &[SafeguardCollectRowIn],
) {
    // Ordinal-keyed lookup of watch rules (1-based ordinal = position in the FULL list).
    let watch_rules_by_ordinal: BTreeMap<i64, &SafeguardWasmRuleIn> = rules
        .iter()
        .enumerate()
        .filter(|(_, rule)| safeguard_rule_is_improvement_watch(rule))
        .map(|(idx, rule)| (idx as i64 + 1, rule))
        .collect();
    if watch_rules_by_ordinal.is_empty() {
        return;
    }
    // Prepare the FULL rules list so rule_order aligns with ordinals, then build the same
    // challenger scenarios detection's improvement-chance pass would see for these rows.
    let prepared = prepare_upgrade_rules(rules);
    let (scenarios, _idx_by_id) = build_scenarios(rows, &prepared);
    // Regroup scenario refs by owning rule ordinal for the per-entry probe calls below.
    let mut scenarios_by_ordinal: BTreeMap<i64, Vec<&UpgradeScenario>> = BTreeMap::new();
    for scenario in &scenarios {
        scenarios_by_ordinal
            .entry(scenario.rule_order as i64 + 1)
            .or_default()
            .push(scenario);
    }
    // ── phase 1: plan ────────────────────────────────────────────────────────
    let mut contexts: BTreeMap<WatchContextKey, WatchContext<'_>> = BTreeMap::new();
    let mut plans: Vec<PlaceholderPlan> = Vec::new();
    for (entry_idx, entry) in detection.entries.iter().enumerate() {
        // Resolve the entry's rule by ordinal; non-watch rules pass through untouched.
        let Some(ordinal) = entry.rule_ordinal else {
            continue;
        };
        let Some(rule) = watch_rules_by_ordinal.get(&ordinal).copied() else {
            continue;
        };
        let rule_scenarios: &[&UpgradeScenario] = scenarios_by_ordinal
            .get(&ordinal)
            .map(|list| list.as_slice())
            .unwrap_or(&[]);
        // Resolve the per-level threshold slots once per rule (predicate guarantees Some).
        let Some(thresholds) = rule
            .improvement_chance_threshold
            .clone()
            .map(|threshold| threshold.into_slots_clamped())
        else {
            continue;
        };
        let combination = rule.combination.clone().unwrap_or_default();
        for (placeholder_idx, placeholder) in entry.placeholders.iter().enumerate() {
            // Deficit (missing > 0) placeholders are never touched (and never planned).
            if placeholder.missing > 0 {
                continue;
            }
            plans.push(plan_watch_placeholder(
                entry_idx,
                placeholder_idx,
                rule,
                ordinal,
                &combination,
                placeholder,
                rule_scenarios,
                &thresholds,
                &mut contexts,
            ));
        }
    }
    // ── phase 2: probe ───────────────────────────────────────────────────────
    // One scratch memo reused for its allocation across all cells; cleared per cell —
    // cached vectors are only valid for a fixed (scenarios, sample dims, rank, rarity,
    // level, boundary set) tuple, and all of those change cell to cell.
    let mut memo: BTreeMap<StateKey, Vec<f64>> = BTreeMap::new();
    for (key, context) in contexts.iter_mut() {
        probe_watch_context(*key, context, &mut memo);
    }
    // ── phase 3: assemble ────────────────────────────────────────────────────
    let mut corners_by_target: BTreeMap<(usize, usize), Vec<SafeguardWatchCornerOut>> = BTreeMap::new();
    for plan in plans {
        let corners = assemble_watch_corners(&plan, &contexts);
        corners_by_target.insert((plan.entry_idx, plan.placeholder_idx), corners);
    }
    for (entry_idx, entry) in detection.entries.iter_mut().enumerate() {
        // Walk placeholders by their ORIGINAL index (retain_mut visits in order).
        let mut placeholder_idx = 0usize;
        entry.placeholders.retain_mut(|placeholder| {
            let idx = placeholder_idx;
            placeholder_idx += 1;
            // Unplanned placeholders (non-watch entries, deficit rows) pass through.
            let Some(corners) = corners_by_target.remove(&(entry_idx, idx)) else {
                return true;
            };
            if corners.is_empty() {
                // Nothing viable clears the bar → drop the placeholder (sell normally).
                false
            } else {
                placeholder.watch_corners = Some(corners);
                true
            }
        });
    }
}

// ─── axis / pool resolution ──────────────────────────────────────────────────

// Resolve a rank/rarity probe axis: combination values clamped to the watch window,
// falling back to the given defaults when the dimension is unconstrained or fully
// outside the window. Output is sorted + deduped for deterministic corner order.
fn resolve_watch_axis(selection: &[i64], min: i64, max: i64, defaults: &[i64]) -> Vec<i64> {
    let mut axis: Vec<i64> = selection
        .iter()
        .copied()
        .filter(|value| (min..=max).contains(value))
        .collect();
    if axis.is_empty() {
        axis = defaults.to_vec();
    }
    axis.sort_unstable();
    axis.dedup();
    axis
}

// Physically-possible probe substat pool for the bucket's dimensions: dedupe, drop
// wildcard/roll-count sentinels, exclude the concrete mainstat, and respect the
// slot's legal substat table (sample slots are always concrete → single-slot filter).
fn resolve_watch_substat_pool(source: &[i64], sample: &SafeguardWasmBucketSample) -> Vec<i64> {
    let slot_filter = safeguard_slot_substat_filter(&[sample.slot]);
    let mut pool = Vec::<i64>::new();
    for &variant in source {
        // Mirror normalize_selected_substats: positive, non-sentinel, unique variants only.
        if variant <= 0 || variant == STAT_VARIANT_ANY || variant == STAT_VARIANT_ROLL_COUNT {
            continue;
        }
        if pool.contains(&variant) {
            continue;
        }
        // Shared possibility predicate (SSOT with merge-time placeholder filtering).
        if !safeguard_placeholder_substat_possible(variant, sample.main_stat, slot_filter) {
            continue;
        }
        pool.push(variant);
    }
    pool
}

// ─── phase 1: planning ───────────────────────────────────────────────────────

// Resolve one zero-missing watch placeholder's probe axes, intern its per-rank boundary
// signatures into the shared contexts and register the cells its corners will need.
// A plan with `probe: None` (no scenarios / empty pool) assembles to zero corners —
// the placeholder is then removed (fresh drops sell normally).
#[allow(clippy::too_many_arguments)]
fn plan_watch_placeholder<'a>(
    entry_idx: usize,
    placeholder_idx: usize,
    rule: &SafeguardWasmRuleIn,
    rule_ordinal: i64,
    combination: &SafeguardWasmCombination,
    placeholder: &SafeguardWasmPlaceholderOut,
    scenarios: &'a [&'a UpgradeScenario],
    thresholds: &[f64; 4],
    contexts: &mut BTreeMap<WatchContextKey, WatchContext<'a>>,
) -> PlaceholderPlan {
    let unviable = PlaceholderPlan {
        entry_idx,
        placeholder_idx,
        probe: None,
    };
    // No challenger model means the chance recursion has nothing to select against.
    if scenarios.is_empty() {
        return unviable;
    }
    // Bucket dimensions: prefer the detection-attached sample; legacy zero-missing
    // placeholders without one fall back to the deterministic combination default.
    let sample = placeholder
        .sample
        .clone()
        .unwrap_or_else(|| safeguard_default_bucket_sample(combination));
    // Rank/rarity probe axes from the rule combination, clamped to the watch windows.
    let ranks = resolve_watch_axis(&combination.ranks, WATCH_RANK_MIN, WATCH_RANK_MAX, &WATCH_DEFAULT_RANKS);
    let rarities = resolve_watch_axis(
        &combination.rarities,
        WATCH_RARITY_MIN,
        WATCH_RARITY_MAX,
        &WATCH_DEFAULT_RARITIES,
    );
    // Substat pool: placeholder-scoped variants when present (perSubstat projection),
    // otherwise the rule's full selection — same precedence merge-time emission uses.
    let pool_source: &[i64] = placeholder
        .substat_variants
        .as_deref()
        .filter(|variants| !variants.is_empty())
        .unwrap_or_else(|| rule.substats.as_deref().unwrap_or(&[]));
    let pool = resolve_watch_substat_pool(pool_source, &sample);
    if pool.is_empty() {
        return unviable;
    }
    // Subset size from the shared min-count resolver; perSubstat probes singles. A drop
    // holding MORE focus substats than the minimum still matches the M-subset rule and
    // its chance is strictly higher, so probing exactly-M subsets is keep-biased coverage.
    let normalized_match = safeguard_normalize_substat_match(rule.substat_match.as_deref().unwrap_or(""));
    let subsets: Vec<Vec<i64>> = if normalized_match == SAFEGUARD_SUBSTAT_PER_SUBSTAT {
        pool.iter().map(|&variant| vec![variant]).collect()
    } else {
        // Clamp to what a single HSF rule can encode (4 substat slots), like merge does.
        let min_count = safeguard_substat_min_count(&normalized_match, pool.len())
            .min(HSF_SUBSTAT_SLOT_COUNT)
            .min(pool.len());
        safeguard_combinations(&pool, min_count)
    };
    // Raw finite rule weights: same map safeguard_weight_for_variant resolves against
    // (missing entries fall back to the canonical default weight of 1.0).
    let weights = rule.substat_weights.clone().unwrap_or_default();
    // Keep only the top-priority subsets so probe cost and export size stay bounded.
    let subsets = rank_and_cap_subsets(subsets, &weights, WATCH_SUBSET_CAP);
    // Per rank: extract this bucket's boundary signature, intern it in the rank's
    // context (creating the context with this bucket's sample as the probe template on
    // first sight) and register every (level, subset, rarity) cell under the index.
    let mut boundary_index_by_rank = BTreeMap::<i64, usize>::new();
    for &rank in &ranks {
        let (extracted, signature) = extract_synthetic_boundaries(
            scenarios,
            sample.slot,
            sample.set,
            sample.faction,
            sample.main_stat,
            rank,
            WATCH_BOUNDARY_QUANTUM,
        );
        let context = contexts
            .entry((rule_ordinal, sample.slot, sample.main_stat, rank))
            .or_insert_with(|| WatchContext {
                scenarios,
                sample: sample.clone(),
                thresholds: *thresholds,
                boundary_vecs: Vec::new(),
                sig_to_index: BTreeMap::new(),
                cells: BTreeMap::new(),
                results: BTreeMap::new(),
            });
        // Intern by signature; the FIRST extraction is the shared representative.
        let index = match context.sig_to_index.get(&signature) {
            Some(&existing) => existing,
            None => {
                let next = context.boundary_vecs.len();
                context.boundary_vecs.push(extracted);
                context.sig_to_index.insert(signature, next);
                next
            }
        };
        boundary_index_by_rank.insert(rank, index);
        for &level in &WATCH_LEVELS {
            for subset in &subsets {
                for &rarity in &rarities {
                    context
                        .cells
                        .entry((level, subset.clone(), rarity))
                        .or_default()
                        .insert(index);
                }
            }
        }
    }
    PlaceholderPlan {
        entry_idx,
        placeholder_idx,
        probe: Some(PlaceholderProbePlan {
            rule_ordinal,
            sample_slot: sample.slot,
            sample_main: sample.main_stat,
            weights,
            subsets,
            ranks,
            rarities,
            boundary_index_by_rank,
        }),
    }
}

// ─── phase 2: probing ────────────────────────────────────────────────────────

// Probe every registered cell of one context for all boundary indices that need it.
// The corner searches run per index (their probe sequences differ once pass/fail
// outcomes diverge), but every chance evaluation goes through ONE shared oracle:
// compute_synthetic_chance_multi answers all needed indices per traversal and memoizes
// the whole vector per state, so index k's search re-probing a value vector index j
// already visited is a root-level memo hit instead of a fresh recursion.
fn probe_watch_context(key: WatchContextKey, context: &mut WatchContext<'_>, memo: &mut BTreeMap<StateKey, Vec<f64>>) {
    let (_, _, _, rank) = key;
    // Split-borrow the context so the oracle closure (boundary_vecs, scenarios, sample)
    // and the results sink can coexist.
    let WatchContext {
        scenarios,
        sample,
        thresholds,
        boundary_vecs,
        cells,
        results,
        ..
    } = context;
    for ((level, subset, rarity), needed) in cells.iter() {
        // Threshold for the drop's upgrade stage (level 16 uses the level-12 slot).
        let threshold = thresholds[safeguard_threshold_slot_for_level(*level)];
        // Resolve every variant's (lo, hi) probe domain once per cell; a variant
        // without roll data makes the whole cell unreachable for every boundary.
        let mut domains = Vec::<(f64, f64)>::with_capacity(subset.len());
        let mut domains_ok = true;
        for &variant in subset {
            match resolve_watch_value_domain(rank, variant, *level) {
                Some(domain) => domains.push(domain),
                None => {
                    domains_ok = false;
                    break;
                }
            }
        }
        if !domains_ok {
            for &index in needed {
                results.insert((*level, subset.clone(), *rarity, index), None);
            }
            continue;
        }
        // ONE memo for every probe of this cell: scenarios, sample dims, rank, rarity,
        // level and the boundary set are all fixed here, and synthetic probes use
        // value-independent fallback gains — so cached vectors stay valid across the
        // gate, every λ-search and every descent step of EVERY index. StateKey
        // distinguishes all remaining variation (probe values).
        memo.clear();
        let needed_indices: Vec<usize> = needed.iter().copied().collect();
        let boundary_refs: Vec<&SyntheticBoundaries> =
            needed_indices.iter().map(|&index| &boundary_vecs[index]).collect();
        // Value-free probe template carrying the cell dims. id -1 can never collide
        // with a real challenger id, so the leaf's self-exclusion stays inert.
        let template = SafeguardWasmArtifactIn {
            id: Some(-1),
            slot: sample.slot,
            set: sample.set,
            rank,
            rarity: *rarity,
            level: *level,
            exact_level: Some(*level),
            faction: sample.faction,
            main_stat: sample.main_stat,
            equipped_in_collection: false,
            equipped_in_vault: false,
            substats: Vec::new(),
        };
        // Shared multi-boundary oracle, prepared ONCE per cell (milestones, gains and
        // pools are value-independent) — per probe only the tiny value-carrying
        // artifact and its root state are built.
        let prober = prepare_synthetic_cell_prober(&template, scenarios, &boundary_refs);
        for (local, &index) in needed_indices.iter().enumerate() {
            let floors = probe_subset_profile_floors(
                &domains,
                threshold,
                &mut |values, memo| {
                    let artifact = SafeguardWasmArtifactIn {
                        substats: subset
                            .iter()
                            .zip(values)
                            .map(|(&variant, &value)| SafeguardWasmSubstatIn {
                                variant,
                                // Flat bit derived from the variant like HSF sub encoding.
                                is_flat: safeguard_variant_to_sub(variant).1,
                                value,
                                rolls: None,
                            })
                            .collect(),
                        ..template.clone()
                    };
                    synthetic_cell_chance_lane(&prober, &artifact, local, memo)
                },
                memo,
            );
            results.insert((*level, subset.clone(), *rarity, index), floors);
        }
    }
    // The cell registry has served its purpose; results now carry everything assembly
    // needs. (Leaving cells in place would be harmless — this just frees the memory.)
    cells.clear();
}

// ─── phase 3: assembly ───────────────────────────────────────────────────────

// Rebuild one placeholder's corner list from the probed per-cell floors, in exactly
// the rank → level → subset → rarity order the single-boundary path used. Empty result
// means no viable corner exists (caller removes the placeholder).
fn assemble_watch_corners(
    plan: &PlaceholderPlan,
    contexts: &BTreeMap<WatchContextKey, WatchContext<'_>>,
) -> Vec<SafeguardWatchCornerOut> {
    let Some(probe) = &plan.probe else {
        return Vec::new();
    };
    let mut corners = Vec::<SafeguardWatchCornerOut>::new();
    for &rank in &probe.ranks {
        let Some(&index) = probe.boundary_index_by_rank.get(&rank) else {
            continue;
        };
        let Some(context) = contexts.get(&(probe.rule_ordinal, probe.sample_slot, probe.sample_main, rank)) else {
            continue;
        };
        for &level in &WATCH_LEVELS {
            for subset in &probe.subsets {
                // Collect this cell's reachable rarities under the bucket's boundary.
                let per_rarity: Vec<(i64, Vec<Vec<i64>>)> = probe
                    .rarities
                    .iter()
                    .filter_map(|&rarity| {
                        context
                            .results
                            .get(&(level, subset.clone(), rarity, index))
                            .and_then(|floors| floors.clone())
                            .map(|floors| (rarity, floors))
                    })
                    .collect();
                if per_rarity.is_empty() {
                    continue;
                }
                // Profiles correspond across rarities by index (balanced, lead-0, ...),
                // so rarity-run consolidation merges per profile index. The count comes
                // from the probe result — d=1 subsets skip the redundant lead profile.
                let profile_count = per_rarity.first().map(|(_, floors)| floors.len()).unwrap_or(0);
                for profile_idx in 0..profile_count {
                    let entries: Vec<(i64, Vec<i64>)> = per_rarity
                        .iter()
                        .map(|(rarity, floors)| (*rarity, floors[profile_idx].clone()))
                        .collect();
                    for (run, floors) in merge_rarity_runs(entries, WATCH_RARITY_MERGE_KEEP_BIASED) {
                        corners.push(SafeguardWatchCornerOut {
                            rank,
                            rarities: run,
                            level,
                            substats: subset
                                .iter()
                                .zip(&floors)
                                .map(|(&variant, &floor)| SafeguardWatchCornerSubstatOut {
                                    variant,
                                    // Integer floors emitted as whole-number f64 wire values.
                                    min_value: floor as f64,
                                })
                                .collect(),
                        });
                    }
                }
            }
        }
    }
    // Dedupe/dominance-prune AFTER integerization + rarity merging (integer floors make
    // far more corners collide), then order the survivors deterministically.
    sort_watch_corners(prune_watch_corners(corners), &probe.weights)
}

// Merge one profile's per-rarity integer floor vectors into corner runs. Input entries
// arrive in ascending rarity order; a run only ever grows across NUMERICALLY contiguous
// rarities (gaps in the rule's rarity axis stay split so no unselected rarity is covered).
//   - Identical floor vectors merge losslessly into one run.
//   - With `keep_biased`, differing vectors in a contiguous run merge to the
//     component-wise MINIMUM (see WATCH_RARITY_MERGE_KEEP_BIASED for the soundness
//     argument); otherwise they start a new run (lossless fallback behavior).
fn merge_rarity_runs(entries: Vec<(i64, Vec<i64>)>, keep_biased: bool) -> Vec<(Vec<i64>, Vec<i64>)> {
    let mut runs = Vec::<(Vec<i64>, Vec<i64>)>::new();
    for (rarity, floors) in entries {
        if let Some((run, run_floors)) = runs.last_mut() {
            // Contiguity gate: the incoming rarity must extend the run by exactly one.
            let contiguous = run.last().copied() == Some(rarity - 1);
            if contiguous && (keep_biased || *run_floors == floors) {
                run.push(rarity);
                if keep_biased {
                    // Component-wise minimum keeps every higher-rarity piece verified.
                    for (existing, incoming) in run_floors.iter_mut().zip(&floors) {
                        *existing = (*existing).min(*incoming);
                    }
                }
                continue;
            }
        }
        // Gap or (lossless mode) differing vector: start a fresh run.
        runs.push((vec![rarity], floors));
    }
    runs
}

// ─── subset / corner bounding ────────────────────────────────────────────────

// Priority of a substat variant set = sum of the rule's weights for its members
// (default weight 1.0 for unweighted variants). Shared by subset ranking and the
// corner truncation tie-break so both bounds prefer the same "important" substats.
fn watch_subset_priority(weights: &BTreeMap<i64, f64>, variants: impl Iterator<Item = i64>) -> f64 {
    variants
        .map(|variant| safeguard_weight_for_variant(weights, variant))
        .sum()
}

// Rank subsets by descending weight-sum priority and keep the top `cap`. The sort is
// stable, so equal-priority subsets keep their enumeration order — which follows the
// rule's stable substat-variant order (pool order → combination order). `cap` is a
// parameter so tests can exercise the bound with small values while production passes
// the WATCH_SUBSET_CAP knob.
fn rank_and_cap_subsets(mut subsets: Vec<Vec<i64>>, weights: &BTreeMap<i64, f64>, cap: usize) -> Vec<Vec<i64>> {
    subsets.sort_by(|a, b| {
        let priority_a = watch_subset_priority(weights, a.iter().copied());
        let priority_b = watch_subset_priority(weights, b.iter().copied());
        // Descending priority; non-finite weights cannot occur (deserializer filters them).
        priority_b.partial_cmp(&priority_a).unwrap_or(std::cmp::Ordering::Equal)
    });
    subsets.truncate(cap);
    subsets
}

// Order the final corner list deterministically, most valuable corners first:
//   1. level ascending  — drop-time +0 rules matter most: RSL Helper's
//      level-up-then-reevaluate flow hits the low-level milestones first;
//   2. rank descending  — 6★ drops are the realistic quota material;
//   3. rarity run descending (lexicographic on the sorted-ascending run, so runs
//      starting at a higher rarity sort first) — same argument along the rarity axis;
//   4. subset weight-priority descending — highest-weighted substat sets discriminate best.
// The ordering carries no truncation (decision: full-precision watch net); it stays
// valuable regardless — deterministic output keeps downstream
// canonical-key dedupe and export diffs stable across runs.
fn sort_watch_corners(
    mut corners: Vec<SafeguardWatchCornerOut>,
    weights: &BTreeMap<i64, f64>,
) -> Vec<SafeguardWatchCornerOut> {
    corners.sort_by(|a, b| {
        a.level
            .cmp(&b.level)
            .then_with(|| b.rank.cmp(&a.rank))
            .then_with(|| b.rarities.cmp(&a.rarities))
            .then_with(|| {
                // Subset priority derives from the corner's own variant set (SSOT with
                // rank_and_cap_subsets), so no side-channel decoration is needed.
                let priority_a = watch_subset_priority(weights, a.substats.iter().map(|s| s.variant));
                let priority_b = watch_subset_priority(weights, b.substats.iter().map(|s| s.variant));
                priority_b.partial_cmp(&priority_a).unwrap_or(std::cmp::Ordering::Equal)
            })
    });
    corners
}

// Per-variant probe value domain at (rank, level): the floor is a single minimal roll;
// the ceiling assumes a maximal roll at the initial slot plus every milestone ≤ level
// (values stay in the raw stat units SafeguardWasmArtifactIn substats carry).
fn resolve_watch_value_domain(rank: i64, variant: i64, level: i64) -> Option<(f64, f64)> {
    let (roll_min, roll_max) = resolve_roll_range(rank, variant);
    if !(roll_min > 0.0) || !(roll_max > 0.0) {
        // No roll data → the variant cannot be probed meaningfully.
        return None;
    }
    let max_rolls = 1 + ROLL_MILESTONES.iter().filter(|&&m| m <= level).count() as i64;
    Some((roll_min, roll_max * max_rolls as f64))
}

// Probe every profile of one cell against ONE boundary context. `domains` carries the
// per-variant (lo, hi) probe ranges (resolved by the caller, subset order); `chance_at`
// is the chance oracle for this cell — in production a single lane of the shared
// multi-boundary oracle, threaded with the caller-owned memo `scratch` so the oracle
// can memoize across every probe of the cell (the caller clears it per cell). Returns
// one verified minimal INTEGER floor vector per profile (balanced first, then lead-i in
// subset order), or None when the cell is unreachable (even all-maximum values fail).
fn probe_subset_profile_floors<M>(
    domains: &[(f64, f64)],
    threshold: f64,
    chance_at: &mut impl FnMut(&[f64], &mut M) -> f64,
    scratch: &mut M,
) -> Option<Vec<Vec<i64>>> {
    let chance_for = chance_at;
    // Gate the whole cell on the all-maximum probe: at λ=1 every profile coincides, so
    // one evaluation decides whether ANY corner can exist here (level 16 included — its
    // deterministic 0/100 chance flows through the same milestones-empty code path).
    let hi_values: Vec<f64> = domains.iter().map(|&(_, hi)| hi).collect();
    if chance_for(&hi_values, scratch) < threshold {
        return None;
    }
    // Profiles: "balanced" scales every variant together; "lead i" pins variant i at its
    // ceiling and scales the rest — together they trace ≤ d+1 corners of the pass frontier.
    // Single-substat subsets skip the lead profile entirely: with one axis the "lead"
    // anchor (component pinned at hi) is exactly the balanced ray's λ=1 endpoint, so the
    // lead search retraces the balanced one and converges on the same integer floor —
    // identical by construction, so skipping it halves d=1 probe cost losslessly.
    let dims = domains.len();
    let profile_count = if dims == 1 { 1 } else { dims + 1 };
    let mut profile_floors = Vec::<Vec<i64>>::with_capacity(profile_count);
    for profile in 0..profile_count {
        // Value vector at scale factor λ for this profile (profile 0 = balanced).
        let values_at = |lambda: f64| -> Vec<f64> {
            domains
                .iter()
                .enumerate()
                .map(|(idx, &(lo, hi))| {
                    if profile > 0 && idx == profile - 1 {
                        hi
                    } else {
                        lo + lambda * (hi - lo)
                    }
                })
                .collect()
        };
        // Floor short-circuit: when λ=0 already passes, the floor IS the minimal corner.
        let floor = values_at(0.0);
        let best = if chance_for(&floor, scratch) >= threshold {
            floor
        } else {
            // Binary-search the minimal passing λ; λ=1 is known-passing from the gate.
            // Track the best PASSING probe so the emitted corner is always a pass.
            let mut lo_lambda = 0.0f64;
            let mut hi_lambda = 1.0f64;
            let mut best = values_at(1.0);
            for _ in 0..WATCH_LAMBDA_ITERATIONS {
                let mid = (lo_lambda + hi_lambda) / 2.0;
                let probe = values_at(mid);
                if chance_for(&probe, scratch) >= threshold {
                    hi_lambda = mid;
                    best = probe;
                } else {
                    lo_lambda = mid;
                }
            }
            best
        };
        // Integerize the verified probe: gear substats only roll integers, so fractional
        // thresholds are fake precision. Snapping UP via ceil preserves the verified pass
        // (chance is monotone non-decreasing in every component) — a blind floor() would
        // admit unverified keeps below the frontier — but blind ceil alone could miss an
        // exactly-integer crossing (frontier at 20.0, λ-search converged to 20.01 → ceil
        // demands 21). The binary descent below fixes that by re-probing downwards.
        let mut floors: Vec<i64> = best.iter().map(|value| value.ceil() as i64).collect();
        // Per-component BINARY search for the minimal passing integer over
        // [domain floor, ceil(start)] with the other components fixed, in deterministic
        // subset order (O(log range) probes per component vs the old linear walk).
        // Monotonicity in each component makes the passing set a contiguous upper range,
        // so bisection is exact. The result is *a* verified minimal integer corner —
        // minimal per component given the others, in subset order — not the global
        // Pareto minimum; which corner is reached is (documented) search-path-dependent,
        // but every kept floor is probe-verified and one-below-it fails (or sits at the
        // domain floor, under which no real substat can exist — one minimal roll).
        for idx in 0..dims {
            let domain_floor = domains[idx].0.ceil() as i64;
            // Invariant: `high` always holds a PASSING value for this component (the
            // start vector passes via ceil-monotonicity of the verified λ probe).
            let mut low = domain_floor;
            let mut high = floors[idx];
            while low < high {
                let mid = low + (high - low) / 2; // < high, so progress is guaranteed
                floors[idx] = mid;
                let probe: Vec<f64> = floors.iter().map(|&floor| floor as f64).collect();
                if chance_for(&probe, scratch) >= threshold {
                    high = mid; // mid verified → tighten the passing upper bound
                } else {
                    low = mid + 1; // mid fails → the minimal integer sits above it
                }
            }
            floors[idx] = high; // minimal verified-passing integer for this component
        }
        profile_floors.push(floors);
    }
    Some(profile_floors)
}

// ─── pruning ─────────────────────────────────────────────────────────────────

// Corner A dominates corner B when both target the SAME (rank, rarity-run, level) cell
// and the same variant set, and every value floor of A is ≤ B's — any piece matching B
// then matches A too, so B is redundant. Rank/level are exact-match HSF gates and the
// rarity run maps onto fixed code sets, so corners on different cells never dominate.
fn watch_corner_dominates(a: &SafeguardWatchCornerOut, b: &SafeguardWatchCornerOut) -> bool {
    if a.rank != b.rank || a.rarities != b.rarities || a.level != b.level {
        return false;
    }
    if a.substats.len() != b.substats.len() {
        return false;
    }
    // Match B's floors by variant; a variant missing on A means the sets differ.
    a.substats.iter().all(|sub_a| {
        b.substats
            .iter()
            .find(|sub_b| sub_b.variant == sub_a.variant)
            .is_some_and(|sub_b| sub_a.min_value <= sub_b.min_value)
    })
}

// Drop duplicates and dominated corners; first-seen wins on exact ties.
fn prune_watch_corners(corners: Vec<SafeguardWatchCornerOut>) -> Vec<SafeguardWatchCornerOut> {
    let mut kept = Vec::<SafeguardWatchCornerOut>::new();
    for corner in corners {
        // Skip the incoming corner when an already-kept one dominates it (incl. duplicates).
        if kept.iter().any(|existing| watch_corner_dominates(existing, &corner)) {
            continue;
        }
        // Remove previously-kept corners the incoming one dominates.
        kept.retain(|existing| !watch_corner_dominates(&corner, existing));
        kept.push(corner);
    }
    kept
}

// ─── tests ───────────────────────────────────────────────────────────────────

#[cfg(test)]
mod improvement_watch_tests {
    use super::*;
    // Legacy scalar probe entries: the reference implementations the multi-boundary
    // production path is compared against (both are #[cfg(test)] in improvement_chance).
    use crate::safeguards::improvement_chance::{
        compute_synthetic_chance_for_scenarios, reduce_scenarios_for_synthetic,
    };
    use crate::safeguards::{ImprovementChanceThresholdIn, SafeguardWasmCountMode, SafeguardWasmEntryOut};
    use crate::{
        TestItemRaw, ARTIFACT_TYPE_BOOTS, SAFEGUARD_ACTIVATION_ANTICIPATE_IMPROVEMENTS, SAFEGUARD_REASON_BUCKET,
        STAT_VARIANT_ACC, STAT_VARIANT_CR, STAT_VARIANT_HP_PERCENT, STAT_VARIANT_RES, STAT_VARIANT_SPD,
    };

    const TEST_SET: i64 = 10;

    // Synthetic probe artifact factory shared by the test oracles (mirrors the
    // production template in probe_watch_context).
    fn make_probe_artifact(
        sample: &SafeguardWasmBucketSample,
        rank: i64,
        rarity: i64,
        level: i64,
        subset: &[i64],
        values: &[f64],
    ) -> SafeguardWasmArtifactIn {
        SafeguardWasmArtifactIn {
            id: Some(-1),
            slot: sample.slot,
            set: sample.set,
            rank,
            rarity,
            level,
            exact_level: Some(level),
            faction: sample.faction,
            main_stat: sample.main_stat,
            equipped_in_collection: false,
            equipped_in_vault: false,
            substats: subset
                .iter()
                .zip(values)
                .map(|(&variant, &value)| SafeguardWasmSubstatIn {
                    variant,
                    is_flat: safeguard_variant_to_sub(variant).1,
                    value,
                    rolls: None,
                })
                .collect(),
        }
    }

    // Scalar probe harness: runs the oracle-driven corner search against the legacy
    // single-boundary reduced scenarios (reference path for equivalence assertions).
    fn probe_floors_scalar(
        subset: &[i64],
        sample: &SafeguardWasmBucketSample,
        rank: i64,
        rarity: i64,
        level: i64,
        threshold: f64,
        scenarios: &[&UpgradeScenario],
    ) -> Option<Vec<Vec<i64>>> {
        let mut domains = Vec::<(f64, f64)>::with_capacity(subset.len());
        for &variant in subset {
            domains.push(resolve_watch_value_domain(rank, variant, level)?);
        }
        let mut memo: BTreeMap<StateKey, f64> = BTreeMap::new();
        probe_subset_profile_floors(
            &domains,
            threshold,
            &mut |values, memo| {
                let artifact = make_probe_artifact(sample, rank, rarity, level, subset, values);
                compute_synthetic_chance_for_scenarios(&artifact, scenarios, memo)
            },
            &mut memo,
        )
    }

    // Row factory: one boots challenger carrying a single SPD substat at the given value.
    fn make_row(id: i64, rank: i64, rarity: i64, level: i64, spd_value: f64) -> SafeguardCollectRowIn {
        SafeguardCollectRowIn {
            item: TestItemRaw {
                slot: ARTIFACT_TYPE_BOOTS,
                set: TEST_SET,
                rank,
                rarity,
                level,
                faction: None,
                main: Some(STAT_VARIANT_HP_PERCENT),
                // Fixture gear is never reworked; these tests do not exercise the Ore gate.
                reroll_count: None,
                sub_values: None,
                item_id: Some(id),
                preview_extras: None,
            },
            base_match_defined: false,
            base_match: None,
            artifact: SafeguardWasmArtifactIn {
                id: Some(id),
                slot: ARTIFACT_TYPE_BOOTS,
                set: TEST_SET,
                rank,
                rarity,
                level,
                exact_level: Some(level),
                faction: 0,
                main_stat: STAT_VARIANT_HP_PERCENT,
                equipped_in_collection: false,
                equipped_in_vault: false,
                substats: vec![SafeguardWasmSubstatIn {
                    variant: STAT_VARIANT_SPD,
                    is_flat: false,
                    value: spd_value,
                    rolls: None,
                }],
            },
        }
    }

    // Watch-rule factory: boots + SPD focus, rank 6 pinned, per-rule counting.
    // `rarities` parameterizes the combination's rarity axis for the merge tests.
    fn make_watch_rule(threshold: f64, rarities: Vec<i64>) -> SafeguardWasmRuleIn {
        SafeguardWasmRuleIn {
            id: Some("watch-rule".to_string()),
            name: Some("Watch".to_string()),
            combination: Some(SafeguardWasmCombination {
                slots: vec![ARTIFACT_TYPE_BOOTS],
                sets: vec![],
                meta_set_names: vec![],
                ranks: vec![6],
                rarities,
                main_stats: vec![],
                factions: vec![],
            }),
            required_count: Some(1),
            activation: Some(SAFEGUARD_ACTIVATION_ANTICIPATE_IMPROVEMENTS.to_string()),
            count_mode: Some(SafeguardWasmCountMode {
                per_rule: true,
                per_set: false,
                per_faction: false,
                per_main_stat: false,
                per_slot: false,
            }),
            ignore_previous_safeguards: None,
            ignore_equipped_in_collection: None,
            ignore_equipped_in_vault: None,
            substats: Some(vec![STAT_VARIANT_SPD]),
            substat_match: Some("1".to_string()),
            substat_weights: None,
            weight_main_stat_by_rank: None,
            main_stat_rank_weight_factor: None,
            improvement_chance_threshold: Some(ImprovementChanceThresholdIn::Array([
                threshold, threshold, threshold, threshold,
            ])),
            tags: None,
            // Test rules are flat, in no group.
            group: None,
            required_count_by_set: None,
        }
    }

    // Snapshot factory: one entry (ordinal 1) holding one zero-missing watch placeholder.
    fn make_snapshot(
        rule: &SafeguardWasmRuleIn,
        extra_placeholders: Vec<SafeguardWasmPlaceholderOut>,
    ) -> SafeguardWasmSnapshotOut {
        let combination = rule.combination.clone().unwrap_or_default();
        let sample = SafeguardWasmBucketSample {
            slot: ARTIFACT_TYPE_BOOTS,
            set: TEST_SET,
            faction: 0,
            main_stat: STAT_VARIANT_HP_PERCENT,
        };
        let mut placeholders = vec![SafeguardWasmPlaceholderOut {
            combination: combination.clone(),
            missing: 0,
            reason: SAFEGUARD_REASON_BUCKET.to_string(),
            substat_variants: Some(vec![STAT_VARIANT_SPD]),
            sample: Some(sample),
            watch_corners: None,
        }];
        placeholders.extend(extra_placeholders);
        SafeguardWasmSnapshotOut {
            placeholder_state_id: None,
            scanned_at: 0.0,
            entries: vec![SafeguardWasmEntryOut {
                hash: "watch-hash".to_string(),
                combination,
                rule_id: rule.id.clone(),
                rule_ordinal: Some(1),
                rule_activation: SAFEGUARD_ACTIVATION_ANTICIPATE_IMPROVEMENTS.to_string(),
                count_mode: SafeguardWasmCountMode {
                    per_rule: true,
                    per_set: false,
                    per_faction: false,
                    per_main_stat: false,
                    per_slot: false,
                },
                per_bucket_required_count: 1,
                buckets_tracked: 1,
                required_count: 1,
                current_count: 1,
                projected_count: 1,
                deficit: 0,
                covered_by_existing: true,
                item_keys: vec![],
                artifacts: vec![],
                placeholders,
                placeholder_count: 0,
                placeholder_fingerprint: String::new(),
                candidates: vec![],
            }],
        }
    }

    // Probe helper mirroring the corner probe artifact (SSOT chance recursion re-entry):
    // returns the chance a synthetic drop with the given explicit substat values has for
    // rule ordinal 1 in the corner's cell. Probes at the HIGHEST rarity of the corner's
    // run — the rarity the keep-biased component-min floors are guaranteed verified for.
    fn probe_corner_values(
        rules: &[SafeguardWasmRuleIn],
        rows: &[SafeguardCollectRowIn],
        corner: &SafeguardWatchCornerOut,
        values: &[f64],
    ) -> f64 {
        let prepared = prepare_upgrade_rules(rules);
        let (scenarios, _) = build_scenarios(rows, &prepared);
        let scenario_refs: Vec<&UpgradeScenario> = scenarios.iter().filter(|s| s.rule_order == 0).collect();
        let artifact = SafeguardWasmArtifactIn {
            id: Some(-1),
            slot: ARTIFACT_TYPE_BOOTS,
            set: TEST_SET,
            rank: corner.rank,
            rarity: *corner.rarities.last().expect("corner rarity run is never empty"),
            level: corner.level,
            exact_level: Some(corner.level),
            faction: 0,
            main_stat: STAT_VARIANT_HP_PERCENT,
            equipped_in_collection: false,
            equipped_in_vault: false,
            substats: corner
                .substats
                .iter()
                .zip(values)
                .map(|(sub, &value)| SafeguardWasmSubstatIn {
                    variant: sub.variant,
                    is_flat: safeguard_variant_to_sub(sub.variant).1,
                    value,
                    rolls: None,
                })
                .collect(),
        };
        // Fresh memo per call (valid: context is fixed within one call); the synthetic
        // variant keeps the verification gain model identical to production probing.
        let mut memo: BTreeMap<StateKey, f64> = BTreeMap::new();
        compute_synthetic_chance_for_scenarios(&artifact, &scenario_refs, &mut memo)
    }

    // Convenience wrapper: probe at the corner's own floors plus a uniform bump.
    fn probe_chance(
        rules: &[SafeguardWasmRuleIn],
        rows: &[SafeguardCollectRowIn],
        corner: &SafeguardWatchCornerOut,
        value_bump: f64,
    ) -> f64 {
        let values: Vec<f64> = corner.substats.iter().map(|sub| sub.min_value + value_bump).collect();
        probe_corner_values(rules, rows, corner, &values)
    }

    #[test]
    fn corners_pass_threshold_and_stay_monotone() {
        // One challenger at SPD 20, threshold 50, required 1: a fresh drop is selected
        // once it beats/ties the challenger. Every emitted corner is probe-verified AT
        // its exact integer floors (no rounding slack anymore), and raising any substat
        // value must never drop the chance below the bar (monotonicity sanity).
        let rules = vec![make_watch_rule(50.0, vec![5])];
        let rows = vec![make_row(1, 6, 5, 16, 20.0)];
        let mut snapshot = make_snapshot(&rules[0], vec![]);
        attach_watch_corners(&mut snapshot, &rules, &rows);
        let placeholder = snapshot.entries[0]
            .placeholders
            .first()
            .expect("viable watch placeholder must survive");
        let corners = placeholder
            .watch_corners
            .as_ref()
            .expect("surviving watch placeholder must carry corners");
        assert!(!corners.is_empty(), "at least one corner must exist");
        for corner in corners {
            assert_eq!(corner.rank, 6, "combination pins rank 6");
            assert_eq!(corner.rarities, vec![5], "combination pins rarity 5");
            // Integer floors are verified as-emitted: probe at bump 0 must pass.
            let at_floor = probe_chance(&rules, &rows, corner, 0.0);
            assert!(
                at_floor >= 50.0,
                "corner at level {} must clear the threshold at its exact floors (got {at_floor})",
                corner.level,
            );
            // Brute-force monotonicity: any value increase keeps the corner passing.
            for bump in [1.0, 5.0, 25.0] {
                let bumped = probe_chance(&rules, &rows, corner, bump);
                assert!(
                    bumped >= 50.0,
                    "raising corner values must keep the chance above the bar (level {}, bump {bump}, got {bumped})",
                    corner.level,
                );
            }
        }
        // Level-16 corners are deterministic: the frontier sits exactly at the challenger
        // tie point (SPD 20), and integerization must land on it exactly.
        let level16 = corners
            .iter()
            .find(|c| c.level == 16)
            .expect("level-16 corner expected");
        assert_eq!(
            level16.substats[0].min_value, 20.0,
            "level-16 corner floor must sit exactly at the integer challenger tie point",
        );
    }

    #[test]
    fn dominated_corners_are_pruned() {
        // Direct pruning semantics: dominance requires the SAME exact-pinned cell
        // (rank/rarity-run/level) and variant set, with every floor less-than-or-equal.
        let corner = |rank: i64, level: i64, variant: i64, value: f64| SafeguardWatchCornerOut {
            rank,
            rarities: vec![5],
            level,
            substats: vec![SafeguardWatchCornerSubstatOut {
                variant,
                min_value: value,
            }],
        };
        let pruned = prune_watch_corners(vec![
            corner(6, 8, STAT_VARIANT_SPD, 12.0), // dominated by the 10.0 twin below
            corner(6, 8, STAT_VARIANT_SPD, 10.0),
            corner(6, 8, STAT_VARIANT_SPD, 10.0), // exact duplicate → dropped
            corner(5, 8, STAT_VARIANT_SPD, 12.0), // different rank cell → kept
            corner(6, 4, STAT_VARIANT_SPD, 12.0), // different level cell → kept
            corner(6, 8, STAT_VARIANT_ACC, 12.0), // different variant set → kept
        ]);
        assert_eq!(pruned.len(), 4, "one survivor per cell/variant set");
        let spd_at_8: Vec<&SafeguardWatchCornerOut> = pruned
            .iter()
            .filter(|c| c.rank == 6 && c.level == 8 && c.substats[0].variant == STAT_VARIANT_SPD)
            .collect();
        assert_eq!(spd_at_8.len(), 1, "dominated + duplicate corners collapse to one");
        assert_eq!(spd_at_8[0].substats[0].min_value, 10.0, "the lowest floor survives");
        // Multi-substat dominance: all floors must be ≤ — a mixed pair is incomparable.
        let multi = |spd: f64, res: f64| SafeguardWatchCornerOut {
            rank: 6,
            rarities: vec![5],
            level: 0,
            substats: vec![
                SafeguardWatchCornerSubstatOut {
                    variant: STAT_VARIANT_SPD,
                    min_value: spd,
                },
                SafeguardWatchCornerSubstatOut {
                    variant: STAT_VARIANT_RES,
                    min_value: res,
                },
            ],
        };
        let incomparable = prune_watch_corners(vec![multi(10.0, 20.0), multi(12.0, 18.0)]);
        assert_eq!(incomparable.len(), 2, "mixed floors dominate in neither direction");
        let comparable = prune_watch_corners(vec![multi(10.0, 20.0), multi(12.0, 22.0)]);
        assert_eq!(comparable.len(), 1, "component-wise ≤ prunes the higher corner");
        assert_eq!(comparable[0].substats[0].min_value, 10.0);
    }

    #[test]
    fn subset_cap_keeps_highest_weight_subsets() {
        // Pool of 5 variants, size-2 subsets → C(5,2) = 10 candidates, capped at 8.
        // SPD carries weight 5.0 and CR weight 3.0: seven subsets contain a weighted
        // variant and outrank the three weight-1+1 pairs, so exactly two of those
        // lowest-priority pairs must be the ones dropped (the first survives by
        // stable enumeration order).
        let pool = vec![
            STAT_VARIANT_SPD,
            STAT_VARIANT_CR,
            STAT_VARIANT_ACC,
            STAT_VARIANT_RES,
            STAT_VARIANT_HP_PERCENT,
        ];
        let mut weights = BTreeMap::<i64, f64>::new();
        weights.insert(STAT_VARIANT_SPD, 5.0);
        weights.insert(STAT_VARIANT_CR, 3.0);
        // Explicit small cap (8) — the production WATCH_SUBSET_CAP knob currently sits at
        // merge-parity 70; the parameter keeps the truncation logic under real coverage.
        let subsets = rank_and_cap_subsets(safeguard_combinations(&pool, 2), &weights, 8);
        assert_eq!(subsets.len(), 8, "cap must bound the subset count");
        // Highest-priority subset first: SPD+CR (5.0 + 3.0 = 8.0).
        assert_eq!(subsets[0], vec![STAT_VARIANT_SPD, STAT_VARIANT_CR]);
        // Every SPD subset (priority ≥ 6.0) must survive the cap.
        let spd_count = subsets.iter().filter(|s| s.contains(&STAT_VARIANT_SPD)).count();
        assert_eq!(spd_count, 4, "all subsets holding the heaviest variant survive");
        // All seven weighted subsets survive; only ONE weight-1+1 pair fits the cap —
        // the stable-order first (ACC+RES) — the other two are exactly the dropped ones.
        let unweighted: Vec<&Vec<i64>> = subsets
            .iter()
            .filter(|s| !s.contains(&STAT_VARIANT_SPD) && !s.contains(&STAT_VARIANT_CR))
            .collect();
        assert_eq!(
            unweighted,
            vec![&vec![STAT_VARIANT_ACC, STAT_VARIANT_RES]],
            "the lowest-priority pairs are dropped first; stable order breaks their tie",
        );
        assert_eq!(
            unweighted[0],
            subsets.last().expect("cap output is non-empty"),
            "lowest priority sorts last"
        );
        // Equal-priority subsets keep their stable enumeration order (CR pairs enumerate
        // in pool order: ACC before RES before HP%).
        let cr_pairs: Vec<&Vec<i64>> = subsets
            .iter()
            .filter(|s| s.contains(&STAT_VARIANT_CR) && !s.contains(&STAT_VARIANT_SPD))
            .collect();
        assert_eq!(
            cr_pairs,
            vec![
                &vec![STAT_VARIANT_CR, STAT_VARIANT_ACC],
                &vec![STAT_VARIANT_CR, STAT_VARIANT_RES],
                &vec![STAT_VARIANT_CR, STAT_VARIANT_HP_PERCENT],
            ],
            "ties preserve the stable pool-order enumeration",
        );
    }

    #[test]
    fn corner_sort_orders_low_levels_then_high_rank_and_rarity() {
        // Deterministic output ordering (no truncation — full-precision watch net):
        // level ascending, then rank descending, then rarity descending. 5 levels ×
        // 3 ranks × 4 rarities = 60 corners fed in reverse order must all survive
        // and come back fully re-sorted.
        let mut corners = Vec::<SafeguardWatchCornerOut>::new();
        for &level in &[16i64, 12, 8, 4, 0] {
            for &rank in &[4i64, 5, 6] {
                for &rarity in &[3i64, 4, 5, 6] {
                    corners.push(SafeguardWatchCornerOut {
                        rank,
                        rarities: vec![rarity],
                        level,
                        substats: vec![SafeguardWatchCornerSubstatOut {
                            variant: STAT_VARIANT_SPD,
                            min_value: 10.0,
                        }],
                    });
                }
            }
        }
        let weights = BTreeMap::<i64, f64>::new();
        let sorted = sort_watch_corners(corners, &weights);
        assert_eq!(sorted.len(), 60, "sorting must never drop corners");
        // Deterministic head: lowest level first, then highest rank, then highest rarity.
        assert_eq!((sorted[0].level, sorted[0].rank, sorted[0].rarities[0]), (0, 6, 6));
        assert_eq!((sorted[1].level, sorted[1].rank, sorted[1].rarities[0]), (0, 6, 5));
        // Rank descends before rarity within a level block (rank 5 starts after 4 rarities).
        assert_eq!((sorted[4].level, sorted[4].rank, sorted[4].rarities[0]), (0, 5, 6));
        // Level ascends across blocks: the second block (indices 12..) is level 4,
        // and the final block (indices 48..) is the level-16 tail.
        assert_eq!(sorted[12].level, 4);
        assert_eq!(sorted[48].level, 16);
        // Subset-priority tie-break: with equal cells, the heavier variant set sorts first.
        let mut spd_weights = BTreeMap::<i64, f64>::new();
        spd_weights.insert(STAT_VARIANT_SPD, 5.0);
        let cell = |variant: i64| SafeguardWatchCornerOut {
            rank: 6,
            rarities: vec![6],
            level: 0,
            substats: vec![SafeguardWatchCornerSubstatOut {
                variant,
                min_value: 10.0,
            }],
        };
        let tied = sort_watch_corners(vec![cell(STAT_VARIANT_ACC), cell(STAT_VARIANT_SPD)], &spd_weights);
        assert_eq!(
            tied[0].substats[0].variant, STAT_VARIANT_SPD,
            "equal cells order by descending subset weight priority",
        );
    }

    #[test]
    fn unreachable_threshold_removes_placeholder_but_keeps_deficit_ones() {
        // An overwhelming challenger (SPD 500 projected) makes even all-maximum probes
        // fail the bar → the zero-missing placeholder must be REMOVED (sell normally),
        // while a deficit (missing > 0) placeholder in the same entry stays untouched.
        let rules = vec![make_watch_rule(50.0, vec![5])];
        let rows = vec![make_row(1, 6, 5, 16, 500.0)];
        let deficit_placeholder = SafeguardWasmPlaceholderOut {
            combination: rules[0].combination.clone().unwrap_or_default(),
            missing: 2,
            reason: SAFEGUARD_REASON_BUCKET.to_string(),
            substat_variants: Some(vec![STAT_VARIANT_SPD]),
            sample: None,
            watch_corners: None,
        };
        let mut snapshot = make_snapshot(&rules[0], vec![deficit_placeholder]);
        attach_watch_corners(&mut snapshot, &rules, &rows);
        let placeholders = &snapshot.entries[0].placeholders;
        assert_eq!(placeholders.len(), 1, "only the deficit placeholder may survive");
        assert_eq!(
            placeholders[0].missing, 2,
            "deficit placeholders pass through untouched"
        );
        assert!(
            placeholders[0].watch_corners.is_none(),
            "deficit placeholders never gain corners"
        );
    }

    // Brute-force minimal integer SPD floor for a (rank, rarity, level) probe cell:
    // linear scan upward over the integer domain, returning the first passing value.
    // Ground truth for the greedy-descent verification below (single-substat subset,
    // so per-component descent and the global minimum coincide).
    fn brute_force_min_integer_floor(
        rules: &[SafeguardWasmRuleIn],
        rows: &[SafeguardCollectRowIn],
        rank: i64,
        rarity: i64,
        level: i64,
        threshold: f64,
    ) -> Option<i64> {
        let (lo, hi) = resolve_watch_value_domain(rank, STAT_VARIANT_SPD, level)?;
        let probe_corner = |value: i64| SafeguardWatchCornerOut {
            rank,
            rarities: vec![rarity],
            level,
            substats: vec![SafeguardWatchCornerSubstatOut {
                variant: STAT_VARIANT_SPD,
                min_value: value as f64,
            }],
        };
        ((lo.ceil() as i64)..=(hi as i64))
            .find(|&value| probe_chance(rules, rows, &probe_corner(value), 0.0) >= threshold)
    }

    #[test]
    fn corner_floors_are_integers_matching_brute_force_minimum() {
        // Integerization: every emitted min_value must be a whole number, and on this
        // single-substat fixture the greedy descent must land exactly on the brute-force
        // minimal passing integer for each probed level.
        let rules = vec![make_watch_rule(50.0, vec![5])];
        let rows = vec![make_row(1, 6, 5, 16, 20.0)];
        let mut snapshot = make_snapshot(&rules[0], vec![]);
        attach_watch_corners(&mut snapshot, &rules, &rows);
        let corners = snapshot.entries[0].placeholders[0]
            .watch_corners
            .clone()
            .expect("corners expected");
        for corner in &corners {
            for sub in &corner.substats {
                assert_eq!(
                    sub.min_value.fract(),
                    0.0,
                    "all corner floors must be whole numbers (level {}, got {})",
                    corner.level,
                    sub.min_value,
                );
            }
            // Descent result must equal the brute-force minimal integer for the cell.
            let expected = brute_force_min_integer_floor(&rules, &rows, corner.rank, 5, corner.level, 50.0)
                .expect("brute force must find a passing integer where a corner exists");
            assert_eq!(
                corner.substats[0].min_value, expected as f64,
                "greedy descent must match brute-force minimum (level {})",
                corner.level,
            );
        }
        // The deterministic level-16 cell: challenger tie point at exactly 20.
        let level16 = corners
            .iter()
            .find(|c| c.level == 16)
            .expect("level-16 corner expected");
        assert_eq!(level16.substats[0].min_value, 20.0);
    }

    #[test]
    fn corners_are_verified_minimal_integers_per_component() {
        // Two-substat rule (SPD+RES, min-count 2): the multi-axis case where binary
        // descent's per-component minimality is non-trivial. Post-conditions asserted on
        // EVERY corner: whole-number floors, the corner itself passes the threshold, and
        // decrementing any single component by 1 (others fixed) FAILS the probe — unless
        // that component already sits at its domain floor (one minimal roll), below which
        // no real substat can exist. Single-rarity fixture on purpose: keep-biased
        // rarity-run merging may deliberately place merged floors below any single
        // rarity's frontier, which would void the per-component decrement assertion.
        let mut two_sub_rule = make_watch_rule(50.0, vec![5]);
        two_sub_rule.substats = Some(vec![STAT_VARIANT_SPD, STAT_VARIANT_RES]);
        two_sub_rule.substat_match = Some("2".to_string());
        let rules = vec![two_sub_rule];
        // Challenger carries BOTH focus substats so it matches the min-count-2 gate.
        let mut challenger = make_row(1, 6, 5, 16, 20.0);
        challenger.artifact.substats.push(SafeguardWasmSubstatIn {
            variant: STAT_VARIANT_RES,
            is_flat: false,
            value: 30.0,
            rolls: None,
        });
        let rows = vec![challenger];
        let mut snapshot = make_snapshot(&rules[0], vec![]);
        // Let the probe pool fall back to the rule's full two-substat selection.
        snapshot.entries[0].placeholders[0].substat_variants = None;
        attach_watch_corners(&mut snapshot, &rules, &rows);
        let corners = snapshot.entries[0].placeholders[0]
            .watch_corners
            .clone()
            .expect("two-substat fixture must produce corners");
        assert!(!corners.is_empty());
        for corner in &corners {
            assert_eq!(corner.substats.len(), 2, "min-count 2 emits two-substat corners");
            let values: Vec<f64> = corner.substats.iter().map(|sub| sub.min_value).collect();
            for value in &values {
                assert_eq!(value.fract(), 0.0, "corner floors must be whole numbers");
            }
            // The corner is probe-verified exactly as emitted.
            let at_floor = probe_corner_values(&rules, &rows, corner, &values);
            assert!(
                at_floor >= 50.0,
                "corner (level {}) must pass at its exact floors (got {at_floor})",
                corner.level,
            );
            // Per-component minimality: one integer lower on any axis breaks the pass.
            for idx in 0..values.len() {
                let variant = corner.substats[idx].variant;
                let (domain_lo, _) = resolve_watch_value_domain(corner.rank, variant, corner.level)
                    .expect("probed variants always have roll data");
                if values[idx] <= domain_lo.ceil() {
                    // Descent never goes below one minimal roll — nothing to assert.
                    continue;
                }
                let mut lowered = values.clone();
                lowered[idx] -= 1.0;
                let below = probe_corner_values(&rules, &rows, corner, &lowered);
                assert!(
                    below < 50.0,
                    "lowering component {idx} (variant {variant}) by 1 must fail at level {} (got {below})",
                    corner.level,
                );
            }
        }
    }

    #[test]
    fn coarser_boundary_quantum_never_raises_floors_or_lowers_chance() {
        // Keep-bias direction, end to end on a d=1 fixture (single substat → the probed
        // floor is the unique minimal passing integer, so component-wise comparison is
        // rigorous): a coarser quantum floors the boundary, which can only RAISE probe
        // chances and LOWER (or keep) every corner floor — never the other direction.
        let rules = vec![make_watch_rule(50.0, vec![5])];
        let prepared = prepare_upgrade_rules(&rules);
        // Boundary score deliberately off-grid so coarse quanta actually floor it.
        let rows = vec![make_row(1, 6, 5, 16, 20.7)];
        let (scenarios, _) = build_scenarios(&rows, &prepared);
        let refs: Vec<&UpgradeScenario> = scenarios.iter().collect();
        let sample = SafeguardWasmBucketSample {
            slot: ARTIFACT_TYPE_BOOTS,
            set: TEST_SET,
            faction: 0,
            main_stat: STAT_VARIANT_HP_PERCENT,
        };
        let subset = vec![STAT_VARIANT_SPD];
        for &quantum in &[0.1f64, 0.5, 2.0] {
            let (exact, _) = reduce_scenarios_for_synthetic(
                &refs,
                sample.slot,
                sample.set,
                sample.faction,
                sample.main_stat,
                6,
                0.0,
            );
            let (coarse, _) = reduce_scenarios_for_synthetic(
                &refs,
                sample.slot,
                sample.set,
                sample.faction,
                sample.main_stat,
                6,
                quantum,
            );
            let exact_refs: Vec<&UpgradeScenario> = exact.iter().collect();
            let coarse_refs: Vec<&UpgradeScenario> = coarse.iter().collect();
            for &level in &WATCH_LEVELS {
                // Chance never decreases under a floored boundary (selection superset).
                for value in [6.0, 12.0, 18.0, 24.0] {
                    let artifact = SafeguardWasmArtifactIn {
                        id: Some(-1),
                        slot: sample.slot,
                        set: sample.set,
                        rank: 6,
                        rarity: 5,
                        level,
                        exact_level: Some(level),
                        faction: sample.faction,
                        main_stat: sample.main_stat,
                        equipped_in_collection: false,
                        equipped_in_vault: false,
                        substats: vec![SafeguardWasmSubstatIn {
                            variant: STAT_VARIANT_SPD,
                            is_flat: false,
                            value,
                            rolls: None,
                        }],
                    };
                    let mut memo_a: BTreeMap<StateKey, f64> = BTreeMap::new();
                    let mut memo_b: BTreeMap<StateKey, f64> = BTreeMap::new();
                    let chance_exact = compute_synthetic_chance_for_scenarios(&artifact, &exact_refs, &mut memo_a);
                    let chance_coarse = compute_synthetic_chance_for_scenarios(&artifact, &coarse_refs, &mut memo_b);
                    assert!(
                        chance_coarse >= chance_exact,
                        "quantum {quantum} must never lower a chance (level {level}, value {value}: {chance_coarse} < {chance_exact})",
                    );
                }
                // Corner floors never rise under a coarser quantum.
                let floors_exact = probe_floors_scalar(&subset, &sample, 6, 5, level, 50.0, &exact_refs);
                let floors_coarse = probe_floors_scalar(&subset, &sample, 6, 5, level, 50.0, &coarse_refs);
                match (floors_exact, floors_coarse) {
                    // Exact-unreachable cells may stay unreachable or open up under the
                    // floored boundary — both are keep-safe; nothing to compare.
                    (None, _) => {}
                    (Some(exact_floors), coarse) => {
                        let coarse_floors = coarse.expect("a coarser quantum must never close a reachable cell");
                        for (exact_profile, coarse_profile) in exact_floors.iter().zip(&coarse_floors) {
                            for (exact_floor, coarse_floor) in exact_profile.iter().zip(coarse_profile) {
                                assert!(
                                    coarse_floor <= exact_floor,
                                    "quantum {quantum} raised a floor at level {level} ({coarse_floor} > {exact_floor})",
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    // Plan → probe → assemble harness over explicit per-bucket scenario sets sharing one
    // contexts map — the direct pipeline surface for cross-bucket sharing assertions.
    // Returns (corners per bucket, total interned boundary vectors, total probe results).
    fn run_watch_pipeline<'a>(
        rule: &SafeguardWasmRuleIn,
        placeholder: &SafeguardWasmPlaceholderOut,
        scenario_sets: &'a [Vec<&'a UpgradeScenario>],
        thresholds: &[f64; 4],
    ) -> (Vec<Vec<SafeguardWatchCornerOut>>, usize, usize) {
        let combination = rule.combination.clone().unwrap_or_default();
        let mut contexts: BTreeMap<WatchContextKey, WatchContext<'a>> = BTreeMap::new();
        let plans: Vec<PlaceholderPlan> = scenario_sets
            .iter()
            .enumerate()
            .map(|(idx, refs)| {
                plan_watch_placeholder(
                    0,
                    idx,
                    rule,
                    1,
                    &combination,
                    placeholder,
                    refs,
                    thresholds,
                    &mut contexts,
                )
            })
            .collect();
        let mut memo: BTreeMap<StateKey, Vec<f64>> = BTreeMap::new();
        for (key, context) in contexts.iter_mut() {
            probe_watch_context(*key, context, &mut memo);
        }
        let corners = plans
            .iter()
            .map(|plan| assemble_watch_corners(plan, &contexts))
            .collect();
        let boundary_vecs = contexts.values().map(|c| c.boundary_vecs.len()).sum();
        let probed = contexts.values().map(|c| c.results.len()).sum();
        (corners, boundary_vecs, probed)
    }

    #[test]
    fn boundary_indices_collapse_equal_boundaries_only() {
        // Cross-bucket sharing keys on the BOUNDARY challenger, not the full list: with
        // required 1 the boundary is the strongest challenger, so pool [20], pool
        // [20, 15] (the 15 lies strictly inside the boundary's beats-region) and an
        // exact repeat of pool [20] all intern to ONE boundary index; pool [25] adds a
        // second index with its own probes and higher floors.
        let rules = vec![make_watch_rule(50.0, vec![5])];
        let thresholds = [50.0, 50.0, 50.0, 50.0];
        let placeholder = make_snapshot(&rules[0], vec![]).entries[0].placeholders[0].clone();
        let prepared = prepare_upgrade_rules(&rules);
        let rows_a = vec![make_row(1, 6, 5, 16, 20.0)];
        let rows_b = vec![make_row(1, 6, 5, 16, 20.0), make_row(2, 6, 5, 16, 15.0)];
        let rows_d = vec![make_row(3, 6, 5, 16, 25.0)];
        let (scenarios_a, _) = build_scenarios(&rows_a, &prepared);
        let (scenarios_b, _) = build_scenarios(&rows_b, &prepared);
        let (scenarios_d, _) = build_scenarios(&rows_d, &prepared);
        let sets: Vec<Vec<&UpgradeScenario>> = vec![
            scenarios_a.iter().collect(),
            scenarios_b.iter().collect(),
            scenarios_a.iter().collect(),
            scenarios_d.iter().collect(),
        ];
        let (corners, boundary_vecs, probed) = run_watch_pipeline(&rules[0], &placeholder, &sets, &thresholds);
        assert_eq!(
            boundary_vecs, 2,
            "[20], [20,15] and the repeat share one boundary index; [25] adds the second",
        );
        // The fixture pins rank 6, rarity 5 and a single SPD subset → 5 level cells per
        // boundary index; sharing means exactly 2 × 5 probe results, not 4 × 5.
        assert_eq!(probed, 10, "shared indices must not multiply probe results");
        assert!(!corners[0].is_empty(), "fixture must produce corners");
        assert_eq!(corners[0], corners[1], "equal boundaries must yield identical corners");
        assert_eq!(corners[0], corners[2], "identical buckets must yield identical corners");
        // Deterministic level-16 tie points: 20 for the shared boundary, 25 for the new.
        let tie_16 = |list: &Vec<SafeguardWatchCornerOut>| {
            list.iter()
                .find(|c| c.level == 16)
                .expect("level-16 corner expected")
                .substats[0]
                .min_value
        };
        assert_eq!(tie_16(&corners[0]), 20.0);
        assert_eq!(tie_16(&corners[3]), 25.0);
    }

    #[test]
    fn shared_context_probes_match_isolated_runs_exactly() {
        // Bit-exactness of the multi-boundary probe path: buckets with DIFFERENT
        // boundaries planned into one shared context must get exactly the corners an
        // isolated single-bucket run produces — the vector lanes may share traversals
        // but never leak across indices. Two rarities exercise the merge path too.
        let rules = vec![make_watch_rule(50.0, vec![4, 5])];
        let thresholds = [50.0, 50.0, 50.0, 50.0];
        let placeholder = make_snapshot(&rules[0], vec![]).entries[0].placeholders[0].clone();
        let prepared = prepare_upgrade_rules(&rules);
        let pools: Vec<Vec<SafeguardCollectRowIn>> = vec![
            vec![make_row(1, 6, 5, 16, 20.0)],
            vec![make_row(2, 6, 5, 16, 25.0)],
            vec![make_row(3, 6, 5, 16, 20.7)],
        ];
        let scenario_lists: Vec<Vec<UpgradeScenario>> =
            pools.iter().map(|rows| build_scenarios(rows, &prepared).0).collect();
        let sets: Vec<Vec<&UpgradeScenario>> = scenario_lists.iter().map(|list| list.iter().collect()).collect();
        // Shared run: all three buckets in one contexts map.
        let (shared, boundary_vecs, _) = run_watch_pipeline(&rules[0], &placeholder, &sets, &thresholds);
        assert_eq!(boundary_vecs, 3, "three distinct boundaries expected");
        // Isolated runs: one bucket per pipeline.
        for (idx, set) in sets.iter().enumerate() {
            let single = vec![set.clone()];
            let (isolated, _, _) = run_watch_pipeline(&rules[0], &placeholder, &single, &thresholds);
            assert_eq!(
                shared[idx], isolated[0],
                "bucket {idx} corners must be identical to its isolated run",
            );
        }
    }

    #[test]
    fn identical_vector_rarity_merge_is_lossless() {
        // Rarities 5 and 6 share an empty addition schedule, so their frontiers coincide
        // at EVERY level: the per-rarity corners merge losslessly into one [5, 6] run
        // with unchanged floors (level-16 tie point stays exactly 20).
        let rules = vec![make_watch_rule(50.0, vec![5, 6])];
        let rows = vec![make_row(1, 6, 5, 16, 20.0)];
        let mut snapshot = make_snapshot(&rules[0], vec![]);
        attach_watch_corners(&mut snapshot, &rules, &rows);
        let corners = snapshot.entries[0].placeholders[0]
            .watch_corners
            .clone()
            .expect("corners expected");
        assert!(!corners.is_empty(), "at least one merged corner must exist");
        assert!(
            corners.iter().all(|c| c.rarities == vec![5, 6]),
            "identical per-rarity vectors must merge into the full contiguous run",
        );
        let level16 = corners
            .iter()
            .find(|c| c.level == 16)
            .expect("level-16 corner expected");
        assert_eq!(
            level16.substats[0].min_value, 20.0,
            "lossless merge must not alter the shared floor",
        );
    }

    #[test]
    fn keep_biased_merge_takes_component_minimum() {
        // Direct merge semantics. Rarity 4's frontier (24) sits above rarity 5/6's (20):
        // keep-biased merges the whole contiguous run to the component-wise minimum,
        // while a rarity gap must always split runs regardless of the flag.
        let merged = merge_rarity_runs(vec![(4, vec![24]), (5, vec![20]), (6, vec![20])], true);
        assert_eq!(
            merged,
            vec![(vec![4, 5, 6], vec![20])],
            "keep-biased merge collapses the contiguous run onto the component-wise min",
        );
        // Component-wise: mixed vectors take the min per component, not per vector.
        let mixed = merge_rarity_runs(vec![(4, vec![24, 10]), (5, vec![20, 12])], true);
        assert_eq!(mixed, vec![(vec![4, 5], vec![20, 10])]);
        // Non-contiguous rarity axes never merge across the gap (rarity 4 not selected).
        let gapped = merge_rarity_runs(vec![(3, vec![24]), (5, vec![20])], true);
        assert_eq!(gapped, vec![(vec![3], vec![24]), (vec![5], vec![20])]);
    }

    #[test]
    fn lossless_only_flag_keeps_differing_rarity_vectors_separate() {
        // Fallback switch (WATCH_RARITY_MERGE_KEEP_BIASED = false path): differing
        // vectors split the run; identical contiguous tails still merge losslessly.
        let runs = merge_rarity_runs(vec![(4, vec![24]), (5, vec![20]), (6, vec![20])], false);
        assert_eq!(
            runs,
            vec![(vec![4], vec![24]), (vec![5, 6], vec![20])],
            "lossless mode only merges identical vectors; differing rarity 4 stays separate",
        );
    }
}
