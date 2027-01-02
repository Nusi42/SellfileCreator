# Lategame Preset — Safeguard Design

Design rules for the safeguard weighting, naming, tagging, and override wiring in
[`presets/lategame.sfc`](../../presets/lategame.sfc). Read together with
[Application Behavior → Safeguards State](app-behavior.md#safeguards-state) (scoring
formula) and the SFC Global Note override DSL docs in the same file.

## Weight invariants (the design SSOT)

Safeguard substat weights are *derived*, not hand-tuned. Three rank-order invariants,
checked per rule (rank-for-rank; the main-stat rank bonus sits on top):

1. **SPD with 2 rolls outranks any SPD-less piece.**
2. **SPD with 1 roll is beatable, but only by a genuinely good core piece** (good
   CR%/CDMG% rolls in damage rules; good HP%/DEF%/RES rolls in survivability rules).
3. **Everything else is a tie-breaker** — must not overturn a core-stat difference.

Per-substat score = `weight × (entry + rolls + glyph-potential)`, normalized to the 6★
per-roll max (`substatNormalizedContribution`). Average effective units:

| Substat | Presence | Per roll |
|---|---|---|
| SPD | ≈ 1.8 | 0.92 |
| ACC / RES | ≈ 1.8 | 0.88 |
| HP% / ATK% / DEF% | ≈ 1.6 | 0.86 |
| **CR% / CDMG%** (no glyph term) | **≈ 0.86** | 0.86 |

Consequences: invariant 1 forces `w_SPD ≈ 2× the heaviest non-SPD weight`; crit weights
*look* higher than they act on presence — compress the glyphable tie-breakers rather
than inflating crit. **SPD is anchored at 2.0** in every rule where it is weighted: that
keeps each family's core weights in the 0.7–1.3 band the `mainStatRankWeightFactor` of
4.5 is tuned against (6★-over-5★ gap ≈ 0.5–0.85 points). Family ladders (weight 1.0 is
stored implicitly — the loader strips defaults):

| Family | Ladder |
|---|---|
| Damage | SPD 2, CR 1.0, CDMG 0.9, HP%/ATK%/DEF% 0.4, ACC 0.2, RES 0.1 |
| Survivability / Utility-RES | SPD 2, HP% 0.8, DEF% 0.7, RES 0.7 |
| Utility (crit rows) | SPD 2, CR/CDMG 0.9, ACC + fillers 0.4 |
| Crit Shield | SPD 2, CR 1.0, ACC/RES 0.2, HP%/DEF% 0.4 |
| Debuffer | SPD 2, ACC 1.1 |
| Banner %-main | SPD 2, own-% 0.6 |
| Catch-all | SPD 2, CR/CDMG 0.6, fillers 0.25, ACC/RES 0.1 |

Deliberate exceptions: the No-Speed damage rules invert (filler > 1, CR% 0.1 as a pure
tie-breaker on the CDMG gloves); the slow-debuffer rules are ACC-first; the
`Bomber - No Speed` pair exists twice on purpose (substat-priority vs main-stat-priority
protection); each %-main banner has a "stat-stick" twin with the inverse ranking
(own-% 2, SPD 0.6); the RES/ACC-main `Speed Banner` pair requires only **1** matching
substat.

## Naming convention (mirrors the recipe names)

Grammar: `<prefix> <Role>[ - <Scope>][ (<Variant>)]`. RSL Helper shows the FIRST
matching rule's name on gear, and the gear card already displays slot, set, main stat,
and substats — names only add role + tier.

- Prefix: `Protect: ` for keep rules, `Unique: ` for coverage floors.
- Dash suffix = tier/scope: `- No Speed` and `- Across Sets`. The latter covers two
  shapes: artifact fallbacks keep their sibling's set/metaset filter and only pool the
  per-set quota, while accessory tiers (and the truly-any-set artifact copies) have an
  empty set+metaset filter. Every accessory rule with an empty filter
  carries the suffix, including fixed-count ones. (`- Across Sets` is deliberately NOT
  the recipes' `- Any Set`, which means an empty set filter.)
- `- No Speed` only on artifact rules: banners rank SPD like any banner, and amulets
  cannot roll SPD, so the suffix would mark nothing on accessories.
- Parens = a short set/stat variant only: `(Merciless)`, `(RES)`,
  `(HP%/ATK%/DEF%)` — never scope words, never doubled, and only where the stat deviates
  from the slot's norm (%-main GAUNTLETS deviate from the CDMG% norm; chest/boots cannot
  roll CDMG% mains, so their siblings stay plain). One exception: a group's fallback member
  names the stat it ranks plus ` - Fallback` (`Protect: % Ring (ATK% - Fallback)`), because it
  keeps gear whose main is NOT that stat and a bare `(ATK%)` reads as an ATK ring without ATK.
- **No artifact slot/row words** and **no ranking words** (`Best`): the piece shows its
  slot, and every safeguard keeps the best N by definition. Same-role variants share one
  name (e.g. `Protect: Damage` ×6) — first-match display makes that the right caption.
- Accessory rules DO keep `Ring`/`Amulet`/`Banner` (recipes use the accessory slot as
  the role word).

## Tag conventions (drive the Note's dynamic overrides)

- Every rule carries one **family tag** (`spd`, `speed_set`, `debuffer`, `slowdebuffer`,
  `bomber`, `damage`, `crit_shield`, `survivability`, `utility`,
  `catchrest`, `accessory`, `unique`, `fw_coverage`); accessory members of an artifact-named
  family add the **`accessory` axis tag** (`spd`+`accessory` = SPD banners, `unique`+`accessory` = the `Unique:`
  accessory floors). There are deliberately NO sub-family
  tags — selectors combine tags: `q_bk3r8j` targets `speed_set or tag=spd and not
  tag=accessory`, `q_ta25kl` `spd and tag=accessory`. Selector chains are flat
  and LEFT-ASSOCIATIVE (`a or b and not c` ≡ `(a OR b) AND NOT c`). **The trap: every
  new block targeting `spd` MUST qualify the accessory axis**, or it
  silently reaches into the other domain.
- **Count scaling is a generic factor-tag scheme**: a rule scales against its family's
  slider iff it carries a factor tag — `divN` (`count=$value/N`, `div1` = full value) or
  the additive `plusN` (`count=$value+N`, for ladders that aren't proportional, e.g. the
  `Unique:` floors' rings/amulets/banners at value / +1 / +2 on `min_unique_pieces`). Slider blocks select
  `@tag=<family> and tag=<factor>`, one block per factor present. A rule opts OUT of its
  family slider simply by not carrying a factor tag — e.g. the any-set Bomber Amulet is
  fixed count 1, untouched by `min_acc_pieces`. Don't "fix" such a missing tag.
- **Every factor block mirrors its count write with `group.count` at the same scale**:
  `{ count=$value/8 group.count=$value/8 }`. This is a live write on the grouped utility damage
  families and a no-op elsewhere (`group.*` does nothing on an ungrouped rule), which doubles as
  forward-compat wiring so a group formed later out of ANY family is driven by its slider the
  moment it exists. Same
  expression, not `$value`: a group seeds from the MIN of its members' counts, so `div8` members
  promise `$value/8` and their group must too (`$value` would silently 8× it). Blocks apply in
  **note order across every question** (questions → options → blocks, as `applySafeguardOverrides`
  walks the resolved instruction list) and a group takes the LAST matching write, so a group
  mixing factor tags is driven by whichever factor's block sits later in the note — not by which
  slider was moved last — another reason not to group across factors. When adding
  a factor block, add the mirror; pinned across every slider by
  `tests/unit/safeguard-overrides-groups.test.ts` and the golden digest.
- Factor-tag collision: the SPD-banner fallback and the `Unique: Rings` floor share
  `accessory`+`div1` with the plain accessory floors, so the accessory question's slider
  selects `@tag=accessory and not tag=spd and not tag=unique and tag=div1` — without the
  exclusions, `min_acc_pieces` would clobber their counts via last-block-wins.
- **The `Unique:` accessory floors follow the account tier** through one toggle slider,
  `min_unique_pieces` (`q_unique`, after the accessory card). Rings keep its value, amulets one
  more, banners two more; `Unique: Accessories (1 per Main & Slot)` carries no factor tag and
  stays at 1. Switching the slider off writes `activation=off` to all four through its `else`
  block, which sits after `q_acc_guard` in note order and so wins over that card's activation.
  Midgame and Lategame set 4 (4/5/6, the counts before the card existed), Endgame 3 (3/4/5),
  and Endgame+ switches the slider off (`-min_unique_pieces`): a deep account does not need a
  weak piece of every set and faction kept.
- **Artifact vs accessory is a hard boundary**: every rule is slot-pure (artifact slots
  or Ring/Amulet/Banner, never both), and the `keep_safeguards` `else` block clamps
  every artifact family to 6★ (incl. `spd and not tag=accessory`). Accessory rules are deliberately exempt: 5★ accessories stay reserved
  even at Endgame.
- Never introduce an `acc*` tag (too close to "accuracy") — use `accessory*`. Option ids
  like `acc_rolls_22` are ids, not tags, and keep their spelling for answer
  compatibility.
- **The preset's groups are the two utility damage fan-outs and the six `% Ring` and six
  `% Banner` stat groups;
  everything else is flat.** Each utility group joins two `Protect: Utility Damage` rules that
  share filters, slots and `countMode` and differ only in one swapped %-stat weight (ATK% vs
  DEF%) — the shape point 1 below calls out as worth grouping, since the group caps the union at
  its own count per bucket. Membership is
  explicit in the file (a nested `Group` + `members` entry) and never inferred: the 13 separators
  fake a two-level structure — top-level sections (`Speed`, `Accessories`, `Catch-All Artifacts`, …) plus
  `#`-prefixed sub-sections (`# Rings`, `# Amulets`, `# Banners`) — and `#` prefixes stay a pure
  divider line-style hint the loader will never read as membership. Every slider factor block
  carries the `group.count` mirror described under "Tag conventions" above, so those groups are
  slider-driven and any group formed later in another family is too, from day one.
- **Why the `X` / `X - Across Sets` pairs stay ungrouped.** A pair like `Protect: % Ring`
  (`perSet` on, count 1) next to `Protect: % Ring - Across Sets` (`perSet` off, count 3) looks
  like a faked shared quota, but it is not: it deliberately keeps **one ring of each set AND the
  3 best overall**. A [group](app-behavior.md#groups-safeguards-sharing-one-required-count) has
  a single `countMode`, so it cannot express both scopes at once — grouping such a pair would
  silently drop the per-set floor. All 14 accessory pairs and all 7 artifact pairs are kept
  ungrouped for this reason. **Do not "migrate" them.** (The `% Ring` stat groups below respect
  this: each groups rules of ONE scope — a per-set group and an across-sets group per stat.)
- **Why the `% Ring` rules are grouped per stat.** A ring's main stat is always flat HP, ATK or
  DEF, and a %-substat of the same stat on a ring with a DIFFERENT main is just as useful (ATK% on
  an HP ring feeds an attacker). So each stat has one group per scope: the main-stat rule
  (`Protect: % Ring`, main ATK) plus a fallback member (`Protect: % Ring (ATK% - Fallback)`, mains HP/DEF)
  that ranks the same stat. They compete for the group's count, so an HP ring with strong ATK%
  can displace an ATK ring with weak subs, and the off-main rings no longer get extra places of
  their own. Three rules make the cross-member comparison fair:
  1. **Identical substat weights in both members**, each with the flat twin of the stat (ATK
     0.3, HP 0.35, DEF 0.3 — one flat max roll, 30 / 565 / 30, as a share of the reference
     base below, in units of the 7% max roll: 0.28 / 0.35 / 0.29, snapped to the 0.05 weight
     step SFC stores above 0.10). The flat twin cannot roll on its own main, so it
     is inert in the main-stat member. The other %-stat (HP% on ATK/DEF rings, DEF% on HP rings)
     is a pure tie-breaker at **0.02**: with its glyph-potential term a heavier weight (0.2 added
     ≈ 0.33) out-weighs the real stat difference between two rings of one need.
  2. **The fallback excludes the group's own main**, so a main-stat ring never enters twice.
  3. **The main stat's worth rides on the rank-bonus difference:** the main-stat member keeps
     `mainStatRankWeightFactor` 4.5, the fallback uses **2.0**. Inside one member the bonus is a
     constant per rank, but across members the 2.5-point lead is what credits the main stat: a
     6★ ring's 265 ATK / 4080 HP / 265 DEF in units of the 7% max roll of the reference base —
     ATK 2.47, HP 2.56, DEF 2.55 (5★: 2.1 lead vs ≈ 2.1 real). Both members keep a rank bonus,
     so 6★ still outranks 5★ within each.
  **Reference base:** the median 6★ level-60 base stat of the matching role (Attack → ATK,
  Health → HP, Defense → DEF) over all Legendary and Mythical champion types at their top
  ascension, bosses excluded — ATK 1,531, HP 22,794, DEF 1,487. Faction medians differ far less
  than champions within a faction, so one value per stat serves every faction. Awakening is
  left out on purpose: the game's base sheet excludes the awakening bonus and %-gear bonuses
  multiply only that base. A champion far above the reference values the %-substat more than
  the score does, one far below values the main more; near the line both rings are within a
  few points of each other.
  Known limit: a ring with none of the ranked substats scores 0 and is never protected by the
  group, even though its main alone can be worth ≈ 2.5 units.
- **Why the stat-first `% Banner` rules are grouped the same way.** Banners repeat the ring shape
  with two differences in scale, so the numbers differ while the three rules above hold:
  - **Only the stat-first rules are grouped** (own % 2, SPD 1.5). The SPD-first siblings (SPD 2,
    own % 0.6) stay ungrouped: a group ranks every piece by its own member's score, and the two
    weightings cannot share one pool. The former no-main fallbacks (`Protect: % Banner` /
    `- Across Sets` ranking HP%/ATK%/DEF% per substat) became the `(HP% - Fallback)` / `(ATK% - Fallback)` /
    `(DEF% - Fallback)` members, whose mains are every other banner main, ACC and RES included.
  - **Weights double with the main %-weight of 2**: flat twins ATK 0.6, HP 0.7, DEF 0.6 and the
    other %-stats as tie-breakers at **0.04**.
  - **The main stat is worth more on a banner**: a 6★ banner's 398 ATK / 6,120 HP / 398 DEF is
    ATK 3.71, HP 3.84, DEF 3.82 units of the 7% max roll of the same reference base; at the
    %-weight of 2 that is a 7.6-point lead, carried by `mainStatRankWeightFactor` **9.0** on the
    main-stat member and **1.4** on the fallback.
  - **SPD 1.5** (was 0.6) was picked by replaying a real account at 0.6 / 1.0 / 1.5: a heavier SPD
    weight sold more banners in total and fewer with a high SPD roll, because SPD-rich banners
    the `Protect: Speed Banner` rules already keep then take the group's places instead of being
    joined by another rescue. At 2 it would equal the %-stat and turn these rules into the
    SPD-first ones.
- **Why the multi-yardstick fan-outs stay ungrouped too** (e.g. entries 37–40, `Protect: Damage -
  Across Sets`: identical filters, one swapped substat weight each). They look like the textbook
  group — four weight tables over one pool — and grouping them was tried and **measured inert**
  against a real account with `scripts/tooling/measure-group-effect.ts`. Two reasons, both
  general enough to check before grouping any similar run:
  1. On the ranking path (any count mode but per-rule) every member already keeps its own top-N
     per bucket, so N ungrouped members keep the **union** of their top-N sets — "the best by
     whichever yardstick values it" needs no group. A group can only **cap** that union at its
     own count per bucket, and it differs from ungrouped only when a bucket holds more distinct
     nominees than the cap. With per-set buckets and recipes already keeping most of each
     bucket's top-N, the still-sold nominees per bucket number 0–2, so a cap of 3 never bites
     (Δ = 0 across every weight scale tried; even member 6 / group 2 trimmed 4 of 33).
  2. The four weight tables differ by 0.2–0.4 on one %-stat against a shared SPD 2.0 / CDMG% 0.9,
     so their top-N sets are nested (members 2–4 pick a subset of member 1's) and there is no
     disagreement to arbitrate; the run behaves as one rule. Shared nominees are credited to the
     FIRST feeder in the pool, which is why later members then *display* nothing.
  Also note the filter of 37–40 lists `Chestplate|Boots` with `mainStats=[SPD]`, and Chestplate
  cannot roll an SPD main — the effective scope is SPD-main Boots only. Where a group would earn
  its place is the opposite shape: members whose nominees are mostly still-sold gear over buckets
  coarse enough to hold several, or a deliberate "consider top-N per yardstick, keep best G < N".
- The remaining lone `- Across Sets` rules (entries 11, 22, 25, 28, 33, 59, 62) are genuine
  family catch-alls — each is the only rule for its slot/main region, so there is no pool to
  share and `div1` (the full slider value) is correct.

## Crit Damage + DEF% gear (Titus)

Titus Blackplume scales on DEF, and his main hit always crits while he holds a Shield buff, so he
wants CDMG% and DEF%, then RES or SPD, and little CR%. The general damage recipes ask for SPD or
CR%, which sold that gear. Two additions cover it, for **Merciless and Zeal only**:

- **Recipes `Damage - Limited Sets (Titus)`**: five 6★ rows and four stricter 5★ rows. At 5★ a
  piece needs 3 good rolls in every slot, like the other 5★ limited-set rows. At 6★ gloves
  (CDMG% main, DEF% rolls) and chest/boots (DEF% main, CDMG% rolls) need 2. Helmets and shields
  have two 6★ rows because the roll floor counts only the `minCount` substats of a row: one counts
  a third stat (SPD/RES), the other CDMG% + DEF% alone. All carry the `limited` tag, so the
  "Keep 5★ limited sets" toggle moves the 5★ rows to 6★ with the rest. Every row also forbids HP
  and HP%, which are wasted on a DEF-based attacker. On shields the three-stat rows then need five
  substat slots, so the builder writes them as several rows (see
  [Roll Semantics](rules-and-data.md#roll-semantics-builder)).
- **Safeguards `Protect: Damage - No Speed (Titus)`**: one each for helmet/shield, weapon and
  chest/boots. They rank without CR%, so a CR% piece cannot take the place. Gloves need none: the
  plain `Protect: Damage - No Speed` CDMG% gloves rule already ranks DEF% first. They carry the
  `damage` tag and no factor tag, so activation and the 6★ clamp apply and the count stays 1.
  Like the recipes they forbid HP and HP%: when nothing better exists they keep nothing.

`(Titus)` is a deliberate exception to the stat-only parens above: the build is known by the
champion, as with `(Bomber)`.

## Gear-set scope (Optional 5)

"Optional 5 — Gear-set scope" is the one section that edits set/metaset *filters* rather than
counts, ranks, or activation. Three cards, in this order: the 5★ Chaos Ore set card, the 6★ one,
then the catch-all safeguards.

- **Catch-all scope** (`q_catchsets`, safeguard domain). The four `catchrest` rules ship with a
  curated eight-metaset filter — a union of 41 of the 64 artifact-capable sets, leaving out the
  whole `Utility` metaset and the `Useless` five. Three radios: `catchsets_useful` (default, writes
  nothing), `catchsets_all` (`metasets=any` — the clear keyword, so the filter empties to "any gear
  set"), `catchsets_limited` (replaces with the three `- Limited Sets` metasets).
  **Cost note:** catchrest is `perSet + perSlot + perMainStat` on `anticipate_gaps`, so widening
  41 → 64 sets grows its placeholder buckets by roughly 56% — the most expensive family in the
  file. That is why the option's help text calls it slower, and why it is wired to Midgame (small
  collections) rather than to the late tiers.

- **Chaos Ore set cards** (`q_ore5sets` / `q_ore6sets`, recipe domain). One card per rank, each
  exactly eight gear-set checkboxes. A card drives only its rank's three rarity rules
  (`ore<N>epic` / `ore<N>legendary` / `ore<N>mythical`).
  - **The metaset pool is stated once, in the Optional 2 (Chaos Ore) section prose**, not on each
    card: the two pools differ by a single metaset, so a per-card list was noise. That prose names
    *Damage - Limited Sets*, *Support - Limited Sets*, *Accessory Specific* and *Debuffer - Limited
    Sets*, folds in the scarce-set examples that used to sit on the two rarity questions, and points at the live `<!-- metasets -->` table for membership.
    The cards themselves only frame their eight checkboxes as the **debatable** sets — the pool is
    much larger and is not individually addressable there.
  - The **catch-all** card states its own pool inline, because the safety net covers a different,
    wider metaset list (*Damage*, *Debuffer*, *Extra Turn*, *Survivability* … ) than the ore rules.
  - **Ticked adds, unticked excludes.** Each box writes `gearsets=+<Set>` when ticked and
    `gearsets=+-<Set>` (an EXCLUDED entry) through a per-option `else` when not. Both halves are
    load-bearing: a set the stored metaset pool lacks (Speed on the 5★ card) needs the include to
    join, while a set the pool supplies (Cruel) can only leave via an exclusion — a bare `-Name`
    cannot reach an entry a metaset contributed. The exclusion is **not** undone by the metaset:
    `mergeRecipeArtifactSets` (`ruleCache.ts`) runs `resolveArtifactSetSelections` — which expands
    metasets first and subtracts exclusions last — into one flat list before any rule is generated,
    so an unticked set is genuinely absent from the exported HSF rules.
  - **The stored metaset pool survives.** Ticks compose *on top of* the recipe's shipped metasets
    rather than replacing them, so the ~29 (6★) and ~25 (5★) set pools stay intact and the eight
    boxes are the individually-addressable subset.
  - **Defaults reproduce the pre-card recipes exactly** — 6★ all eight ticked, 5★ without
    Speed/Savage/Perception/Divine Speed, which is precisely the old `Need 4 Speed` + `Savage`
    difference between the two ranks. `lategame-gearset-scope.test.ts` pins this on the RESOLVED
    set list (metasets expanded, exclusions applied), because that is the only comparison that
    proves users keep and sell the same gear as before.
  - **There is no all-sets escape.** Unticking every box does NOT open the rule up; each unticked
    box only excludes its own set, so the rule falls back to its stored metaset pool minus those
    eight. An earlier revision shipped an `Any set` option writing `metasets=any gearsets=any`;
    it was removed because "keep everything" is not a state this card should offer.
  - **`ore6legendary_allsets` is deliberately NOT in the 6★ card's selector.** That rule is the
    separate "6★ from any gear set" keep with its own question; writing set includes onto an
    intentionally unfiltered rule would narrow it to the eight listed sets.

- **The Chaos Ore master-sell (`ore_chaos_master_sell`, in `q_6aowi9`) selects on the `ore*` tags,
  never on `@ignoredbysafeguards=on`.** `IgnoredBySafeguards` is a behaviour flag, not a Chaos Ore
  marker: the `Anomalous` rule carries it too, so the flag selector reached a rule the question
  never mentions and flipped it to sell. The selector enumerates the seven tags
  (`ore5epic`/`ore5legendary`/`ore5mythical`, `ore6epic`/`ore6legendary`/`ore6mythical`,
  `ore6legendary_allsets`), which cover exactly the Chaos Ore rules. Two properties keep that
  true and are pinned in `lategame-preset-overrides.test.ts`: only rules named `Chaos Ore` carry
  an `ore*` tag, and every Chaos Ore rule carries one — so an untagged straggler cannot quietly
  escape the sell either. **If you add a Chaos Ore rule, tag it**; if you need a new behaviour
  flag on a rule, do not reach for a flag selector to address a rule *family*.

- **Three traps this section depends on**, all worth re-checking before authoring a similar block:
  1. **`+-"Two Words"` does not parse.** The tokenizer does not classify `-` as a symbol, so
     `gearsets=+-"Divine Speed"` lexes as the word `-"Divine` plus `Speed"`: the opening quote never
     starts a string and the stray quote swallows the NEXT option, which silently disappears. Quote
     with the prefix INSIDE — `gearsets="+-Divine Speed"` — which is what `overridesSerializer`
     emits and what `parsePrefixedToken` expects.
  2. **`else` belongs INSIDE the option's outer braces.** `{ … } else { … }` parses as a stray group
     that never attaches, leaving `elseBlocks` empty and the untick silently inert; the working form
     is `{ @sel { … } else { @sel { … } } }`.
  3. **Two options writing `gearsets=` on one recipe only compose** because recipe list ops fold in
     note order (see [Application Behavior → SFC Global Note](app-behavior.md#sfc-global-note)).
     This used to be last-writer-wins, which dropped all but the final checkbox.

- **Account-level wiring** (the tier buttons pre-answer every card): every tier ticks all eight 6★
  boxes. On 5★, Midgame ticks all eight; Lategame matches the card defaults (Speed/Savage/
  Perception/Divine Speed unticked); Endgame and Endgame+ additionally untick Cruel/Lethal.
  Picking a box by hand releases the tier button, as with every other tier-forced answer.

## Override wiring notes

- **Every account level sets every question**, also where all four levels agree (the activation
  mode of each safeguard card, the utility, catch-all and accessory counts, the Chaos Ore
  sell-all answer). That is what makes a ticked level mean one fixed setup: changing any answer
  unticks it, and clicking a level resets all of them. A new question or slider therefore needs
  an `id=` and an entry in all four levels; `tests/unit/lategame-account-level-release.test.ts`
  fails otherwise. For a recipe radio added to an existing preset, write the entry as `-other`
  (here `-ore_chaos_master_sell`), not `+wanted`: a `+` on a radio is applied on every load and
  would overwrite a saved answer, while a `-` leaves saved answers alone.
- The FW-Hard question carries **no option-write coupling** — it never changes safeguard
  activation/count/rank, which have their own cards (and the account levels). It
  carries a data-only gear-set effect: `Yes` (fwh_yes16) and `Yes!` (fwh_yes) each add
  `safeguard @tag=utility { gearsets=+-Daze }` (a Daze-EXCLUDED entry) to the utility
  rules — once FW Hard is done, Daze utility pieces no longer need protecting. The
  baseline carries NO Daze entry, so the default `No` keeps Daze protected. A preset
  intent test pins this shape. Question/option ids are pinned via explicit `id=` for
  saved-answer compatibility — never re-derive them.
- **Mercurial, Stoneskin and Feral are treated alike.** All three are 1–9 piece limited sets,
  and every recipe and safeguard that names one names the other two; the only deliberate
  difference is the `Scarce Sets` recipe, which keeps Feral as a Siege-only set. Mercurial
  had its own safeguard block and two questions while its 9-piece bonus made full sets worth
  stockpiling; the game removed that bonus, so the block and questions are gone and the general
  families cover it. Adding a set to one of the three means adding it to the other two as well.
- Rule order: gear displays the FIRST matching rule's name, so first match should imply
  best match; catch-alls last. Order is otherwise behavior-neutral
  (`ignorePreviousSafeguards` off everywhere). Accessories keep a strict rings →
  amulets → banners order in the Accessories section; the
  slow-debuffer accessory rules live in the Accessories section, not next to their
  artifact siblings.
- Separator entries (`{ appearance, Separator: true }`) divide both chip lists, with
  `#`-style sub-separators inside slot-grouped sections. Separators are inert, and
  nothing references safeguards by index — selectors are tag-based — so inserting
  dividers or rules shifts indices without changing behavior.
- The note renders the metaset table via the `<!-- metasets -->` marker; the prose
  defers set membership to that live table instead of enumerating inline.
- DSL authoring traps: an option with no `{ … }` block makes the header parser swallow
  the NEXT option — a no-op option must be written `{ }`. Multi-line prompts embed a
  literal `\n` escape inside the quoted string, not a real newline.
