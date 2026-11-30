
import { canMake } from "./equipment.js";
import { parseLocalIso } from "./dates.js";
import {
  addEntry,
  buffetMacroEstimate,
  dayTotals,
  dayBought,
  datesOfWeek,
  entriesAt,
  recipesById,
  slotMacroEstimate,
  SWIPE_TEXT,
  autoPlanEligible,
} from "./plan.js";
import { slug, pantryItems, isDatedItem } from "./shopping.js";
import { enforcedCeilings, enforcedFloors } from "./targets.js";
import { seatServingsFor, slotShareFor } from "./tables.js";
import { recipeProteinClass } from "./foodclass.js";

/** cooked leftovers with no stated window keep this long (USDA FSIS, conservative end; same figure portions.js uses) */
const FALLBACK_SAFE_DAYS = 3;
/** the longest a no-cook night may sit from the pot it eats (the bank's longest safeDays) */
const MAX_LEFTOVER_DAYS = 4;

/** deterministic 32-bit FNV-1a — the builder's only randomness source */
function hash(/** @type {string} */ s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * Non-staple ingredient slugs — the foods a recipe puts on the shopping list.
 * @param {Record<string, any>} recipe
 * @returns {Set<string>}
 */
export function foodSlugsOf(recipe) {
  const out = new Set();
  for (const ing of recipe.ingredients ?? []) {
    if (!ing.staple) out.add(slug(String(ing.food)));
  }
  return out;
}

/**
 * What a set of recipes shares, and how many distinct items they'd shop.
 * @param {Record<string, any>[]} recipes
 * @returns {{ shared: { food: string, count: number }[], distinctItems: number }}
 */
export function overlapReport(recipes) {
  /** @type {Map<string, { food: string, count: number }>} */
  const freq = new Map();
  for (const r of recipes) {
    for (const ing of r.ingredients ?? []) {
      if (ing.staple) continue;
      const key = slug(String(ing.food));
      const cur = freq.get(key);
      if (cur) cur.count++;
      else freq.set(key, { food: String(ing.food), count: 1 });
    }
  }
  const shared = [...freq.values()].filter((f) => f.count >= 2).sort((a, b) => b.count - a.count);
  return { shared, distinctItems: freq.size };
}

/**
 * @param {Record<string, any>} recipe
 * @param {Set<string>} foods
 */
function overlapWith(recipe, foods) {
  let n = 0;
  for (const f of foodSlugsOf(recipe)) if (foods.has(f)) n++;
  return n;
}

/**
 * How many of `needles` match the recipe's non-staple foods, by the same
 * bidirectional-substring rule useSoon uses ("mushroom" matches "cremini
 * @param {Record<string, any>} recipe
 * @param {string[]} needles
 */
function foodMatchCount(recipe, needles) {
  const foods = [...foodSlugsOf(recipe)];
  let n = 0;
  for (const needle of needles) {
    const s = slug(String(needle));
    if (s && foods.some((f) => s.includes(f) || f.includes(s))) n++;
  }
  return n;
}

/**
 * Whether a breakfast recipe matches a requested style (survey-v2 Q17). Uses
 * explicit sweet/savory/grab-and-go tags where present, falling back to a
 * @param {Record<string, any>} r
 * @param {string} style
 * @returns {boolean}
 */
function matchesBreakfastStyle(r, style) {
  const tags = r.tags ?? [];
  const fg = r.foodGroups ?? {};
  const fruit = (Number(fg.berries) || 0) + (Number(fg.otherFruit) || 0);
  if (style === "sweet") return tags.includes("sweet") || fruit > 0.5;
  if (style === "savory") {
    return (
      tags.includes("savory") ||
      ((Number(fg.beans) || 0) + (Number(fg.otherVeg) || 0) > 0.5 && fruit === 0)
    );
  }
  if (style === "grab-and-go") {
    return (
      tags.some((/** @type {string} */ t) =>
        ["grab-and-go", "make-ahead", "blend-and-go"].includes(t),
      ) || r.effort === "assembly"
    );
  }
  return false;
}

/**
 * A recipe's Daily Dozen servings, scaled by planned servings. The `method`
 * key is descriptive metadata, not a food group, so it's excluded.
 * @param {Record<string, any>} recipe
 * @param {number} servings
 * @returns {Record<string, number>}
 */
export function foodGroupContribution(recipe, servings) {
  /** @type {Record<string, number>} */
  const out = {};
  for (const [k, v] of Object.entries(recipe.foodGroups ?? {})) {
    if (k === "method") continue;
    out[k] = (Number(v) || 0) * servings;
  }
  return out;
}

/**
 * Total Daily Dozen coverage across a set of chosen recipes x their planned
 * count.
 * @param {{ recipe: Record<string, any>, count: number }[]} chosen
 * @returns {Record<string, number>}
 */
export function foodGroupCoverage(chosen) {
  /** @type {Record<string, number>} */
  const totals = {};
  for (const { recipe, count } of chosen) {
    for (const [k, v] of Object.entries(foodGroupContribution(recipe, count))) {
      totals[k] = (totals[k] ?? 0) + v;
    }
  }
  return totals;
}

/**
 * Marginal bonus for a candidate recipe given what's still under target — the
 * core of "meet the nutrients": the gap shrinks in proportion to how far
 * @param {Record<string, any>} recipe
 * @param {Record<string, number>} coverageSoFar
 * @param {Record<string, number>} targets
 * @returns {number}
 */
export function foodGroupGapBonus(recipe, coverageSoFar, targets) {
  let bonus = 0;
  for (const [group, target] of Object.entries(targets)) {
    const have = coverageSoFar[group] ?? 0;
    const gap = Math.max(0, target - have);
    if (gap <= 0) continue;
    bonus += (recipe.foodGroups?.[group] ?? 0) * Math.min(1, gap / target);
  }
  return bonus;
}

/**
 * Committee scoring weights, and the ONE place they live.
 */
export const COMMITTEE_WEIGHTS = {
  useSoon: 3,
  onHand: 1,
  avoidOverlap: 0.75,
  protein: 1,
  proteinUnder: 2,
  proteinOver: 1.1,
  foodGroupGap: 2,
  recentPenalty: 2.5,
};

/**
 * Greedy committee for one meal type: seed with the recipe most connected to
 * foods already in play this week (falling back to within-candidate
 * @param {Record<string, any>[]} candidates
 * @param {{
 *   size?: number,
 *   salt?: number,
 *   useSoonFoods?: string[],
 *   onHandFoods?: string[],
 *   avoidOverlapFoods?: string[],
 *   weekFoodPool?: Set<string>,
 *   coverageSoFar?: Record<string, number>,
 *   dailyDozenTargets?: Record<string, number>,
 *   dislikeIngredients?: string[],
 *   tiredOf?: string[],
 *   reviewTossedFoods?: string[],
 *   reviewSkippedIds?: Set<string> | string[],
 *   recentRecipeIds?: Set<string> | string[],
 *   cuisinePrefs?: { loved: string[], avoided: string[] },
 *   budget?: "tight" | "normal" | "loose",
 *   breakfastStyle?: string,
 *   proteinRatioNeeded?: number,
 *   weights?: Record<string, number>,
 *   rotateProtein?: boolean
 * }} [opts] `rotateProtein` (the dinner committee): every further seat goes
 *   first to a dish anchored on a protein the committee does not hold yet,
 *   so the week's dinners spread across chicken, beef, turkey, fish and beans
 *   instead of clustering on the one protein whose recipes overlap best.
 * @returns {Record<string, any>[]}
 */
export function pickCommittee(candidates, opts = {}) {
  candidates = candidates.filter((c) => c.effort !== "project");
  const size = Math.min(opts.size ?? 4, candidates.length);
  const salt = opts.salt ?? 0;
  const useSoon = opts.useSoonFoods ?? [];
  const onHand = opts.onHandFoods ?? [];
  const avoidOverlap = opts.avoidOverlapFoods ?? [];
  const weekFoodPool = opts.weekFoodPool ?? new Set();
  const coverageSoFar = opts.coverageSoFar ?? {};
  const dailyDozenTargets = opts.dailyDozenTargets ?? {};
  const dislikes = opts.dislikeIngredients ?? [];
  const needRatio = Number(opts.proteinRatioNeeded) || 0;
  // "eaten too much of lately" (survey: break the year-long rut). Softer than
  // a dislike: a mild tie-loser so the week drifts toward variety without ever
  // banning the food outright.
  const tiredOf = opts.tiredOf ?? [];
  const reviewTossed = opts.reviewTossedFoods ?? [];
  const reviewSkipped =
    opts.reviewSkippedIds instanceof Set
      ? opts.reviewSkippedIds
      : new Set(opts.reviewSkippedIds ?? []);
  const recent =
    opts.recentRecipeIds instanceof Set
      ? opts.recentRecipeIds
      : new Set(opts.recentRecipeIds ?? []);
  const loved = new Set(opts.cuisinePrefs?.loved ?? []);
  const avoided = new Set(opts.cuisinePrefs?.avoided ?? []);
  const tight = opts.budget === "tight";
  const breakfastStyle = opts.breakfastStyle;
  // survey-v2 Q18: tight budget doubles the ingredient-overlap dial (the
  // existing core of committee scoring) so weeks converge on fewer shop items.
  const overlapWeight = tight ? 2 : 1;
  const W = { ...COMMITTEE_WEIGHTS, ...(opts.weights ?? {}) };
  if (size === 0) return [];

  const jitter = (/** @type {Record<string, any>} */ r) => (hash(`${r.id}|${salt}`) % 997) / 9970;
  const tasteBonus = (/** @type {Record<string, any>} */ r) => {
    let b = 0;
    b += foodMatchCount(r, dislikes) * -2;
    b += foodMatchCount(r, tiredOf) * -1;
    b += foodMatchCount(r, reviewTossed) * -2;
    if (reviewSkipped.has(r.id)) b += -1.5;
    if (loved.has(r.cuisine)) b += 1;
    if (avoided.has(r.cuisine)) b += -3;
    if (tight) {
      if ((r.tags ?? []).includes("cheap")) b += 1;
      b += (Number(r.foodGroups?.beans) || 0) * 0.5;
    }
    if (breakfastStyle && matchesBreakfastStyle(r, breakfastStyle)) b += 1.5;
    return b;
  };
  /** Protein score: density against what the profile needs, or the old
   *  absolute gram nudge when no ratio was supplied. Bounded so it nudges
   *  the pick rather than overriding ingredient overlap outright.
   *  The steep under-target slope below is that fix, preserved. */
  const proteinTerm = (/** @type {Record<string, any>} */ r) => {
    const cal = r.nutrition?.calories ?? 0;
    const prot = r.nutrition?.protein ?? 0;
    if (!needRatio || cal <= 0) return prot / 200;
    const ratio = (prot * 4) / cal;
    const rel = (ratio - needRatio) / needRatio;
    // under target: steep, so a thin recipe is genuinely rejected (Mom).
    // over target: shallower and NEGATIVE, so density keeps ordering picks
    // but every gram past the target is a cost, never a reward.
    const scored = rel < 0 ? rel * W.proteinUnder : -rel * W.proteinOver;
    return Math.max(-1.5, Math.min(1.5, scored));
  };
  const bonus = (/** @type {Record<string, any>} */ r) =>
    foodMatchCount(r, useSoon) * W.useSoon +
    foodMatchCount(r, onHand) * W.onHand +
    foodMatchCount(r, avoidOverlap) * -W.avoidOverlap +
    proteinTerm(r) * W.protein +
    foodGroupGapBonus(r, coverageSoFar, dailyDozenTargets) * W.foodGroupGap +
    tasteBonus(r) +
    (recent.has(r.id) ? -W.recentPenalty : 0) +
    jitter(r);

  // seed: most "connected" candidate to the week pool so far; if nothing has
  // been chosen yet, fall back to whichever candidate recurs most among its
  // own peers (today's dinner-only seeding heuristic)
  const allFoodCounts = overlapReport(candidates);
  const sharedSet = new Set(allFoodCounts.shared.map((s) => slug(s.food)));
  const seedTarget = weekFoodPool.size > 0 ? weekFoodPool : sharedSet;
  let best = null;
  let bestScore = -Infinity;
  for (const c of candidates) {
    const score = overlapWith(c, seedTarget) * overlapWeight + bonus(c);
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  if (!best) return [];
  const committee = [best];
  const committeeFoods = new Set([...foodSlugsOf(best), ...weekFoodPool]);

  const rotateProtein = opts.rotateProtein === true;
  const committeeClasses = new Set([recipeProteinClass(best)].filter(Boolean));
  while (committee.length < size) {
    const remaining = candidates.filter((c) => !committee.includes(c));
    const freshProtein = rotateProtein
      ? remaining.filter((c) => {
          const cls = recipeProteinClass(c);
          return cls !== null && !committeeClasses.has(cls);
        })
      : [];
    const field = freshProtein.length > 0 ? freshProtein : remaining;
    let next = null;
    let nextScore = -Infinity;
    for (const c of field) {
      const score = overlapWith(c, committeeFoods) * overlapWeight + bonus(c);
      if (score > nextScore) {
        nextScore = score;
        next = c;
      }
    }
    if (!next) break;
    committee.push(next);
    for (const f of foodSlugsOf(next)) committeeFoods.add(f);
    const cls = recipeProteinClass(next);
    if (cls) committeeClasses.add(cls);
  }
  return committee;
}

/**
 * 2-pass rotated sequence over a committee: each member appears at most
 * twice, in rotation order. Fewer than 7 slots means the tail days stay
 * @param {Record<string, any>[]} committee
 * @param {number} rotation
 * @returns {Record<string, any>[]}
 */
function twoPassSequence(committee, rotation) {
  /** @type {Record<string, any>[]} */
  const seq = [];
  for (let pass = 0; pass < 2; pass++) {
    for (let k = 0; k < committee.length; k++) {
      const pick = committee[(k + rotation) % committee.length];
      if (pick) seq.push(pick);
    }
  }
  return seq;
}

/** portion lever per slot on a short day: dinner +1.0 max, lunch +0.5 max */
const PORTION_BUMPS = /** @type {const} */ ([
  { slot: "dinner", maxBump: 1.0 },
  { slot: "lunch", maxBump: 0.5 },
]);
/** a single person-day entry never exceeds 2x the recipe's base serving */
const MAX_ENTRY_SERVINGS = 2;

/**
 * Food-group keys the per-day floor pass insists on, sourced from
 * targets.dailyDozen but enforced only for these two — one obvious edit away
 */
export const ENFORCED_DAILY_GROUPS = ["greens", "cruciferousVeg"];

/**
 * Total of one Daily Dozen food group across a single day's entries.
 * @param {import("./plan.js").PlanEntry[]} entries
 * @param {Map<string, any>} recipesById
 * @param {string} date
 * @param {string} group
 * @returns {number}
 */
function dayGroupTotal(entries, recipesById, date, group) {
  let total = 0;
  for (const e of entries) {
    // viewRecipeId: a family-dinner table entry really delivers its food
    // groups to my day — counting it in week coverage but not here made the
    // floor pass stack snacks for greens dinner already served (review #7)
    const rid = e.recipeId ?? /** @type {any} */ (e).viewRecipeId;
    if (e.date !== date || !rid) continue;
    const scale = /** @type {any} */ (e).groupScale?.[group] ?? 1;
    total += (recipesById.get(rid)?.foodGroups?.[group] ?? 0) * e.servings * scale;
  }
  return total;
}

/**
 * Per-day food-group FLOOR pass: forces each date to clear `floors` for the
 * groups they name (see ENFORCED_DAILY_GROUPS), instead of leaving coverage
 * @param {import("./plan.js").Plan} plan
 * @param {Record<string, any>[]} pool
 * @param {Map<string, any>} recipesById
 * @param {Record<string, number>} floors
 * @param {{ calorieCeiling?: number, lockedSlots?: string[] }} [opts] when a
 *   ceiling is given, this
 *   pass stops trading calories for food groups at any price: a serving bump
 *   that would cross the ceiling is refused so the cheaper lever runs
 *   instead, and the added-recipe lever prefers the candidate that closes the
 *   gap for the fewest calories. Absent = the old unbounded behavior.
 *   `lockedSlots` (fixed slots) are never resized by lever 1.
 * @returns {import("./plan.js").Plan}
 */
export function foodGroupFloorPass(plan, pool, recipesById, floors, opts = {}) {
  const candidates = pool.filter((r) => r.effort !== "project");
  const ceiling = Number(opts.calorieCeiling) || Infinity;
  const locked = new Set(/** @type {string[]} */ (opts.lockedSlots ?? []));
  const dates = [...new Set(plan.entries.map((e) => e.date))].sort();
  let next = plan;

  for (const date of dates) {
    for (const [group, floor] of Object.entries(floors)) {
      if (!floor) continue;
      if (dayGroupTotal(next.entries, recipesById, date, group) >= floor) continue;

      // lever 1: raise servings on already-contributing unpinned entries,
      // biggest per-serving contributor first (closes the gap in fewest
      // steps), deterministic hash tiebreak
      const contributors = next.entries
        .filter(
          (e) =>
            e.date === date &&
            !e.pinned &&
            !locked.has(e.slot) &&
            e.recipeId &&
            (recipesById.get(e.recipeId)?.foodGroups?.[group] ?? 0) > 0,
        )
        .sort((a, b) => {
          const pa = recipesById.get(/** @type {string} */ (a.recipeId))?.foodGroups?.[group] ?? 0;
          const pb = recipesById.get(/** @type {string} */ (b.recipeId))?.foodGroups?.[group] ?? 0;
          return pb - pa || hash(`${a.id}|${group}`) - hash(`${b.id}|${group}`);
        });

      for (const entry of contributors) {
        if (dayGroupTotal(next.entries, recipesById, date, group) >= floor) break;
        let servings = entry.servings;
        const perServing =
          recipesById.get(/** @type {string} */ (entry.recipeId))?.nutrition?.calories ?? 0;
        while (
          servings + 0.5 <= MAX_ENTRY_SERVINGS &&
          dayGroupTotal(next.entries, recipesById, date, group) < floor
        ) {
          if (dayTotals(next.entries, recipesById, date).calories + perServing * 0.5 > ceiling) {
            break;
          }
          servings += 0.5;
          next = {
            ...next,
            entries: next.entries.map((e) => (e.id === entry.id ? { ...e, servings } : e)),
          };
        }
      }
      if (dayGroupTotal(next.entries, recipesById, date, group) >= floor) continue;

      // lever 2: portions alone couldn't close it — add ONE recipe that
      // contributes the group, preferring overlap with the week's food pool
      // so the shopping list stays tight (matches pickCommittee's seeding)
      const weekFoodPool = new Set(
        next.entries.flatMap((e) => {
          const r = e.recipeId ? recipesById.get(e.recipeId) : null;
          return r ? [...foodSlugsOf(r)] : [];
        }),
      );
      let best = null;
      let bestScore = -Infinity;
      for (const c of candidates) {
        const contribution = c.foodGroups?.[group] ?? 0;
        if (contribution <= 0) continue;
        // with a ceiling in play, what matters is calories per serving of the
        // group closed, not raw contribution: a cheap side that has to be
        // eaten twice still beats a dense bowl eaten once
        const kcalPerUnit = (c.nutrition?.calories ?? 0) / contribution;
        const costPenalty = Number.isFinite(ceiling) ? kcalPerUnit / 40 : 0;
        const score =
          overlapWith(c, weekFoodPool) * 10 +
          contribution -
          costPenalty +
          (hash(`${c.id}|${date}|${group}`) % 997) / 9970;
        if (score > bestScore) {
          bestScore = score;
          best = c;
        }
      }
      if (best) {
        next = addEntry(next, date, "snack", { recipeId: best.id, servings: 1 });
      }
      // else: no candidate in the pool contributes this group — leave the
      // day alone, foodGroupGaps reports it honestly
    }
  }
  return next;
}

/**
 * Top up any day short of calories or protein, cheapest lever first:
 * 1. raise that day's dinner servings in 0.5 steps (max +1.0), then lunch
 * @param {import("./plan.js").Plan} plan
 * @param {Record<string, any>[]} snackPool
 * @param {Map<string, any>} recipesById
 * @param {{ calories: number, protein: number }} floors
 * @param {number} [maxSnackStacks] survey-v2 Q11 snackAppetite cap: 3 for a
 *   grazer (default, today's behavior), 1 for a "three-squares" eater (the
 *   portion-bump lever, tried first, then does more of the work)
 * @param {{
 *   budget?: "tight" | "normal" | "loose",
 *   weekFoodPool?: Set<string>,
 *   report?: Record<string, any>,
 *   proteinTargetG?: number,
 *   proteinCeilingG?: number,
 *   deferFloor?: boolean,
 *   lockedSlots?: string[]
 * }} [opts] fix list 2.4 (council 2026-08-18): macroTopUp takes the SAME
 *   budget parameter as pickCommittee. Without it the budget dial was a
 *   waste generator: tight pushed dinners to bean stews, opened a calorie
 *   hole, and this pass filled it from a pool sorted on protein alone,
 *   trading 10 fully-consumed protein SKUs for 16 perishable produce items.
 *   `report`, when passed, receives a `macroTopUp` entry for the manifest.
 *   `proteinTargetG` (7.11, P5): a day already at its protein TARGET stops
 *   getting protein-first fills — bumps and snacks buy calories lean instead.
 *   `proteinCeilingG` (P1, P5; David's rule in Mise-Decisions: 215 g on
 *   everything eaten that day): a fill that would carry the day's EATEN
 *   protein past it is held back while a leaner lever can still close the
 *   floor. The floor still wins: when nothing lean is left, the held-back
 *   bumps run after all. Found 2026-11-25 on his real Fri 11/27: the trim
 *   landed 191 g, then the floor restore bumped three dense meals to 285 g
 *   with a 440 kcal / 16 g snack sitting unused in the pool. `deferFloor`
 *   skips that last floor-wins run because a later pass with a wider snack
 *   pool follows and gets the first try.
 * @returns {import("./plan.js").Plan}
 */
export function macroTopUp(plan, snackPool, recipesById, floors, maxSnackStacks = 3, opts = {}) {
  let pool = snackPool.filter((r) => r.effort !== "project");
  const poolBefore = pool.length;
  const tight = opts.budget === "tight";
  const weekFoods = opts.weekFoodPool ?? new Set();
  let restricted = false;
  let relaxed = false;
  if (tight) {
    const kept = pool.filter(
      (r) => (r.tags ?? []).includes("cheap") || overlapWith(r, weekFoods) > 0,
    );
    if (kept.length >= 2) {
      pool = kept;
      restricted = true;
    } else {
      relaxed = true;
    }
  }
  if (opts.report) {
    opts.report.macroTopUp = {
      budget: opts.budget ?? "normal",
      poolBefore,
      poolAfter: pool.length,
      restricted,
      relaxed,
    };
  }
  const dates = [...new Set(plan.entries.map((e) => e.date))].sort();
  if (dates.length === 0) return plan;

  const bestFor = (
    /** @type {boolean} */ needProtein,
    /** @type {boolean} */ leanCalories,
    /** @type {Set<string>} */ exclude,
  ) =>
    [...pool]
      .filter((r) => !exclude.has(r.id))
      .sort((a, b) => {
        const pa = a.nutrition?.protein ?? 0;
        const pb = b.nutrition?.protein ?? 0;
        const ca = a.nutrition?.calories ?? 0;
        const cb = b.nutrition?.calories ?? 0;
        if (needProtein) return pb - pa || cb - ca;
        if (leanCalories) return cb - pb * 4 - (ca - pa * 4);
        return cb - ca || pb - pa;
      })[0];

  let next = plan;
  const shortOf = (/** @type {string} */ date) => {
    const totals = dayTotals(next.entries, recipesById, date);
    return {
      protein: totals.protein < floors.protein,
      any: totals.protein < floors.protein || totals.calories < floors.calories,
    };
  };
  // protein target met = stop optimizing for it (floor logic above is
  // untouched; this only stops ADDING protein past the goal, never trims)
  const proteinEnough = (/** @type {string} */ date) =>
    opts.proteinTargetG != null &&
    dayTotals(next.entries, recipesById, date).protein >= opts.proteinTargetG;
  const ceilingG = Number(opts.proteinCeilingG) > 0 ? Number(opts.proteinCeilingG) : null;
  // would adding `grams` of protein to this day carry it past the ceiling?
  const pastCeiling = (/** @type {string} */ date, /** @type {number} */ grams) =>
    ceilingG != null && dayTotals(next.entries, recipesById, date).protein + grams > ceilingG;
  const proteinOf = (/** @type {string | undefined} */ id) =>
    Number(recipesById.get(id ?? "")?.nutrition?.protein) || 0;

  for (const date of dates) {
    // lever 1: portion bumps on already-chosen meals, 0.5 steps at a time.
    // A day whose protein target is already banked (7.11 swipe credit) bumps
    // its LEANEST meal first — the bump is buying calories, not protein.
    const bumpCandidates = PORTION_BUMPS.filter(
      // a fixed slot's portion is the declared constant, never a bump lever
      ({ slot }) => !(opts.lockedSlots ?? []).includes(slot),
    )
      .map(({ slot, maxBump }) => ({
        maxBump,
        target: entriesAt(next.entries, date, slot).find(
          (e) => !e.pinned && e.recipeId && recipesById.has(e.recipeId),
        ),
      }))
      .filter((c) => c.target);
    if (proteinEnough(date)) {
      const densityOf = (/** @type {import("./plan.js").PlanEntry | undefined} */ e) => {
        const n = e?.recipeId ? (recipesById.get(e.recipeId)?.nutrition ?? {}) : {};
        return (n.calories ?? 0) > 0 ? (n.protein ?? 0) / n.calories : 0;
      };
      bumpCandidates.sort((a, b) => densityOf(a.target) - densityOf(b.target));
    }
    // how far each meal has been bumped so far: the cap is on the TOTAL
    // bump, across the ceiling-held run and the floor-wins run below
    /** @type {Map<string, number>} */
    const bumped = new Map();
    const runBumps = (/** @type {boolean} */ holdCeiling) => {
      for (const { target, maxBump } of bumpCandidates) {
        if (!target) continue;
        const base = target.servings;
        const cap = Math.min(base + maxBump, MAX_ENTRY_SERVINGS);
        let servings = base + (bumped.get(target.id) ?? 0);
        while (servings + 0.5 <= cap && shortOf(date).any) {
          if (holdCeiling && pastCeiling(date, proteinOf(target.recipeId) * 0.5)) break;
          servings += 0.5;
          bumped.set(target.id, servings - base);
          next = {
            ...next,
            entries: next.entries.map((e) => (e.id === target.id ? { ...e, servings } : e)),
          };
        }
      }
    };
    runBumps(ceilingG != null);
    const maxedOut = new Set();
    const tableOwnsSnack = entriesAt(next.entries, date, "snack").some(
      (e) => /** @type {any} */ (e).table,
    );
    for (let stacked = 0; stacked < maxSnackStacks && !tableOwnsSnack; stacked++) {
      const s = shortOf(date);
      if (!s.any) break;
      const pick = bestFor(s.protein, proteinEnough(date), maxedOut);
      if (!pick) break;
      const existing = entriesAt(next.entries, date, "snack").find(
        (e) => !e.pinned && e.recipeId === pick.id,
      );
      // a snack that would carry the day past the protein ceiling is passed
      // over for the next-leanest one; the floor-wins run below is the
      // backstop when none fits
      if (ceilingG != null && !s.protein && pastCeiling(date, proteinOf(pick.id))) {
        maxedOut.add(pick.id);
        stacked--;
        continue;
      }
      if (existing && existing.servings >= MAX_ENTRY_SERVINGS) {
        maxedOut.add(pick.id);
        stacked--; // this attempt didn't spend a stack, retry with the next-best pick
        continue;
      }
      next = existing
        ? {
            ...next,
            entries: next.entries.map((e) =>
              e.id === existing.id ? { ...e, servings: e.servings + 1 } : e,
            ),
          }
        : addEntry(next, date, "snack", { recipeId: pick.id, servings: 1 });
    }
    // THE FLOOR STILL WINS. Nothing lean could close the day inside the
    // ceiling, so the bumps held back above run now, exactly as they always
    // did. A no-op when the day is closed or no ceiling was given.
    if (ceilingG != null && !opts.deferFloor && shortOf(date).any) runBumps(false);
  }
  return next;
}

/**
 * Whether trimming ENTRIES down for `date` to these servings would push the
 * day below any hard floor: calories, protein, or an enforced daily group.
 * @param {import("./plan.js").PlanEntry[]} entries the candidate state
 * @param {Map<string, any>} recipesById
 * @param {string} date
 * @param {{ calorieFloor: number, proteinFloor: number, groupFloors: Record<string, number> }} bounds
 * @param {import("./plan.js").PlanEntry[] | null} [before] the current state;
 *   omitted = the strict absolute check, unchanged
 * @returns {boolean}
 */
function breaksFloor(entries, recipesById, date, bounds, before = null) {
  const totals = dayTotals(entries, recipesById, date);
  const prior = before ? dayTotals(before, recipesById, date) : null;
  // broken-and-worsened, or newly broken; a floor already missed does not
  // veto a move that leaves its number the same or better
  const trips = (
    /** @type {number} */ now,
    /** @type {number} */ floor,
    /** @type {number | null} */ was,
  ) => now < floor && (was == null || was >= floor || now < was);
  if (trips(totals.calories, bounds.calorieFloor, prior ? prior.calories : null)) return true;
  if (trips(totals.protein, bounds.proteinFloor, prior ? prior.protein : null)) return true;
  for (const [group, floor] of Object.entries(bounds.groupFloors ?? {})) {
    const now = dayGroupTotal(entries, recipesById, date, group);
    const was = before ? dayGroupTotal(before, recipesById, date, group) : null;
    if (trips(now, floor, was)) return true;
  }
  return false;
}

/**
 * Per-day calorie CEILING trim: the mirror of foodGroupFloorPass and
 * macroTopUp above, which only ever ADD servings. Left unchecked, days
 * @param {import("./plan.js").Plan} plan
 * @param {Map<string, any>} recipesById
 * @param {{
 *   calorieCeiling: number,
 *   calorieFloor: number,
 *   proteinFloor: number,
 *   groupFloors: Record<string, number>,
 *   lockedSlots?: string[]
 * }} bounds `lockedSlots` names slots whose entries this pass must not
 *   resize or swap — a profile's fixedSlots are the declared daily constant
 *   (spec 2026-08-25: shaving the fixed smoothie to 0.5 halved its greens
 *   and wedged the protein trim behind the greens floor). Absent = none.
 * @param {Record<string, Record<string, any>[]> | null} [slotPools] per-slot
 *   eligible recipes, so the pass can SWAP a calorie-dense entry for a
 *   lighter one of similar PROTEIN when no legal serving shrink exists.
 *   Omitted = the old shrink-only behaviour, unchanged.
 * @returns {import("./plan.js").Plan}
 */
export function calorieTrimPass(plan, recipesById, bounds, slotPools = null) {
  const dates = [...new Set(plan.entries.map((e) => e.date))].sort();
  let next = plan;
  const locked = new Set(bounds.lockedSlots ?? []);
  /** @type {Map<string, number>} */
  const usedCount = new Map();
  for (const e of plan.entries) {
    if (e.recipeId) usedCount.set(e.recipeId, (usedCount.get(e.recipeId) ?? 0) + 1);
  }

  const tierOf = (/** @type {import("./plan.js").PlanEntry} */ e) => {
    if (e.slot === "snack") return 0;
    if (e.slot === "dinner") return 2;
    return 1;
  };

  for (const date of dates) {
    for (;;) {
      const totals = dayTotals(next.entries, recipesById, date);
      if (totals.calories <= bounds.calorieCeiling) break;

      const trimmable = next.entries
        .filter(
          (e) =>
            e.date === date &&
            !e.pinned &&
            !locked.has(e.slot) &&
            e.recipeId &&
            recipesById.has(e.recipeId) &&
            e.servings > 0.5,
        )
        .sort((a, b) => {
          const ta = tierOf(a);
          const tb = tierOf(b);
          if (ta !== tb) return ta - tb;
          const ca = recipesById.get(/** @type {string} */ (a.recipeId))?.nutrition?.calories ?? 0;
          const cb = recipesById.get(/** @type {string} */ (b.recipeId))?.nutrition?.calories ?? 0;
          return cb - ca || hash(`${a.id}|trim`) - hash(`${b.id}|trim`);
        });

      let applied = false;
      for (const step of [0.5, 0.25]) {
        for (const entry of trimmable) {
          const servings = Math.max(0.5, Math.round((entry.servings - step) * 4) / 4);
          if (servings >= entry.servings) continue;
          const candidateEntries = next.entries.map((e) =>
            e.id === entry.id ? { ...e, servings } : e,
          );
          if (breaksFloor(candidateEntries, recipesById, date, bounds, next.entries)) continue;
          next = { ...next, entries: candidateEntries };
          applied = true;
          break;
        }
        if (applied) break;
      }

      if (!applied && slotPools) {
        let best = null;
        for (const entry of trimmable) {
          const current = recipesById.get(/** @type {string} */ (entry.recipeId));
          if (!current) continue;
          const outCal = (current.nutrition?.calories ?? 0) * entry.servings;
          const outProt = (current.nutrition?.protein ?? 0) * entry.servings;
          if (!(outProt > 0)) continue;
          for (const cand of slotPools[entry.slot] ?? []) {
            if (cand.id === entry.recipeId) continue;
            if ((usedCount.get(cand.id) ?? 0) >= 2) continue;
            const candProt = cand.nutrition?.protein ?? 0;
            if (!(candProt > 0)) continue;
            // hold PROTEIN still, so only calories move
            const servings = Math.min(
              3,
              Math.max(0.25, Math.round(outProt / candProt / 0.25) * 0.25),
            );
            const dCal = outCal - (cand.nutrition?.calories ?? 0) * servings;
            if (dCal <= 0) continue; // must actually reduce calories
            const candidateEntries = next.entries.map((e) =>
              e.id === entry.id ? { ...e, recipeId: cand.id, servings } : e,
            );
            if (breaksFloor(candidateEntries, recipesById, date, bounds, next.entries)) continue;
            if (!best || dCal > best.gain) best = { gain: dCal, cand, candidateEntries };
          }
        }
        if (best) {
          next = { ...next, entries: best.candidateEntries };
          usedCount.set(best.cand.id, (usedCount.get(best.cand.id) ?? 0) + 1);
          applied = true;
        }
      }
      if (!applied) break; // every candidate would break a floor: leave the day over ceiling
    }
  }
  return next;
}

/**
 * Per-day protein CEILING trim, the exact mirror of `calorieTrimPass` above
 * and deliberately built on the same machinery.
 * @param {import("./plan.js").Plan} plan
 * @param {Map<string, any>} recipesById
 * @param {{
 *   proteinCeiling: number | null,
 *   proteinTarget?: number | null,
 *   calorieFloor: number,
 *   proteinFloor: number,
 *   groupFloors: Record<string, number>,
 *   calorieCeiling?: number,
 *   lockedSlots?: string[],
 *   report?: Record<string, any>
 * }} bounds `report`, when passed, receives `proteinTrim.residualDays`: every
 *   day the pass abandoned still over its aim, with the residual — the
 *   give-up is never silent again (council 2026-08-26).
 *   `calorieCeiling` guards the swap lever at both candidate sizes
 *   (introduced for the up-notch escape, which may add calories to clear
 *   the floor; applying it to the base size too is deliberate — a swap must
 *   never push a day past the ceiling). Absent = no guard, exactly the old
 *   behaviour. `lockedSlots` as in calorieTrimPass: fixed-slot entries are
 *   the daily constant, never resized or swapped here.
 * @param {Record<string, Record<string, any>[]> | null} [slotPools] per-slot
 *   eligible recipes, so the pass can SWAP a dense entry for a leaner one of
 *   similar calories when no legal serving shrink exists. Omitted = the old
 *   shrink-only behaviour, unchanged.
 * @returns {import("./plan.js").Plan}
 */
export function proteinTrimPass(plan, recipesById, bounds, slotPools = null) {
  const ceiling = Number(bounds.proteinCeiling);
  // no written ceiling = nothing to enforce. Never invent one.
  if (!(ceiling > 0)) return plan;
  const dates = [...new Set(plan.entries.map((e) => e.date))].sort();
  let next = plan;
  const locked = new Set(bounds.lockedSlots ?? []);
  /** @type {{ date: string, bought: number, spendable: number, residual: number }[]} */
  const residualDays = [];
  // how often each recipe already appears: a swap must not push any recipe
  // past the <=2-repeat promise the committees hold to.
  /** @type {Map<string, number>} */
  const usedCount = new Map();
  for (const e of plan.entries) {
    if (e.recipeId) usedCount.set(e.recipeId, (usedCount.get(e.recipeId) ?? 0) + 1);
  }

  const tierOf = (/** @type {import("./plan.js").PlanEntry} */ e) => {
    if (e.slot === "snack") return 0;
    if (e.slot === "dinner") return 1;
    return 2;
  };
  const proteinOf = (/** @type {import("./plan.js").PlanEntry} */ e) =>
    recipesById.get(/** @type {string} */ (e.recipeId))?.nutrition?.protein ?? 0;

  for (const date of dates) {
    for (;;) {
      const free =
        dayTotals(next.entries, recipesById, date).protein -
        dayBought(next.entries, recipesById, date);
      const aim = Number.isFinite(Number(bounds.proteinTarget))
        ? Math.min(ceiling, Number(bounds.proteinTarget))
        : ceiling;
      const spendable = Math.max(0, aim - free);
      const bought = dayBought(next.entries, recipesById, date);
      if (bought <= spendable) break;

      const trimmable = next.entries
        .filter(
          (e) =>
            e.date === date &&
            !e.pinned &&
            !locked.has(e.slot) &&
            e.recipeId &&
            recipesById.has(e.recipeId) &&
            e.servings > 0.5 &&
            proteinOf(e) > 0,
        )
        .sort((a, b) => {
          const ta = tierOf(a);
          const tb = tierOf(b);
          if (ta !== tb) return ta - tb;
          return proteinOf(b) - proteinOf(a) || hash(`${a.id}|ptrim`) - hash(`${b.id}|ptrim`);
        });

      let applied = false;
      for (const entry of trimmable) {
        for (const step of [0.5, 0.25]) {
          const servings = Math.max(0.5, entry.servings - step);
          if (servings === entry.servings) continue;
          const candidateEntries = next.entries.map((e) =>
            e.id === entry.id ? { ...e, servings } : e,
          );
          if (breaksFloor(candidateEntries, recipesById, date, bounds, next.entries)) continue;
          next = { ...next, entries: candidateEntries };
          applied = true;
          break;
        }
        if (applied) break;
      }

      if (!applied && slotPools) {
        let best = null;
        for (const entry of trimmable) {
          const current = recipesById.get(/** @type {string} */ (entry.recipeId));
          if (!current) continue;
          const outCal = (current.nutrition?.calories ?? 0) * entry.servings;
          const outProt = (current.nutrition?.protein ?? 0) * entry.servings;
          if (!(outCal > 0)) continue;
          for (const cand of slotPools[entry.slot] ?? []) {
            if (cand.id === entry.recipeId) continue;
            // the <=2-repeat promise still binds: a swap may reach a recipe
            // used once, never one already twice in the week
            if ((usedCount.get(cand.id) ?? 0) >= 2) continue;
            const candCal = cand.nutrition?.calories ?? 0;
            if (!(candCal > 0)) continue;
            const s0 = Math.min(3, Math.max(0.25, Math.round(outCal / candCal / 0.25) * 0.25));
            for (const servings of s0 + 0.25 <= 3 ? [s0, s0 + 0.25] : [s0]) {
              const dProt = outProt - (cand.nutrition?.protein ?? 0) * servings;
              if (dProt <= 0) continue; // must actually reduce protein
              const candidateEntries = next.entries.map((e) =>
                e.id === entry.id ? { ...e, recipeId: cand.id, servings } : e,
              );
              if (breaksFloor(candidateEntries, recipesById, date, bounds, next.entries)) continue;
              const calCeil = Number(bounds.calorieCeiling);
              if (
                Number.isFinite(calCeil) &&
                dayTotals(candidateEntries, recipesById, date).calories > calCeil
              ) {
                continue;
              }
              if (!best || dProt > best.gain) best = { gain: dProt, cand, candidateEntries };
              break; // first legal size for this candidate is enough
            }
          }
        }
        if (best) {
          next = { ...next, entries: best.candidateEntries };
          usedCount.set(best.cand.id, (usedCount.get(best.cand.id) ?? 0) + 1);
          applied = true;
        }
      }
      if (!applied) {
        // every candidate would break a floor. This break used to be silent;
        // the comment always promised "say so instead" and now it does.
        const finalBought = dayBought(next.entries, recipesById, date);
        const finalFree = dayTotals(next.entries, recipesById, date).protein - finalBought;
        const finalAim = Number.isFinite(Number(bounds.proteinTarget))
          ? Math.min(ceiling, Number(bounds.proteinTarget))
          : ceiling;
        const finalSpendable = Math.max(0, finalAim - finalFree);
        if (finalBought > finalSpendable) {
          residualDays.push({
            date,
            bought: Math.round(finalBought * 100) / 100,
            spendable: Math.round(finalSpendable * 100) / 100,
            residual: Math.round((finalBought - finalSpendable) * 100) / 100,
          });
        }
        break;
      }
    }
  }
  if (bounds.report) bounds.report.proteinTrim = { residualDays };
  return next;
}

/**
 * Protein/calorie floor misses, per day, after the top-up has run. Days are
 * COMPARED against the profile's written floors, but the report carries the real goals
 * @param {import("./plan.js").Plan} plan
 * @param {Map<string, any>} recipesById
 * @param {string[]} dates
 * @param {{ calories: number, protein: number }} floors
 * @param {{ calories: number, protein: number }} targets
 * @returns {{
 *   proteinShortDays: { date: string, protein: number, target: number }[],
 *   calorieShortDays: { date: string, calories: number, target: number }[]
 * }}
 */
function macroShortfalls(plan, recipesById, dates, floors, targets) {
  /** @type {{ date: string, protein: number, target: number }[]} */
  const proteinShortDays = [];
  /** @type {{ date: string, calories: number, target: number }[]} */
  const calorieShortDays = [];
  for (const date of dates) {
    const totals = dayTotals(plan.entries, recipesById, date);
    if (totals.protein < floors.protein) {
      proteinShortDays.push({ date, protein: totals.protein, target: targets.protein });
    }
    if (totals.calories < floors.calories) {
      calorieShortDays.push({ date, calories: totals.calories, target: targets.calories });
    }
  }
  return { proteinShortDays, calorieShortDays };
}

/**
 * Per-day Daily Dozen gaps against the actually-generated plan, plus a
 * weekly rollup. Per addendum R1, coverage is judged on a PER-DAY basis
 * @param {import("./plan.js").PlanEntry[]} entries
 * @param {Map<string, any>} recipesById
 * @param {string[]} dates
 * @param {Record<string, number>} dailyDozenPerDay
 * @returns {{
 *   perDay: { date: string, group: string, have: number, target: number }[],
 *   weekly: { group: string, have: number, target: number }[]
 * }}
 */
function foodGroupGapsReport(entries, recipesById, dates, dailyDozenPerDay) {
  /** @type {{ date: string, group: string, have: number, target: number }[]} */
  const perDay = [];
  /** @type {Record<string, number>} */
  const weeklyHave = {};
  for (const date of dates) {
    const chosen = entries
      .map((e) => ({ e, rid: e.recipeId ?? /** @type {any} */ (e).viewRecipeId }))
      .filter(({ e, rid }) => e.date === date && rid)
      .map(({ e, rid }) => ({
        recipe: recipesById.get(/** @type {string} */ (rid)),
        count: e.servings,
      }))
      .filter((c) => c.recipe);
    const coverage = foodGroupCoverage(chosen);
    for (const [group, target] of Object.entries(dailyDozenPerDay)) {
      const have = Math.round((coverage[group] ?? 0) * 100) / 100;
      weeklyHave[group] = (weeklyHave[group] ?? 0) + have;
      if (have < target) perDay.push({ date, group, have, target });
    }
  }
  const weekly = Object.entries(dailyDozenPerDay)
    .map(([group, dailyTarget]) => ({
      group,
      have: Math.round((weeklyHave[group] ?? 0) * 100) / 100,
      target: Number(dailyTarget) * dates.length,
    }))
    .filter((g) => g.have < g.target);
  return { perDay, weekly };
}

/**
 * The generator's trust gate. Two classes never get auto-planned:
 * @param {Record<string, any>[]} recipes
 * @returns {Record<string, any>[]}
 */
export function generatorEligible(recipes) {
  return recipes.filter(autoPlanEligible);
}

/**
 * Structural pool gaps: a category no candidate in the WHOLE pool
 * contributes to at all. Distinct from "this week's choice happened to fall
 * @param {Record<string, any>[]} recipes
 * @param {Record<string, number>} dailyDozenTargets
 * @returns {{ reason: string, suggestion: string }[]}
 */
export function poolInsufficiency(recipes, dailyDozenTargets) {
  /** @type {{ reason: string, suggestion: string }[]} */
  const out = [];
  for (const group of Object.keys(dailyDozenTargets)) {
    const contributes = recipes.some((r) => (r.foodGroups?.[group] ?? 0) > 0);
    if (!contributes) {
      out.push({
        reason: `no recipe in the pool contributes ${group}`,
        suggestion: `add 1-2 recipes tagged with ${group} servings`,
      });
    }
  }
  return out;
}

const COMMITTEE_SIZES = { dinner: 4, lunch: 3, breakfast: 2, smoothie: 1 };
/**
 * Committee-build / proactive-fill priority (dinner = biggest ingredient
 * mass, decided first). Snack is never in this list — it's always the
 */
const MEAL_PRIORITY = /** @type {const} */ (["dinner", "lunch", "breakfast", "smoothie"]);
/** Proactively-filled slots when targets.mealSlots is absent — David's exact current behavior. */
const DEFAULT_MEAL_SLOTS = /** @type {const} */ (["breakfast", "lunch", "dinner", "smoothie"]);

/**
 * Whether a profile's (already merged/filtered) recipe pool can actually
 * feed its targets — the "new 4000 kcal track-season profile" problem: the
 * @param {Record<string, any>[]} recipes the profile's merged pool
 * @param {Record<string, any> | null} targets
 * @returns {{ counts: Record<string, number>, warnings: string[] }}
 */
export function poolAdequacy(recipes, targets) {
  const usable = generatorEligible(recipes).filter((r) => r.effort !== "project");
  const mealSlots = /** @type {string[]} */ (targets?.mealSlots ?? [...DEFAULT_MEAL_SLOTS]);
  /** @type {Record<string, number>} */
  const counts = {};
  /** @type {string[]} */
  const warnings = [];
  const needs = /** @type {Record<string, number>} */ ({ ...COMMITTEE_SIZES, snack: 2 });
  for (const slot of [...mealSlots, "snack"]) {
    const pool = usable.filter((r) => r.mealType === slot);
    counts[slot] = pool.length;
    const need = needs[slot] ?? 1;
    if (pool.length < need) {
      warnings.push(
        `only ${pool.length} ${slot} recipe${pool.length === 1 ? "" : "s"} fit this profile (wants ${need}+), expect repeats until more are added`,
      );
    }
  }
  const caloriesTarget = targets?.macros?.calories;
  if (caloriesTarget) {
    const maxCal = (/** @type {string} */ slot) =>
      Math.max(
        0,
        ...usable.filter((r) => r.mealType === slot).map((r) => r.nutrition?.calories ?? 0),
      );
    // optimistic ceiling: biggest recipe per proactive slot at the 2x
    // serving cap, plus macroTopUp's 3 snack stacks at 2x
    const bestDay =
      mealSlots.reduce((s, slot) => s + maxCal(slot) * 2, 0) + maxCal("snack") * 2 * 3;
    if (bestDay < caloriesTarget) {
      warnings.push(
        `even the biggest possible day (~${Math.round(bestDay)} kcal) can't reach the ${caloriesTarget} kcal target, the bank needs bigger or more recipes for this phase`,
      );
    } else if (bestDay < caloriesTarget * 1.2) {
      warnings.push(
        `the ${caloriesTarget} kcal target is reachable but tight (best case ~${Math.round(bestDay)}), most days will lean on portion bumps and snack stacking`,
      );
    }
  }
  return { counts, warnings };
}

/**
 * @typedef {{
 *   shared: { food: string, count: number }[],
 *   distinctItems: number,
 *   proteinShortDays: { date: string, protein: number, target: number }[],
 *   calorieShortDays: { date: string, calories: number, target: number }[],
 *   foodGroupGaps: { date: string, group: string, have: number, target: number }[],
 *   foodGroupGapsWeekly: { group: string, have: number, target: number }[],
 *   poolInsufficient: { reason: string, suggestion: string }[],
 *   calorieOverDays: { date: string, calories: number, ceiling: number }[],
 *   proteinOverDays: { date: string, protein: number, eaten?: number, ceiling: number | null }[],
 *   timeBudgetRelaxed: string[],
 *   outDays: { date: string, slots: string[], estCalories: number, estProtein: number }[],
 *   occasionDays: { date: string, occasion: string, name: string }[],
 *   manifest: Record<string, any>
 * }} WeekReport
 */

/**
 * Full-week generation: clears every UNPINNED entry, rebuilds 7 days around
 * the proactively-filled meal slots. Which slots get proactively filled is
 * @param {{
 *   recipes: Record<string, any>[],
 *   targets: Record<string, any> | null,
 *   pantry: Record<string, any>,
 *   weekId: string,
 *   plan: import("./plan.js").Plan,
 *   salt?: number,
 *   recentRecipeIds?: string[],
 *   today?: string,
 *   review?: { signals?: { tossedFoods?: string[], skippedRecipeIds?: string[] } } | null,
 *   drainDownIso?: string | null
 * }} args `today` (local YYYY-MM-DD) makes generation day-aware: dates
 *   strictly before it are PAST — their entries survive verbatim (pinned or
 *   not), nothing new is filled there, no pass resizes them, no report line
 *   mentions them, and weekly targets + buffer portions scale to the live
 *   days that remain. Absent = full 7-day behavior (future weeks, tests).
 * @returns {{ plan: import("./plan.js").Plan, report: WeekReport }}
 */
export function generateWeek({
  recipes,
  targets,
  pantry,
  weekId,
  plan,
  salt = 0,
  recentRecipeIds = [],
  today,
  review = null,
  drainDownIso = null,
}) {
  recipes = generatorEligible(recipes);
  const recentSet = new Set(recentRecipeIds);
  const dates = datesOfWeek(weekId);
  const isPast = (/** @type {string} */ d) => Boolean(today) && d < /** @type {string} */ (today);
  const heldDates = new Set(
    plan.entries.filter((e) => e.occasion && !isPast(e.date)).map((e) => e.date),
  );
  const isHeld = (/** @type {string} */ d) => heldDates.has(d);
  const isGone = (/** @type {string} */ d) =>
    Boolean(drainDownIso) && d > /** @type {string} */ (drainDownIso);
  const liveDates = dates.filter((d) => !isPast(d) && !isHeld(d) && !isGone(d));
  const byId = recipesById(recipes);
  const datedPantry = pantryItems(pantry).filter(isDatedItem);
  const useSoonFoods = datedPantry
    .filter((/** @type {any} */ p) => p.useSoon)
    .map((/** @type {any} */ p) => String(p.food));
  // every dated item on the shelves, expiring or not: committees lean toward
  // cooking what the house already owns, so the shopping list shrinks
  const onHandFoods = [...new Set(datedPantry.map((/** @type {any} */ p) => String(p.food)))];

  // survey-v2 FILTERS applied at pool level (Q12 time, Q15 skill, Q16 gear).
  // maxWeeknightMinutes caps only dinner/lunch (breakfast/smoothie/snack are
  // near-universally quick); maxDifficulty and equipment apply to every pool.
  const maxMinutes = targets?.maxWeeknightMinutes;
  const maxDifficulty = targets?.maxDifficulty;
  const haveEquipment = targets?.equipment;
  const lacksGear = (/** @type {Record<string, any>} */ r) =>
    Array.isArray(haveEquipment) && !canMake(haveEquipment, r.equipment);
  /** @type {string[]} slots where the time cap emptied the pool and was relaxed (Q12 honest-failure) */
  const timeBudgetRelaxed = [];
  let snackPortableRelaxed = false;
  let dinnerAnchorRelaxed = false;
  const pool = (/** @type {string} */ meal) => {
    let list = recipes.filter((r) => r.mealType === meal);
    if (Array.isArray(haveEquipment)) list = list.filter((r) => !lacksGear(r));
    if (maxDifficulty != null) list = list.filter((r) => (r.difficulty ?? 1) <= maxDifficulty);
    if (maxMinutes != null && (meal === "dinner" || meal === "lunch")) {
      const capped = list.filter((r) => (r.totalTime ?? 0) <= maxMinutes);
      // honest-failure: a cap that leaves fewer than 2 candidates is ignored
      // for this slot and reported plainly, never silently fudged.
      if (capped.length >= 2) list = capped;
      else if (!timeBudgetRelaxed.includes(meal)) timeBudgetRelaxed.push(meal);
    }
    if (meal === "snack" && targets?.snackPortable === true) {
      const portable = list.filter((r) => r.portable === true);
      if (portable.length >= 1) list = portable;
      else snackPortableRelaxed = true;
    }
    if (meal === "dinner" && targets?.dinnerAnchor === true) {
      const anchored = list.filter((r) => !(r.tags ?? []).includes("carb-forward"));
      if (anchored.length >= 2) list = anchored;
      else dinnerAnchorRelaxed = true;
    }
    return list;
  };

  const pastEntries = plan.entries.filter((e) => isPast(e.date) || isHeld(e.date));
  const pinnedEntries = plan.entries
    .filter((e) => e.pinned && !isPast(e.date) && !isHeld(e.date))
    .map((e) => {
      if (!e.out) return e;
      const cur = (targets?.currencies ?? []).find(
        (/** @type {any} */ c) => c.id === /** @type {any} */ (e).currency,
      );
      if (cur && (e.freeText === SWIPE_TEXT || e.estCalories == null)) {
        return { ...e, ...buffetMacroEstimate(recipes, e.slot, cur) };
      }
      return e.estCalories == null ? { ...e, ...slotMacroEstimate(recipes, e.slot) } : e;
    });
  let next = { ...plan, week: weekId, entries: pinnedEntries };

  const outDays = [...new Set(pinnedEntries.filter((e) => e.out).map((e) => e.date))]
    .sort()
    .map((date) => {
      const dayOuts = pinnedEntries.filter((e) => e.out && e.date === date);
      return {
        date,
        slots: dayOuts.map((e) => e.slot),
        estCalories: dayOuts.reduce((s, e) => s + (e.estCalories ?? 0), 0),
        estProtein: dayOuts.reduce((s, e) => s + (e.estProtein ?? 0), 0),
      };
    });

  const awayCredit = {
    calories: outDays.reduce((s, d) => s + d.estCalories, 0),
    protein: outDays.reduce((s, d) => s + d.estProtein, 0),
    slots: outDays.reduce((s, d) => s + d.slots.length, 0),
  };

  const reviewTossedFoods = Array.isArray(review?.signals?.tossedFoods)
    ? review.signals.tossedFoods
    : [];
  const reviewSkippedIds = new Set(
    Array.isArray(review?.signals?.skippedRecipeIds) ? review.signals.skippedRecipeIds : [],
  );

  const proteinTarget = Number(targets?.macros?.protein);
  const caloriesTarget = Number(targets?.macros?.calories);
  if (!(proteinTarget > 0) || !(caloriesTarget > 0)) {
    throw new Error(
      "generateWeek: this profile has no calorie and protein target. Mise does not aim a week " +
        "at a person it cannot read (P3). Set macros.calories and macros.protein on the profile.",
    );
  }
  // the floors the profile actually WROTE, never a ratio of the target
  // (see enforcedFloors — this used to be caloriesTarget * 0.95)
  const floors = enforcedFloors({
    ...targets?.macros,
    calories: caloriesTarget,
    protein: proteinTarget,
  });
  const ceilings = enforcedCeilings({ ...targets?.macros, calories: caloriesTarget });
  const proteinAim = Math.min(
    // never report or aim past the ceiling the pass itself clamps to
    ceilings.protein ?? Infinity,
    Number(targets?.macros?.proteinAim) > 0
      ? Number(targets?.macros?.proteinAim)
      : (ceilings.protein ?? proteinTarget),
  );
  const dailyDozenPerDay = targets?.dailyDozen ?? {};
  // greedy committee scoring accumulates at week-level for efficiency (R1);
  // the REPORT is still computed per day from the actual generated plan
  const dailyDozenWeekly = Object.fromEntries(
    Object.entries(dailyDozenPerDay).map(([k, v]) => [k, Number(v) * liveDates.length]),
  );
  // only the ENFORCED_DAILY_GROUPS get a per-day floor pass; groups absent
  // from targets.dailyDozen are silently skipped, never invented
  const dailyGroupFloors = Object.fromEntries(
    ENFORCED_DAILY_GROUPS.filter((g) => dailyDozenPerDay[g] != null).map((g) => [
      g,
      Number(dailyDozenPerDay[g]),
    ]),
  );

  const pinnedRecipeIds = new Set(pinnedEntries.map((e) => e.recipeId).filter(Boolean));
  const weekFoodPool = new Set(
    pinnedEntries.flatMap((e) => {
      const r = e.recipeId ? byId.get(e.recipeId) : null;
      return r ? [...foodSlugsOf(r)] : [];
    }),
  );
  const otherCookSet = new Set();
  for (const e of pinnedEntries) {
    const anyE = /** @type {any} */ (e);
    if (!anyE.table || !anyE.viewRecipeId) continue;
    const r = byId.get(anyE.viewRecipeId);
    if (!r) continue; // dinner outside my phase pool: no signal either way
    if (anyE.cookTotal != null) {
      for (const f of foodSlugsOf(r)) weekFoodPool.add(f);
    } else {
      for (const ing of r.ingredients ?? []) {
        if (!ing.staple && ing.food) otherCookSet.add(String(ing.food).toLowerCase());
      }
    }
  }
  const otherCookFoods = [...otherCookSet];
  /** @type {Record<string, number>} */
  const coverageSoFar = foodGroupCoverage(
    pinnedEntries
      // table entries count via viewRecipeId: the shared dinner really does
      // deliver its food groups to my day, and pretending otherwise made the
      // generator over-plan the categories dinner already covers
      .map((e) => ({ e, rid: e.recipeId ?? /** @type {any} */ (e).viewRecipeId }))
      .filter(({ rid }) => rid && byId.get(rid))
      .map(({ e, rid }) => ({
        recipe: byId.get(/** @type {string} */ (rid)),
        count: e.servings,
      })),
  );

  // which slots get proactively filled/committee-picked is profile-driven;
  // snack is never in this set, it's always the reactive top-up pool
  const mealSlots = targets?.mealSlots ?? DEFAULT_MEAL_SLOTS;
  const mealSlotSet = new Set(mealSlots);
  const mealOrder = MEAL_PRIORITY.filter((m) => mealSlotSet.has(m));

  const fixedSlotsRaw = /** @type {Record<string, any>} */ (
    targets?.fixedSlots && typeof targets.fixedSlots === "object" ? targets.fixedSlots : {}
  );
  /** @type {Map<string, Record<string, any>>} */
  const fixedBySlot = new Map();
  /** @type {string[]} */
  const fixedSlotMisses = [];
  for (const [slot, rid] of Object.entries(fixedSlotsRaw)) {
    if (typeof rid !== "string" || !rid) continue;
    // a slot the profile doesn't proactively fill (snack, or one absent from
    // mealSlots) is a MISS, not a silent drop — "declared but none applied"
    // with no reason is exactly the mistake this field invites
    if (!mealSlotSet.has(slot)) {
      fixedSlotMisses.push(`${slot}: not one of this profile's mealSlots`);
      continue;
    }
    const rec = pool(slot).find((x) => x.id === rid);
    if (rec) fixedBySlot.set(slot, rec);
    else fixedSlotMisses.push(`${slot}: "${rid}" is not in this profile's ${slot} pool`);
  }
  const fixedCredit = { calories: 0, protein: 0 };
  for (const [slot, rec] of fixedBySlot) {
    const freeDays = liveDates.filter((d) => entriesAt(next.entries, d, slot).length === 0).length;
    fixedCredit.calories += (rec.nutrition?.calories ?? 0) * freeDays;
    fixedCredit.protein += (rec.nutrition?.protein ?? 0) * freeDays;
  }

  const weekProteinNeed = Math.max(
    0,
    proteinTarget * liveDates.length - awayCredit.protein - fixedCredit.protein,
  );
  const weekCaloriesNeed = Math.max(
    1,
    caloriesTarget * liveDates.length - awayCredit.calories - fixedCredit.calories,
  );
  const remainingNeedRatio =
    caloriesTarget > 0 && liveDates.length > 0
      ? Math.min(1, Math.max(0.05, (weekProteinNeed * 4) / weekCaloriesNeed))
      : 0;

  /** @type {{ dinner: Record<string, any>[], lunch: Record<string, any>[], breakfast: Record<string, any>[], smoothie: Record<string, any>[] }} */
  const committees = { dinner: [], lunch: [], breakfast: [], smoothie: [] };
  for (const meal of mealOrder) {
    const fixed = fixedBySlot.get(meal);
    const committee = fixed
      ? [fixed]
      : pickCommittee(
          pool(meal).filter((r) => !pinnedRecipeIds.has(r.id)),
          {
            size: COMMITTEE_SIZES[meal],
            salt,
            useSoonFoods,
            onHandFoods,
            avoidOverlapFoods: otherCookFoods,
            weekFoodPool,
            coverageSoFar,
            dailyDozenTargets: dailyDozenWeekly,
            dislikeIngredients: targets?.dislikeIngredients,
            proteinRatioNeeded: remainingNeedRatio,
            weights: targets?.weights,
            tiredOf: targets?.tiredOf,
            reviewTossedFoods,
            reviewSkippedIds,
            recentRecipeIds: recentSet,
            cuisinePrefs: targets?.cuisinePrefs,
            budget: targets?.budget,
            breakfastStyle: meal === "breakfast" ? targets?.breakfastStyle : undefined,
            rotateProtein: meal === "dinner",
          },
        );
    committees[meal] = committee;
    const expected = fixed ? 7 : meal === "dinner" ? 2 : 7 / Math.max(1, committee.length);
    for (const r of committee) {
      for (const f of foodSlugsOf(r)) weekFoodPool.add(f);
      for (const [k, v] of Object.entries(foodGroupContribution(r, expected))) {
        coverageSoFar[k] = (coverageSoFar[k] ?? 0) + v;
      }
    }
  }

  const PROACTIVE_SHARE = 0.85;
  const portionTargets = {
    ...targets,
    macros: { ...(targets?.macros ?? {}), calories: caloriesTarget * PROACTIVE_SHARE },
  };
  const awayByDate = new Map(outDays.map((d) => [d.date, d]));
  const portionTargetsFor = (/** @type {string} */ date) => {
    const away = awayByDate.get(date);
    if (!away || !(away.estCalories > 0)) return portionTargets;
    const awayShare = away.slots.reduce((s, slot) => s + slotShareFor(targets ?? {}, slot), 0);
    const remainingShare = Math.max(0.25, 1 - awayShare);
    const remainingCalories = Math.max(0, caloriesTarget - away.estCalories) / remainingShare;
    return {
      ...targets,
      macros: {
        ...(targets?.macros ?? {}),
        calories: remainingCalories * PROACTIVE_SHARE,
      },
    };
  };
  const portionFor = (
    /** @type {string} */ date,
    /** @type {string} */ slot,
    /** @type {Record<string, any>} */ recipe,
  ) => seatServingsFor(portionTargetsFor(date), slot, recipe);

  /** @type {Map<string, string>} leftover night -> the cook date it eats from (cook-days rule below) */
  const leftoverOfByDate = new Map();
  const fill = (
    /** @type {string} */ date,
    /** @type {string} */ slot,
    /** @type {Record<string, any> | undefined} */ recipe,
  ) => {
    if (!recipe) return;
    if (entriesAt(next.entries, date, slot).length > 0) return; // never overwrite (pins included)
    const isFixed = fixedBySlot.get(slot)?.id === recipe.id;
    const leftoverOf = slot === "dinner" ? leftoverOfByDate.get(date) : undefined;
    next = addEntry(
      next,
      date,
      slot,
      isFixed
        ? { recipeId: recipe.id, servings: 1, fixed: true }
        : {
            recipeId: recipe.id,
            servings: portionFor(date, slot, recipe),
            // a no-cook night names the pot it eats from; the shopping list
            // sums its servings into that pot like any repeat of the recipe,
            // and the plan shows it as leftovers rather than a second cook
            ...(leftoverOf ? { leftoverOf } : {}),
          },
    );
  };

  const dinnerRotation = hash(`${weekId}|${salt}|dinner`) % Math.max(1, committees.dinner.length);
  const dinnerSequence = twoPassSequence(committees.dinner, dinnerRotation);
  let dinnerCursor = 0;

  const cookDaySet =
    Array.isArray(targets?.cookDays) && targets.cookDays.length > 0
      ? new Set(targets.cookDays.map(Number))
      : null;
  const isCookNight = (/** @type {string} */ d) =>
    !cookDaySet || cookDaySet.has(parseLocalIso(d).getDay());
  const dayGap = (/** @type {string} */ a, /** @type {string} */ b) =>
    Math.round((parseLocalIso(b).getTime() - parseLocalIso(a).getTime()) / 86400000);
  const safeDaysOf = (/** @type {Record<string, any> | undefined} */ r) =>
    Number(r?.safeDays) > 0 ? Number(r?.safeDays) : FALLBACK_SAFE_DAYS;
  /** @type {Map<string, string | null>} no-cook date -> the cook date whose pot it eats */
  const leftoverPlan = new Map();
  /** @type {Map<string, string[]>} cook date -> the nights it feeds */
  const fedBy = new Map();
  /** @type {{ cook: string[], leftover: { date: string, from: string }[], uncovered: string[] }} */
  const dinnerNights = { cook: [], leftover: [], uncovered: [] };
  if (cookDaySet && mealSlotSet.has("dinner")) {
    const liveDinnerDates = dates.filter(
      (d) =>
        !isPast(d) && !isHeld(d) && !isGone(d) && entriesAt(next.entries, d, "dinner").length === 0,
    );
    const cookNights = liveDinnerDates.filter(isCookNight);
    for (const d of liveDinnerDates) {
      if (isCookNight(d)) continue;
      const cands = cookNights.filter((c) => c < d && dayGap(c, d) <= MAX_LEFTOVER_DAYS);
      if (cands.length === 0) {
        leftoverPlan.set(d, null);
        continue;
      }
      cands.sort((a, b) => b.localeCompare(a)); // newest pot first
      const c = /** @type {string} */ (cands[0]);
      leftoverPlan.set(d, c);
      fedBy.set(c, [...(fedBy.get(c) ?? []), d]);
    }
  }
  /** the dish each cook night settled on, so its leftover nights can copy it */
  /** @type {Map<string, Record<string, any>>} */
  const cookedDinner = new Map();
  /** next fresh dinner from the rotation; a feeding night prefers one that keeps long enough */
  const nextCookedDinner = (/** @type {string} */ date) => {
    const feeds = fedBy.get(date) ?? [];
    const need = feeds.length > 0 ? Math.max(...feeds.map((d) => dayGap(date, d))) : 0;
    for (let k = dinnerCursor; k < dinnerSequence.length; k++) {
      const cand = dinnerSequence[k];
      if (cand && (need === 0 || safeDaysOf(cand) >= need)) {
        // pull it forward and keep the two-pass order for everything else
        dinnerSequence.splice(k, 1);
        dinnerSequence.splice(dinnerCursor, 0, cand);
        break;
      }
    }
    if (dinnerCursor >= dinnerSequence.length) return undefined;
    const pick = dinnerSequence[dinnerCursor];
    dinnerCursor++;
    return pick;
  };

  const proteinDensityOf = (/** @type {Record<string, any> | undefined} */ r) => {
    const cal = r?.nutrition?.calories ?? 0;
    return cal > 0 ? ((r?.nutrition?.protein ?? 0) * 4) / cal : 0;
  };
  const awayProteinByDate = new Map(outDays.map((d) => [d.date, d.estProtein]));
  // isGone: a day after the kitchen empties is not a day to fill (P6's
  // drain-down). Same treatment as a past day and a held occasion day.
  const fillDates = dates.filter((date) => !isPast(date) && !isHeld(date) && !isGone(date));
  /** @type {{ breakfast: Map<string, Record<string, any> | undefined>, lunch: Map<string, Record<string, any> | undefined>, dinner: Map<string, Record<string, any> | undefined> }} */
  const assigned = { breakfast: new Map(), lunch: new Map(), dinner: new Map() };

  fillDates.forEach((date) => {
    const i = dates.indexOf(date);
    if (mealSlotSet.has("breakfast") && entriesAt(next.entries, date, "breakfast").length === 0) {
      assigned.breakfast.set(
        date,
        committees.breakfast[i % Math.max(1, committees.breakfast.length)],
      );
    }
    if (mealSlotSet.has("lunch") && entriesAt(next.entries, date, "lunch").length === 0) {
      assigned.lunch.set(date, committees.lunch[i % Math.max(1, committees.lunch.length)]);
    }
    if (mealSlotSet.has("dinner") && entriesAt(next.entries, date, "dinner").length === 0) {
      // a FIXED dinner fills every day; the two-pass rotation would stop
      // after two (its committee has one member), and an honest gap is wrong
      // here because daily repetition is what the profile declared
      const fixedDinner = fixedBySlot.get("dinner");
      if (fixedDinner) {
        assigned.dinner.set(date, fixedDinner);
      } else if (cookDaySet && !isCookNight(date)) {
        // a no-cook night: the pot the schedule handed it, if that pot is
        // still safe tonight — otherwise it cooks after all, and says so
        const src = leftoverPlan.get(date) ?? null;
        const dish = src ? cookedDinner.get(src) : undefined;
        if (src && dish && dayGap(src, date) <= safeDaysOf(dish)) {
          assigned.dinner.set(date, dish);
          leftoverOfByDate.set(date, src);
          dinnerNights.leftover.push({ date, from: src });
        } else {
          dinnerNights.uncovered.push(date);
          const pick = nextCookedDinner(date);
          if (pick) {
            assigned.dinner.set(date, pick);
            cookedDinner.set(date, pick);
          }
        }
      } else {
        const pick = nextCookedDinner(date);
        if (pick) {
          assigned.dinner.set(date, pick);
          cookedDinner.set(date, pick);
          if (cookDaySet) dinnerNights.cook.push(date);
        }
      }
    }
  });
  for (const meal of /** @type {("breakfast" | "lunch" | "dinner")[]} */ ([
    "breakfast",
    "lunch",
    "dinner",
  ])) {
    const m = assigned[meal];
    // a leftover night's dinner is what was cooked: not a slot to permute
    const movable = (/** @type {string} */ d) => !(meal === "dinner" && leftoverOfByDate.has(d));
    const awayDates = [...m.keys()]
      .filter(movable)
      .filter((d) => (awayProteinByDate.get(d) ?? 0) > 0)
      // heaviest credit first gets the leanest available pick
      .sort((a, b) => (awayProteinByDate.get(b) ?? 0) - (awayProteinByDate.get(a) ?? 0));
    const normalDates = [...m.keys()]
      .filter(movable)
      .filter((d) => !((awayProteinByDate.get(d) ?? 0) > 0));
    for (const ad of awayDates) {
      let bestSwap = null;
      for (const nd of normalDates) {
        const lean = m.get(nd);
        if (!lean || proteinDensityOf(lean) >= proteinDensityOf(m.get(ad))) continue;
        if (!bestSwap || proteinDensityOf(lean) < proteinDensityOf(m.get(bestSwap))) bestSwap = nd;
      }
      if (bestSwap) {
        const was = m.get(ad);
        m.set(ad, m.get(bestSwap));
        m.set(bestSwap, was);
      }
    }
  }
  fillDates.forEach((date) => {
    if (mealSlotSet.has("breakfast")) fill(date, "breakfast", assigned.breakfast.get(date));
    if (mealSlotSet.has("smoothie")) fill(date, "smoothie", committees.smoothie[0]);
    if (mealSlotSet.has("lunch")) fill(date, "lunch", assigned.lunch.get(date));
    if (mealSlotSet.has("dinner")) fill(date, "dinner", assigned.dinner.get(date));
  });

  const BUFFER_PLANT_GROUPS = [
    "greens",
    "cruciferousVeg",
    "otherVeg",
    "beans",
    "nuts",
    "berries",
    "otherFruit",
  ];
  const BATCH_TAGS = ["make-ahead", "batch-friendly", "meal-prep"];
  const snackWeeklyMode = targets?.snackStyle === "weekly";
  const fullSnackPool = pool("snack");
  const batchable = fullSnackPool.filter(
    (r) =>
      (r.tags ?? []).some((/** @type {string} */ t) => BATCH_TAGS.includes(t)) ||
      r.batchPrep?.sundayComponent,
  );
  const bufferCandidates = batchable.length > 0 ? batchable : fullSnackPool;
  // the buffer snack is scored against the SAME remaining-need density the
  // committees use, so a swipe-heavy week does not get a protein-loaded
  // snack stacked on top of protein it already banked.
  const bufferNeedRatio = remainingNeedRatio;
  const [bandLo, bandHi] = targets?.phase === "gain" ? [250, 400] : [120, 300];
  let bufferPick = null;
  let bufferScore = -Infinity;
  for (const r of bufferCandidates) {
    const n = r.nutrition ?? {};
    const cal = n.calories ?? 0;
    const plantMass = BUFFER_PLANT_GROUPS.reduce((s, g) => s + (Number(r.foodGroups?.[g]) || 0), 0);
    const bandMiss = cal < bandLo ? (bandLo - cal) / 100 : cal > bandHi ? (cal - bandHi) / 100 : 0;
    const bufRatio = cal > 0 ? ((n.protein ?? 0) * 4) / cal : 0;
    const bufRel = bufferNeedRatio > 0 ? (bufRatio - bufferNeedRatio) / bufferNeedRatio : 0;
    const score =
      (bufRel < 0 ? bufRel * 2 : -bufRel * 1.1) * 1.5 +
      plantMass * 1.5 +
      (r.effort === "assembly" ? 1 : 0) -
      bandMiss * 1.5 +
      overlapWith(r, weekFoodPool) * 0.5 +
      (snackWeeklyMode && recentSet.has(r.id) ? -2.5 : 0) +
      (hash(snackWeeklyMode ? `${r.id}|${weekId}|${salt}|buffer` : `${r.id}|${salt}|buffer`) %
        997) /
        9970;
    if (score > bufferScore) {
      bufferScore = score;
      bufferPick = r;
    }
  }

  const passSnackPool = snackWeeklyMode && bufferPick ? [bufferPick] : fullSnackPool;

  const lockedSlots = [...fixedBySlot.keys()];
  next = foodGroupFloorPass(next, passSnackPool, byId, dailyGroupFloors, {
    calorieCeiling: ceilings.calories,
    lockedSlots,
  });

  /** @type {Record<string, any>} */
  const topUpReport = {};
  const snackServingsBefore = next.entries
    .filter((e) => e.slot === "snack")
    .reduce((s, e) => s + (e.servings ?? 0), 0);
  next = macroTopUp(next, passSnackPool, byId, floors, targets?.snackAppetite === "meals" ? 1 : 3, {
    budget: targets?.budget,
    weekFoodPool,
    report: topUpReport,
    // 7.11: a day already at its protein target (usually a swipe day) gets
    // lean calorie fills instead of protein-first snacks
    proteinTargetG: proteinTarget,
    lockedSlots,
  });

  const slotPoolFor = (/** @type {string} */ m) => {
    const fixed = fixedBySlot.get(m);
    return fixed ? [fixed] : pool(m);
  };
  const slotPools = {
    breakfast: slotPoolFor("breakfast"),
    lunch: slotPoolFor("lunch"),
    dinner: slotPoolFor("dinner"),
    smoothie: slotPoolFor("smoothie"),
    snack: passSnackPool,
  };
  next = calorieTrimPass(
    next,
    byId,
    {
      calorieCeiling: ceilings.calories,
      calorieFloor: floors.calories,
      proteinFloor: floors.protein,
      groupFloors: dailyGroupFloors,
      lockedSlots,
    },
    slotPools,
  );

  next = proteinTrimPass(
    next,
    byId,
    {
      proteinCeiling: ceilings.protein,
      proteinTarget: proteinAim,
      calorieFloor: floors.calories,
      proteinFloor: floors.protein,
      groupFloors: dailyGroupFloors,
      // the up-sized swap escape (above) may add calories; this keeps it
      // from trading a protein overage for a calorie one
      calorieCeiling: ceilings.calories,
      lockedSlots,
      // the give-up residual lands in the manifest (Hamilton's condition:
      // the re-aim does not ship without it)
      report: topUpReport,
    },
    slotPools,
  );

  next = macroTopUp(next, passSnackPool, byId, floors, targets?.snackAppetite === "meals" ? 1 : 3, {
    budget: targets?.budget,
    weekFoodPool,
    proteinTargetG: proteinTarget,
    proteinCeilingG: ceilings.protein ?? undefined,
    // the weekly-snack relax (4.66) follows with the full snack pool and
    // gets its try before the floor overrides the ceiling
    deferFloor: !!(snackWeeklyMode && bufferPick),
    lockedSlots,
  });

  let snackWeeklyRelaxed = false;
  if (snackWeeklyMode && bufferPick) {
    const stillShort = liveDates.some((d) => {
      const t = dayTotals(next.entries, byId, d);
      return t.calories < floors.calories || t.protein < floors.protein;
    });
    if (stillShort) {
      snackWeeklyRelaxed = true;
      next = macroTopUp(
        next,
        fullSnackPool,
        byId,
        floors,
        targets?.snackAppetite === "meals" ? 1 : 3,
        {
          budget: targets?.budget,
          weekFoodPool,
          proteinTargetG: proteinTarget,
          proteinCeilingG: ceilings.protein ?? undefined,
          lockedSlots,
        },
      );
    }
  }
  if (topUpReport.macroTopUp) {
    topUpReport.macroTopUp.snackServingsAdded =
      next.entries.filter((e) => e.slot === "snack").reduce((s, e) => s + (e.servings ?? 0), 0) -
      snackServingsBefore;
  }

  if (bufferPick && liveDates.length > 0) {
    const portions = snackWeeklyMode
      ? liveDates.reduce((sum, d) => {
          const planned = next.entries
            .filter((e) => e.date === d && e.slot === "snack" && e.recipeId === bufferPick.id)
            .reduce((t, e) => t + (e.servings ?? 0), 0);
          return sum + Math.max(1, Math.ceil(planned));
        }, 0)
      : liveDates.length;
    next = { ...next, buffer: { recipeId: bufferPick.id, portions } };
  }

  const { proteinShortDays, calorieShortDays } = macroShortfalls(next, byId, liveDates, floors, {
    protein: proteinTarget,
    calories: caloriesTarget,
  });
  const gaps = foodGroupGapsReport(next.entries, byId, liveDates, dailyDozenPerDay);
  const poolInsufficient = poolInsufficiency(recipes, dailyDozenPerDay);
  const calorieOverDays = liveDates
    .map((date) => ({ date, calories: dayTotals(next.entries, byId, date).calories }))
    .filter((d) => d.calories > ceilings.calories)
    .map((d) => ({ ...d, ceiling: ceilings.calories }));
  const proteinOverDays =
    ceilings.protein == null
      ? []
      : liveDates
          .map((date) => ({
            date,
            protein: dayBought(next.entries, byId, date),
            eaten: dayTotals(next.entries, byId, date).protein,
          }))
          .filter((d) => d.protein > /** @type {number} */ (ceilings.protein))
          .map((d) => ({ ...d, ceiling: ceilings.protein }));

  // "what this week shares" reflects what actually landed in the plan
  // (pinned + generated), not just the committees before the top-up
  /** @type {Map<string, any>} */
  const usedRecipes = new Map();
  for (const e of next.entries) {
    const r = e.recipeId ? byId.get(e.recipeId) : null;
    if (r) usedRecipes.set(r.id, r);
  }
  const overlap = overlapReport([...usedRecipes.values()]);

  // merge the untouched past days back in — after the report, so every
  // report line (shared, shortfalls, gaps) speaks only about live days
  if (pastEntries.length > 0) next = { ...next, entries: [...pastEntries, ...next.entries] };

  const engineManifest = {
    budget: {
      mode: targets?.budget ?? "normal",
      cheapTagged: recipes.filter((r) => (r.tags ?? []).includes("cheap")).length,
      eligibleRecipes: recipes.length,
    },
    useSoon: {
      matchedFoods: useSoonFoods.length,
      datedPantryRows: datedPantry.length,
      onHandFoods: onHandFoods.length,
    },
    // P11: what LAST week's evidence changed about this one. A loop that
    // reports nothing is the dark-engine failure, and this one is easy to
    // wire and then forget, because nothing visibly breaks when it stops.
    household: {
      drainDownIso: drainDownIso ?? null,
      daysAfterDeparture: drainDownIso ? dates.filter((d) => isGone(d)).length : 0,
    },
    review: {
      read: Boolean(review),
      tossedFoods: reviewTossedFoods.length,
      skippedRecipes: reviewSkippedIds.size,
      penalisedPicks: next.entries.filter(
        (e) =>
          e.recipeId &&
          (reviewSkippedIds.has(e.recipeId) ||
            foodMatchCount(byId.get(e.recipeId) ?? {}, reviewTossedFoods) > 0),
      ).length,
    },
    philosophy: {
      groupsTargeted: Object.keys(dailyDozenPerDay ?? {}).length,
      vector: dailyDozenPerDay ?? {},
      weeklyGapsOpen: gaps.weekly.length,
    },
    macroTopUp: topUpReport.macroTopUp ?? { budget: "unknown", ranButDidNotReport: true },
    fixedSlots: {
      declared: Object.keys(fixedSlotsRaw).length,
      applied: [...fixedBySlot.keys()],
      misses: fixedSlotMisses,
      snackPortable: targets?.snackPortable === true,
      snackPortableRelaxed,
      snackWeekly: snackWeeklyMode,
      weeklySnackId: snackWeeklyMode ? (bufferPick?.id ?? null) : null,
      snackWeeklyRelaxed,
      dinnerAnchor: targets?.dinnerAnchor === true,
      dinnerAnchorRelaxed,
    },
    leftovers: {
      cookDays: cookDaySet ? [...cookDaySet].sort() : null,
      cookNights: dinnerNights.cook,
      leftoverNights: dinnerNights.leftover,
      uncoveredNights: dinnerNights.uncovered,
    },
    // 7.11 (P5): the away/swipe credit and the remaining-need density the
    // committees actually aimed at — the arbitrage can never go dark again
    away: {
      slots: awayCredit.slots,
      swipeSlots: pinnedEntries.filter((e) => e.out && /** @type {any} */ (e).currency).length,
      creditCalories: awayCredit.calories,
      creditProtein: awayCredit.protein,
      cookedNeedRatio: Math.round(remainingNeedRatio * 1000) / 1000,
      needRatioClamped:
        caloriesTarget > 0 &&
        liveDates.length > 0 &&
        ((weekProteinNeed * 4) / weekCaloriesNeed < 0.05 ||
          (weekProteinNeed * 4) / weekCaloriesNeed > 1),
      fullNeedRatio:
        caloriesTarget > 0 ? Math.round(((proteinTarget * 4) / caloriesTarget) * 1000) / 1000 : 0,
    },
    floors: (() => {
      let cal = 0;
      let prot = 0;
      for (const d of liveDates) {
        const t = dayTotals(next.entries, byId, d);
        cal += t.calories;
        prot += t.protein;
      }
      const days = Math.max(1, liveDates.length);
      return {
        calories: floors.calories,
        protein: floors.protein,
        proteinShortDays: proteinShortDays.length,
        calorieShortDays: calorieShortDays.length,
        liveDays: liveDates.length,
        avgCalories: Math.round(cal / days),
        avgProteinG: Math.round(prot / days),
        proteinTargetG: proteinTarget,
        proteinAimG: ceilings.protein == null ? null : proteinAim,
        trimResidualDays: (topUpReport.proteinTrim?.residualDays ?? []).length,
        trimResiduals: topUpReport.proteinTrim?.residualDays ?? [],
      };
    })(),
  };

  return {
    plan: next,
    report: {
      manifest: engineManifest,
      shared: overlap.shared,
      distinctItems: overlap.distinctItems,
      proteinShortDays,
      calorieShortDays,
      foodGroupGaps: gaps.perDay,
      foodGroupGapsWeekly: gaps.weekly,
      poolInsufficient,
      calorieOverDays,
      proteinOverDays,
      timeBudgetRelaxed,
      outDays,
      // said out loud, never silent: these days were not planned, an
      // occasion owns them and generation deliberately did not touch them
      occasionDays: [...heldDates].sort().map((date) => ({
        date,
        occasion: plan.entries.find((e) => e.date === date && e.occasion)?.occasion ?? "",
        name: plan.entries.find((e) => e.date === date && e.occasionName)?.occasionName ?? "",
      })),
    },
  };
}
