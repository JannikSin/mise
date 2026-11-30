// Weekly plan operations (plans/<week>.json). Entries carry a unique id —
// the key mergeFieldWise prefers — so multiple entries may STACK in the same
// date+slot and two devices editing the same week merge cleanly.
import { isoWeekId, localIsoDate, parseLocalIso, tripDates } from "./dates.js";
import { CHECK_LABEL_TERMS } from "./targets.js";

/**
 * @typedef {{ id: string, date: string, slot: string, recipeId?: string, freeText?: string, servings: number, pinned?: boolean, fixed?: boolean, out?: boolean, currency?: string, table?: string, viewRecipeId?: string, cookTotal?: number, leftoverOf?: string, leftoverDate?: string, cookId?: string, cookName?: string, estCalories?: number, estProtein?: number, cookedAt?: string, eatenAt?: string, cookSeconds?: number, cookComment?: string, preparedOn?: string, leftoverPrepared?: string, batchAlongside?: { name: string, date: string, cookId?: string, cookName?: string, proteinFresh?: string, freshNights?: string[] }, proteinFresh?: string, freshNights?: string[], freshMeat?: { food: string, qty: number, unit: string }[], occasion?: string, occasionName?: string, occasionNote?: string, potFromBank?: boolean, useItUp?: boolean, fromTable?: string, took?: Record<string, any>[] }} PlanEntry
 * @typedef {{ recipeId: string, portions: number }} PlanBuffer
 * @typedef {{ week: string, entries: PlanEntry[], locked?: boolean, shoppedAt?: string, buffer?: PlanBuffer, unlocked?: string[], manifest?: Record<string, any>, fallback?: { savedAt: string, entries: PlanEntry[] }, spend?: { store: string, date: string, total: number }[], reviewNote?: string, ateDays?: string[] }} Plan
 */
// cookedAt is optional; absent = not confirmed cooked. Set (local YYYY-MM-DD)
// by the DONE button at the end of Cook mode — the honest-state rule: a past
// date never implies eaten, only a confirmation does.
// shoppedAt is optional; absent = groceries NOT confirmed for this week. Set
// when a receipt is scanned and applied (the receipt IS the confirmation);
// cook reminders (Worker cron) fire only for shopped weeks.
// buffer is optional; absent = no weekly buffer (pre-buffer data, unchanged).
// It names ONE batch-prepped snack recipe for the whole week — the measured
// fridge stand-by for any moment of extra hunger — plus how many portions the
// Sunday batch makes. Chosen by GENERATE WEEK, shopped by deriveShoppingList,
// tallied per day on the Today view (fitness/daily.json `buffer` count).
// pinned is optional; absent = unpinned (today's default, unchanged). true =
// GENERATE WEEK must never clear or overwrite this entry (app/lib/weekbuilder.js).
// locked is optional; absent = unlocked (today's default, unchanged). true =
// you've already shopped for this week — GENERATE WEEK/RE-ROLL WEEK refuse to
// run and individual edits (add/remove/move) ask for confirmation first.
// occasion / occasionName / occasionNote are optional; absent = a normal
// entry. Present = this entry was placed by a dated OCCASION (app/lib/
// occasions.js) and its DATE is held: generateWeek leaves the whole day
// alone, exactly like a day already eaten, so no macro top-up stacks snacks
// onto a clear-liquid prep day. `occasion` is the occasion id (also the
// removal key), `occasionName` is what the day's banner reads, `occasionNote`
// is the per-item instruction ("cold, through a straw").
// out is optional; absent = a normal entry. true = this slot is an
// EATING-OUT placeholder (free lunch, restaurant dinner): always paired with
// pinned:true so GENERATE WEEK leaves the slot alone, carries freeText so
// every view renders it, and, being freeText, contributes nothing to the
// shopping list. estCalories/estProtein carry the restaurant meal's ASSUMED
// macros (slotMacroEstimate: pool average x an undershoot factor), counted by
// dayTotals so the rest of the day is planned around a realistic day total
// instead of a fictional 0-calorie dinner.

/** The valid slot keys, in display order (docs/SCHEMAS.md plan section). */
export const SLOT_KEYS = ["breakfast", "lunch", "dinner", "smoothie", "snack"];

/**
 * WHO COOKS THIS, on the plan row (David, 2026-09-13: "should be more clear
 * about who cooks each meal"). One short chip per shared or leftover meal:
 * the cook by name ("you cook" on the cook's own device), a leftover night
 * names the day of the pot it eats and who cooked it, and a dish everyone
 * assembles for themselves says so. A plain solo meal gets nothing: the whole
 * plan is yours.
 * @param {Record<string, any>} entry a plan entry (derived table rows carry cookId, cookName, leftoverOf, leftoverDate)
 * @param {string} me the profile looking at the plan
 * @param {(iso: string) => string} dayName renders "2026-09-08" as "Tue"
 * @param {boolean} [perBowl] the dish is assembled per person (portions.isPerBowl)
 * @returns {string}
 */
export function cookLine(entry, me, dayName, perBowl = false) {
  const e = entry ?? {};
  const who = e.cookId ? (e.cookId === me ? "you" : String(e.cookName ?? e.cookId)) : "";
  const cooked = who ? (who === "you" ? ", you cooked it" : `, ${who} cooked it`) : "";
  // THE SUNDAY BATCH (2026-09-24): the batch nights say where the food is
  // MEAL B (2026-10-25): prepped Sunday all but the meat, which is cooked
  // tonight, or was cooked on the pot's first night
  const fresh = e.proteinFresh === "once" || e.proteinFresh === "daily";
  // Sunday's cook PREPPED meal B; the meat is cooked on its night
  const prepped = who ? (who === "you" ? ", you prepped it" : `, ${who} prepped it`) : "";
  if (typeof e.preparedOn === "string")
    return fresh
      ? `🥘 ${dayName(e.preparedOn)} prep, cook the meat tonight${prepped}`
      : `🥘 ${dayName(e.preparedOn)} batch, reheat${cooked}`;
  if (e.leftoverOf && typeof e.leftoverPrepared === "string")
    return fresh
      ? e.proteinFresh === "daily"
        ? `🥘 ${dayName(e.leftoverPrepared)} prep, cook tonight's meat${prepped}`
        : `🥘 ${dayName(e.leftoverPrepared)} prep and ${typeof e.leftoverDate === "string" ? `${dayName(e.leftoverDate)}'s` : "the"} meat, reheat${prepped}`
      : `🥘 ${dayName(e.leftoverPrepared)} batch, reheat${cooked}`;
  if (e.batchAlongside && who) {
    const lead = who === "you" ? "🍳 you cook" : `🍳 ${who} cooks`;
    // the batch names its own cook when that is someone else (2.0, I-14,
    // P3d): "plus the batch" credited it to tonight's cook on one phone while
    // the batch's own row credited the other person on the other phone
    const bc = e.batchAlongside.cookId;
    if (bc && bc !== e.cookId) {
      const bwho = bc === me ? "you cook" : `${String(e.batchAlongside.cookName ?? bc)} cooks`;
      return `${lead} · ${bwho} the batch for ${dayName(e.batchAlongside.date)}: ${e.batchAlongside.name}`;
    }
    return `${lead} · plus the batch for ${dayName(e.batchAlongside.date)}: ${e.batchAlongside.name}${e.batchAlongside.proteinFresh ? ", all but the meat" : ""}`;
  }
  if (e.leftoverOf) {
    const src =
      typeof e.leftoverDate === "string"
        ? e.leftoverDate
        : typeof e.leftoverOf === "string" && /^\d{4}-\d{2}-\d{2}$/.test(e.leftoverOf)
          ? e.leftoverOf
          : "";
    const day = src ? dayName(src) : "";
    return `♻ leftovers${day ? ` of ${day}` : ""}${cooked}`;
  }
  if (e.table && perBowl) return "🥣 each makes their own";
  if (who) return who === "you" ? "🍳 you cook" : `🍳 ${who} cooks`;
  if (e.cookTotal) return "🍳 you cook";
  return "";
}

/** Console display names per slot — single source for every view.
 * @type {Record<string, { label: string, full: string }>} */
export const SLOT_META = {
  breakfast: { label: "BRK", full: "Breakfast" },
  lunch: { label: "LUN", full: "Lunch" },
  dinner: { label: "DIN", full: "Dinner" },
  smoothie: { label: "SMO", full: "Smoothie" },
  snack: { label: "SNK", full: "Snack" },
};

/**
 * Recipes keyed by id — the lookup shape dayTotals and the views consume.
 * @param {Record<string, any>[]} recipes
 * @returns {Map<string, any>}
 */
export function recipesById(recipes) {
  return new Map(recipes.map((r) => [r.id, r]));
}

/**
 * Keyword classes over NON-optional ingredient food names, used by `dietOf`
 * to classify an untagged legacy recipe's dietary pattern (survey-v2 Q9). A
 * recipe carrying a {"vegan","vegetarian","pescatarian"} tag short-circuits
 * the classifier; this is only the fallback for the untagged legacy bank.
 * "butter" intentionally lives in DAIRY per the design — the plant recipes it
 * would false-positive (peanut/almond butter) all carry the vegan tag, so the
 * short-circuit protects them before the classifier ever runs.
 */
const DIET_KEYWORDS = {
  meat: [
    "chicken",
    "beef",
    "turkey",
    "pork",
    "lamb",
    "kofta",
    "sausage",
    "bacon",
    "ham",
    "prosciutto",
    "veal",
    "duck",
    "bulgogi",
    "meatball",
  ],
  fish: [
    "salmon",
    "tuna",
    "cod",
    "shrimp",
    "anchovy",
    "dashi",
    "sardine",
    "mackerel",
    "crab",
    "prawn",
    "fish sauce",
    "tilapia",
    "halibut",
    "trout",
  ],
  dairy: [
    "milk",
    "yogurt",
    "cheese",
    "whey",
    "butter",
    "feta",
    "halloumi",
    "cottage",
    "parmesan",
    "cream",
    "kefir",
    "ghee",
  ],
  egg: ["egg"],
};

/** Which recipe classifications each profile diet admits (strictest last). */
const DIET_ADMITS = {
  omnivore: new Set(["omnivore", "pescatarian", "vegetarian", "vegan"]),
  pescatarian: new Set(["pescatarian", "vegetarian", "vegan"]),
  vegetarian: new Set(["vegetarian", "vegan"]),
  vegan: new Set(["vegan"]),
};

/**
 * Classify a recipe's dietary pattern (survey-v2 Q9 FILTER). A diet tag wins;
 * otherwise keyword classes over non-optional ingredient names decide, in
 * decreasing strictness: any MEAT -> omnivore, else any FISH -> pescatarian,
 * else any DAIRY/EGG -> vegetarian, else vegan. optional:true ingredients are
 * skipped so "add ground turkey if you want" never disqualifies a plant chili.
 * @param {Record<string, any>} recipe
 * @returns {"omnivore" | "pescatarian" | "vegetarian" | "vegan"}
 */
export function dietOf(recipe) {
  const tag = (recipe.tags ?? []).find(
    (/** @type {string} */ t) => t === "vegan" || t === "vegetarian" || t === "pescatarian",
  );
  if (tag) return tag;
  const foods = (recipe.ingredients ?? [])
    .filter((/** @type {any} */ ing) => !ing.optional)
    .map((/** @type {any} */ ing) => String(ing.food ?? "").toLowerCase());
  const has = (/** @type {string[]} */ list) =>
    foods.some((/** @type {string} */ f) => list.some((k) => f.includes(k)));
  if (has(DIET_KEYWORDS.meat)) return "omnivore";
  if (has(DIET_KEYWORDS.fish)) return "pescatarian";
  if (has(DIET_KEYWORDS.dairy) || has(DIET_KEYWORDS.egg)) return "vegetarian";
  return "vegan";
}

/**
 * A profile's working recipe pool from the shared bank plus its own recipes
 * (recipe-bank pilot). Bank recipes tagged with `phases` only serve profiles
 * in one of those phases; an untagged bank recipe serves everyone. A
 * profile's OWN recipes always make the pool — same id as a bank recipe
 * means the profile's adjusted variant wins (e.g. Mom's 480-kcal kofta over
 * the bank's 842-kcal one) — and are never phase-filtered: if you made it
 * for yourself, it's yours.
 * Bank recipes are also screened against the profile's `diet` (survey-v2 Q9,
 * a FILTER: serving beef to a vegetarian is a trust-ending bug) and its
 * `avoidIngredients` (targets.json): case-insensitive substring match on
 * ingredient food names, so "onion" excludes "red onion" and "green onion"
 * too. The avoid screen SKIPS optional:true ingredients — an optional yogurt
 * topping must not drop a recipe from a dairy-free pool. Own recipes are
 * exempt from both — they were authored for this profile and already respect
 * its rules (Mom's 58 were hand-swept for onion; David's bank recipes were
 * not, which is exactly why this screen exists).
 * @param {Record<string, any>[]} bank recipes/ at the data-repo root
 * @param {Record<string, any>[]} own the profile's scoped recipes/ (empty for david — his own ARE the bank)
 * @param {string | undefined} phase the profile's targets.phase
 * @param {string[]} [avoid] the profile's targets.avoidIngredients
 * @param {string} [diet] the profile's targets.diet (absent = omnivore, no diet filter)
 * @param {string[]} [avoidRecipes] the profile's targets.avoidRecipes: recipe
 *   ids banned outright ("never show me the office lunch box again", David
 *   2026-08-01). Unlike every other screen this one also applies to OWN
 *   recipes — a ban is a ban — so the recipe vanishes from this profile's
 *   cookbook, generator, and swap suggestions everywhere the merged pool is
 *   the source of truth.
 * @returns {Record<string, any>[]}
 */
export function mergeRecipePool(bank, own, phase, avoid, diet, avoidRecipes) {
  const banned = new Set(avoidRecipes ?? []);
  /** @type {Map<string, Record<string, any>>} */
  const byId = new Map();
  for (const r of bank) {
    if (banned.has(r.id)) continue;
    if (Array.isArray(r.phases) && phase && !r.phases.includes(phase)) continue;
    if (recipeConflicts(r, diet, avoid).length > 0) continue;
    byId.set(r.id, r);
  }
  for (const r of own) {
    if (banned.has(r.id)) continue;
    // OWN recipes are screened too (David, 2026-08-10). They used to be exempt
    // on the reasoning that a human authored them for this profile and had
    // already respected its rules. That held only while a human wrote every
    // one: the exemption followed the DIRECTORY, not any actual verification,
    // so anything that ever generates a file into profiles/<id>/recipes/ would
    // inherit a bypass around the one screen the app calls trust-ending.
    // Verified before shipping: this removes ZERO of the 58 hand-written
    // variants on disk, so it costs nothing today and closes the hole for good.
    if (recipeConflicts(r, diet, avoid).length > 0) continue;
    byId.set(r.id, r);
  }
  return [...byId.values()];
}

/**
 * THE auto-plan trust fence, shared by the week generator and the brigade
 * pool so the two gates can never drift apart again. An AI-written recipe —
 * invented (`ai-special`) or annotated-from-source (`hbp-annotated`) — is
 * choosable deliberately from the cookbook but never auto-planned until a
 * human sets `promoted: true` (council 2026-07-23: "AI at the table, never
 * in the plan"). Keyed on TAGS, the field the writers actually set: the old
 * brigade fence keyed on `recipe.source`, which no recipe on disk carries,
 * so it never fired.
 * @param {Record<string, any>} recipe
 * @returns {boolean} true when auto-planners must skip this recipe
 */
export function untrustedForAutoPlan(recipe) {
  const tags = recipe.tags ?? [];
  if (!(tags.includes("ai-special") || tags.includes("hbp-annotated"))) return false;
  // PROMOTION GOES THROUGH THE AUDIT, NEVER AROUND IT (canon P12: "a recipe
  // brought in mid-week through the annotator is a guest of the plan, not a
  // member of the bank... promoted into the bank only through this audit").
  // `promoted: true` used to be the entire gate, so one hand-set boolean
  // walked an unaudited recipe into GENERATE — precisely the door the
  // promise says stays shut. Both conditions now, or it stays a guest.
  return recipe.promoted !== true || !recipe.audited;
}

/**
 * THE auto-plan eligibility fence, ONE name for every engine (monolith,
 * 2026-08-30). Before this predicate existed the week generator, the brigade
 * pool and the AI week run each carried their own subset of these rules, and
 * the gaps between them are where the sick-day sports drinks got into live
 * smoothie slots. A recipe failing here is still choosable BY HAND everywhere
 * — this fences auto-planners only.
 *  - occasion-only / remedy: sick-day food plans only through an occasion.
 *  - the AI trust fence (untrustedForAutoPlan, council 2026-07-23).
 *  - a drink is never auto-planned as a snack: an auto-planned 60 kcal iced
 *    tea occupying the day's snack slot is how a gain day starves politely.
 *    The bank spells the tag two ways ("drink" on the coolers, "beverage" on
 *    the latte) — both count, or the rule has a synonym-shaped hole
 *    (Final Gate Realist, 2026-08-30: a 2× skim-milk latte planned as the
 *    day's snack through exactly that hole).
 * @param {Record<string, any>} recipe
 * @returns {boolean}
 */
export function autoPlanEligible(recipe) {
  const tags = recipe.tags ?? [];
  if (tags.includes("occasion-only") || tags.includes("remedy")) return false;
  if (untrustedForAutoPlan(recipe)) return false;
  if (recipe.mealType === "snack" && (tags.includes("drink") || tags.includes("beverage")))
    return false;
  // a fridge component (labneh, raita, pickled onions) goes WITH a dinner;
  // it is never a planned snack of its own (2026-10-17, the import)
  if (tags.includes("fridge-component")) return false;
  return true;
}

/**
 * Every row that can reach somebody's plate: the ingredients, plus a rotating
 * recipe's `rotation.keep` and its WHOLE `rotation.pool`, because the plate
 * and the recipe page print the day's rotation picks, not the ingredients
 * (shrike audit 10/25, S-B1: the berry-greens smoothie's pool carried peanut
 * butter, the screen read only `ingredients`, and Elliot's plate said "0.5 tbsp
 * peanut butter" four days of seven). The whole pool, not today's picks: the
 * screen has no date, and a pool row is on some day's plate, so it fails closed.
 * @param {Record<string, any>} recipe
 * @returns {Record<string, any>[]}
 */
export function plateRows(recipe) {
  const rot = recipe?.rotation;
  return [
    ...(recipe?.ingredients ?? []),
    ...(Array.isArray(rot?.keep) ? rot.keep : []),
    ...(Array.isArray(rot?.pool) ? rot.pool : []),
  ];
}

/**
 * The hard screen's term match, shared so a plate that strips a row matches
 * exactly what the screen would have refused.
 * @param {string[] | undefined} avoid
 * @returns {(food: unknown) => string | undefined} the avoid term a food name hits
 */
export function avoidMatcher(avoid) {
  // a plural avoid also catches its singular (Tribunal, 2026-10-18: "peanuts"
  // never matched "peanut butter"); stricter only, so it can never let a
  // dish through that the plain term refused
  const terms = (avoid ?? [])
    .map((t) => String(t).toLowerCase().trim())
    .filter(Boolean)
    .flatMap((t) => (t.length > 3 && /s$/.test(t) ? [t, t.replace(/(es|s)$/, "")] : [t]));
  // "japanese-style curry" and "japanese  curry" are "japanese style curry":
  // a folded match too, so a hyphen or a double space never hides a term
  // (Tribunal Red Team, 1.95 loop 3). Only ever refuses more.
  const fold = (/** @type {string} */ x) => x.replace(/[-_]+/g, " ").replace(/\s+/g, " ");
  return (raw) => {
    const food = String(raw ?? "").toLowerCase();
    return terms.find((t) => food.includes(t) || fold(food).includes(fold(t)));
  };
}

/**
 * THE shared diet/avoid screen (Tribunal amendment 1): the same predicate
 * mergeRecipePool filters with, exported so table creation and derivation
 * can never bypass it. Returns human-readable conflict reasons, empty =
 * clean. Optional ingredients never trigger the avoid screen.
 * @param {Record<string, any>} recipe
 * @param {string} [diet] the profile's targets.diet (absent/omnivore = no diet screen)
 * @param {string[]} [avoid] the profile's targets.avoidIngredients
 * @param {string[]} [avoidRecipes] the profile's targets.avoidRecipes — a
 *   banned recipe id conflicts here too, so a hand-set table can't pin food
 *   a profile has sworn off (the seat screen and derivation both route
 *   through this predicate; a screen with a bypass is not a screen)
 * @returns {string[]} conflict reasons, e.g. ["contains shallot", "not vegetarian"]
 */
export function recipeConflicts(recipe, diet, avoid, avoidRecipes) {
  /** @type {string[]} */
  const reasons = [];
  if ((avoidRecipes ?? []).includes(recipe.id)) reasons.push("on their never-again list");
  const admits =
    diet && diet !== "omnivore"
      ? DIET_ADMITS[/** @type {keyof typeof DIET_ADMITS} */ (diet)]
      : null;
  if (admits && !admits.has(dietOf(recipe))) reasons.push(`not ${diet}`);
  const hitOf = avoidMatcher(avoid);
  for (const ing of plateRows(recipe)) {
    if (ing.optional) continue; // optional ingredients never trigger the avoid screen
    const hit = hitOf(ing.food);
    if (hit && !reasons.includes(`contains ${hit}`)) reasons.push(`contains ${hit}`);
  }
  return reasons;
}

/**
 * Hand-written allergen-family synonyms (per-person-plates-design §8.2).
 * The substring screen alone misses family members ("onion" never matches
 * "leek"), and the AI tailor that used to be a weak semantic backstop is
 * being retired. SOFT TIER ONLY: these expand the serve-step notes below,
 * never the hard recipeConflicts screen — widening that predicate would
 * silently shrink every recipe pool in the app (it has eight call sites,
 * including the week generator and the brigade intersection screen).
 * Promoting a family into the hard screen is a separate, data-reviewed
 * change with a pool-size test.
 */
const AVOID_FAMILIES = /** @type {Record<string, string[]>} */ ({
  onion: ["onion", "shallot", "scallion", "leek", "chive", "ramp"],
  shallot: ["onion", "shallot", "scallion", "leek", "chive", "ramp"],
});

/** @param {string[] | undefined} avoid @returns {string[]} lowercase terms + family synonyms */
export function expandAvoidTerms(avoid) {
  const out = new Set();
  for (const t of avoid ?? []) {
    const term = String(t).toLowerCase().trim();
    if (!term) continue;
    out.add(term);
    for (const syn of AVOID_FAMILIES[term] ?? []) out.add(syn);
  }
  return [...out];
}

/**
 * The SOFT seating tier (per-person-plates-design §8.2): matches the hard
 * screen deliberately skips. Two sources: `optional: true` ingredient rows
 * (which never unseat, but must never be silently plated to the person
 * avoiding them — Red Team walked an optional red-onion garnish straight
 * onto an un-skippable serve line), and family-synonym matches on any row.
 * Returns the matched food names, empty = nothing to note. A match here
 * NEVER unseats; it turns into a named note on the serve step.
 * @param {Record<string, any>} recipe
 * @param {string[]} [avoid]
 * @returns {string[]} matched ingredient food names, deduped
 */
export function softAvoidMatches(recipe, avoid) {
  const hardOf = avoidMatcher(avoid);
  const soft = expandAvoidTerms(avoid);
  /** @type {string[]} */
  const out = [];
  for (const ing of plateRows(recipe)) {
    const food = String(ing.food ?? "").toLowerCase();
    // the hard screen's own match counts too, so an optional "peanut butter"
    // row is noted for an avoid stored as "peanuts"
    const hitsHard = Boolean(hardOf(food));
    const hitsSoft = hitsHard || soft.some((t) => food.includes(t));
    if (!hitsSoft) continue;
    // non-optional hard hits already unseat via recipeConflicts; everything
    // else (optional rows, synonym-only matches) is the soft tier
    if (!ing.optional && hitsHard) continue;
    if (!out.includes(String(ing.food))) out.push(String(ing.food));
  }
  return out;
}

/**
 * The "check the label" lines for one seat (targets.js CHECK_LABEL_TERMS):
 * packaged rows whose allergen status the food name cannot tell, for a seat
 * whose avoid list names that allergen. Rows the hard screen already refuses
 * are skipped (that seat is not eating it). Every row that can reach a plate
 * counts, optional and rotation rows too. Never unseats.
 * @param {Record<string, any>} recipe
 * @param {string[] | null | undefined} avoid
 * @returns {string[]} e.g. ["check the label for peanut: semisweet chocolate chips, granola"]
 */
export function labelChecks(recipe, avoid) {
  const mine = (avoid ?? []).map((t) => String(t).toLowerCase());
  const hardOf = avoidMatcher(avoid ?? []);
  /** @type {string[]} */
  const out = [];
  for (const [allergen, terms] of Object.entries(CHECK_LABEL_TERMS)) {
    if (!mine.some((t) => t.includes(allergen))) continue;
    /** @type {string[]} */
    const foods = [];
    for (const ing of plateRows(recipe)) {
      const food = String(ing.food ?? "");
      const low = food.toLowerCase();
      if (hardOf(low) || !terms.some((t) => low.includes(t))) continue;
      if (!foods.includes(food)) foods.push(food);
    }
    if (foods.length > 0) out.push(`check the label for ${allergen}: ${foods.join(", ")}`);
  }
  return out;
}

/**
 * Sunday..Saturday dates of a week id like "2026-W28" (weeks start on
 * Sunday since 2026-09-05; the id is the ISO number of the week whose Monday
 * is day two — see isoWeekId in dates.js).
 * @param {string} weekId
 * @returns {string[]}
 */
export function datesOfWeek(weekId) {
  const m = weekId.match(/^(\d{4})-W(\d{2})$/);
  if (!m) return [];
  const isoYear = Number(m[1]);
  const week = Number(m[2]);
  // ISO 8601: week 1 contains Jan 4; the ISO week starts Monday, ours the
  // day before it
  const jan4 = new Date(isoYear, 0, 4);
  const week1Monday = new Date(isoYear, 0, 4 - ((jan4.getDay() + 6) % 7));
  const out = [];
  for (let i = -1; i < 6; i++) {
    const d = new Date(week1Monday);
    d.setDate(week1Monday.getDate() + (week - 1) * 7 + i);
    out.push(localIsoDate(d));
  }
  return out;
}

/**
 * The prep Sunday for a week: since 2026-09-05 that is the week's OWN first
 * day (Sunday opens the week), so batch cooking on Sunday preps the week you
 * are looking at, not the next one.
 * @param {string} weekId
 * @returns {string}
 */
export function prepSundayOf(weekId) {
  return datesOfWeek(weekId)[0] ?? "";
}

/**
 * The trip BUILD shops while `viewWeek` is on screen (the buy day, David
 * 2026-09-25). On the current week: the trip holding the first day still
 * to plan (`startIso`, planStartIso: after 7:30 pm that is tomorrow, so a
 * Thursday-night build already buys the next Friday's trip). On a future
 * week: the trip holding that week's Sunday, which is the next shop that
 * week needs. A PAST week has no trip (null): browsing back never shops.
 * (Saturday after 7:30 pm the current week is still on screen but its days
 * are done; its trip is then the one holding Sunday, never nothing.)
 * The trip never starts before `startIso` (2.0, I-05): a trip already under
 * way returns only its days from `startIso` on, so it can be shorter than 7.
 * @param {string} viewWeek
 * @param {string} todayIso YYYY-MM-DD, the calendar day
 * @param {string} startIso YYYY-MM-DD, the first day still to plan
 * @param {number} buyDay 0 Sun … 6 Sat
 * @returns {string[] | null}
 */
export function tripFor(viewWeek, todayIso, startIso, buyDay) {
  const first = datesOfWeek(viewWeek)[0];
  if (!first) return null;
  const last = /** @type {string} */ (datesOfWeek(viewWeek)[6]);
  if (last < todayIso) return null;
  const from = first > startIso ? first : startIso;
  const trip = tripDates(from, buyDay);
  // A TRIP NEVER STARTS IN THE PAST (Mise 2.0, I-05; post-mortem 4: a Sunday
  // BUILD with a Friday buy day showed Fri to Thu). Shopping after the buy
  // day buys what is left of that trip, from the first day still to plan to
  // the day before the next buy day, so the next trip never buys a day twice
  // (Tribunal Realist + Engineer, 2.0 loop 1: a seven-day window from today
  // overlapped it by one to three days).
  return trip.filter((d) => d >= startIso);
}

/**
 * The days BUILD's day chips offer (David, 2026-10-23: "you should be able to
 * select the days that you want to buy and build for up to a week"): the
 * seven days from the first day still to plan, whatever the buy day. Picking
 * none still builds the trip (tripFor).
 * @param {string} startIso YYYY-MM-DD, the first day still to plan
 * @returns {string[]}
 */
export function pickableDays(startIso) {
  const d = parseLocalIso(startIso);
  const out = [];
  for (let i = 0; i < 7; i++) {
    out.push(localIsoDate(d));
    d.setDate(d.getDate() + 1);
  }
  return out;
}

/**
 * The days one BUILD shops: the picked days when there are any (kept to
 * pickableDays, so never a past day and never more than a week), else the
 * trip. A past week (trip null) keeps its whole-week build.
 * @param {string[] | null} trip tripFor's answer
 * @param {string[] | undefined} picked
 * @param {string} startIso
 * @returns {string[] | null}
 */
export function buildDays(trip, picked, startIso) {
  if (!trip || !picked?.length) return trip;
  const allowed = new Set(pickableDays(startIso));
  const days = [...new Set(picked)].filter((d) => allowed.has(d)).sort();
  return days.length > 0 ? days : trip;
}

/**
 * ISO week id shifted by n weeks — derived from datesOfWeek/isoWeekId so the
 * week-1 math lives in exactly one place.
 * @param {string} weekId
 * @param {number} delta
 * @returns {string}
 */
export function shiftWeek(weekId, delta) {
  const first = datesOfWeek(weekId)[0];
  const d = parseLocalIso(first ?? "");
  d.setDate(d.getDate() + delta * 7);
  return isoWeekId(d);
}

/** @returns {string} unique-per-device entry id */
function genId() {
  return crypto.randomUUID().slice(0, 8);
}

/**
 * Deterministic id for a legacy (pre-id) entry: two devices independently
 * self-healing the same file MUST agree on ids, or id-keyed merges would
 * duplicate entries and resurrect deletions. FNV-1a over the entry's stable
 * content plus its index among identical twins.
 * @param {Record<string, any>} e
 * @param {number} twinIndex
 * @returns {string}
 */
function legacyId(e, twinIndex) {
  const s = `${e.date}|${e.slot}|${e.recipeId ?? ""}|${e.freeText ?? ""}|${e.servings}|${twinIndex}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `l${h.toString(16).padStart(8, "0")}`;
}

/**
 * Append a planned item; entries stack, nothing is replaced. Pure.
 * @param {Plan} plan
 * @param {string} date
 * @param {string} slot
 * @param {{ recipeId?: string, freeText?: string, servings: number, pinned?: boolean, fixed?: boolean, out?: boolean, estCalories?: number, estProtein?: number, table?: string, eatenAt?: string, useItUp?: boolean }} content
 * @returns {Plan}
 */
export function addEntry(plan, date, slot, content) {
  return { ...plan, entries: [...plan.entries, { id: genId(), date, slot, ...content }] };
}

/**
 * @param {Plan} plan
 * @param {string} id
 * @returns {Plan}
 */
export function removeEntryById(plan, id) {
  return { ...plan, entries: plan.entries.filter((e) => e.id !== id) };
}

/**
 * @param {Plan} plan
 * @param {string} id
 * @param {string} date
 * @param {string} slot
 * @returns {Plan}
 */
export function moveEntry(plan, id, date, slot) {
  return {
    ...plan,
    entries: plan.entries.map((e) => (e.id === id ? { ...e, date, slot } : e)),
  };
}

/**
 * Flip one entry's pinned flag by id. Pure.
 * @param {Plan} plan
 * @param {string} id
 * @returns {Plan}
 */
export function togglePinById(plan, id) {
  return {
    ...plan,
    entries: plan.entries.map((e) => (e.id === id ? { ...e, pinned: !e.pinned } : e)),
  };
}

/** The eating-out placeholder a slot's OUT toggle creates. */
export const OUT_TEXT = "eating out";

/**
 * Deliberate UNDERSHOOT on the eating-out macro estimate (David's call,
 * 2026-07-20): you don't know what the restaurant serves until you've eaten
 * it, so credit slightly less than average and let the generator's snack
 * top-up close the small remaining gap — a snack you can skip if dinner ran
 * big beats a day planned around calories that never arrived.
 */
const OUT_ESTIMATE_RATIO = 0.85;

/**
 * Fallback per-slot estimates for an empty recipe pool (fresh profile,
 * recipes not loaded): rough shares of a ~3400 kcal day, same shape the
 * pool average would produce.
 */
const OUT_FALLBACK = {
  breakfast: { calories: 600, protein: 30 },
  lunch: { calories: 800, protein: 40 },
  dinner: { calories: 900, protein: 45 },
  smoothie: { calories: 650, protein: 40 },
  snack: { calories: 250, protein: 15 },
};

/**
 * The macro credit an eating-out slot is assumed to deliver: the profile
 * pool's average calories/protein for that meal type, times the undershoot
 * ratio. Falls back to a fixed per-slot table when the pool has no recipes
 * of that type.
 * @param {Record<string, any>[]} recipes the profile's recipe pool
 * @param {string} slot
 * @returns {{ estCalories: number, estProtein: number }}
 */
export function slotMacroEstimate(recipes, slot) {
  const pool = recipes.filter((r) => r.mealType === slot && (r.nutrition?.calories ?? 0) > 0);
  const base =
    pool.length > 0
      ? {
          calories: pool.reduce((s, r) => s + (r.nutrition?.calories ?? 0), 0) / pool.length,
          protein: pool.reduce((s, r) => s + (r.nutrition?.protein ?? 0), 0) / pool.length,
        }
      : (OUT_FALLBACK[/** @type {keyof typeof OUT_FALLBACK} */ (slot)] ?? OUT_FALLBACK.dinner);
  return {
    estCalories: Math.round((base.calories * OUT_ESTIMATE_RATIO) / 5) * 5,
    estProtein: Math.round(base.protein * OUT_ESTIMATE_RATIO),
  };
}

/**
 * The eating-out placeholder entry at date+slot, if any.
 * @param {PlanEntry[]} entries
 * @param {string} date
 * @param {string} slot
 * @returns {PlanEntry | undefined}
 */
export function outEntryAt(entries, date, slot) {
  return entries.find((e) => e.date === date && e.slot === slot && e.out);
}

/**
 * Flip a slot's eating-out state. OFF→ON (marking out): every entry in the
 * slot is replaced by one pinned placeholder — the whole point is "get rid of
 * the planned meal, don't shop for it, don't re-roll it". ON→OFF: the
 * placeholder is removed and the slot is empty again (drag or GENERATE fills
 * it). Pure.
 * @param {Plan} plan
 * @param {string} date
 * @param {string} slot
 * @param {{ estCalories: number, estProtein: number }} [est] assumed macros
 *   for the restaurant meal (slotMacroEstimate); omit for a 0-credit
 *   placeholder (backfilled at the next GENERATE from the live pool)
 * @returns {Plan}
 */
export function toggleSlotOut(plan, date, slot, est) {
  const existing = outEntryAt(plan.entries, date, slot);
  if (existing) {
    // remove EVERY placeholder in the slot, not just the first: two devices
    // marking the same slot out then merging leaves twins, and an off-toggle
    // that removed only one would leave the slot stuck reading "out"
    return {
      ...plan,
      entries: plan.entries.filter((e) => !(e.date === date && e.slot === slot && e.out)),
    };
  }
  const kept = plan.entries.filter((e) => !(e.date === date && e.slot === slot));
  // A SETTLED SHARED DINNER can be marked away too (David, 2026-11-12: "fix
  // all the other fixes"). Its row is this person's copy of a house table,
  // and the house record puts a missing copy back. So the placeholder
  // carries the table's id: the table still counts as settled here, nothing
  // comes back, and nobody else's record is touched. Clearing the
  // placeholder later lets the dinner return on its own.
  const settled = plan.entries.find((e) => e.date === date && e.slot === slot && e.fromTable);
  const next = addEntry({ ...plan, entries: kept }, date, slot, {
    freeText: OUT_TEXT,
    servings: 1,
    pinned: true,
    out: true,
    ...(est ?? {}),
  });
  if (!settled) return next;
  const last = next.entries.length - 1;
  return {
    ...next,
    entries: next.entries.map((e, i) => (i === last ? { ...e, fromTable: settled.fromTable } : e)),
  };
}

/** The placeholder a currency-covered slot carries (7.11). */
export const SWIPE_TEXT = "dining swipe";

/**
 * The macro credit a BUFFET slot is assumed to deliver (7.11, P5+P10,
 * David's arbitrage 2026-08-19): all-you-can-eat means the slot ABSORBS the
 * expensive macros — pile the protein there because its marginal cost is
 * zero, and the grocery list buys less of the costliest thing it prices.
 * So where a restaurant slot deliberately undershoots, a buffet slot
 * deliberately overshoots protein (x1.5) and modestly overshoots calories
 * (x1.15) against the pool average for the meal type.
 * @param {Record<string, any>[]} recipes the profile's recipe pool
 * @param {string} slot
 * @returns {{ estCalories: number, estProtein: number }}
 */
export function buffetMacroEstimate(recipes, slot, currency = /** @type {any} */ (null)) {
  // A CURRENCY MAY STATE ITS OWN TRAY (David 2026-08-24: "I can get sixty or
  // eighty grams of protein in one meal on a swipe"). The derived figure
  // below is the average slot scaled up, which for lunch lands at 49 g and
  // badly understates what an all-you-care-to-eat buffet actually delivers —
  // and every gram it understates is a gram the grocery list buys anyway.
  // A stated number wins, because he knows what he can eat and the app does
  // not. The tray composer then AIMS at this figure, so it is self-checking:
  // if the hall cannot reach it, the screen says so.
  const stated = {
    estCalories: Number(currency?.estCalories),
    estProtein: Number(currency?.estProtein),
  };
  if (Number.isFinite(stated.estProtein) && stated.estProtein > 0) {
    return {
      estCalories:
        Number.isFinite(stated.estCalories) && stated.estCalories > 0
          ? Math.round(stated.estCalories)
          : slotMacroEstimate(recipes, slot).estCalories,
      estProtein: Math.round(stated.estProtein),
    };
  }
  const base = slotMacroEstimate(recipes, slot);
  // slotMacroEstimate already applied the 0.85 undershoot; rebase to the
  // pool average, then load
  const calories = (base.estCalories / 0.85) * 1.15;
  const protein = (base.estProtein / 0.85) * 1.5;
  return {
    estCalories: Math.round(calories / 5) * 5,
    estProtein: Math.round(protein),
  };
}

/**
 * BUDGET THE WEEK'S SWIPES UP FRONT (P5, P10).
 *
 * The swipe machinery has always been complete and always been MANUAL: the
 * generator does the arbitrage beautifully for swipes that are already in the
 * plan, and nothing ever put one there. So a seven-swipe meal plan only paid
 * off if David remembered to tap seven slots before pressing GENERATE, and if
 * he did not, the week bought protein he had already paid for.
 *
 * One a day, on a preferred slot, up to the currency's weekly allowance.
 *
 * Rules that matter:
 *  - Never touches a PAST day. Yesterday's lunch is not re-plannable.
 *  - Never touches a day that already has an away meal in any slot, so a hand
 *    placement and an occasion both win over the budget.
 *  - Counts swipes ALREADY in the week against the allowance, so running this
 *    twice does not spend fourteen swipes on a seven-swipe plan.
 *  - Replaces nothing. A slot with a planned meal in it is skipped rather than
 *    cleared; the generator fills around what this leaves.
 *  - Never lands on a date `skipDate` refuses (a school break, P10).
 * @param {Plan} plan
 * @param {string[]} dates the week's dates, in order
 * @param {{
 *   perWeek: number,
 *   currencyId: string,
 *   slot: string,
 *   estimate: { estCalories: number, estProtein: number },
 *   today?: string | null,
 *   skipDate?: (date: string) => boolean
 * }} opts
 * @returns {Plan}
 */
export function planSwipes(plan, dates, opts) {
  const perWeek = Math.max(0, Math.floor(Number(opts.perWeek) || 0));
  if (perWeek === 0 || !opts.currencyId || !opts.slot) return plan;

  const already = new Set(
    plan.entries.filter((e) => e.out && /** @type {any} */ (e).currency).map((e) => e.date),
  );
  let budget = perWeek - already.size;
  if (budget <= 0) return plan;

  const busy = new Set(plan.entries.filter((e) => e.out).map((e) => e.date));
  let next = plan;
  for (const date of dates) {
    if (budget <= 0) break;
    if (opts.today && date < opts.today) continue; // a past day is read-only
    // A day the dining hall is not his to eat at (a school break at his
    // parents' house) gets no swipe: Fri 11/27/2026 planned a 900 kcal / 70 g
    // lunch that did not exist and sized the rest of the day around it.
    if (opts.skipDate?.(date)) continue;
    if (busy.has(date)) continue; // already eating away that day, however placed
    // Only a PINNED meal is a real obstacle. generateWeek's step 1 clears
    // every unpinned entry, so a slot holding an auto-picked lunch is about
    // to be emptied anyway and must not block the swipe. Skipping on "any
    // entry" meant a week that had already been generated could never gain a
    // swipe, which is every week after the first: measured 0 of 7 placed.
    if (entriesAt(next.entries, date, opts.slot).some((e) => e.pinned)) continue;
    next = {
      ...next,
      entries: [
        ...next.entries,
        {
          id: genId(),
          date,
          slot: opts.slot,
          freeText: SWIPE_TEXT,
          servings: 1,
          // PINNED, exactly as the manual toggle does. generateWeek keeps
          // only pinned entries (weekbuilder.js:1442) and clears the rest, so
          // an unpinned placeholder is deleted by the very run it exists to
          // inform. Caught by measuring: 7 swipes went in and 0 came out.
          pinned: true,
          out: true,
          currency: opts.currencyId,
          ...opts.estimate,
        },
      ],
    };
    busy.add(date);
    budget -= 1;
  }
  return next;
}

/**
 * THE LAST GATE ON A GENERATED WEEK (P1, P5; council 2026-11-25: "make his
 * numbers a gate"). Passes that run AFTER the generator has sized every day
 * (the house ingredient swap, swap-to-fit) trade one recipe for another and
 * keep the servings, and nothing re-checked the day. Found on his real Fri
 * 11/27: a day the generator landed at 191 g protein reached the phone at
 * 285 g against a 215 g ceiling.
 *
 * For each date, if the later passes left the day outside the band (eaten
 * protein over the ceiling, or calories or protein under a floor) and the
 * day as generated was no worse on that same number, the generated day is
 * kept and the swap is dropped for that date. A day that was already outside
 * the band before the passes is left as they made it unless they made it
 * worse. Past days are never touched.
 * @param {Plan} generated the generator's own plan
 * @param {Plan} after the plan after the later passes
 * @param {Map<string, any>} recipesById
 * @param {{ calorieFloor?: number, proteinFloor?: number, proteinCeiling?: number }} bounds
 * @param {string[]} dates the dates the run planned (today onward)
 * @returns {{ plan: Plan, kept: string[] }} `kept` = dates returned to the generated day
 */
export function keepDaysInBand(generated, after, recipesById, bounds, dates) {
  const cFloor = Number(bounds.calorieFloor) || 0;
  const pFloor = Number(bounds.proteinFloor) || 0;
  const pCeil = Number(bounds.proteinCeiling) || 0;
  // how far outside the band a day sits, in its own units; 0 = inside.
  // Half a gram of slack on the ceiling: every lever moves in quarter
  // servings, so a day can sit 0.25 g over with no legal move.
  const miss = (/** @type {PlanEntry[]} */ entries, /** @type {string} */ date) => {
    const t = dayTotals(entries, recipesById, date);
    return {
      over: pCeil > 0 ? Math.max(0, t.protein - (pCeil + 0.5)) : 0,
      underP: Math.max(0, pFloor - t.protein),
      underC: Math.max(0, cFloor - t.calories),
    };
  };
  /** @type {string[]} */
  const kept = [];
  let entries = after.entries;
  for (const date of dates) {
    const a = miss(after.entries, date);
    if (a.over === 0 && a.underP === 0 && a.underC === 0) continue;
    const g = miss(generated.entries, date);
    const worse = a.over > g.over || a.underP > g.underP || a.underC > g.underC;
    if (!worse) continue;
    entries = [
      ...entries.filter((e) => e.date !== date),
      ...generated.entries.filter((e) => e.date === date),
    ];
    kept.push(date);
  }
  return kept.length > 0 ? { plan: { ...after, entries }, kept } : { plan: after, kept };
}

/**
 * THE WEEK RUN EATS ITS SWIPES (P5, P10, David 2026-08-28 plenum: "put
 * swipes for lunch every day and have that in there").
 *
 * planSwipes budgets the week when HE generates, but the week-of-meals run
 * used to set a cooked table on every covered lunch, seat him at it, and the
 * pinned table entry then blocked the swipe forever — the arbitrage lost to
 * the pot. Given the meals a week run is about to cover, this returns the
 * date+slot pairs the RUNNER eats on a dining swipe instead of at a cooked
 * table: the buffet currency's preferred slot, one a day, up to the weekly
 * allowance net of swipes already in the plan. Same ledger rules as
 * planSwipes (past days read-only, an away day is skipped, a pinned entry
 * blocks the slot); a pair whose slot is ALREADY an away/swipe entry is
 * returned without spending budget, so the runner stays off that pot.
 * @param {{ date: string, slot: string }[]} meals the pairs the run covers
 * @param {{ id?: string, perWeek?: number, preferredSlot?: string } | null | undefined} buffet
 * @param {Plan} plan the runner's own stored plan (table entries stripped)
 * @param {string} today
 * @param {(date: string) => boolean} [skipDate] dates with no dining hall
 * @returns {{ date: string, slot: string }[]}
 */
export function weekRunSwipes(meals, buffet, plan, today, skipDate) {
  const perWeek = Math.max(0, Math.floor(Number(buffet?.perWeek) || 0));
  if (perWeek === 0 || !buffet?.id) return [];
  const slot = String(buffet.preferredSlot || "lunch");
  const outEntries = plan.entries.filter((e) => e.out);
  const alreadySwiped = new Set(
    outEntries.filter((e) => /** @type {any} */ (e).currency).map((e) => e.date),
  );
  const outAt = new Set(outEntries.map((e) => `${e.date}|${e.slot}`));
  const busy = new Set(outEntries.map((e) => e.date));
  let budget = perWeek - alreadySwiped.size;
  const out = [];
  for (const m of [...meals].sort((a, b) => a.date.localeCompare(b.date))) {
    if (m.slot !== slot || m.date < today) continue;
    if (skipDate?.(m.date)) continue; // no dining hall that day (school break)
    if (outAt.has(`${m.date}|${m.slot}`)) {
      out.push(m); // already eating this meal away — off the pot, no spend
      continue;
    }
    if (busy.has(m.date)) continue; // away in another slot that day
    if (budget <= 0) continue;
    if (entriesAt(plan.entries, m.date, slot).some((e) => e.pinned)) continue;
    out.push(m);
    budget -= 1;
  }
  return out;
}

/**
 * WHAT A DAY ALREADY DELIVERS OUTSIDE A WEEK RUN'S MEALS (P2, P5, David
 * 2026-08-28 plenum, round two: "342 grams of protein instead of the 190
 * target"). The week run balanced each person's WHOLE day over just the
 * meals it was planning, so two cooked meals were written at 1,400 kcal
 * each — and then the swipe lunch (1,200/90) and the fixed daily smoothie
 * (702/26) landed on top: measured 4,430 kcal / 266 g days on the real
 * W36. The model can only aim at the remainder if it is told the
 * remainder exists. This computes one person's daily off-plan delivery:
 * their fixed slots (only those the run is NOT planning — a planned slot's
 * shared table takes precedence and the fixed fill yields to it) plus, for
 * the person swiping, the swipe estimate on its days.
 * @param {Record<string, any> | null | undefined} targets that person's targets
 * @param {Map<string, any>} bankById
 * @param {Set<string>} plannedSlots the slots this run covers
 * @param {{ estCalories: number, estProtein: number } | null} [swipe]
 * @returns {{ calories: number, protein: number, note: string } | null}
 */
export function dailyCovered(targets, bankById, plannedSlots, swipe = null) {
  let calories = 0;
  let protein = 0;
  /** @type {string[]} */
  const parts = [];
  for (const [slot, rid] of Object.entries(targets?.fixedSlots ?? {})) {
    if (plannedSlots.has(slot)) continue;
    const r = bankById.get(rid);
    if (!r) continue;
    calories += r.nutrition?.calories ?? 0;
    protein += r.nutrition?.protein ?? 0;
    parts.push(
      `a fixed daily ${slot} (~${Math.round(r.nutrition?.calories ?? 0)} kcal / ${Math.round(r.nutrition?.protein ?? 0)} g)`,
    );
  }
  if (swipe) {
    calories += swipe.estCalories;
    protein += swipe.estProtein;
    parts.push(
      `a dining-hall meal on their swipe days (~${Math.round(swipe.estCalories)} kcal / ${Math.round(swipe.estProtein)} g)`,
    );
  }
  if (calories <= 0 && protein <= 0) return null;
  return {
    calories: Math.round(calories),
    protein: Math.round(protein),
    note: parts.join(" and "),
  };
}

// The lean-menu screen (2026-08-29) retired 2026-08-30 (session monolith):
// it existed to talk the /dinnerweek model out of protein-dense picks, and
// the model left the week path entirely — the day composer (compose.js)
// enforces every band arithmetically instead of curating what an AI sees.

/**
 * One tap walks a slot through its away states (7.11):
 *   planned/empty → EATING OUT → DINING SWIPE (only when the profile has a
 *   buffet currency) → back to an empty slot.
 * The swipe placeholder is an out entry that also carries `currency`, so
 * everything that already understands OUT (generator pinning, dayTotals'
 * est counting, the shopping derive) works unchanged; only the estimates
 * differ (buffet overshoots protein where a restaurant undershoots).
 * @param {Plan} plan
 * @param {string} date
 * @param {string} slot
 * @param {{ estCalories: number, estProtein: number }} outEst
 * @param {{ estCalories: number, estProtein: number }} swipeEst
 * @param {string | null} currencyId null = profile has no buffet currency,
 *   the cycle is the classic two-state OUT toggle
 * @returns {Plan}
 */
export function cycleSlotAway(plan, date, slot, outEst, swipeEst, currencyId) {
  const existing = outEntryAt(plan.entries, date, slot);
  if (!existing) return toggleSlotOut(plan, date, slot, outEst);
  const isSwipe = Boolean(/** @type {any} */ (existing).currency);
  if (isSwipe || !currencyId) {
    // swipe (or plain OUT with no currency configured) → clear the slot
    return {
      ...plan,
      entries: plan.entries.filter((e) => !(e.date === date && e.slot === slot && e.out)),
    };
  }
  // OUT → SWIPE: same placeholder, buffet-loaded estimates
  return {
    ...plan,
    entries: plan.entries.map((e) =>
      e.date === date && e.slot === slot && e.out
        ? { ...e, freeText: SWIPE_TEXT, currency: currencyId, ...swipeEst }
        : e,
    ),
  };
}

/**
 * Swipes (or any per-week currency) used by this week's plan: entries whose
 * `currency` matches. The planner shows used-of-perWeek so an expiring
 * balance is never silently wasted (use-or-lose is the whole point).
 * @param {Plan} plan
 * @param {string} currencyId
 * @returns {number}
 */
export function currencyUsed(plan, currencyId) {
  // only THIS week's dates count: since weeks open on Sunday (2026-09-05) a
  // file can hold an old-rule Sunday that now belongs to the next week, and
  // the straddle read adopts the previous file's Sunday into this one
  const week = new Set(datesOfWeek(plan.week));
  return plan.entries.filter(
    (e) => /** @type {any} */ (e).currency === currencyId && (week.size === 0 || week.has(e.date)),
  ).length;
}

/**
 * A SWIPE IS CONFIRMED BY EATING IT (P1, P11, David 2026-08-29 plenum:
 * "an eaten button for the swipes... it tracks the actual swipes that I
 * use... and it confirms that I will be eating the previously allocated
 * protein calories"). `eatenAt` on a swipe entry is the cookedAt of a meal
 * nobody cooks: one tap, valid after the fact (doctrine Article 1), and
 * SCAN MY PLATE's log stamps it automatically because a photographed,
 * logged tray was eaten. Toggle semantics mirror toggleEntryCooked.
 * @param {Plan} plan
 * @param {string} date
 * @param {string} slot
 * @param {string} today stamped on the way IN; cleared on the way out
 * @returns {Plan}
 */
export function toggleSwipeEaten(plan, date, slot, today) {
  return {
    ...plan,
    entries: plan.entries.map((e) => {
      if (!(e.date === date && e.slot === slot && e.out && /** @type {any} */ (e).currency))
        return e;
      const cur = /** @type {any} */ (e);
      if (cur.eatenAt) {
        const rest = { ...cur };
        delete rest.eatenAt;
        return rest;
      }
      return { ...cur, eatenAt: today };
    }),
  };
}

/**
 * How many of a currency's planned entries were actually EATEN this week —
 * the number that says whether the 7-swipe plan is being spent or wasted.
 * @param {Plan} plan
 * @param {string} currencyId
 * @returns {number}
 */
export function currencyEaten(plan, currencyId) {
  const week = new Set(datesOfWeek(plan.week));
  return plan.entries.filter(
    (e) =>
      /** @type {any} */ (e).currency === currencyId &&
      /** @type {any} */ (e).eatenAt &&
      (week.size === 0 || week.has(e.date)),
  ).length;
}

/**
 * Set or clear the whole-week lock. Pure.
 * LEGACY (7.2, canon P4: the locked week is ABOLISHED — shopping locks the
 * INGREDIENTS, never the plan). Kept so old devices' plans still normalize
 * and old writes stay mergeable; no new UI calls it.
 * @param {Plan} plan
 * @param {boolean} locked
 * @returns {Plan}
 */
export function setPlanLocked(plan, locked) {
  return { ...plan, locked };
}

/**
 * GOING TO THE STORE (7.2, canon P4): stores the generated week as the
 * FALLBACK plan — the shape you shopped for, always there to return to —
 * and from that moment the plan may change freely under the one governing
 * rule (perishableCoverage). Re-tapping refreshes the snapshot.
 * @param {Plan} plan
 * @param {string} todayIso
 * @returns {Plan}
 */
export function saveFallback(plan, todayIso) {
  return {
    ...plan,
    fallback: { savedAt: todayIso, entries: plan.entries.map((e) => ({ ...e })) },
  };
}

/**
 * Back to the shopped plan: the fallback's entries replace the current ones,
 * except entries already COOKED stay as cooked reality (a restore must never
 * un-cook food or resurrect an eaten meal as pending). No fallback = no-op.
 * @param {Plan} plan
 * @returns {Plan}
 */
export function restoreFallback(plan) {
  const fb = /** @type {any} */ (plan).fallback;
  if (!fb || !Array.isArray(fb.entries)) return plan;
  const cooked = plan.entries.filter((e) => e.cookedAt);
  // exclusion is by ID, never by slot: entries STACK in a slot (the snack
  // top-up plans up to three distinct snacks at one date+slot), and a
  // slot-keyed exclusion silently dropped the cooked entry's uncooked
  // siblings on every restore (diff review 2026-08-19). An id survives
  // SWITCH (setEntryRecipe keeps it), so the cooked meal's fallback twin is
  // exactly the one entry the cooked reality replaces.
  const cookedIds = new Set(cooked.map((e) => e.id));
  const restored = fb.entries.filter((/** @type {PlanEntry} */ e) => !cookedIds.has(e.id));
  return { ...plan, entries: [...cooked, ...restored] };
}

/**
 * The next recipe to offer for a planned meal (David, 2026-07-27: SWITCH
 * replaces the old ✕, "instead of being able to only get rid of I want an
 * automatic replacement").
 *
 * Cycles rather than randomises: tapping SWITCH repeatedly walks the eligible
 * list in order and wraps, so pressing it four times and pressing it once are
 * both predictable, and you can always get back to where you started. A
 * random pick would make the button feel like a slot machine and could serve
 * the same alternative twice in a row.
 *
 * Candidates are screened the same way the tray was: same meal type as the
 * slot, and never a recipe already planned elsewhere in that DAY, because
 * switching lunch onto the same thing you are having for dinner is not a
 * switch. The pool handed in is already diet/phase/avoid-screened by
 * mergeRecipePool, so nothing unsafe can enter here.
 * @param {Plan} plan
 * @param {string} entryId
 * @param {Record<string, any>[]} recipes screened pool
 * @returns {string | null} the next recipe id, or null when there is nothing to switch to
 */
export function switchCandidate(plan, entryId, recipes) {
  const entry = (plan?.entries ?? []).find((e) => e.id === entryId);
  if (!entry || !entry.recipeId) return null;
  const sameDay = new Set(
    (plan.entries ?? [])
      .filter((e) => e.date === entry.date && e.id !== entryId && e.recipeId)
      .map((e) => e.recipeId),
  );
  const pool = (recipes ?? [])
    .filter((r) => r && r.id && r.mealType === entry.slot && !sameDay.has(r.id))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  if (pool.length === 0) return null;
  const at = pool.findIndex((r) => r.id === entry.recipeId);
  // current recipe not in the pool (its meal type changed, or it came from a
  // table): offer the first candidate rather than nothing
  const next = pool[(at + 1) % pool.length];
  return next && next.id !== entry.recipeId ? next.id : null;
}

/**
 * Swap one planned entry onto a different recipe, keeping its date, slot,
 * servings and id. The id is deliberately preserved: it is the 409 merge key
 * and the cooked-confirmation key. A switched meal is NOT cooked any more, so
 * any confirmation on it is dropped.
 * @param {Plan} plan
 * @param {string} entryId
 * @param {string} recipeId
 * @returns {Plan}
 */
export function setEntryRecipe(plan, entryId, recipeId) {
  if (!recipeId) return plan;
  return {
    ...plan,
    entries: plan.entries.map((e) => {
      if (e.id !== entryId) return e;
      const rest = { ...e };
      // a switched meal is not the meal you cooked
      delete rest.cookedAt;
      delete rest.took;
      // nor the plate a shared table served: its estimate belongs to that dish
      if (rest.fromTable) {
        delete rest.estCalories;
        delete rest.estProtein;
      }
      return { ...rest, recipeId, freeText: undefined };
    }),
  };
}

/**
 * The cook timer's END (fix list 7.10, promise P7): the recorded span is the
 * truth the recipe's stated time answers to, and ending the timer IS how a
 * meal records itself cooked — the rehomed COOKED write PF.2 required before
 * Cook Mode can die. Never un-cooks: a second END on a cooked entry only
 * refreshes the span.
 * @param {Plan} plan
 * @param {string} entryId
 * @param {string} dateIso
 * @param {number} seconds recorded hands-on span; 0/negative records nothing
 * @returns {Plan}
 */
export function recordCook(plan, entryId, dateIso, seconds) {
  return {
    ...plan,
    entries: plan.entries.map((e) =>
      e.id !== entryId
        ? e
        : {
            ...e,
            cookedAt: e.cookedAt ?? dateIso,
            ...(seconds > 0 ? { cookSeconds: Math.round(seconds) } : {}),
          },
    ),
  };
}

/**
 * The "overrun was me, not the plan" note on a cooked entry (7.10): the
 * weekly review (P11) reads it beside stated-vs-recorded. Empty text clears.
 * @param {Plan} plan
 * @param {string} entryId
 * @param {string} comment
 * @returns {Plan}
 */
export function setCookComment(plan, entryId, comment) {
  const text = String(comment ?? "")
    .trim()
    .slice(0, 200);
  return {
    ...plan,
    entries: plan.entries.map((e) => {
      if (e.id !== entryId) return e;
      if (!text) {
        const rest = { ...e };
        delete rest.cookComment;
        return rest;
      }
      return { ...e, cookComment: text };
    }),
  };
}

/**
 * Groceries confirmed for this week (a scanned receipt is the confirmation).
 * Pure.
 * @param {Plan} plan
 * @param {string} dateIso
 * @param {{ store: string, date: string, total: number } | null} [spend] the
 *   receipt's trip total, recorded on the plan (PF.3 spend leg)
 * @returns {Plan}
 */
export function setPlanShopped(plan, dateIso, spend) {
  return {
    ...plan,
    shoppedAt: dateIso,
    // the spend leg of the one ledger (PF.3): the receipt's trip total is
    // RECORDED on the week it shopped, so P5's spent-vs-budgeted axis and
    // P11's review have a real number instead of estimates-only. Appended,
    // never replaced: a week can hold several receipts.
    ...(spend
      ? {
          spend: [
            ...(Array.isArray(/** @type {any} */ (plan).spend)
              ? /** @type {any} */ (plan).spend
              : []),
            spend,
          ],
        }
      : {}),
  };
}

/**
 * Is this recipe's METHOD still behind the receipt?
 *
 * David, 2026-07-25: recipes should not show until the receipt is there. He
 * chose the soft version: the meal name, its macros and its ingredients stay
 * visible all week, and only the steps wait, with a per-meal override for the
 * nights you cook out of the pantry.
 *
 * `houseShopped` is the whole reason this takes three arguments. `shoppedAt`
 * lives on a profile's OWN week plan, but a brigade has one cook and one
 * receipt: Mom, Dad and Lena never scan anything, so keying the gate to
 * each person's own plan would hide every instruction from three of the four
 * of them permanently. The gate asks whether the HOUSE has shopped.
 * @param {Plan | null | undefined} plan
 * @param {string} recipeId
 * @param {boolean} [houseShopped] anyone in the house confirmed this week
 * @returns {boolean}
 */
export function recipeGated(plan, recipeId, houseShopped) {
  if (!plan || !recipeId) return false;
  if (plan.shoppedAt || houseShopped) return false;
  return !(plan.unlocked ?? []).includes(recipeId);
}

/**
 * "I already have this": open one recipe for the rest of the week without
 * pretending a shop happened. Pure, and idempotent.
 * @param {Plan} plan
 * @param {string} recipeId
 * @returns {Plan}
 */
export function unlockRecipe(plan, recipeId) {
  const unlocked = plan.unlocked ?? [];
  if (!recipeId || unlocked.includes(recipeId)) return plan;
  return { ...plan, unlocked: [...unlocked, recipeId] };
}

/**
 * Toggle an entry's cooked confirmation (the DONE button after cooking).
 * Toggling, not just setting, keeps a mis-tap reversible. Pure.
 * @param {Plan} plan
 * @param {string} entryId
 * @param {string} dateIso
 * @returns {Plan}
 */
export function toggleEntryCooked(plan, entryId, dateIso) {
  return {
    ...plan,
    entries: plan.entries.map((e) =>
      e.id === entryId
        ? e.cookedAt
          ? (({ cookedAt: _gone, took: _took, ...rest }) => rest)(e)
          : { ...e, cookedAt: dateIso }
        : e,
    ),
  };
}

/**
 * The one entry id a settled table may have, so two devices settling the same
 * past table write the same row and the keyed merge collapses them (David's
 * Sunday showed every shared meal twice, 2026-09-07).
 * @param {string} tableId
 * @returns {string}
 */
export function settledEntryId(tableId) {
  let h = 0x811c9dc5;
  const s = String(tableId);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `s${h.toString(16).padStart(8, "0")}`;
}

/**
 * A past shared meal turned into MY plan's own row (SETTLED HISTORY). It
 * carries the table's estimate, the trimmed or tailored plate the Plan meter
 * counted, so the day does not jump back to the full recipe the morning after
 * (audit 2026-11-06, finding 1: about 200 g on Plan read 245 g in Review).
 * @param {Record<string, any>} e a derived table entry (deriveTables)
 * @returns {PlanEntry}
 */
export function settleTableEntry(e) {
  return /** @type {any} */ ({
    id: settledEntryId(String(e.table)),
    date: e.date,
    slot: e.slot,
    recipeId: e.viewRecipeId,
    servings: e.servings,
    pinned: true,
    fromTable: e.table,
    ...(e.estCalories != null ? { estCalories: e.estCalories } : {}),
    ...(e.estProtein != null ? { estProtein: e.estProtein } : {}),
    ...(e.cookedAt ? { cookedAt: e.cookedAt } : {}),
    ...(e.leftoverOf ? { leftoverOf: e.leftoverOf } : {}),
  });
}

/**
 * One settled row per table: a duplicate written before this id existed is
 * dropped on read, first one kept.
 * @param {PlanEntry[]} entries
 * @returns {PlanEntry[]}
 */
export function dedupeSettled(entries) {
  // a table marked away (2026-11-12) is held by an OUT placeholder carrying
  // its id; when a merge leaves both, the away mark is the newer statement
  const away = new Set(entries.filter((e) => e.out && e.fromTable).map((e) => e.fromTable));
  const seen = new Set();
  return entries.filter((e) => {
    const t = /** @type {any} */ (e).fromTable;
    if (!t) return true;
    if (seen.has(t) || (away.has(t) && !e.out)) return false;
    seen.add(t);
    return true;
  });
}

/**
 * A meal the person typed in themselves: free text, no recipe. NOT an away
 * placeholder, a shared-table row, or an occasion's note ("Nothing by mouth",
 * "Away"), none of which is food to mark eaten.
 * @param {Record<string, any>} e
 * @returns {boolean}
 */
export function isFreeTextMeal(e) {
  return Boolean(e.freeText) && !e.recipeId && !e.out && !e.table && !e.occasion;
}

const KNOWN_PLAN_KEYS = new Set([
  "week",
  "locked",
  "shoppedAt",
  "fallback",
  "spend",
  "bulk",
  "unlocked",
  "buffer",
  "manifest",
  "entries",
  "ateDays",
]);

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Record what ATE IT took off the shelves on the meal that took it (P6, P11;
 * David, 2026-11-12: un-ticking must put the food back). Pure; an empty list
 * records nothing.
 * @param {Plan} plan
 * @param {string} entryId
 * @param {Record<string, any>[]} took consumeForCook's `took`
 * @returns {Plan}
 */
export function setEntryTook(plan, entryId, took) {
  if (!Array.isArray(took) || took.length === 0) return plan;
  return {
    ...plan,
    entries: plan.entries.map((e) => (e.id === entryId ? { ...e, took } : e)),
  };
}

/**
 * A plan's ateDays, cleaned: valid local ISO dates only, unique, sorted.
 * @param {unknown} raw
 * @returns {string[]}
 */
function cleanAteDays(raw) {
  if (!Array.isArray(raw)) return [];
  const ok = raw.filter(
    (d) => typeof d === "string" && ISO_DATE_RE.test(d) && localIsoDate(parseLocalIso(d)) === d,
  );
  return [...new Set(ok)].sort();
}

/**
 * ATE THE WHOLE DAY (P11, P1, 2026-11-09): did the person confirm they ate
 * everything planned on `date`? One fact for the day, apart from each meal's
 * cookedAt, so the phone notification can set it without knowing the meals.
 * @param {Plan | null | undefined} plan
 * @param {string} date YYYY-MM-DD
 * @returns {boolean}
 */
export function dayAte(plan, date) {
  return cleanAteDays(/** @type {any} */ (plan)?.ateDays).includes(date);
}

/**
 * Mark `date` as eaten in full. Pure; a date already marked is a no-op.
 * @param {Plan} plan
 * @param {string} date YYYY-MM-DD
 * @returns {Plan}
 */
export function markDayAte(plan, date) {
  if (!ISO_DATE_RE.test(date)) return plan;
  const days = cleanAteDays(plan.ateDays);
  if (days.includes(date)) return plan;
  return { ...plan, ateDays: cleanAteDays([...days, date]) };
}

/**
 * The day the Plan banner asks about ("Did you eat everything planned
 * yesterday?"): the OLDEST of yesterday and today (today only from 6:00 pm)
 * that is in the week on screen, still has meals not marked eaten, is not
 * marked eaten in full, and was not answered NOT ALL this session.
 * @param {Plan} plan
 * @param {string[]} dates the week on screen
 * @param {string} todayIso
 * @param {number} hour local clock hour, 0 to 23
 * @param {(date: string) => number} openCount meals of that day still unconfirmed
 * @param {Set<string>} [skip] days answered NOT ALL this session
 * @returns {{ date: string, word: "yesterday" | "today" } | null}
 */
export function ateBannerDay(plan, dates, todayIso, hour, openCount, skip = new Set()) {
  const y = parseLocalIso(todayIso);
  y.setDate(y.getDate() - 1);
  /** @type {[string, "yesterday" | "today"][]} */
  const asks = [[localIsoDate(y), "yesterday"]];
  if (hour >= 18) asks.push([todayIso, "today"]);
  for (const [date, word] of asks) {
    if (!dates.includes(date) || skip.has(date) || dayAte(plan, date)) continue;
    if (openCount(date) > 0) return { date, word };
  }
  return null;
}

/**
 * Take the whole-day mark off `date`. Pure. Each meal's own cookedAt stays.
 * @param {Plan} plan
 * @param {string} date YYYY-MM-DD
 * @returns {Plan}
 */
export function unmarkDayAte(plan, date) {
  const days = cleanAteDays(plan.ateDays).filter((d) => d !== date);
  if (days.length > 0) return { ...plan, ateDays: days };
  const rest = { ...plan };
  delete rest.ateDays;
  return rest;
}

/**
 * TAKE "ATE IT" BACK OFF ONE MEAL (P11, P1; David, 2026-11-12: "i clicked eat
 * it for a meal that i didnt eat and i cannot unclick it"). The meal's own
 * cookedAt goes. When the DAY was marked eaten in full, that fact no longer
 * holds either: the day mark goes, and every OTHER meal and swipe of the day
 * keeps its tick as its own stamp, so one un-tick never clears the rest. The meal's
 * `took` record goes with its stamp; putting that food back on the shelf is the
 * caller's job (restoreFromCook). Pure; returns the same plan when there is nothing to take back.
 * @param {Plan} plan
 * @param {string} entryId the meal; may be a shared-table row that is not in
 *   this plan, in which case only the day is converted
 * @param {string} date YYYY-MM-DD, the meal's day
 * @param {string} today stamped on the day's other meals when the day mark goes
 * @returns {Plan}
 */
export function unmarkMealAte(plan, entryId, date, today) {
  const wasDay = dayAte(plan, date);
  if (!wasDay && !plan.entries.some((e) => e.id === entryId && e.cookedAt)) return plan;
  const base = wasDay ? unmarkDayAte(plan, date) : plan;
  return {
    ...base,
    entries: base.entries.map((e) => {
      if (e.id === entryId) {
        return e.cookedAt ? (({ cookedAt: _gone, took: _took, ...rest }) => rest)(e) : e;
      }
      if (!wasDay || e.date !== date) return e;
      // the day mark covered the swipe too (the Plan row hides its button)
      if (e.out) {
        const s = /** @type {any} */ (e);
        return s.currency && !s.eatenAt ? { ...s, eatenAt: today } : e;
      }
      return (e.recipeId || isFreeTextMeal(e)) && !e.cookedAt ? { ...e, cookedAt: today } : e;
    }),
  };
}

/**
 * Shape a freshly-read (or absent) plan file: guarantees week + entries and
 * self-heals pre-id legacy entries by assigning ids (persisted on next write).
 * @param {Record<string, any> | null} raw
 * @param {string} weekId
 * @returns {Plan}
 */
export function normalizePlan(raw, weekId) {
  if (!raw || !Array.isArray(raw.entries)) return { week: weekId, entries: [] };
  /** @type {Map<string, number>} */
  const twinCounts = new Map();
  // UNKNOWN TOP-LEVEL KEYS SURVIVE (release train, Engineer finding 4,
  // 2026-09-07). This function used to rebuild the plan from an allowlist and
  // DROP everything else on the next write, which is how recorded receipt
  // totals were lost once. A read-time heal is only a migration mechanism if
  // an older shell carries fields it does not know, so a rollback or an
  // un-updated phone never deletes a newer field.
  /** @type {Record<string, unknown>} */
  const carry = {};
  for (const [k, v] of Object.entries(raw)) {
    if (KNOWN_PLAN_KEYS.has(k) || k === "__proto__" || k === "constructor" || k === "prototype")
      continue;
    carry[k] = v;
  }
  return {
    ...carry,
    week: typeof raw.week === "string" ? raw.week : weekId,
    ...(raw.locked !== undefined ? { locked: Boolean(raw.locked) } : {}),
    ...(typeof raw.shoppedAt === "string" ? { shoppedAt: raw.shoppedAt } : {}),
    // the shopped-plan snapshot (7.2): survives normalization untouched
    ...(raw.fallback && typeof raw.fallback === "object" && Array.isArray(raw.fallback.entries)
      ? { fallback: raw.fallback }
      : {}),
    // the spend leg (PF.3): normalize used to build an explicit shape, which
    // silently DROPPED recorded receipt totals on the next load
    ...(Array.isArray(raw.spend) ? { spend: raw.spend } : {}),
    // food bought ahead for the month, owed by later weeks (bulk.js)
    ...(Array.isArray(raw.bulk) ? { bulk: raw.bulk } : {}),
    // the whole day eaten (2026-11-09): carried, cleaned, never dropped
    ...(cleanAteDays(raw.ateDays).length > 0 ? { ateDays: cleanAteDays(raw.ateDays) } : {}),
    ...(Array.isArray(raw.unlocked)
      ? { unlocked: raw.unlocked.filter((/** @type {any} */ r) => typeof r === "string") }
      : {}),
    ...(raw.buffer && typeof raw.buffer.recipeId === "string"
      ? { buffer: { recipeId: raw.buffer.recipeId, portions: Number(raw.buffer.portions) || 0 } }
      : {}),
    // the generation manifest (fix list 2.5) rides on the plan so every
    // device sees what every subsystem did on the week it is looking at
    ...(raw.manifest && typeof raw.manifest === "object" && !Array.isArray(raw.manifest)
      ? { manifest: raw.manifest }
      : {}),
    entries: dedupeSettled(
      raw.entries.map((/** @type {any} */ e) => {
        if (typeof e.id === "string") return e;
        const contentKey = `${e.date}|${e.slot}|${e.recipeId ?? ""}|${e.freeText ?? ""}|${e.servings}`;
        const twinIndex = twinCounts.get(contentKey) ?? 0;
        twinCounts.set(contentKey, twinIndex + 1);
        return { ...e, id: legacyId(e, twinIndex) };
      }),
    ),
  };
}

/**
 * THE SAME MEAL EVERY DAY (2.0, I-08; post-mortem 5, 10/18: cocoa almond
 * balls every breakfast for a week, and nothing on the Plan tab said so).
 * A slot whose every planned day this week is one and the same dish, planned
 * on at least five days so a half-planned week does not cry wolf. Shared
 * meals count by the dish they show (`viewRecipeId`); an eating-out or
 * free-text meal is not a dish and breaks the run.
 * @param {PlanEntry[]} entries the week's entries, derived table rows included
 * @param {string[]} dates the week's seven dates
 * @param {(id: string) => Record<string, any> | undefined} recipeOf
 * @returns {{ slot: string, recipeId: string, name: string, days: number }[]}
 */
export function sameDishEveryDay(entries, dates, recipeOf) {
  /** @type {{ slot: string, recipeId: string, name: string, days: number }[]} */
  const out = [];
  for (const slot of SLOT_KEYS) {
    /** @type {Set<string>} */
    const dishes = new Set();
    let days = 0;
    let broken = false;
    for (const date of dates) {
      const here = entriesAt(entries, date, slot);
      if (here.length === 0) continue;
      days++;
      for (const e of here) {
        const id = e.recipeId ?? e.viewRecipeId;
        if (!id || e.out) broken = true;
        else dishes.add(id);
      }
    }
    if (broken || days < 5 || dishes.size !== 1) continue;
    const id = /** @type {string} */ ([...dishes][0]);
    out.push({ slot, recipeId: id, name: String(recipeOf(id)?.name ?? id), days });
  }
  return out;
}

/**
 * @param {PlanEntry[]} entries
 * @param {string} date
 * @param {string} slot
 * @returns {PlanEntry[]}
 */
export function entriesAt(entries, date, slot) {
  return entries.filter((e) => e.date === date && e.slot === slot);
}

/**
 * Planned calories/protein for one day. Unknown recipes count 0, but ANY
 * non-recipe entry carrying est fields counts them — eating-out
 * placeholders, derived table entries, and described away meals (P9: a
 * freeText meal with est macros is real food eaten by this person; counting
 * it 0 made the manifest misreport every week containing one).
 * @param {PlanEntry[]} entries
 * @param {Map<string, any>} recipesById
 * @param {string} date
 * @returns {{ calories: number, protein: number }}
 */
export function dayTotals(entries, recipesById, date) {
  let calories = 0;
  let protein = 0;
  for (const e of entries) {
    if (e.date !== date) continue;
    const n = entryNutrition(e, e.recipeId ? recipesById.get(e.recipeId) : undefined);
    if (!n) continue;
    calories += n.calories;
    protein += n.protein;
  }
  return { calories, protein };
}

/**
 * What one plan row adds to its day: the numbers `dayTotals` sums, so a row
 * and its day always agree (2026-11-30: a shared dinner at 2 servings showed
 * one serving's 685 while the day counted his whole plate).
 *
 * est fields are the honest path for anything not cooked from this profile's
 * own pool (a table's recipe may not even be IN their filtered pool; a
 * described away meal has no recipe at all). A settled shared meal keeps the
 * plate the table served (audit 2026-11-06, finding 1); a row settled before
 * that fix has no est and reads the recipe.
 * @param {PlanEntry} e
 * @param {{ nutrition?: { calories?: number, protein?: number } } | undefined} recipe
 * @returns {{ calories: number, protein: number, est: boolean } | null} null = adds nothing
 */
export function entryNutrition(e, recipe) {
  const hasEst = e.estCalories != null || e.estProtein != null;
  if (e.out || e.table || ((!e.recipeId || e.fromTable) && hasEst)) {
    return { calories: e.estCalories ?? 0, protein: e.estProtein ?? 0, est: true };
  }
  const n = e.recipeId ? recipe?.nutrition : undefined;
  if (!n) return null;
  return {
    calories: (n.calories ?? 0) * e.servings,
    protein: (n.protein ?? 0) * e.servings,
    est: false,
  };
}

/**
 * Protein the GROCERY LIST paid for on `date`: cooked entries only, with
 * every away/swipe/table estimate deliberately excluded.
 *
 * THE FLOOR AND THE CEILING MEASURE DIFFERENT THINGS, AND THAT IS CORRECT.
 * The protein FLOOR is a health number, so it reads `dayTotals` — a dining
 * swipe genuinely feeds him and those grams count. The protein CEILING is a
 * MONEY number (P5: "Protein above target is money spent for nothing. The
 * budget treats over-delivered protein as a leak"), so it reads THIS — a
 * buffet swipe delivers 49-56 g at a marginal cash cost of zero, and
 * charging it against a spend ceiling is a category error.
 *
 * Measured before this existed (2026-08-23, session quake): on David's real
 * week, seven dinner swipes cut BOUGHT protein from 234 g/day to 196 g while
 * the app reported 35 of 35 days over ceiling — WORSE than the 34 of 35 it
 * reported with no swipes at all. The 7.11 swipe arbitrage had been working
 * the whole time and the scoreboard was reading the wrong number, so every
 * trim pass spent itself removing protein that was never on the bill.
 *
 * Calories are NOT split this way and must not be: he eats the swipe's
 * calories, and the calorie floor/ceiling are physiological.
 * @param {PlanEntry[]} entries
 * @param {Map<string, any>} recipesById
 * @param {string} date
 * @returns {number} grams of protein bought for that date
 */
export function dayBought(entries, recipesById, date) {
  let protein = 0;
  for (const e of entries) {
    if (e.date !== date) continue;
    // same predicate as dayTotals' est branch, inverted: anything not cooked
    // from this profile's own pool was not bought by this grocery list
    if (e.out || e.table || (!e.recipeId && (e.estCalories != null || e.estProtein != null))) {
      continue;
    }
    if (!e.recipeId) continue;
    const n = recipesById.get(e.recipeId)?.nutrition;
    if (!n) continue;
    protein += (n.protein ?? 0) * e.servings;
  }
  return protein;
}

/**
 * The person's own words about the week just closed (P11): "was not hungry
 * Tuesday, ate it for lunch Wednesday", "starving Friday, ate out".
 *
 * Deliberately never parsed and never scored. The review's machine-readable
 * signals come from what actually happened (waste events, cooked marks), and
 * a free-text field that quietly influenced next week's meals would be a model
 * reading a diary, which is not something the person consented to. This exists
 * so the human reading the review sees what the human wrote.
 * @param {Plan} plan
 * @param {string} text empty clears it
 * @returns {Plan}
 */
export function setReviewNote(plan, text) {
  const note = String(text ?? "")
    .trim()
    .slice(0, 500);
  if (!note) {
    const rest = { ...plan };
    delete (/** @type {any} */ (rest).reviewNote);
    return rest;
  }
  return { ...plan, reviewNote: note };
}

/**
 * A DAY HE PICKS HIMSELF (P1, P2, P10; David, 2026-11-25: "maybe we'll just
 * fix it for a day"; the head relayed his go on 2026-11-26 for "he taps what
 * he is making, Mise sizes the portions"). One meal per slot: picking for a
 * slot that already holds one of his own uneaten meals replaces it, an empty
 * slot gets the meal at one serving. A shared table meal, an eaten meal and
 * an eating-out mark are never replaced here. Pure.
 * @param {Plan} plan
 * @param {string} date
 * @param {string} slot
 * @param {string} recipeId
 * @returns {Plan}
 */
export function pickMeal(plan, date, slot, recipeId) {
  if (!recipeId) return plan;
  const own = entriesAt(plan.entries, date, slot).find(
    (e) => e.recipeId && !e.out && !e.table && !e.fromTable && !e.cookedAt,
  );
  if (own) return setEntryRecipe(plan, own.id, recipeId);
  const out = outEntryAt(plan.entries, date, slot);
  const base = out && !(/** @type {any} */ (out).eatenAt) ? removeEntryById(plan, out.id) : plan;
  return addEntry(base, date, slot, { recipeId, servings: 1 });
}

/** Portion steps SIZE THIS DAY may choose from: half a serving up to three. */
const SIZE_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3];

/**
 * SIZE ONE DAY TO HIS NUMBERS (P1). The meals stay the ones he picked; only
 * the servings of his own uneaten meals move, in quarter steps. Everything
 * else on the day (a shared table plate, a swipe, an eaten meal) counts as
 * it stands. Protein inside the band comes first, the calorie floor second,
 * closeness to the calorie target third, and the smallest change from one
 * serving breaks ties. When the picked meals cannot reach the band at any
 * portion, the closest day is returned with `inBand: false` and what is
 * missing, so the screen can say so instead of pretending. Pure.
 * @param {Plan} plan
 * @param {string} date
 * @param {Map<string, any>} recipesById
 * @param {{ calories: number, calorieFloor: number, proteinFloor: number, proteinCeiling?: number | null }} bounds
 * @returns {{ plan: Plan, calories: number, protein: number, inBand: boolean, sized: number, shortCalories: number, shortProtein: number, overProtein: number }}
 */
export function sizeDay(plan, date, recipesById, bounds) {
  const mine = plan.entries.filter(
    (e) =>
      e.date === date &&
      e.recipeId &&
      !e.out &&
      !e.table &&
      !e.fromTable &&
      !e.cookedAt &&
      recipesById.get(e.recipeId)?.nutrition,
  );
  const now = dayTotals(plan.entries, recipesById, date);
  const per = mine.map((e) => {
    const n = recipesById.get(String(e.recipeId)).nutrition;
    return { c: Number(n.calories) || 0, p: Number(n.protein) || 0 };
  });
  let fixedC = now.calories;
  let fixedP = now.protein;
  mine.forEach((e, i) => {
    fixedC -= /** @type {any} */ (per[i]).c * e.servings;
    fixedP -= /** @type {any} */ (per[i]).p * e.servings;
  });
  const ceil = bounds.proteinCeiling ?? Infinity;
  const measure = (/** @type {number[]} */ s) => {
    let c = fixedC;
    let p = fixedP;
    let moved = 0;
    for (let i = 0; i < s.length; i++) {
      const x = /** @type {{c:number,p:number}} */ (per[i]);
      const v = /** @type {number} */ (s[i]);
      c += x.c * v;
      p += x.p * v;
      moved += Math.abs(v - 1);
    }
    const shortProtein = Math.max(0, bounds.proteinFloor - p);
    const overProtein = Math.max(0, p - ceil);
    const shortCalories = Math.max(0, bounds.calorieFloor - c);
    const score =
      1000 * (shortProtein + overProtein) +
      20 * shortCalories +
      Math.abs(c - bounds.calories) +
      5 * moved;
    return { c, p, score, shortProtein, overProtein, shortCalories };
  };
  let best = mine.map((e) => e.servings);
  let bestM = measure(best);
  if (mine.length > 0 && mine.length <= 5) {
    const s = mine.map(() => 0.5);
    const walk = (/** @type {number} */ i) => {
      if (i === s.length) {
        const m = measure(s);
        if (m.score < bestM.score - 1e-9) {
          bestM = m;
          best = [...s];
        }
        return;
      }
      for (const v of SIZE_STEPS) {
        s[i] = v;
        walk(i + 1);
      }
    };
    walk(0);
  } else if (mine.length > 5) {
    // more than five dishes on one day: improve one portion at a time
    let improved = true;
    while (improved) {
      improved = false;
      for (let i = 0; i < best.length; i++) {
        for (const v of SIZE_STEPS) {
          const t = [...best];
          t[i] = v;
          const m = measure(t);
          if (m.score < bestM.score - 1e-9) {
            bestM = m;
            best = t;
            improved = true;
          }
        }
      }
    }
  }
  const to = new Map(mine.map((e, i) => [e.id, /** @type {number} */ (best[i])]));
  const sized = mine.filter((e) => to.get(e.id) !== e.servings).length;
  return {
    plan:
      sized === 0
        ? plan
        : {
            ...plan,
            entries: plan.entries.map((e) =>
              to.has(e.id) ? { ...e, servings: /** @type {number} */ (to.get(e.id)) } : e,
            ),
          },
    calories: Math.round(bestM.c),
    protein: Math.round(bestM.p),
    inBand: bestM.shortProtein < 0.5 && bestM.overProtein < 0.5 && bestM.shortCalories < 0.5,
    sized,
    shortCalories: Math.round(bestM.shortCalories),
    shortProtein: Math.round(bestM.shortProtein),
    overProtein: Math.round(bestM.overProtein),
  };
}
