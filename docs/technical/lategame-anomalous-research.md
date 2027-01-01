# Keeping or selling anomalous accessories in the lategame preset (open)

**Status: open, nothing of this is in the preset.** `presets/lategame.sfc` keeps every anomalous ring,
amulet and banner of 5★ and 6★ through one recipe (`Anomalous`). The goal is to tell good pieces from
bad ones. Two approaches were built and tested in full and then not adopted. This page holds what was
learned. How the stats themselves work is in [Anomalous Accessories](anomalous-accessories.md).

## What an anomalous roll is worth

One 6★ roll is always 1.5% (5★: 1.25%), and a line can take up to 4 upgrades (quad roll: 5 rolls, 7.5%).

- "+" lines multiply the damage dealt: `(1 + sum of + lines)`.
- "-" lines divide the damage taken: a gain of `1 / (1 - sum of - lines)`.
- PvE, Boss and DNG lines are assumed to add up in a fight where all apply. PvP lines count only in PvP.
- **Not measured on a live hit:** that these lines are a multiplier of their own, and that they add up.
  Both follow from the game's damage chain. Everything below depends on them.

An ATK% roll adds a share of the champion's BASE ATK, while an anomalous roll multiplies everything.
The more total ATK a champion already has, the less the ATK% roll gives. An average 6★ ATK% roll is 6%:

`one anomalous roll = (total stat / base stat) / 4 average % rolls`

So both are equal at a total of 4x the base stat. Below that ATK% is better, above it the anomalous roll.
Worn gear usually reaches 3x to 4x, optimized damage builds 4.3x to 4.9x. The same holds for DEF% and HP%
when the damage runs on that stat.

### Worth of each stat, in 6★ anomalous rolls

Every number is `ln(gain of the stat) / ln(gain of one 1.5% roll)`.

| | ATK damage | DEF damage | HP damage | Tank HP | Tank DEF |
|---|---|---|---|---|---|
| Full % roll | 1.25 | 1.25 | 1.25 | 1.55 | 0.95 |
| Full flat roll | 0.35 | 0.4 | 0.45 | 0.65 | 0.35 |
| Main stat, ring or amulet | 3.2 | 3.3 | 3.2 | 4.5 | 2.7 |
| Main stat, banner | 4.8 | 5 | 4.8 | 6.6 | 3.9 |
| CDMG% amulet | 7.8 | 7.8 | 7.8 | 0 | 0 |

Assumptions behind the table:

- Base stats are medians over the 970 Rare to Mythical champions of the game's Index, fully ascended:
  1,443 ATK, 1,376 DEF and 22,133 HP for damage; 19,325 HP and 1,255 DEF for tanks.
- Damage champions reach 3.74x their base stat and 225% CDMG. Tanks reach 3x HP and 3.4x DEF.
- Share of damage that passes DEF: `1 - 0.85 * (1 - e^(-2 * DEF / 3000))`.
- ACC, RES and SPD have no value in this table, which is a real weakness (see below).

Is CDMG% ever worse than a quad roll on PvP+? An ATK amulet with the quad roll is worth 3.2 + 5 = 8.2, a
CDMG% amulet without any useful line 7.8. One PvP+ roll on the CDMG% amulet (8.8) puts it ahead again.

## What was checked

- **Against the Index:** safeguards with these weights pick the exact best piece for 97-98% of damage
  champions and lose 0.04% on average otherwise. Tanks: 87%, 0.14%. Tanks that stack HP fit worst (59%, 0.9%).
- **Base stats of the champions people really use** are higher than these medians, DEF most of all (up to
  about 10%). The picks stay practically the same. "Top third of the epics" as a reference is too low.
- **What played accounts wear:** nearly every damage champion has a CDMG% amulet, and most have a ring with
  their own damage stat. Banners are split between that stat and ACC or RES. Supports are used
  most, with ACC or RES banners and HP or DEF rings. Anomalous pieces were hardly worn at all.

## Approaches tried and not adopted

1. **Points per piece.** The point values had no proof behind them.
2. **Recipes that count rolls like on a normal piece.** On rings and banners each anomalous roll counts like
   one ATK%, DEF% or HP% roll; a piece needs 4 fitting rolls in total (5 for the strict tier), 5 or 6 on
   anomalous lines alone when the main stat does not fit. Amulets need 1 line on a fitting main stat, 3 or 4
   rolls otherwise. It worked, but sold few pieces and needed about 90 extra recipes.
3. **Safeguards for the best accessory** per slot and faction, for ATK, DEF and HP damage and for tanks, each
   for PvP and for PvE. Normal and anomalous pieces compete for the same place. It worked as calculated,
   at the price of 8 groups and a long list of weights that is hard to follow.

## Problems any new attempt has to solve

- **Is the value of a piece its damage alone?** The picks above ignore ACC, RES and SPD. An ACC banner with
  good anomalous rolls loses to every ATK, DEF or HP banner, although many champions wear ACC banners.
- **Keep it explainable.** The rule should be sayable in one sentence of game words (main stat, substat,
  quad roll) and should stay a small addition to the preset.
- **Measure one hit** with and without a "+" line first. It would confirm or correct the base assumption.

## Traps when building it

- A recipe cannot state "N rolls in total". It takes one recipe per number of lines (k lines, N-k upgrades),
  plus copies for 5★ and 6★, because a `≥ 5★` recipe uses the 5★ roll values and three good 6★ rolls pass
  for four. Counting ordinary stats in every case leads to thousands of rules and slows the app down.
- Unfinished pieces need `earlyKeepMode: "late"`. Loading a recipe without roll requirements drops that
  mode, so an override raising 0 upgrades to 1 has to write `keep=late` too.
- The strictness options (`rolls_22`, `rolls_32`, `rolls_33`) select by `minrolls=` and `minsubstats=` alone.
  New recipes need to be excluded there by tag.
- A safeguard has one main-stat factor. Different main-stat worths need a group whose members share
  substats, weights and count, and differ only in that factor.
- A safeguard does not rank a piece without any substat it weighs, whatever its main stat.
- Safeguard scores add the average glyph to classic stats but never to anomalous ones.
- A change to the questions or markers in the note also changes the pins in
  `lategame-preset-overrides`, `overrides-parse-golden` and `overrides-serializer-roundtrip`.
