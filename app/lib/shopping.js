
import {
  canonicalFood,
  dryPurchase,
  canonicalUnit,
  convertUnit,
  dimensionOf,
  mergeIdentity,
  aisleOf,
  toPreferred,
  toGrams,
  normalizeQty,
} from "./ingredients.js";
import { itemCost, matchPrice, parsePackSize, stem } from "./prices.js";
import { labelChecks } from "./plan.js";
import { localIsoDate } from "./dates.js";

/**
 * @typedef {{ id: string, food: string, qty: number, unit: string, section: string, checked: boolean, manual: boolean, fromRecipes?: string[], needIt?: boolean }} ShoppingItem
 * @typedef {{ generatedFrom?: string, items: ShoppingItem[] }} ShoppingList
 */

/**
 * Sections you shop FRESH, close to when you cook. Everything else is the
 * shelf-stable run.
 */
const FRESH_AISLES = new Set(["produce", "meat", "seafood", "dairy", "bakery"]);

/**
 * Which shopping trip a store section belongs to when a profile shops more
 * than once a week (survey-v2 David-ask #3, targets.shopsPerWeek > 1): a
 * @param {string} section
 * @returns {"pantry" | "fresh"}
 */
export function tripOf(section) {
  return FRESH_AISLES.has(section) ? "fresh" : "pantry";
}

/**
 * Is this list row a STAPLE — a shelf-stable buy that mostly outlives the
 * week (David, 2026-08-30: "non staples first and then staples after,
 * @param {{ food: string, qty: number, unit: string, section?: string }} item
 * @param {import("./prices.js").PriceCatalogue | null} catalogue
 * @param {string} store
 * @returns {boolean}
 */
export function isStapleRow(item, catalogue, store) {
  const sec = item.section ?? sectionOf(item.food);
  // "other" means the taxonomy doesn't know this food — an unclassified row
  // must never silently wait for a delivery (eggplant and fennel sat in
  // "other" and drifted into the staples block on the first live run)
  if (tripOf(sec) === "fresh" || sec === "frozen" || sec === "other") return false;
  const c = catalogue && store ? itemCost(item, /** @type {any} */ (catalogue), store) : null;
  if (!c) return true;
  return c.cost > 0 && c.eaten < c.cost * 0.5;
}

/**
 * THE LONG-LASTING BASICS a kitchen almost always has (Mise 2.0, I-10; the
 * 10/18 post-mortem, failure 7: a pantry rewrite dropped salt, pepper, olive
 * @type {[string, RegExp][]}
 */
export const CHECK_BASICS = [
  ["salt", /\bsalt\b/],
  ["pepper", /\b(?:black|white) pepper\b|\bpeppercorns?\b/],
  [
    "cooking oil",
    /\b(?:olive|vegetable|canola|avocado|sesame|coconut|sunflower|safflower|peanut|grapeseed|neutral|cooking|corn|rapeseed) oil\b|^oil$|\bcooking spray\b/,
  ],
  ["vinegar", /\bvinegar\b/],
  [
    "dried herbs",
    /\bdried (?:[a-z]+ )?(?:herbs?|oregano|basil|thyme|rosemary|parsley|mint|dill|sage|tarragon|chives|marjoram)\b|\bbay lea(?:f|ves)\b|\bherbes de provence\b|\bseasoning\b/,
  ],
  [
    "dried spices",
    /\b(?:cumin|coriander|turmeric|cinnamon|nutmeg|allspice|cardamom|paprika|cayenne|garam masala|chill?[ie] powder|curry powder|five spice|za'?atar|sumac|red pepper flakes|chill?[ie] flakes|crushed red pepper)\b|\b(?:ground|whole) cloves\b|\b(?:garlic|onion|ginger|mustard) powder\b|\b(?:fennel|mustard|cumin|coriander) seeds?\b/,
  ],
  [
    "baking basics",
    /\bbaking (?:soda|powder)\b|\bvanilla extract\b|\bcorn ?starch\b|\bflour\b|\bsugar\b|\bhoney\b/,
  ],
  [
    "bottled sauces",
    /\bsoy sauce\b|\btahini\b|\btamari\b|\bfish sauce\b|\bworcestershire\b|\bhot sauce\b|\bsriracha\b|\boyster sauce\b|\bmirin\b/,
  ],
];

const NOT_BASIC =
  /\bfresh\b|\bfrozen\b|\bsalt (?:pork|cod)\b|\bin (?:\w+ )?oil\b|\boil[- ]packed\b|\btortillas?\b|\bcrackers?\b|\bchips?\b|\bcrisps?\b|\bsugar snaps?\b|\bsugar[- ]free\b|\bhoneydew\b|\bhoney ?crisp\b/;

/**
 * Is this food one of the long-lasting basics (CHECK_BASICS)?
 * @param {string} food
 * @returns {boolean}
 */
export function isCheckBasic(food) {
  const f = String(food ?? "")
    .toLowerCase()
    .trim();
  if (!f || NOT_BASIC.test(f)) return false;
  return CHECK_BASICS.some(([, re]) => re.test(f));
}

/**
 * Every name the pantry mentions, in the three spellings the List compares.
 * @param {Record<string, any> | null | undefined} pantry
 * @returns {Set<string>}
 */
function pantryNames(pantry) {
  /** @type {Set<string>} */
  const listed = new Set();
  for (const it of pantryItems(pantry)) {
    if (!it.food) continue;
    listed.add(slug(it.food));
    listed.add(canonicalFood(it.food));
    listed.add(plentyKey(it.food));
  }
  return listed;
}

/**
 * STAPLES ARE ON HAND UNLESS HE SAYS HE IS OUT (P6, P5; David, 2026-11-27,
 * after the List asked about salt, oil and spices he owns: "why are we still
 * @param {Record<string, any> | null | undefined} pantry
 * @returns {(food: string) => boolean}
 */
export function stapleAssumed(pantry) {
  const listed = pantryNames(pantry);
  return (food) =>
    isCheckBasic(food) &&
    !listed.has(slug(food)) &&
    !listed.has(canonicalFood(food)) &&
    !listed.has(plentyKey(food));
}

/**
 * CHECK YOU HAVE THESE (Mise 2.0, I-10; plan: "a 'check you have these'
 * group for salt, oil and spices"). The ids of the list rows to ask about
 * @param {{ id: string, food: string, checked?: boolean, manual?: boolean, needIt?: boolean }[]} items
 * @param {Record<string, any> | null | undefined} pantry
 * @returns {Set<string>}
 */
export function checkFirstIds(items, pantry) {
  const listed = pantryNames(pantry);
  /** @type {Set<string>} */
  const ids = new Set();
  for (const i of items ?? []) {
    if (!i?.food || i.checked || i.manual || i.needIt) continue;
    if (!isCheckBasic(i.food)) continue;
    if (
      listed.has(slug(i.food)) ||
      listed.has(canonicalFood(i.food)) ||
      listed.has(plentyKey(i.food))
    )
      continue;
    ids.add(i.id);
  }
  return ids;
}

/**
 * NEED IT on a basic: the rows join their aisle and the cart. Stored on the
 * row (`needIt`) and carried across a re-BUILD like a tick, so the question
 * @param {ShoppingList} list
 * @param {string[]} ids
 * @returns {ShoppingList}
 */
export function withNeedIt(list, ids) {
  const want = new Set(ids);
  return {
    ...list,
    items: (list?.items ?? []).map((i) => (want.has(i.id) ? { ...i, needIt: true } : i)),
  };
}

/** One list row over this many dollars is flagged (plan, Wed 10/21). */
export const PRICE_FLAG_USD = 15;

/**
 * THE $15 FLAG (Mise 2.0, I-09; plan: "any single item over $15 is
 * flagged"). The post-mortem's failure 5 was 850 g of almond butter, about
 * @param {{ cost: number, estimate?: boolean } | null | undefined} cost the row's itemCost
 * @param {{ stale?: boolean, buy?: string }} [opts] stale = the † price; buy = the BUY cell
 * @returns {string} the flag line, or "" at or under the line
 */
export function priceFlag(cost, opts = {}) {
  if (!cost || !(Number(cost.cost) > PRICE_FLAG_USD)) return "";
  const what = opts.buy && opts.buy !== "-" ? `You are buying ${opts.buy}. ` : "";
  const how = cost.estimate
    ? " This price is an estimate."
    : opts.stale
      ? " This price may be out of date."
      : "";
  return `over $${PRICE_FLAG_USD}: check the size. ${what}Make sure the week needs that much, or pick a smaller pack.${how}`;
}

/**
 * Which aisle a food belongs to.
 * @param {string} food
 * @returns {string}
 */
export function sectionOf(food) {
  return aisleOf(food);
}

const PLENTY_ALIASES = /** @type {Record<string, string>} */ ({
  "kosher-salt": "salt",
  "sea-salt": "salt",
  "table-salt": "salt",
  "ground-black-pepper": "black-pepper",
  "cracked-black-pepper": "black-pepper",
  "freshly-ground-black-pepper": "black-pepper",
  "ground-cinnamon": "cinnamon",
  "cayenne-pepper": "cayenne",
  "canned-garbanzo-beans": "chickpeas",
  "extra-virgin-olive-oil": "olive-oil",
  "low-sodium-chicken-broth": "chicken-broth",
  "reduced-sodium-chicken-broth": "chicken-broth",
  "chicken-stock": "chicken-broth",
  "low-sodium-chicken-stock": "chicken-broth",
  "low-sodium-vegetable-broth": "vegetable-broth",
  "reduced-sodium-vegetable-broth": "vegetable-broth",
  "vegetable-stock": "vegetable-broth",
});

/**
 * The key the plenty suppression (and the view's row grouping) matches on:
 * canonical food, then the plenty alias table, then prices.js's shared
 * @param {string} food
 * @returns {string}
 */
export function plentyKey(food) {
  const c = canonicalFood(food);
  const aliased = PLENTY_ALIASES[c] ?? c;
  const parts = aliased.split("-");
  parts[parts.length - 1] = stem(parts[parts.length - 1] ?? "");
  return parts.join("-");
}

/** @param {string} food */
export function slug(food) {
  // coerce: recipe/pantry rows from the data repo can arrive with a missing
  // food name (partial JSON) — a slug of junk is "", never a crash
  return String(food ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * Food you COOKED, not food you buy. A pantry row for a leftover is a real
 * and useful record (it is dinner on Thursday), but it can never become a
 * @param {string} food
 * @returns {boolean}
 */
export function isPreparedFood(food) {
  return /^(cooked|roasted|grilled)\b|\bleftovers?\b/i.test(String(food ?? "").trim());
}

/** Foods that come out of the tap or the freezer tray, never off a shelf. */
const FREE_FOODS = new Set(["water", "ice", "ice-cube", "ice-cubes", "tap-water", "hot-water"]);

/**
 * @param {import("./plan.js").Plan} plan
 * @param {Map<string, any>} recipesById
 * @param {Record<string, any>} pantry
 * @param {ShoppingList | null} [previous]
 * @param {string} [fromDate] skip entries dated before this local YYYY-MM-DD —
 *   you cannot shop for a meal you already ate. Absent = whole week. The
 *   buffer pseudo-entry has no date and always shops (its portions are
 *   already scaled to remaining days by generateWeek).
 * @param {{ dates?: string[], slots?: string[] }} [only] shop for PART of the
 *   week. David, 2026-07-26: guests came, the fridge was full, and he still
 *   wanted to stay on the plan — so he needed to buy for three days rather
 *   than either seven or none. Opting the meals OUT was wrong, because the
 *   meals are still happening; only the SHOPPING is partial. Absent = the
 *   whole week, exactly as before.
 * @param {Map<string, any>} [bankById] the SHARED bank, used ONLY for entries
 *   flagged `potFromBank` (the shared-table pot lines). Those must resolve to
 *   the bank recipe even when the shopper owns a personal variant of the same
 *   id, or the house gets shopped from one person's smaller plate. A person's
 *   OWN entries keep resolving through `recipesById` (the merged pool), where
 *   their variant correctly wins. Absent = every entry resolves through
 *   `recipesById`, the pre-2026-08-10 behaviour.
 * @returns {ShoppingList}
 */
export function deriveShoppingList(plan, recipesById, pantry, previous, fromDate, only, bankById) {
  const onlyDates = only?.dates?.length ? new Set(only.dates) : null;
  const onlySlots = only?.slots?.length ? new Set(only.slots) : null;
  /** @type {Map<string, ShoppingItem>} */
  const merged = new Map();

  /** food slugs the plan already shops, any unit (suppresses running-low dupes) */
  const shoppedFoods = new Set();
  const pItems = pantryItems(pantry);
  const today = localIsoDate(new Date());
  const onHandSlugs = new Set(
    pItems
      .filter((it) => it.state === "plenty" && plentyHolds(it, today))
      .flatMap((it) => [it.id, slug(it.food), canonicalFood(it.food), plentyKey(it.food)]),
  );

  const partial = Boolean(onlyDates || onlySlots);
  const bufferNetServings = plan.buffer
    ? Math.max(
        0,
        plan.buffer.portions -
          plan.entries
            .filter((e) => e.recipeId === plan.buffer?.recipeId)
            .reduce((s, e) => s + (e.servings ?? 0), 0),
      )
    : 0;
  const toShop = [
    ...plan.entries,
    ...(plan.buffer && !partial && bufferNetServings > 0
      ? [{ recipeId: plan.buffer.recipeId, servings: bufferNetServings }]
      : []),
  ];
  for (const entry of toShop) {
    if (!entry.recipeId) continue;
    if (fromDate && "date" in entry && entry.date < fromDate) continue;
    // a partial shop: the meals stay planned, they just are not bought yet
    if (onlyDates && "date" in entry && !onlyDates.has(entry.date)) continue;
    if (onlySlots && "slot" in entry && !onlySlots.has(entry.slot)) continue;
    // the shared pot is the bank recipe; everything else is the merged pool
    const potLine = Boolean(/** @type {any} */ (entry).potFromBank);
    const recipe =
      potLine && bankById?.has(entry.recipeId)
        ? bankById.get(entry.recipeId)
        : recipesById.get(entry.recipeId);
    if (!recipe) continue;
    const potRows = /** @type {{ food: string, unit: string, qty: number }[] | undefined} */ (
      /** @type {any} */ (entry).potRows
    );
    const rows = potRows ?? recipe.ingredients ?? [];
    const perServing = potRows ? 1 : entry.servings / (recipe.servings || 1);
    for (const ing of rows) {
      const canon = canonicalFood(ing.food);
      if (
        !ing.food ||
        onHandSlugs.has(slug(ing.food)) ||
        onHandSlugs.has(canon) ||
        onHandSlugs.has(plentyKey(ing.food))
      )
        continue;
      if (FREE_FOODS.has(canon)) continue;
      const ident = mergeIdentity(ing.food, ing.unit);
      const converted = ident.qty(ing.qty * perServing);
      const id = ident.id;
      const existing = merged.get(id);
      const qty = converted ? converted.qty : ing.qty * perServing;
      const unit = converted ? converted.unit : ing.unit;
      shoppedFoods.add(canon);
      if (existing) {
        existing.qty += qty;
        if (!existing.fromRecipes?.includes(recipe.id)) existing.fromRecipes?.push(recipe.id);
      } else {
        merged.set(id, {
          id,
          food: ing.food,
          qty,
          unit,
          section: sectionOf(ing.food),
          checked: false,
          manual: false,
          fromRecipes: [recipe.id],
        });
      }
    }
  }

  // pantry items flagged "low" re-enter the list — unless the week's
  // recipes already put that food on it
  for (const it of pItems) {
    if (
      it.state !== "low" ||
      !it.food || // a nameless row can't be shopped
      isPreparedFood(it.food) ||
      shoppedFoods.has(slug(it.food)) ||
      shoppedFoods.has(canonicalFood(it.food))
    )
      continue;
    const id = `${slug(it.food)}-x`;
    if (!merged.has(id)) {
      merged.set(id, {
        id,
        food: it.food,
        qty: 1,
        unit: "x",
        section: it.section ?? sectionOf(it.food),
        checked: false,
        manual: false,
      });
    }
  }

  // regeneration keeps check-state and manual items
  for (const prev of previous?.items ?? []) {
    if (prev.manual) {
      if (!merged.has(prev.id)) merged.set(prev.id, prev);
    } else if (prev.checked || prev.needIt) {
      const item = merged.get(prev.id) ?? [...merged.values()].find((i) => i.id === prev.id);
      if (item && prev.checked) item.checked = true;
      // a basic answered NEED IT stays answered (Mise 2.0, I-10): a re-BUILD
      // must not ask about the salt again
      if (item && prev.needIt) item.needIt = true;
    }
  }

  // rounding happens here, AFTER all merging/summing above — round-then-sum
  // would inflate totals (two 0.3-each requirements would ceil to 1+1=2
  // instead of the correct sum-then-ceil(0.6)=1)
  const items = [...merged.values()].map((i) => {
    const { qty, unit } = roundForPurchase(i.qty, i.unit);
    return { ...i, qty, unit };
  });
  items.sort((a, b) => a.section.localeCompare(b.section) || a.food.localeCompare(b.food));
  return { generatedFrom: plan.week, items };
}

/**
 * THE TRIP AS ONE PLAN (David, 2026-09-25: the buy day moved to Friday).
 * Plans stay Sunday-to-Saturday weeks, so a Friday-to-Thursday shop reads
 * @param {import("./plan.js").Plan[]} plans
 * @param {string[]} dates the trip's days
 * @returns {import("./plan.js").Plan}
 */
export function tripPlan(plans, dates) {
  const inTrip = new Set(dates);
  const days = (/** @type {import("./plan.js").Plan} */ p) =>
    new Set(p.entries.map((e) => e.date).filter((d) => inTrip.has(d))).size;
  const main = [...plans].sort((a, b) => days(b) - days(a))[0];
  /** @type {any} */
  const out = {
    week: main?.week ?? "",
    entries: plans.flatMap((p) => p.entries.filter((e) => inTrip.has(e.date))),
  };
  if (main?.buffer && days(main) > 0) out.buffer = main.buffer;
  return out;
}

/**
 * Self-heal a shopping list read from disk onto the canonical id scheme.
 * @param {ShoppingList | null | undefined} list
 * @returns {ShoppingList | null | undefined}
 */
export function normalizeShoppingList(list) {
  const items = list?.items;
  if (!items?.length) return list;
  const rekeyed = items.map((item) => {
    // sections are re-derived here too: the aisle taxonomy widened from seven
    // buckets to fourteen, and a row stored under an old name ("dry-goods")
    // would otherwise match no section group and silently vanish from the list
    const section = sectionOf(item.food);
    const i = section === item.section ? item : { ...item, section };
    const fam = String(i.id ?? "").endsWith("-famdinners");
    const ident = mergeIdentity(i.food, i.unit);
    const targetId = fam ? `${ident.id}-famdinners` : ident.id;
    if (targetId === i.id) return i;
    const converted = ident.qty(i.qty);
    return converted
      ? { ...i, id: targetId, qty: converted.qty, unit: converted.unit }
      : { ...i, id: targetId };
  });
  if (rekeyed.every((i, n) => i === items[n])) return list;

  /** @type {Map<string, ShoppingItem>} */
  const merged = new Map();
  for (const item of rekeyed) {
    const existing = merged.get(item.id);
    if (!existing) {
      merged.set(item.id, { ...item });
      continue;
    }
    // take the WHOLE rounded result: g can promote to kg, and keeping the
    // old unit while adopting the promoted number turned 2000 g into "2 g"
    const summed = roundForPurchase(existing.qty + item.qty, existing.unit);
    existing.qty = summed.qty;
    existing.unit = summed.unit;
    existing.checked = existing.checked && item.checked;
    existing.manual = existing.manual && item.manual;
    // NEED IT on either form answers the merged row: both forms buy anyway
    if (item.needIt) existing.needIt = true;
    if (item.fromRecipes?.length) {
      existing.fromRecipes = [...new Set([...(existing.fromRecipes ?? []), ...item.fromRecipes])];
    }
  }
  return { ...list, items: [...merged.values()] };
}

/** Units bought as whole discrete items — never a fraction of one. */
const COUNTABLE_UNITS = new Set([
  "each",
  "scoop",
  "scoops",
  "clove",
  "cloves",
  "can",
  "cans",
  "slice",
  "slices",
  "pita",
  "pitas",
  "egg",
  "eggs",
]);

/**
 * Round a summed quantity up to an amount you can actually buy in a store.
 * Always rounds UP (better a little extra than short mid-recipe) and never
 * @param {number} qty
 * @param {string} unit
 * @returns {{ qty: number, unit: string }}
 */
export function roundForPurchase(qty, unit) {
  const u = unit.toLowerCase().trim();
  if (COUNTABLE_UNITS.has(u)) return { qty: Math.ceil(qty), unit };
  if (u === "g") {
    if (qty < 100) return { qty: ceilStep(qty, 10), unit };
    if (qty < 1000) return { qty: ceilStep(qty, 25), unit };
    return { qty: ceilStep(qty / 1000, 0.1), unit: "kg" };
  }
  if (u === "ml") {
    if (qty < 100) return { qty: ceilStep(qty, 10), unit };
    if (qty < 1000) return { qty: ceilStep(qty, 50), unit };
    return { qty: ceilStep(qty / 1000, 0.1), unit: "l" };
  }
  if (u === "cup" || u === "cups" || u === "tbsp" || u === "tsp") {
    return { qty: ceilStep(qty, 0.25), unit };
  }
  if (u === "lb" || u === "lbs") return { qty: ceilStep(qty, 0.25), unit };
  if (u === "oz") return { qty: ceilStep(qty, 1), unit };
  return { qty: ceilStep(qty, 0.1), unit };
}

/**
 * Ceil qty to the nearest multiple of step, guarding against float dust.
 * @param {number} qty
 * @param {number} step
 * @returns {number}
 */
function ceilStep(qty, step) {
  return Math.round(Math.ceil((qty - 1e-9) / step) * step * 1e6) / 1e6;
}

/**
 * DISPLAY-ONLY conversion of a metric quantity to what a US shopper reads
 * on a store shelf. The stored quantity stays metric and authoritative
 * @param {number} qty
 * @param {string} unit
 * @returns {{ qty: number, unit: string } | null}
 */
export function toStoreUnits(qty, unit) {
  const u = unit.toLowerCase().trim();
  const round1 = (/** @type {number} */ n) => Math.round(n * 10) / 10;
  const round2 = (/** @type {number} */ n) => Math.round(n * 100) / 100;
  if (u === "g") {
    if (qty >= 400) return { qty: round2(qty / 453.59237), unit: "lb" };
    return { qty: round1(qty / 28.349523), unit: "oz" };
  }
  if (u === "kg") return { qty: round2((qty * 1000) / 453.59237), unit: "lb" };
  if (u === "ml") {
    if (qty >= 946) return { qty: round2(qty / 946.352946), unit: "qt" };
    return { qty: round1(qty / 29.5735296), unit: "fl oz" };
  }
  if (u === "l") return { qty: round2((qty * 1000) / 946.352946), unit: "qt" };
  return null;
}

/**
 * Recipe-page variant: a recipe's ingredient list already sits under a
 * servings banner, so "Egg ×3" there reads as "triple the eggs" (review #9).
 * @param {number} qty
 * @param {string} unit
 * @returns {string}
 */
export function formatRecipeQty(qty, unit) {
  const u = String(unit ?? "").toLowerCase();
  if (u === "each" || u === "x") return `${qty}`;
  return formatStoreQty(qty, unit);
}

/**
 * Count-noun units that take an -s above one ("1.5 cups", "2 scoops"). David,
 * 2026-09-07: "if it's greater than one, it should say cups, not cup."
 */
const PLURAL_UNITS = new Set([
  "cup",
  "scoop",
  "slice",
  "clove",
  "can",
  "pita",
  "egg",
  "bunch",
  "head",
  "stick",
  "piece",
  "jar",
  "bag",
  "bottle",
  "packet",
  "pouch",
  "bar",
  "stalk",
  "sprig",
  "wedge",
  "fillet",
  "breast",
  "thigh",
  "link",
  "sheet",
  "cube",
  "handful",
  "glass",
  "mug",
  "tortilla",
  "wrap",
  "bun",
  "roll",
  "patty",
  "square",
  "ball",
  "cracker",
  "date",
]);

/**
 * The unit word for a quantity: plural above one for count nouns, untouched
 * otherwise. "1 cup", "0.75 cup", "1.5 cups".
 * @param {number} qty
 * @param {string} unit
 * @returns {string}
 */
export function unitLabel(qty, unit) {
  const raw = String(unit ?? "");
  const u = raw.toLowerCase().trim();
  if (!(qty > 1) || !PLURAL_UNITS.has(u)) return raw;
  return `${raw}s`;
}

/**
 * Store-shelf display string for a list row: imperial first, metric kept
 * in parentheses as the authority ("1.76 lb (800 g)"); native-US units
 * @param {number} qty
 * @param {string} unit
 * @returns {string}
 */
export function formatStoreQty(qty, unit) {
  const u = String(unit ?? "").toLowerCase();
  if (u === "each" || u === "x") return `×${qty}`;
  const conv = toStoreUnits(qty, unit);
  if (!conv) return `${qty} ${unitLabel(qty, unit)}`;
  return `${conv.qty} ${conv.unit} (${qty} ${unit})`;
}

/**
 * Store-pack language (David, 2026-08-01: "I want 2 lbs of this or a bag of
 * this"). A metric quantity is honest but nobody shops in grams of spinach —
 */
const PACK_HINTS = [
  {
    match: ["baby spinach", "spinach", "arugula", "spring mix", "mixed greens", "salad greens"],
    per: 140,
    unit: "g",
    name: "bag",
    plural: "bags",
  }, // 5 oz clamshell
  {
    match: ["kale", "swiss chard", "collard"],
    per: 200,
    unit: "g",
    name: "bunch",
    plural: "bunches",
  },
  {
    match: ["cilantro", "parsley", "mint", "dill"],
    per: 60,
    unit: "g",
    name: "bunch",
    plural: "bunches",
  },
  { match: ["scallion", "green onion"], per: 100, unit: "g", name: "bunch", plural: "bunches" },
  { match: ["cabbage"], per: 900, unit: "g", name: "head", plural: "heads" },
  { match: ["cauliflower"], per: 700, unit: "g", name: "head", plural: "heads" },
  { match: ["broccoli"], per: 300, unit: "g", name: "crown", plural: "crowns" },
  { match: ["romaine", "lettuce"], per: 300, unit: "g", name: "head", plural: "heads" },
  { match: ["ginger"], per: 50, unit: "g", name: "knob", plural: "knobs" },
  {
    match: ["greek yogurt", "yogurt"],
    per: 900,
    unit: "g",
    name: "32 oz tub",
    plural: "32 oz tubs",
  },
  { match: ["cottage cheese"], per: 680, unit: "g", name: "24 oz tub", plural: "24 oz tubs" },
  { match: ["blueberr"], per: 340, unit: "g", name: "pint", plural: "pints" },
  { match: ["strawberr"], per: 450, unit: "g", name: "1 lb clamshell", plural: "1 lb clamshells" },
  { match: ["rice"], per: 900, unit: "g", name: "2 lb bag", plural: "2 lb bags" },
  { match: ["rolled oats", "oats"], per: 1190, unit: "g", name: "42 oz tub", plural: "42 oz tubs" },
  { match: ["tofu"], per: 400, unit: "g", name: "block", plural: "blocks" },
  {
    match: ["pasta", "spaghetti", "penne", "orzo"],
    per: 450,
    unit: "g",
    name: "1 lb box",
    plural: "1 lb boxes",
  },
  { match: ["potato"], per: 2270, unit: "g", name: "5 lb bag", plural: "5 lb bags" },
  { match: ["milk"], per: 1900, unit: "ml", name: "half-gallon", plural: "half-gallons" },
];

/**
 * "≈ 2 bags" for a list row, or "" when no honest pack language exists.
 * Garlic cloves get their own rule (10 cloves ≈ 1 head). Counts ceil to a
 * @param {string} food
 * @param {number} qty
 * @param {string} unit
 * @param {import("./prices.js").PriceCatalogue | null} [catalogue]
 * @param {string} [store]
 * @returns {string}
 */
export function packHint(food, qty, unit, catalogue = null, store = "") {
  const f = String(food ?? "").toLowerCase();
  if (!(Number(qty) > 0)) return "";
  // a cooked grain is bought dry: hint the bags the dry amount needs, the
  // same amount itemCost prices
  ({ qty, unit } = dryPurchase({ food: String(food ?? ""), qty, unit }));
  if (f.includes("garlic") && /clove/.test(unit)) {
    const heads = Math.ceil(qty / 10);
    return `≈ ${heads} ${heads === 1 ? "head" : "heads"}`;
  }
  if (catalogue?.items && store) {
    const sp = matchPrice(food, catalogue.items)?.prices?.[store];
    const pack = parsePackSize(sp?.size);
    if (pack && dimensionOf(pack.unit) !== "count") {
      const inPack =
        convertUnit(qty, unit, pack.unit) ??
        (() => {
          const key = canonicalFood(food);
          const needG = toGrams(qty, unit, key);
          const packG = toGrams(pack.qty, pack.unit, key);
          return needG != null && packG != null && packG > 0 ? (needG / packG) * pack.qty : null;
        })();
      if (inPack != null) {
        const n = Math.ceil(inPack / pack.qty);
        if (n >= 1 && n <= 12) return `≈ ${n} × ${sp?.size}`;
        return "";
      }
    }
  }
  const inBase =
    unit === "g" || unit === "ml"
      ? qty
      : unit === "kg" || unit === "L" || unit === "l"
        ? qty * 1000
        : unit === "lb"
          ? qty * 453.6
          : unit === "oz"
            ? qty * 28.35
            : null;
  if (inBase == null) return "";
  const baseKind = unit === "ml" || unit === "L" || unit === "l" ? "ml" : "g";
  for (const h of PACK_HINTS) {
    if (h.unit !== baseKind) continue;
    if (!h.match.some((m) => f.includes(m))) continue;
    const n = Math.ceil(inBase / h.per);
    if (n < 1 || n > 12) return "";
    return `≈ ${n} ${n === 1 ? h.name : h.plural}`;
  }
  return "";
}

/**
 * THE CART LINES for a trip, deduped by product and counted in real packages.
 * @param {{ food: string, qty: number, unit: string, checked?: boolean }[]} items the trip's rows
 * @param {(food: string) => string | null | undefined} upcFor pinned UPC for a food, if any
 * @param {(item: any) => number | null | undefined} packsFor packages needed, from itemCost
 * @returns {{ upc: string, quantity: number }[]}
 */
export function cartLines(items, upcFor, packsFor) {
  /** @type {Map<string, number>} */
  const byUpc = new Map();
  for (const i of items ?? []) {
    if (i?.checked) continue;
    const upc = upcFor(i?.food);
    if (!upc) continue;
    const n = Number(packsFor(i));
    const pieces = i?.unit === "each" && Number(i?.qty) > 0 ? Math.ceil(Number(i.qty)) : 1;
    byUpc.set(
      upc,
      (byUpc.get(upc) ?? 0) + (Number.isFinite(n) && n > 0 ? Math.ceil(n) : pieces),
    );
  }
  // Kroger rejects a line over 99; clamp rather than have the whole push fail
  return [...byUpc].map(([upc, quantity]) => ({ upc, quantity: Math.min(99, quantity) }));
}

/**
 * The per-week record of full cart sends (2026-10-18, Tribunal Red Team). The
 * List's own counter lives in memory and forgot a send on reload; the push
 * @param {Record<string, number>} book weekId -> full sends
 * @param {string} weekId
 * @returns {Record<string, number>}
 */
export function withCartSend(book, weekId) {
  const next = { ...(book ?? {}), [weekId]: ((book ?? {})[weekId] ?? 0) + 1 };
  return Object.fromEntries(
    Object.entries(next)
      .sort(([a], [b]) => b.localeCompare(a))
      .slice(0, 8),
  );
}

/**
 * WHAT GOES TO THE CART, AND WHAT DOES NOT AND WHY (Mise 2.0; the 10/25
 * rehearsal: ponzu had no store product, SEND TO PAY LESS CART skipped it and
 * @param {{ id: string, food: string, qty: number, unit: string, checked?: boolean }[]} items
 * @param {(food: string) => string | null | undefined} upcFor
 * @param {(item: any) => number | null | undefined} packsFor
 * @param {Set<string>} [holdIds] the CHECK YOU HAVE THESE rows
 * @returns {{ lines: { upc: string, quantity: number }[], notSent: { food: string, why: "product" | "check" }[] }}
 */
export function cartPlan(items, upcFor, packsFor, holdIds = new Set()) {
  /** @type {{ food: string, why: "product" | "check" }[]} */
  const notSent = [];
  /** @type {Set<string>} */
  const named = new Set();
  const send = [];
  for (const i of items ?? []) {
    if (!i || i.checked) continue;
    /** @type {"product" | "check" | null} */
    const why = holdIds.has(i.id) ? "check" : upcFor(i.food) ? null : "product";
    if (!why) {
      send.push(i);
      continue;
    }
    // one food, one sentence: "salt" and "kosher salt" are one jar to him
    const key = `${why}:${plentyKey(i.food)}`;
    if (named.has(key)) continue;
    named.add(key);
    notSent.push({ food: i.food, why });
  }
  return { lines: cartLines(send, upcFor, packsFor), notSent };
}

/**
 * The plain sentence for each row that did not go to the cart, shown after a
 * send (and before it, so nothing is a surprise at pickup).
 * @param {{ food: string, why: "product" | "check" }[]} notSent
 * @param {string} storeName e.g. "Pay Less"
 * @returns {string[]}
 */
export function notSentLines(notSent, storeName) {
  return (notSent ?? []).map((n) =>
    n.why === "check"
      ? `Not sent: ${n.food}, you have not said if you have it. Tap NEED IT under CHECK YOU HAVE THESE to send it, or HAVE IT if you do.`
      : `Not sent: ${n.food}, no ${storeName} product found. Add it in the ${storeName} app.`,
  );
}

/**
 * One product already sent: a bare UPC string (the oldest record, quantity
 * unknown), the UPC with the quantity that went, or either with the food it
 * @typedef {string | { upc: string, quantity?: number | null, food?: string }} SentEntry
 */

/**
 * @param {SentEntry} e
 * @returns {{ upc: string, quantity: number | null, food: string | null } | null}
 */
function sentEntry(e) {
  if (typeof e === "string") return { upc: e, quantity: null, food: null };
  if (e && typeof e.upc === "string") {
    const q = Number(e.quantity);
    return {
      upc: e.upc,
      quantity: Number.isFinite(q) && q > 0 ? q : null,
      food: typeof e.food === "string" && e.food.trim() ? e.food.trim() : null,
    };
  }
  return null;
}

/** @param {string} food */
const foodKey = (food) => food.trim().toLowerCase();

/**
 * The products already sent for a week, so a send AFTER the first carries
 * only what is new: a basic answered NEED IT after the cart went out is one
 * @param {Record<string, SentEntry[]>} book weekId -> products sent
 * @param {string} weekId
 * @param {(string | { upc: string, quantity?: number, food?: string })[]} sent UPCs, or UPCs with the quantity and food sent
 * @returns {Record<string, SentEntry[]>}
 */
export function withSentUpcs(book, weekId, sent) {
  const had = Array.isArray(book?.[weekId]) ? book[weekId] : [];
  /** @type {Map<string, { quantity: number | null, food: string | null }>} */
  const merged = new Map();
  for (const e of [...had, ...sent.map((x) => (typeof x === "string" ? x : { ...x, quantity: x.quantity ?? 0 }))]) {
    const n = sentEntry(/** @type {SentEntry} */ (e));
    if (!n) continue;
    const prev = merged.get(n.upc);
    // an unknown quantity stays unknown once it is unknown: adding a known
    // amount to an amount nobody recorded would be a guess
    const quantity = !prev ? n.quantity : prev.quantity === null || n.quantity === null ? null : prev.quantity + n.quantity;
    merged.set(n.upc, { quantity, food: n.food ?? prev?.food ?? null });
  }
  const entries = [...merged].map(([upc, m]) =>
    m.quantity === null && m.food === null
      ? upc
      : { upc, ...(m.quantity === null ? {} : { quantity: m.quantity }), ...(m.food === null ? {} : { food: m.food }) },
  );
  const next = { ...(book ?? {}), [weekId]: entries };
  return Object.fromEntries(
    Object.entries(next)
      .sort(([a], [b]) => b.localeCompare(a))
      .slice(0, 8),
  );
}

/**
 * Foods whose new line is held back because that food already went to the
 * cart this week under another product (a REFRESH or re-pin changed its UPC).
 * @param {{ upc: string, quantity: number }[]} lines
 * @param {SentEntry[]} sent
 * @param {((upc: string) => string | undefined) | undefined} foodOf the food a line is for
 * @returns {Map<string, string>} upc -> food held back
 */
function heldBack(lines, sent, foodOf) {
  const entries = (sent ?? []).map((e) => sentEntry(e)).filter((e) => e !== null);
  const upcs = new Set(entries.map((e) => e.upc));
  const foods = new Set(entries.flatMap((e) => (e.food ? [foodKey(e.food)] : [])));
  /** @type {Map<string, string>} */
  const out = new Map();
  for (const l of lines ?? []) {
    const food = upcs.has(l.upc) ? undefined : foodOf?.(l.upc);
    if (food && foods.has(foodKey(food))) out.set(l.upc, food);
  }
  return out;
}

/**
 * Cart lines whose product has not gone to the cart yet this week, leaving
 * out a food that already went under another product (see heldBack).
 * @param {{ upc: string, quantity: number }[]} lines
 * @param {SentEntry[]} sent
 * @param {(upc: string) => string | undefined} [foodOf]
 * @returns {{ upc: string, quantity: number }[]}
 */
export function newCartLines(lines, sent, foodOf) {
  const had = new Set((sent ?? []).map((e) => sentEntry(e)?.upc));
  const held = heldBack(lines, sent, foodOf);
  return (lines ?? []).filter((l) => !had.has(l.upc) && !held.has(l.upc));
}

/**
 * The plain sentence for each food held back from a send of new items.
 * @param {{ upc: string, quantity: number }[]} lines
 * @param {SentEntry[]} sent
 * @param {(upc: string) => string | undefined} foodOf
 * @returns {string[]}
 */
export function alreadySentLines(lines, sent, foodOf) {
  return [...heldBack(lines, sent, foodOf).values()].map(
    (food) => `${food} was already sent as another product. Check your cart.`,
  );
}

/**
 * Products already sent whose quantity a later BUILD raised. A send of only
 * new items never re-sends a whole product, so the extra is named for the
 * @param {{ upc: string, quantity: number }[]} lines
 * @param {SentEntry[]} sent
 * @returns {{ upc: string, more: number }[]}
 */
export function raisedCartLines(lines, sent) {
  const was = new Map((sent ?? []).map((e) => sentEntry(e)).filter((e) => e && e.quantity !== null).map((e) => [e?.upc, e?.quantity]));
  /** @type {{ upc: string, more: number }[]} */
  const out = [];
  for (const l of lines ?? []) {
    const q = was.get(l.upc);
    if (typeof q === "number" && l.quantity > q) out.push({ upc: l.upc, more: l.quantity - q });
  }
  return out;
}

/**
 * @param {{ food: string, more: number }[]} raised
 * @param {string} storeName e.g. "Pay Less", the same name notSentLines uses
 * @returns {string[]}
 */
export function moreThanSentLines(raised, storeName) {
  return raised.map((r) => `${r.food}: ${r.more} more than you sent. Add it in the ${storeName} app.`);
}

/**
 * @typedef {{ id: string, food: string, qty: number, unit: string, section: string, sources: { profileId: string, checked: boolean, qty: number, unit: string, food: string, section: string }[] }} CombinedItem
 */

/**
 * One tap on a HOUSEHOLD-trip day chip (David, 2026-08-09: "buy the first three
 * days for mom"). `current` empty = the whole week, so the first un-tap
 * @param {string[]} current picked YYYY-MM-DD dates, [] = whole week
 * @param {string[]} allDates every date of the week, in order
 * @param {string} date the tapped date
 * @returns {string[] | null}
 */
export function cycleDayPick(current, allDates, date) {
  if (allDates.length === 0) return null;
  const cur = current.length > 0 ? current : allDates;
  const next = cur.includes(date) ? cur.filter((d) => d !== date) : [...cur, date];
  // un-tapping the last lit day and lighting all seven both mean whole week
  return next.length === 0 || next.length >= allDates.length ? [] : next;
}

/**
 * The other profiles whose lists join this profile's HOUSEHOLD trip: same
 * `household` only (profiles.json, absent = "home" — every pre-household
 * @param {Record<string, any>[]} profiles profiles.json entries
 * @param {string} meId active profile id
 * @returns {Record<string, any>[]}
 */
export function householdOthers(profiles, meId) {
  const mine = householdOf(profiles, meId);
  return profiles.filter((p) => p.id !== meId && (p.household ?? "home") === mine);
}

/**
 * The active profile's household slug (absent = "home"), the key both the
 * HOUSEHOLD trip and the shared pantry hang off.
 * @param {Record<string, any>[]} profiles profiles.json entries
 * @param {string} meId active profile id
 * @returns {string}
 */
export function householdOf(profiles, meId) {
  return profiles.find((p) => p.id === meId)?.household ?? "home";
}

/**
 * Where a household's SHARED pantry lives (B2, 2026-07-21): one kitchen,
 * one fridge, one pantry file — everyone in the household reads and writes
 * @param {string} household
 * @returns {string}
 */
export function pantryPathFor(household) {
  return `households/${household || "home"}/pantry.json`;
}

/**
 * The household a pre-B2 install resolves to: profiles written before the
 * shared pantry existed carry no `household` field, so `householdOf` answers
 */
export const LEGACY_PANTRY_HOUSEHOLD = "home";

/**
 * Whether this household may be SEEDED from the legacy root `pantry.json`
 * when it has no pantry file of its own yet. Only the pre-B2 default may:
 * @param {string} household
 * @returns {boolean}
 */
export function inheritsLegacyPantry(household) {
  return (household || "home") === LEGACY_PANTRY_HOUSEHOLD;
}

/**
 * One store trip for the whole household: merge every profile's shopping
 * list into a single read-time view. Items merge by their unit-aware id,
 * @param {{ profileId: string, list: ShoppingList }[]} lists
 * @returns {CombinedItem[]}
 */
export function mergeProfileLists(lists) {
  /** @type {Map<string, CombinedItem>} */
  const merged = new Map();
  for (const { profileId, list } of lists) {
    for (const item of list.items ?? []) {
      const source = {
        profileId,
        checked: item.checked,
        qty: item.qty,
        unit: item.unit,
        food: item.food,
        section: item.section,
      };
      const existing = merged.get(item.id);
      if (existing) {
        existing.qty += item.qty;
        existing.sources.push(source);
      } else {
        merged.set(item.id, {
          id: item.id,
          food: item.food,
          qty: item.qty,
          unit: item.unit,
          section: item.section,
          sources: [source],
        });
      }
    }
  }
  const items = [...merged.values()];
  items.sort((a, b) => a.section.localeCompare(b.section) || a.food.localeCompare(b.food));
  return items;
}

/**
 * PLENTY MEANS THE LIST SKIPS IT, on the List as it stands, not only at the
 * next BUILD (P6; David, 2026-11-06: "need to actually keep trakc of pantry").
 * @template {{ food: string, manual?: boolean, checked?: boolean, needIt?: boolean }} T
 * @param {T[]} items
 * @param {Record<string, any> | null | undefined} pantry
 * @param {string} todayIso
 * @returns {{ toBuy: T[], covered: T[] }}
 */
export function skipPlentyHeld(items, pantry, todayIso) {
  const held = new Set(
    pantryItems(pantry)
      .filter((it) => it.state === "plenty" && plentyHolds(it, todayIso))
      .flatMap((it) => [slug(String(it.food)), canonicalFood(String(it.food)), plentyKey(String(it.food))]),
  );
  /** @type {T[]} */
  const toBuy = [];
  /** @type {T[]} */
  const covered = [];
  for (const item of items) {
    const mine = item.manual || item.checked || item.needIt;
    const has =
      held.has(slug(item.food)) ||
      held.has(canonicalFood(item.food)) ||
      held.has(plentyKey(item.food));
    (has && !mine ? covered : toBuy).push(item);
  }
  return { toBuy, covered };
}

/**
 * Fridge-first shopping (David, 2026-08-01: "use everything in the fridge…
 * only buy stuff that we need"): before a trip, food the kitchen already
 * @template {{ food: string, qty: number, unit: string }} T
 * @param {T[]} items
 * @param {Record<string, any>} pantry the household pantry
 * @returns {{ toBuy: (T & { kitchenHas?: boolean })[], covered: T[] }}
 *   `toBuy` = rows still needing purchase (qty reduced where the kitchen
 *   partially covers, flagged `kitchenHas`); `covered` = rows the kitchen
 *   fully covers, for an honest "already in the kitchen" display.
 */
export function subtractPantryFromTrip(items, pantry) {
  /** @type {Map<string, { qty: number, unit: string }[]>} */
  const stock = new Map();
  for (const p of pantryItems(pantry)) {
    const have = parseQty(p.qty);
    if (!have || have.unit === "x") continue;
    const key = canonicalFood(String(p.food ?? ""));
    const rows = stock.get(key);
    if (rows) rows.push(have);
    else stock.set(key, [have]);
  }
  /** @type {(T & { kitchenHas?: boolean })[]} */
  const toBuy = [];
  /** @type {T[]} */
  const covered = [];
  for (const item of items) {
    const key = canonicalFood(item.food);
    const rows = stock.get(key);
    const wanted = Number(item.qty);
    if (!rows || rows.length === 0 || !(wanted > 0) || !item.unit || item.unit === "x") {
      toBuy.push(item);
      continue;
    }
    let need = wanted;
    let needUnit = item.unit;
    let reduced = false;
    for (const row of rows) {
      if (need <= 0 || row.qty <= 0) continue;
      const both = commonUnit(row, { qty: need, unit: needUnit }, key);
      if (!both) continue;
      const take = Math.min(both.a, both.b);
      row.qty = both.a - take;
      row.unit = both.unit;
      need = both.b - take;
      needUnit = both.unit;
      reduced = true;
    }
    if (!reduced) {
      toBuy.push(item);
    } else if (need <= 0.001) {
      covered.push(item);
    } else {
      const { qty, unit } = roundForPurchase(need, needUnit);
      toBuy.push({ ...item, qty, unit, kitchenHas: true });
    }
  }
  return { toBuy, covered };
}

/** Sections where a single-profile buy tends to strand most of a container
 *  (herbs wilt, cheeses mold, dressings die in the fridge door). */
const PARTIAL_CONTAINER_SECTIONS = new Set(["dairy", "produce", "spices", "other"]);

/**
 * Harmonizer pilot (council verdict: report, never a rewriter): items only
 * ONE profile is buying, in partial-container-prone sections, paired with
 * @param {CombinedItem[]} combined
 * @returns {{ item: CombinedItem, alreadyBuying: CombinedItem[] }[]}
 */
export function swapCandidates(combined) {
  const out = [];
  for (const item of combined) {
    if (item.sources.length !== 1 || !PARTIAL_CONTAINER_SECTIONS.has(item.section)) continue;
    const alreadyBuying = combined.filter(
      (other) =>
        other.section === item.section &&
        other.id !== item.id &&
        (other.sources.length > 1 || other.sources[0]?.profileId !== item.sources[0]?.profileId),
    );
    if (alreadyBuying.length > 0) out.push({ item, alreadyBuying });
  }
  return out;
}

/**
 * Days a bought perishable is assumed good in the fridge, by food keyword.
 * First match wins. Deliberately conservative so nothing edible vanishes too
 * @type {[RegExp, number][]}
 */
const PERISHABLE_SHELF_DAYS = [
  [/\b(salmon|tuna|cod|tilapia|shrimp|prawn|scallop|fish|seafood)\b/, 3],
  [/\b(chicken|turkey|pork|beef|lamb|mince|steak|thigh|breast|ground)\b/, 4],
  [/\b(spinach|lettuce|arugula|greens|kale|herb|cilantro|parsley|basil|berries|berry)\b/, 6],
  [/\b(broccoli|cauliflower|cucumber|tomato|pepper|mushroom|zucchini|avocado|asparagus)\b/, 8],
  [/\b(tofu|tempeh|hummus)\b/, 8],
  [/\b(milk|yogurt|kefir|cream|cottage)\b/, 10],
  [/\b(carrot|onion|potato|cabbage|apple|citrus|lemon|lime|orange)\b/, 18],
  [/\b(egg|eggs|cheese)\b/, 28],
];

/**
 * Has the kitchen got the food for this dish? The brigade's plain SET keeps a
 * table only when this says yes (David, 2026-09-06: a Sunday bulgogi nobody
 * @param {Record<string, any> | undefined | null} recipe
 * @param {Record<string, any> | null | undefined} pantry
 * @param {{ items?: { food: string, checked?: boolean }[] } | null | undefined} shopping
 * @returns {boolean}
 */
export function recipeBought(recipe, pantry, shopping) {
  const ings = (Array.isArray(recipe?.ingredients) ? recipe.ingredients : []).filter(
    (/** @type {any} */ i) => i && i.food && !i.staple,
  );
  if (ings.length === 0) return true;
  const has = kitchenHas(pantry, shopping);
  const got = (/** @type {any} */ i) => has(String(i.food));
  const fresh = ings.filter((/** @type {any} */ i) => looksPerishable(String(i.food)));
  if (fresh.length > 0) return fresh.every(got);
  return ings.filter(got).length >= Math.ceil(ings.length * 0.6);
}

/**
 * What the kitchen already holds: a dated pantry row, a PLENTY staple, or a
 * row ticked on the list. One predicate, shared by recipeBought and the
 * @param {any} pantry
 * @param {{ items?: any[] } | null | undefined} [shopping]
 * @returns {(food: string) => boolean}
 */
export function kitchenHas(pantry, shopping) {
  /** @type {Set<string>} */
  const have = new Set();
  const today = localIsoDate(new Date());
  for (const it of pantryItems(pantry)) {
    if (!(isDatedItem(it) || (it.state === "plenty" && plentyHolds(it, today)))) continue;
    have.add(canonicalFood(String(it.food)));
    have.add(plentyKey(String(it.food)));
  }
  for (const i of shopping?.items ?? []) {
    if (!i?.checked || !i.food) continue;
    have.add(canonicalFood(String(i.food)));
    have.add(plentyKey(String(i.food)));
  }
  const assumed = stapleAssumed(pantry);
  return (food) =>
    have.has(canonicalFood(String(food))) ||
    have.has(plentyKey(String(food))) ||
    assumed(String(food));
}

/**
 * Does this food read as PERISHABLE by the same keyword table the expiry
 * clock uses? Exported for the dictation parser (2026-09-06): "I have
 * @param {string} food
 * @returns {boolean}
 */
export function looksPerishable(food) {
  const f = String(food ?? "").toLowerCase();
  return PERISHABLE_SHELF_DAYS.some(([re]) => re.test(f));
}

/**
 * Does a PLENTY assertion still count as food in the kitchen? (David, 11/6:
 * "have no eggs... did at one point but that was months ago and probably
 * @param {Record<string, any>} it a pantry row with state "plenty"
 * @param {string} todayIso local YYYY-MM-DD
 * @returns {boolean}
 */
export function plentyHolds(it, todayIso) {
  const food = String(it.food ?? "");
  if (!looksPerishable(food) || shelfLifeDays(food, "pantry") > 60) return true;
  if (typeof it.since !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(it.since)) return false;
  return expiryFrom(it.since, food) >= todayIso;
}

/**
 * Where a perishable is kept. `unsorted` is the quarantine for rows that
 * predate locations: a location sweep must never delete something it could
 * @typedef {"fridge" | "freezer" | "pantry" | "unsorted"} PantryLocation
 */
export const PANTRY_LOCATIONS = /** @type {PantryLocation[]} */ ([
  "fridge",
  "freezer",
  "pantry",
  "unsorted",
]);

/** produce that keeps in a cool cupboard, not the fridge */
const COOL_CUPBOARD = /\b(potato(?:es)?|onions?|shallots?|garlic|squash(?:es)?)\b/;

/**
 * How long the same food keeps somewhere OTHER than the fridge, by keyword.
 * @type {[RegExp, { freezer?: number, pantry?: number }][]}
 */
const OTHER_LOCATION_DAYS = [
  [/\b(salmon|tuna|cod|tilapia|shrimp|prawn|scallop|fish|seafood)\b/, { freezer: 90 }],
  [/\b(chicken|turkey|pork|beef|lamb|mince|steak|thigh|breast|ground)\b/, { freezer: 90 }],
  [/\b(berries|berry|fruit|mango|pineapple|peach|peaches|cherries)\b/, { freezer: 240 }],
  [/\b(spinach|lettuce|arugula|greens|kale|herb|cilantro|parsley|basil)\b/, { freezer: 180 }],
  [
    /\b(broccoli|cauliflower|pepper|mushroom|zucchini|asparagus|peas|corn|edamame)\b/,
    { freezer: 240 },
  ],
  [/\b(tofu|tempeh)\b/, { freezer: 90 }],
  [/\b(bread|pita|tortilla|bun|bagel)\b/, { freezer: 90, pantry: 5 }],
  [/\b(potato(?:es)?|onions?|shallots?|garlic|squash(?:es)?)\b/, { pantry: 30 }],
  [/\b(banana|avocado|tomato)\b/, { pantry: 5 }],
  [/\b(apple|citrus|lemon|lime|orange)\b/, { pantry: 10 }],
  [
    /\b(walnuts?|almonds?|pecans?|cashews?|pistachios?|hazelnuts?|macadamias?|peanuts?|dates|raisins|prunes|figs|dried|craisins)\b/,
    { pantry: 180, freezer: 365 },
  ],
  [
    /\b(canned|cans?|tinned|jarred|tuna|beans|chickpeas|lentils|tomatoes|tomato paste|broth|stock|coconut milk|pasta|noodles|rice|oats|flour|sugar|quinoa|couscous|cereal|granola|nuts|seeds|honey|syrup|oil|vinegar|sauce|salsa|paste|powder|crackers|popcorn|chips|flax|flaxseeds?|chia|cumin|cinnamon|paprika|turmeric|nutmeg|coriander|allspice|black pepper|ground ginger|spices?)\b/,
    { pantry: 365 },
  ],
];

/**
 * Shelf life in days for a perishable, given where it is kept.
 * @param {string} food
 * @param {PantryLocation | string} [location]
 * @returns {number}
 */
export function shelfLifeDays(food, location) {
  const f = (food ?? "").toLowerCase();
  let fridge = 14; // default: long enough not to nuke a mystery item early
  for (const [re, days] of PERISHABLE_SHELF_DAYS) {
    if (re.test(f)) {
      fridge = days;
      break;
    }
  }
  if (location !== "freezer" && location !== "pantry") return fridge;
  for (const [re, other] of OTHER_LOCATION_DAYS) {
    if (re.test(f)) {
      const days = other[location];
      // never SHORTER than the fridge figure for a pantry item that the table
      // says keeps longer there, and never longer for one it does not cover
      if (days != null) return location === "pantry" ? days : Math.max(days, fridge);
    }
  }
  return fridge;
}

/**
 * The ISO date a food bought today is assumed good until — `added` plus its
 * shelf life for where it is kept. Stamped onto pantry rows at buy time
 * @param {string} todayIso
 * @param {string} food
 * @param {PantryLocation | string} [location]
 * @returns {string}
 */
export function expiryFrom(todayIso, food, location) {
  const d = new Date(`${todayIso}T00:00:00`);
  d.setDate(d.getDate() + shelfLifeDays(food, location));
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Wipe the pantry. `keepStaples` keeps the permanent shelf (oil, salt, rice)
 * and clears only the perishables, which is what "reset" almost always means.
 * @param {Record<string, any>} pantry
 * @param {boolean} keepStaples
 * @returns {Record<string, any>}
 */
export function emptyPantry(pantry, keepStaples) {
  return packPantry(keepStaples ? pantryItems(pantry).filter((it) => !isDatedItem(it)) : []);
}

/**
 * Apply one location's photo sweep: the confirmed items REPLACE that
 * location's perishables.
 * @param {Record<string, any>} pantry
 * @param {PantryLocation} location
 * @param {{ food: string, qty?: string, group?: string }[]} items
 * @param {string} today ISO date
 * @returns {Record<string, any>}
 */
export function applySweep(pantry, location, items, today) {
  const kept = pantryItems(pantry).filter(
    (it) => !isDatedItem(it) || (it.location ?? "unsorted") !== location,
  );
  const swept = items.map((i) => ({
    id: `${slug(i.food)}-${location}`,
    food: i.food,
    ...(i.qty ? { qty: i.qty } : {}),
    added: today,
    location,
    group: i.group ?? aisleOf(i.food),
  }));
  return packPantry([...kept, ...swept]);
}

/**
 * A perishable's freshness window: the last day it's assumed good and how
 * many days remain (0 = last day today). Null fields when the item has no
 * @param {Record<string, any>} p pantry perishable
 * @param {string} todayIso
 * @returns {{ goodUntil: string | null, daysLeft: number | null }}
 */
export function perishableStatus(p, todayIso) {
  if (!p.expires && !p.added) return { goodUntil: null, daysLeft: null };
  // a stamped expiry (written at buy time, PF.3) outranks the regex estimate
  const until = p.expires ? new Date(`${p.expires}T00:00:00`) : new Date(`${p.added}T00:00:00`);
  if (!p.expires) until.setDate(until.getDate() + shelfLifeDays(p.food, p.location));
  const today = new Date(`${todayIso}T00:00:00`);
  const daysLeft = Math.round((until.getTime() - today.getTime()) / 86400000);
  const y = until.getFullYear();
  const m = String(until.getMonth() + 1).padStart(2, "0");
  const d = String(until.getDate()).padStart(2, "0");
  return { goodUntil: `${y}-${m}-${d}`, daysLeft };
}

/**
 * Auto-flag `useSoon` on any perishable within its last 3 days, so the week
 * generator favors recipes that cook the expiring food first — without David
 * @param {Record<string, any>} pantry
 * @param {string} todayIso
 * @returns {Record<string, any>}
 */
export function withAutoUseSoon(pantry, todayIso) {
  const items = pantryItems(pantry).map((it) => {
    if (it.useSoon || !isDatedItem(it)) return it;
    const { daysLeft } = perishableStatus(it, todayIso);
    return daysLeft != null && daysLeft <= 3 ? { ...it, useSoon: true } : it;
  });
  return packPantry(items);
}

/**
 * Drop perishables whose `added` date plus their shelf life is before today.
 * Perishables with no `added` date are kept (we can't judge them). Returns the
 * @param {Record<string, any>} pantry
 * @param {string} todayIso
 * @returns {{ pantry: Record<string, any>, expired: string[], tossed: Record<string, any>[] }}
 */
export function expirePerishables(pantry, todayIso) {
  const today = new Date(`${todayIso}T00:00:00`);
  /** @type {string[]} */
  const expired = [];
  /** @type {Record<string, any>[]} */
  const tossed = [];
  const kept = pantryItems(pantry).filter((/** @type {any} */ it) => {
    if (!it.expires && !it.added) return true; // undated rows (state items included) never expire
    // stamped expiry first (PF.3), regex-derived shelf life as the fallback
    const gone = it.expires ? new Date(`${it.expires}T00:00:00`) : new Date(`${it.added}T00:00:00`);
    if (!it.expires) gone.setDate(gone.getDate() + shelfLifeDays(it.food, it.location));
    if (gone < today) {
      expired.push(it.food);
      tossed.push(it);
      return false;
    }
    return true;
  });
  if (expired.length === 0) return { pantry, expired, tossed };
  return { pantry: packPantry(kept), expired, tossed };
}

/** @returns {string} unique-per-device perishable id */
function perishableId() {
  return crypto.randomUUID().slice(0, 8);
}

/**
 * Deterministic id for a legacy (pre-id) perishable: two devices
 * independently self-healing the same household pantry MUST agree on ids,
 * @param {Record<string, any>} p
 * @param {number} twinIndex
 * @returns {string}
 */
function legacyPerishableId(p, twinIndex) {
  const s = `${p.food ?? ""}|${p.added ?? ""}|${p.qty ?? ""}|${twinIndex}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `l${h.toString(16).padStart(8, "0")}`;
}

/**
 * ONE PANTRY (council 2026-08-18, fix list 1.1: the staples/perishables
 * split is dead — the garlic bug was a staple class the list could never
 */

/**
 * Is this item a tracked food row (the old perishable) rather than a
 * state-only assertion? Tracked rows carry a date, a quantity, or a shelf
 */
export function isDatedItem(/** @type {Record<string, any>} */ it) {
  return it.added != null || (it.qty != null && it.qty !== "") || it.location != null;
}

/**
 * The one accessor every consumer reads the pantry through. Accepts the new
 * packed shape, a legacy two-tier pantry, or anything in between, and always
 * @param {Record<string, any> | null | undefined} pantry
 * @returns {Record<string, any>[]}
 */
/**
 * Heal one item row: a stable id, the aisle, and location on tracked rows (a
 * sweep must be able to see them, and the settled check requires them).
 * @param {Record<string, any>} it
 * @returns {Record<string, any>}
 */
function healItem(it) {
  const id = typeof it.id === "string" && it.id ? it.id : slug(String(it.food ?? ""));
  const aisle = aisleOf(String(it.food ?? ""));
  const dated = isDatedItem(it);
  const spokenQty = dated && typeof it.qty === "string" ? it.qty : "";
  const countable = spokenQty ? normalizeQty(String(it.food ?? ""), spokenQty) : null;
  const qtyFix = countable && countable !== spokenQty ? countable : null;
  // dated rows carry the aisle as `group` beside their location; undated
  // staples carry it as `section`. Same value, two field names, both legacy.
  const settled =
    it.id === id &&
    !qtyFix &&
    (dated ? it.group === aisle && typeof it.location === "string" : it.section === aisle);
  if (settled) return it;
  /** @type {Record<string, any>} */
  const out = { ...it, id, ...(dated ? { group: aisle } : { section: aisle }) };
  if (dated && typeof out.location !== "string") out.location = "unsorted";
  if (qtyFix) {
    out.qty = qtyFix;
    if (typeof out.said !== "string" || !out.said) out.said = spokenQty;
  }
  return out;
}

/**
 * The one accessor every consumer reads the pantry through: returns the
 * items array, migrating a legacy two-tier pantry on the fly, never
 * @param {Record<string, any> | null | undefined} pantry
 * @returns {Record<string, any>[]}
 */
export function pantryItems(pantry) {
  const isRow = (/** @type {unknown} */ x) =>
    x !== null && typeof x === "object" && !Array.isArray(x);
  if (Array.isArray(pantry?.items)) return pantry.items.filter(isRow).map(healItem);
  /** @type {Record<string, any>[]} */
  const items = [];
  const staples = Array.isArray(pantry?.staples) ? pantry.staples.filter(isRow) : [];
  for (const s of staples) {
    const food = String(s.name ?? s.food ?? "");
    if (!food) continue;
    items.push({
      id: typeof s.id === "string" ? s.id : slug(food),
      food,
      ...(s.section ? { section: s.section } : {}),
      ...(s.runningLow ? { state: "low" } : s.onHand ? { state: "plenty" } : {}),
      ...(s.premium ? { premium: true } : {}),
    });
  }
  const perishables = Array.isArray(pantry?.perishables) ? pantry.perishables.filter(isRow) : [];
  /** @type {Map<string, number>} */
  const twinCounts = new Map();
  for (const p of perishables) {
    let id = p.id;
    if (typeof id !== "string") {
      const contentKey = `${p.food ?? ""}|${p.added ?? ""}|${p.qty ?? ""}`;
      const twinIndex = twinCounts.get(contentKey) ?? 0;
      twinCounts.set(contentKey, twinIndex + 1);
      id = legacyPerishableId(p, twinIndex);
    }
    items.push({
      ...p,
      id,
      food: String(p.food ?? ""),
      // UNSORTED, not a guess: a photo sweep must never delete a row it
      // could not see, and legacy rows predate locations entirely
      location: typeof p.location === "string" ? p.location : "unsorted",
      group: typeof p.group === "string" ? p.group : aisleOf(p.food ?? ""),
    });
  }
  return items;
}

/**
 * Pack items into the stored pantry shape: items as truth, legacy mirrors
 * derived (undated items mirror as staples, dated rows as perishables).
 * @param {Record<string, any>[]} items
 * @returns {Record<string, any>}
 */
export function packPantry(items) {
  items = items.map(healItem);
  return {
    items,
    staples: items
      .filter((it) => !isDatedItem(it))
      .map((it) => ({
        id: it.id,
        name: it.food,
        section: it.section ?? sectionOf(it.food),
        onHand: it.state === "plenty",
        runningLow: it.state === "low",
        ...(it.premium ? { premium: true } : {}),
      })),
    perishables: items.filter(isDatedItem).map((it) => {
      const rest = { ...it };
      delete rest.state;
      return rest;
    }),
  };
}

/**
 * Self-heal a pantry read from disk: migrate legacy two-tier pantries to the
 * one-items model, give every dated row a stable id (two devices healing the
 * @param {Record<string, any>} pantry
 * @returns {Record<string, any>}
 */
export function normalizePantry(pantry) {
  const isRow = (/** @type {unknown} */ x) =>
    x !== null && typeof x === "object" && !Array.isArray(x);
  const shapeOk =
    Array.isArray(pantry.items) &&
    Array.isArray(pantry.staples) &&
    Array.isArray(pantry.perishables) &&
    pantry.items.every(
      (/** @type {any} */ it) =>
        isRow(it) &&
        typeof it.id === "string" &&
        (!isDatedItem(it) || (typeof it.location === "string" && typeof it.group === "string")),
    );
  // unknown top-level keys survive a repack (release train): a newer shell's
  // field is never deleted by an older one reading the same file
  /** @type {Record<string, any>} */
  const carry = {};
  for (const [k, v] of Object.entries(pantry ?? {})) {
    if (k === "items" || k === "staples" || k === "perishables") continue;
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    carry[k] = v;
  }
  if (!shapeOk) return { ...carry, ...packPantry(pantryItems(pantry)) };

  const items = [...pantryItems(pantry)];
  const derived = packPantry(items);
  const byId = new Map(items.map((/** @type {any} */ it) => [it.id, it]));
  let changed = false;

  // staple-mirror reconcile: state flags an old device toggled, rows it added
  const derivedStaples = new Map(derived.staples.map((/** @type {any} */ s) => [s.id, s]));
  for (const s of pantry.staples) {
    if (!isRow(s) || typeof s.id !== "string") continue;
    const d = derivedStaples.get(s.id);
    if (d && d.onHand === Boolean(s.onHand) && d.runningLow === Boolean(s.runningLow)) continue;
    const state = s.runningLow ? "low" : s.onHand ? "plenty" : undefined;
    const existing = byId.get(s.id);
    if (existing && !isDatedItem(existing)) {
      if (existing.state !== state) {
        const next = { ...existing };
        delete next.state;
        if (state) next.state = state;
        items[items.indexOf(existing)] = next;
        byId.set(s.id, next);
        changed = true;
      }
    } else if (!existing) {
      const added = {
        id: s.id,
        food: String(s.name ?? ""),
        ...(s.section ? { section: s.section } : {}),
        ...(state ? { state } : {}),
        ...(s.premium ? { premium: true } : {}),
      };
      items.push(added);
      byId.set(s.id, added);
      changed = true;
    }
  }

  // perishable-mirror reconcile: qty/date/location edits and new scans from
  // an old device
  const derivedPer = new Map(derived.perishables.map((/** @type {any} */ p) => [p.id, p]));
  for (const p of pantry.perishables) {
    if (!isRow(p) || typeof p.id !== "string") continue;
    const d = derivedPer.get(p.id);
    if (
      d &&
      d.food === p.food &&
      (d.qty ?? "") === (p.qty ?? "") &&
      (d.added ?? "") === (p.added ?? "") &&
      (d.location ?? "unsorted") === (p.location ?? "unsorted") &&
      Boolean(d.useSoon) === Boolean(p.useSoon)
    )
      continue;
    const existing = byId.get(p.id);
    if (existing) {
      const merged = { ...existing, ...p };
      items[items.indexOf(existing)] = merged;
      byId.set(p.id, merged);
    } else {
      items.push({ ...p });
      byId.set(p.id, { ...p });
    }
    changed = true;
  }

  if (!changed) {
    const derivedStaple = new Map(derived.staples.map((/** @type {any} */ d) => [d.id, d]));
    const derivedPerish = new Map(derived.perishables.map((/** @type {any} */ d) => [d.id, d]));
    const aislesAgree =
      pantry.staples.every(
        (/** @type {any} */ x) => !isRow(x) || derivedStaple.get(x.id)?.section === x.section,
      ) &&
      pantry.perishables.every(
        (/** @type {any} */ x) => !isRow(x) || derivedPerish.get(x.id)?.group === x.group,
      );
    const same =
      pantry.staples.length === derived.staples.length &&
      pantry.perishables.length === derived.perishables.length &&
      aislesAgree;
    if (same) return pantry;
  }
  return { ...carry, ...packPantry(items) };
}

/**
 * Remove a pantry entry outright (mis-added chicken, a staple you no longer
 * keep). `kind` picks the tier; both match by id.
 * @param {Record<string, any>} pantry
 * @param {"staple" | "perishable"} kind
 * @param {string} key the entry's id
 * @returns {Record<string, any>}
 */
export function removeFromPantry(pantry, kind, key) {
  // `kind` survives for caller compatibility; items are one tier now and
  // removal is by id alone
  void kind;
  return packPantry(pantryItems(pantry).filter((/** @type {any} */ it) => it.id !== key));
}

/**
 * "I already have this — permanently": a list item becomes (or refreshes) a
 * pantry item asserted "plenty" and leaves the list. For the found-it-in-
 * @param {ShoppingList} shopping
 * @param {Record<string, any>} pantry
 * @param {string} itemId
 * @returns {{ shopping: ShoppingList, pantry: Record<string, any> }}
 */
export function ownItemToPantry(shopping, pantry, itemId) {
  const item = shopping.items.find((i) => i.id === itemId);
  if (!item) return { shopping, pantry };
  const foodSlug = slug(item.food);
  const canon = canonicalFood(item.food);
  const items = [...pantryItems(pantry)];
  /** @type {number[]} */
  const countedAt = [];
  items.forEach((it, i) => {
    if (isDatedItem(it) && (slug(it.food) === foodSlug || canonicalFood(it.food) === canon)) {
      countedAt.push(i);
    }
  });
  const existing = items.findIndex(
    (it) =>
      !isDatedItem(it) &&
      (it.id === foodSlug || slug(it.food) === foodSlug || canonicalFood(it.food) === canon),
  );
  if (countedAt.length > 0) {
    const today = new Date().toISOString().slice(0, 10);
    for (const i of countedAt) items[i] = { ...items[i], checkedAt: today };
  } else if (existing >= 0) {
    items[existing] = { ...items[existing], state: "plenty", since: localIsoDate(new Date()) };
  } else {
    items.push({
      id: foodSlug,
      food: item.food,
      section: item.section,
      state: "plenty",
      since: localIsoDate(new Date()),
    });
  }
  return {
    // owning a food clears EVERY row of it, whatever the unit or spelling
    shopping: {
      ...shopping,
      items: shopping.items.filter(
        (i) => slug(i.food) !== foodSlug && canonicalFood(i.food) !== canon,
      ),
    },
    pantry: packPantry(items),
  };
}

/**
 * "Just bought": checked items leave the list; staples flip onHand, anything
 * else lands in pantry perishables with today's date.
 * @param {ShoppingList} shopping
 * @param {Record<string, any>} pantry
 * @param {string} today ISO date
 * @param {{ fridgeFirst?: boolean, packOf?: (row: Record<string, any>) => string | null }} [opts]
 *   `packOf` (bulk.js boughtQty): what a bought row puts on the shelf when
 *   that is the whole package, else null for the row's own need. `fridgeFirst: true` banks the
 *   pantry-REDUCED quantities via subtractPantryFromTrip — pass it ONLY when
 *   `shopping` is the very row set whose rendered trip subtracted this same
 *   pantry (a solo profile's list, or the house's MERGED trip at receipt
 *   time). Default false banks stored quantities verbatim: in a household,
 *   per-profile rows are PORTIONS of a merged sum, and re-subtracting the
 *   shared stock from each portion independently banks ~nothing while the
 *   real fridge fills (Tribunal BLOCK, 2026-08-01).
 * @returns {{ shopping: ShoppingList, pantry: Record<string, any> }}
 */
export function applyJustBought(shopping, pantry, today, opts = {}) {
  const bought = shopping.items.filter((i) => i.checked);
  const items = pantryItems(pantry).map((/** @type {any} */ it) => {
    if (isDatedItem(it)) return it;
    const hit = bought.find(
      (b) =>
        b.id === it.id ||
        slug(b.food) === slug(it.food) ||
        canonicalFood(b.food) === canonicalFood(it.food),
    );
    // buying a state-tracked item restocks its assertion
    return hit ? { ...it, state: "plenty", since: today } : it;
  });
  const stateItems = items.filter((/** @type {any} */ it) => !isDatedItem(it));
  const stateIds = new Set(stateItems.map((/** @type {any} */ it) => it.id));
  const stateSlugs = new Set(
    stateItems.flatMap((/** @type {any} */ it) => [slug(it.food), canonicalFood(it.food)]),
  );
  const boughtPerishables = bought.filter(
    (b) =>
      !stateIds.has(b.id) &&
      !stateSlugs.has(slug(b.food)) &&
      !stateSlugs.has(canonicalFood(b.food)),
  );
  const bankRows = opts.fridgeFirst
    ? subtractPantryFromTrip(boughtPerishables, pantry).toBuy
    : boughtPerishables;
  const newRows = bankRows.map((b) => {
    const location = locationForBuy(b.section, b.food);
    return {
      id: perishableId(),
      food: b.food,
      qty: opts.packOf?.(b) ?? `${b.qty} ${b.unit}`,
      added: today,
      // the expiry is STAMPED at buy time (PF.3: `expires` was a documented
      // field no code wrote): readers prefer it over re-deriving from the
      // shelf-life regex, so a hand-corrected date sticks
      expires: expiryFrom(today, b.food, location),
      location,
      group: b.section ?? aisleOf(b.food),
    };
  });
  return {
    shopping: { ...shopping, items: shopping.items.filter((i) => !i.checked) },
    pantry: packPantry([...items, ...newRows]),
  };
}

/**
 * Which shelf a freshly-bought item goes on, from its store section. Frozen
 * is the freezer, anything from the fresh run is the fridge, the shelf-stable
 * @param {string} section
 * @param {string} [food] the bought food, for the cool-cupboard produce
 * @returns {PantryLocation}
 */
export function locationForBuy(section, food) {
  if (section === "frozen") return "freezer";
  if (COOL_CUPBOARD.test(String(food ?? "").toLowerCase())) return "pantry";
  return tripOf(section) === "fresh" ? "fridge" : "pantry";
}

/**
 * The receipt IS the trip: every list row the till confirms is bought, so it
 * leaves the list and lands on a shelf.
 * @param {ShoppingList} shopping
 * @param {Record<string, any>} pantry
 * @param {{ name: string }[]} lines receipt lines, already decoded
 * @param {string} today ISO date
 * @returns {{ shopping: ShoppingList, pantry: Record<string, any> }}
 */
export function applyReceiptStock(shopping, pantry, lines, today) {
  const onReceipt = new Set((lines ?? []).map((l) => canonicalFood(l.name)));
  const marked = {
    ...shopping,
    items: (shopping.items ?? []).map((i) =>
      onReceipt.has(canonicalFood(i.food)) ? { ...i, checked: true } : i,
    ),
  };
  return applyJustBought(marked, pantry, today, { fridgeFirst: true });
}

/**
 * The receipt ends the WHOLE HOUSE's trip, not just the scanner's (David,
 * 2026-08-01: "when a receipt is pictured it will exit everyone's list").
 * @param {ShoppingList} list a housemate's shopping list
 * @param {{ name: string }[]} lines receipt lines, already decoded
 * @returns {{ list: ShoppingList, changed: boolean }} changed=false means
 *   nothing to remove — skip the write, don't churn their file
 */
export function clearReceiptRows(list, lines) {
  const onReceipt = new Set((lines ?? []).map((l) => canonicalFood(l.name)));
  const kept = (list.items ?? []).filter(
    (i) => !i.checked && !onReceipt.has(canonicalFood(i.food)),
  );
  if (kept.length === (list.items ?? []).length) return { list, changed: false };
  return { list: { ...list, items: kept }, changed: true };
}

/**
 * `"1.98 lb"` → `{ qty: 1.98, unit: "lb" }`. Null for a free-text quantity a
 * shelf scan wrote ("half a bag"), which is exactly the case where arithmetic
 * @param {unknown} raw
 * @returns {{ qty: number, unit: string } | null}
 */
function parseQty(raw) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([a-zA-Z]*)/.exec(String(raw ?? ""));
  if (!m) return null;
  const qty = Number(m[1]);
  return Number.isFinite(qty) ? { qty, unit: m[2] || "x" } : null;
}

/**
 * Both amounts of one food expressed in the same unit, or null when that is
 * not knowable (unknown food AND different units). Known foods route through
 * @param {{ qty: number, unit: string }} a
 * @param {{ qty: number, unit: string }} b
 * @param {string} key canonical food key
 * @returns {{ a: number, b: number, unit: string } | null}
 */
function commonUnit(a, b, key) {
  const pa = toPreferred(a.qty, a.unit, key);
  const pb = toPreferred(b.qty, b.unit, key);
  if (pa && pb && pa.unit === pb.unit) return { a: pa.qty, b: pb.qty, unit: pa.unit };
  const ua = canonicalUnit(a.unit);
  const ub = canonicalUnit(b.unit);
  if (ua === ub) return { a: a.qty, b: b.qty, unit: ua };
  if (dimensionOf(ua) !== "count") {
    const conv = convertUnit(b.qty, ub, ua);
    if (conv != null) return { a: a.qty, b: conv, unit: ua };
  }
  return null;
}

/**
 * Cooking a meal takes its ingredients off the shelves.
 * @param {Record<string, any>} pantry
 * @param {{ food: string, qty?: number, unit?: string, staple?: boolean }[]} ingredients
 *   already scaled to the servings actually cooked
 * @returns {{ pantry: Record<string, any>, used: string[], took: Record<string, any>[] }}
 *   `took` = exactly what left the shelves, as rows restoreFromCook can put
 *   back: a removed row whole, a reduced row carrying only the amount taken
 */
export function consumeForCook(pantry, ingredients) {
  let items = [...pantryItems(pantry)];
  /** @type {string[]} */
  const used = [];
  /** @type {Record<string, any>[]} */
  const took = [];
  let changed = false;
  for (const ing of ingredients ?? []) {
    if (!ing || ing.staple) continue;
    const key = canonicalFood(ing.food);
    // DATED rows only: a "plenty" assertion has no quantity to decrement and
    // must never be deleted by the cannot-measure branch below. Oldest first:
    // the pack bought last week is the one to finish.
    const rows = items
      .map((p, idx) => ({ p, idx }))
      .filter(({ p }) => isDatedItem(p) && canonicalFood(p.food) === key)
      .sort((x, y) => String(x.p.added ?? "").localeCompare(String(y.p.added ?? "")));
    if (rows.length === 0) continue;
    let need = Number(ing.qty);
    let needUnit = ing.unit ?? "";
    /** @type {Set<number>} */
    const drop = new Set();
    for (const { p, idx } of rows) {
      const have = parseQty(p.qty);
      const both =
        have && Number.isFinite(need) && needUnit
          ? commonUnit(have, { qty: need, unit: needUnit }, key)
          : null;
      if (!both) {
        // cannot measure it: it was used, so the row goes
        drop.add(idx);
        used.push(p.food);
        took.push({ ...items[idx] });
        changed = true;
        break;
      }
      if (both.b >= both.a * 0.98) {
        drop.add(idx);
        used.push(p.food);
        took.push({ ...items[idx] });
        changed = true;
        // carry the shortfall onto the next row of the same food
        const left = both.b - both.a;
        if (left <= 0) break;
        // subsequent rows are compared in the unit we just resolved into
        need = left;
        needUnit = both.unit;
        continue;
      }
      items[idx] = { ...p, qty: `${Number((both.a - both.b).toFixed(2))} ${both.unit}` };
      took.push({ ...p, qty: `${Number(both.b.toFixed(2))} ${both.unit}` });
      changed = true;
      break;
    }
    if (drop.size > 0) items = items.filter((_p, idx) => !drop.has(idx));
  }
  return changed ? { pantry: packPantry(items), used, took } : { pantry, used, took };
}

/**
 * Put back what a mistaken ATE IT took off the shelves (P6; David,
 * 2026-11-12: "fix all the other fixes"). The inverse of consumeForCook,
 * @param {Record<string, any>} pantry
 * @param {Record<string, any>[]} took consumeForCook's `took`
 * @returns {Record<string, any>} the same pantry when there is nothing to put back
 */
export function restoreFromCook(pantry, took) {
  const rows = (Array.isArray(took) ? took : []).filter(
    (t) => t && typeof t === "object" && typeof t.food === "string" && t.food,
  );
  if (rows.length === 0) return pantry;
  const items = [...pantryItems(pantry)];
  for (const t of rows) {
    const at = items.findIndex((p) => p.id === t.id);
    if (at < 0) {
      items.push({ ...t });
      continue;
    }
    const cur = /** @type {Record<string, any>} */ (items[at]);
    const have = isDatedItem(cur) ? parseQty(cur.qty) : null;
    const back = parseQty(t.qty);
    const both = have && back ? commonUnit(have, back, canonicalFood(cur.food)) : null;
    if (both) {
      items[at] = { ...cur, qty: `${Number((both.a + both.b).toFixed(2))} ${both.unit}` };
    } else {
      // cannot add the two amounts: a second row says so honestly
      items.push({ ...t, id: `${t.id}-back` });
    }
  }
  return packPantry(items);
}

/**
 * SUBSTITUTE: converge MY week toward what the rest of the house already buys.
 * @param {CombinedItem[]} combined the merged household list
 * @param {string} meId
 * @param {Record<string, any>[]} myEntries my plan entries for the week
 * @param {Record<string, any>[]} myPool recipes I may be served (already screened)
 * @param {Map<string, any>} recipesById
 * @param {{ today?: string }} [opts] local YYYY-MM-DD; entries dated before it
 *   are history and never offered a swap
 * @returns {{ entryId: string, date: string, slot: string, fromId: string, fromName: string, toId: string, toName: string, drops: string[] }[]}
 */
export function substitutionPlan(combined, meId, myEntries, myPool, recipesById, opts = {}) {
  // foods somebody ELSE is already buying: swapping toward these is free,
  // because the item is in the house's trolley either way
  const othersBuy = new Set();
  /** foods only I am buying — each one is a container someone strands */
  const soloFoods = new Set();
  for (const item of combined) {
    const key = canonicalFood(item.food);
    const mineOnly = item.sources.length === 1 && item.sources[0]?.profileId === meId;
    if (mineOnly) soloFoods.add(key);
    else othersBuy.add(key);
  }
  if (soloFoods.size === 0) return [];

  const foodsOf = (/** @type {any} */ r) =>
    (r?.ingredients ?? [])
      .filter((/** @type {any} */ i) => !i.staple)
      .map((/** @type {any} */ i) => canonicalFood(i.food));

  const weekRecipeIds = new Set(myEntries.map((e) => e.recipeId).filter(Boolean));
  const out = [];
  for (const entry of myEntries) {
    // `fixed` = a declared every-day slot (targets.fixedSlots): never
    // suggested away, however much its foods overlap a housemate's list
    if (!entry.recipeId || entry.pinned || entry.out || entry.table || entry.fixed) continue;
    // history is not a suggestion surface: a cooked meal already came off the
    // pantry shelves, and a past day already happened
    if (entry.cookedAt) continue;
    if (opts.today && entry.date < opts.today) continue;
    const current = recipesById.get(entry.recipeId);
    if (!current) continue;
    const currentSolo = foodsOf(current).filter((/** @type {string} */ f) => soloFoods.has(f));
    if (currentSolo.length === 0) continue;

    let best = null;
    for (const candidate of myPool) {
      if (candidate.id === current.id) continue;
      if (candidate.mealType !== current.mealType) continue;
      // a swap must not move the day: same ballpark or it is a different plan,
      // not a substitution
      const a = current.nutrition?.calories ?? 0;
      const b = candidate.nutrition?.calories ?? 0;
      if (a <= 0 || b <= 0 || Math.abs(a - b) / a > 0.15) continue;
      // a swap must not quietly open a protein hole: the top-up passes ran
      // BEFORE this and will not run again
      const pa = current.nutrition?.protein ?? 0;
      const pb = candidate.nutrition?.protein ?? 0;
      if (pa > 0 && pb < pa * 0.85) continue;
      // never duplicate a recipe already in the week (the ≤2-repeat promise)
      if (weekRecipeIds.has(candidate.id)) continue;
      const foods = foodsOf(candidate);
      // every single-buyer food the CANDIDATE needs, including any the current
      // recipe already needed. Excluding those would score a swap between two
      // blue-cheese recipes as a saving when the blue cheese is still bought.
      const newSolo = foods.filter((/** @type {string} */ f) => soloFoods.has(f));
      const shared = foods.filter((/** @type {string} */ f) => othersBuy.has(f)).length;
      // net items removed from the trolley
      const gain = currentSolo.length - newSolo.length;
      if (gain <= 0) continue;
      if (!best || gain > best.gain || (gain === best.gain && shared > best.shared)) {
        best = { candidate, gain, shared };
      }
    }
    if (!best) continue;
    out.push({
      entryId: entry.id,
      date: entry.date,
      slot: entry.slot,
      fromId: current.id,
      fromName: current.name,
      toId: best.candidate.id,
      toName: best.candidate.name,
      drops: currentSolo,
    });
  }
  // biggest saving first, and never more than a handful: this is a suggestion
  // to read, not a rewrite of the week
  return out.sort((a, b) => b.drops.length - a.drops.length).slice(0, 5);
}

/**
 * CHECK THE LABEL on a List row (shrike item 8, 10/25): a packaged food whose
 * allergen status is the brand's (chocolate chips, granola, curry roux) is
 * @param {string[]} foods the row's foods (a grouped row has several forms)
 * @param {{ name: string, avoid: string[] }[]} seats
 * @returns {string}
 */
export function labelLineFor(foods, seats) {
  const unique = [...new Set((foods ?? []).filter(Boolean))];
  /** @type {Map<string, string[]>} allergen line -> names */
  const by = new Map();
  for (const seat of seats ?? []) {
    for (const line of labelChecks({ ingredients: unique.map((food) => ({ food })) }, seat.avoid)) {
      const head = line.replace(/:.*$/, "");
      by.set(head, [...(by.get(head) ?? []), seat.name]);
    }
  }
  return [...by]
    .map(([head, names]) => `${head.replace(/^check/, "Check")} (${names.join(", ")})`)
    .join(". ");
}

const WEEK_ID_RE = /^\d{4}-W\d{2}$/;

/**
 * THE LIST OPENS ON THE LIST'S WEEK (P4, 2026-11-09). The List shares the
 * week pointer with Plan, and the pointer sits on today's week. A list built
 * @param {string} current today's week id
 * @param {string} viewed the week on screen
 * @param {string | undefined} listWeek shopping.generatedFrom
 * @returns {string}
 */
export function listWeekOnOpen(current, viewed, listWeek) {
  if (viewed !== current) return viewed;
  if (typeof listWeek !== "string" || !WEEK_ID_RE.test(listWeek)) return viewed;
  return listWeek > current ? listWeek : viewed;
}
