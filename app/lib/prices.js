// Store price estimates for the shopping list: match list items against the
// shared prices.json catalogue (data-repo root), per-store trip totals, and
// grocery sales tax by US state. All display-only — never blocks shopping.

import {
  aisleOf,
  canonicalFood,
  canonicalUnit,
  convertUnit,
  dimensionOf,
  dryPurchase,
  toGrams,
} from "./ingredients.js";

/**
 * Foods a recipe counts by the piece and the store sells by the bunch as
 * "1 each": pieces in one bunch. Short on purpose; a food not here is one
 * @type {Record<string, number>}
 */
const PIECES_PER_EACH = { scallion: 6 };

/** @typedef {{ price: number, size?: string, estimate?: boolean, at?: string }} StorePrice */
/** @typedef {{ id: string, name: string, prices: Record<string, StorePrice> }} PriceItem */
/** @typedef {{ updated?: string, region?: string, stores?: string[], items: PriceItem[] }} PriceCatalogue */

/**
 * Grocery (food-at-home) sales tax rate by US state. Most states exempt
 * groceries entirely — absent = 0. IL's statewide 1% died 2026-01-01 but
 * @type {Record<string, number>}
 */
export const GROCERY_TAX_RATE = {
  IL: 0.01,
  MO: 0.01225,
  VA: 0.01,
  UT: 0.03,
  HI: 0.04,
  ID: 0.06,
  KS: 0.0,
  OK: 0.045,
  AL: 0.03,
  MS: 0.05,
  SD: 0.042,
  TN: 0.04,
  AR: 0.00125,
};

/**
 * Grocery tax rate for a profile's region (targets.region, absent = 0).
 * @param {{ country?: string, state?: string } | undefined} region
 * @returns {number}
 */
export function taxRateFor(region) {
  if (!region || (region.country && region.country !== "USA")) return 0;
  return GROCERY_TAX_RATE[region.state ?? ""] ?? 0;
}

/** Meaningless filler words ignored when matching item names to the catalogue. */
const STOP_WORDS = new Set(["a", "an", "the", "of", "no", "added", "with", "per"]);

/**
 * Cheap plural stem so "banana" finds catalogue "bananas" (and vice versa).
 * Trailing s only on words long enough to survive it, never on -ss/-us/-is
 * @param {string} w
 */
export const stem = (w) =>
  w.length > 3 && w.endsWith("s") && !/(ss|us|is)$/.test(w)
    ? w.endsWith("ies")
      ? w.slice(0, -3) + "y"
      : /(?:ches|shes|oes)$/.test(w)
        ? w.slice(0, -2)
        : w.slice(0, -1)
    : w;

/** @param {string} s */
function words(s) {
  return new Set(
    s
      .toLowerCase()
      .replace(/\(.*?\)/g, " ") // "(15 oz can)" is packaging, not identity
      .split(/[^a-z]+/)
      .filter((w) => w && !STOP_WORDS.has(w))
      .map(stem),
  );
}

/**
 * Best catalogue entry for a shopping-list food name: score = fraction of the
 * catalogue entry's words present in the item's words, threshold 0.6 so
 * @param {string} food
 * @param {PriceItem[]} items
 * @returns {PriceItem | null}
 */
export function matchPrice(food, items) {
  const lc = String(food ?? "")
    .trim()
    .toLowerCase();
  const slug = lc.replace(/\s+/g, "-");
  const exact = items.find((p) => p.name === lc || p.id === slug);
  if (exact) return exact;
  const itemWords = words(food);
  const overlap = (/** @type {Set<string>} */ candidate) => {
    if (!candidate.size) return 0;
    let hit = 0;
    for (const w of candidate) if (itemWords.has(w)) hit += 1;
    return hit / candidate.size;
  };
  let best = null;
  let bestScore = 0;
  for (const p of items) {
    // the id is a second chance for synonym-carrying slugs ("olive-oil-evoo")
    const score = Math.max(overlap(words(p.name)), overlap(words(p.id.replace(/-/g, " "))));
    if (score >= 0.6 && score > bestScore) {
      best = p;
      bestScore = score;
    }
  }
  return best;
}

/** Units bought as N discrete priced things (price × qty). Everything else prices × qty only when the catalogue is per-lb. */
const COUNTED = new Set(["each", "can", "cans", "eggs", "egg", "head", "heads"]);

/**
 * Package quantity encoded in a catalogue size string, in a canonical unit,
 * or null when the string carries none ("per lb" is the per-lb path, not a
 * @param {string | undefined} size
 * @returns {{ qty: number, unit: string } | null}
 */
export function parsePackSize(size) {
  const s = String(size ?? "").toLowerCase();
  if (!s || s.includes("per lb")) return null;
  if (s.includes("dozen")) return { qty: 12, unit: "each" };
  const multi = s.match(/^(\d+)\s*[x@]\s/); // "2 x 28 oz", "2 @ 0.79"
  const perCt = s.match(/^(\d+)\s*ct\s*\/\s*(?=\d)/);
  const mult = multi ? Number(multi[1]) : perCt ? Number(perCt[1]) : 1;
  const m = s.match(/(\d+(?:\.\d+)?)\s*(fl oz|oz|lbs?|kg|g|ml|l)\b/);
  if (m) return { qty: mult * Number(m[1]), unit: m[2] === "lbs" ? "lb" : String(m[2]) };
  const ct = s.match(/(\d+)\s*ct\b/);
  if (ct) return { qty: mult * Number(ct[1]), unit: "each" };
  const heads = s.match(/~?\s*(\d+)\s*heads?\b/); // "sleeve of ~5 heads"
  if (heads) return { qty: Number(heads[1]), unit: "each" };
  if (multi) return { qty: mult, unit: "each" }; // "2 @ 0.79"
  if (/\b(each|head|jumbo)\b/.test(s)) return { qty: 1, unit: "each" };
  return null;
}

/**
 * Retail minimums for per-lb LOOSE produce, in grams: the smallest piece a
 * store scale realistically weighs. Curated and tiny on purpose — only foods
 * @type {Record<string, number>}
 */
const PER_LB_MIN_G = {
  "fresh-ginger": 60, // a small knob; a 13 g sliver is not a thing you can buy
};

/**
 * Estimated shelf cost of one list row at one store. Null when the catalogue
 * has no entry for the item or the store doesn't stock it.
 * @param {{ food: string, qty: number, unit: string }} item
 * @param {PriceCatalogue | null | undefined} catalogue
 * @param {string} store store slug, e.g. "trader-joes"
 * @returns {{ cost: number, eaten: number, estimate: boolean, size?: string, packs?: number, lbs?: number, variable?: boolean } | null}
 *   `packs` + `size` = the buyable amount for packaged rows; `lbs` = the
 *   charged weight for per-lb rows. Together they are the "buy" half of the
 *   list's need → buy line (David, 2026-08-19).
 */
export function itemCost(item, catalogue, store) {
  // a cooked grain is priced on the dry amount that cooks up to it
  item = dryPurchase(item);
  const entry = catalogue?.items ? matchPrice(item.food, catalogue.items) : null;
  const home = entry?.prices?.[store];
  if (!home) return null;
  const sane = entry ? saneFreshRate(entry, store) : null;
  const sp = sane
    ? { price: Math.round(sane * 453.59237 * 100) / 100, size: "per lb", estimate: true }
    : home;
  const round = (/** @type {number} */ n) => Math.round(n * 100) / 100;
  const u = canonicalUnit(item.unit);
  const pack = parsePackSize(sp.size);

  // counted rows: each counted thing is one priced thing, unless the size
  // says the priced thing is a multi-count package ("dozen", "24 ct") or a
  // weighed bundle ("5.35 lb @ 0.69/lb": 13 bananas are one bundle, not 13)
  if (COUNTED.has(item.unit.toLowerCase()) || dimensionOf(u) === "count") {
    if ((sp.size ?? "").toLowerCase().includes("per lb")) {
      const needG = toGrams(item.qty, u, canonicalFood(item.food));
      if (needG != null && needG > 0) {
        const lbs = needG / 453.59237;
        const cost = round(sp.price * lbs);
        return {
          cost,
          eaten: cost,
          estimate: sp.estimate === true,
          size: sp.size,
          lbs: round(lbs),
          variable: true,
        };
      }
      const cost = round(sp.price * item.qty);
      return { cost, eaten: cost, estimate: true, size: sp.size, variable: true };
    }
    if (pack && dimensionOf(pack.unit) !== "count") {
      const key = canonicalFood(item.food);
      const needG = toGrams(item.qty, u, key);
      const packG = toGrams(pack.qty, pack.unit, key);
      if (needG != null && packG != null && packG > 0) {
        const packs = Math.max(1, Math.ceil(needG / packG));
        const cost = round(sp.price * packs);
        return {
          cost,
          eaten: Math.min(cost, round(sp.price * (needG / packG))),
          estimate: sp.estimate === true,
          size: sp.size,
          packs,
        };
      }
    }
    if (pack && dimensionOf(pack.unit) !== "count") {
      const cost = round(sp.price);
      return { cost, eaten: cost, estimate: true, size: sp.size, packs: 1 };
    }
    const perBunch = PIECES_PER_EACH[canonicalFood(item.food)];
    const pieces =
      /clove/.test(item.unit.toLowerCase()) && canonicalFood(item.food).includes("garlic")
        ? Math.ceil(item.qty / 10)
        : perBunch && pack?.qty === 1
          ? Math.ceil(item.qty / perBunch)
          : item.qty;
    const per = pack && dimensionOf(pack.unit) === "count" && pack.qty > 0 ? pack.qty : 1;
    const packs = Math.max(1, Math.ceil(pieces / per));
    const cost = round(sp.price * packs);
    return {
      cost,
      eaten: Math.min(cost, round(sp.price * (pieces / per))),
      estimate: sp.estimate === true,
      size: sp.size,
      packs,
    };
  }

  if ((sp.size ?? "").toLowerCase().includes("per lb")) {
    const lbs =
      u === "lb" ? item.qty : (convertUnit(item.qty, u, "lb") ?? gramsFor(item) / 453.59237);
    if (Number.isFinite(lbs) && lbs > 0) {
      const minG = PER_LB_MIN_G[canonicalFood(item.food)];
      const chargedLbs = minG ? Math.max(lbs, minG / 453.59237) : lbs;
      const cost = round(sp.price * chargedLbs);
      return {
        cost,
        eaten: Math.min(cost, round(sp.price * lbs)),
        estimate: sp.estimate === true,
        size: sp.size,
        lbs: round(chargedLbs),
        variable: true,
      };
    }
    return {
      cost: round(sp.price),
      eaten: round(sp.price),
      estimate: true,
      size: sp.size,
      variable: true,
    };
  }

  // packaged rows: how many packages cover the need
  if (pack) {
    let packs = null;
    /** packages'-worth the week actually consumes (may exceed `packs` never) */
    let eatenShare = null;
    const inPackUnit = convertUnit(item.qty, u, pack.unit);
    if (inPackUnit != null) {
      packs = Math.max(1, Math.ceil(inPackUnit / pack.qty));
      eatenShare = inPackUnit / pack.qty;
    } else {
      // cross-dimension (cups of spinach vs an oz bag) via the food's weight
      const key = canonicalFood(item.food);
      const needG = toGrams(item.qty, u, key);
      const packG = toGrams(pack.qty, pack.unit, key);
      if (needG != null && packG != null && packG > 0) {
        packs = Math.max(1, Math.ceil(needG / packG));
        eatenShare = needG / packG;
      }
    }
    if (packs != null) {
      const cost = round(sp.price * packs);
      return {
        cost,
        eaten: eatenShare != null ? Math.min(cost, round(sp.price * eatenShare)) : cost,
        estimate: sp.estimate === true,
        size: sp.size,
        packs,
      };
    }
  }

  // unknowable: one package, flagged as an estimate instead of silently exact
  return { cost: round(sp.price), eaten: round(sp.price), estimate: true, size: sp.size };
}

/** the fresh aisles, where one food's price per pound does not swing 3x by pack */
const FRESH_AISLES = new Set(["meat", "produce", "dairy", "seafood"]);

/**
 * A store row's price per gram, or null when its size is not a weight.
 * @param {string} food
 * @param {{ price: number, size?: string }} sp
 * @returns {number | null}
 */
function perGram(food, sp) {
  if (!(Number(sp?.price) > 0)) return null;
  if (
    String(sp.size ?? "")
      .toLowerCase()
      .includes("per lb")
  )
    return sp.price / 453.59237;
  const pack = parsePackSize(sp.size);
  if (!pack || dimensionOf(canonicalUnit(pack.unit)) === "count") return null;
  const g = toGrams(pack.qty, pack.unit, canonicalFood(food));
  return g && g > 0 ? sp.price / g : null;
}

/**
 * PRICE SANITY (David, 2026-09-25: "fix pricing errors"). For a fresh-aisle
 * food, the store's row is suspect when its price per gram is more than 3x
 * @param {{ name?: string, food?: string, prices?: Record<string, any> }} entry
 * @param {string} store
 * @returns {number | null}
 */
export function saneFreshRate(entry, store) {
  const food = String(entry.name ?? entry.food ?? "");
  if (!FRESH_AISLES.has(aisleOf(food))) return null;
  const mine = perGram(food, entry.prices?.[store]);
  if (mine == null) return null;
  const others = Object.entries(entry.prices ?? {})
    .filter(([s]) => s !== store)
    .map(([, sp]) => perGram(food, sp))
    .filter((v) => v != null)
    .sort((a, b) => /** @type {number} */ (a) - /** @type {number} */ (b));
  if (others.length === 0) return null;
  const med = /** @type {number} */ (others[Math.floor(others.length / 2)]);
  return mine > 3 * med ? med : null;
}

/** @param {{ food: string, qty: number, unit: string }} item */
function gramsFor(item) {
  return toGrams(item.qty, item.unit, canonicalFood(item.food)) ?? NaN;
}

/**
 * How far a variable-weight package can miss its target weight, each way.
 * Meat and produce trays are cut to an approximate weight and priced by what
 */
export const VARIABLE_WEIGHT_BAND = 0.1;

/**
 * Trip summary for one store: subtotal over priced items, grocery tax from
 * the profile's region, and how many rows the catalogue could not price
 * @param {{ food: string, qty: number, unit: string, checked?: boolean }[]} items
 * @param {PriceCatalogue | null | undefined} catalogue
 * @param {string} store
 * @param {{ country?: string, state?: string } | undefined} region
 * @returns {{ subtotal: number, eaten: number, tax: number, total: number, low: number, high: number, variableRows: number, priced: number, unpriced: number, estimates: number }}
 */
export function tripTotal(items, catalogue, store, region) {
  let subtotal = 0;
  let eaten = 0;
  let priced = 0;
  let estimates = 0;
  let variableCost = 0;
  let variableRows = 0;
  for (const item of items) {
    const c = itemCost(item, catalogue, store);
    if (!c) continue;
    subtotal += c.cost;
    eaten += c.eaten;
    priced += 1;
    if (c.estimate) estimates += 1;
    if (c.variable) {
      variableCost += c.cost;
      variableRows += 1;
    }
  }
  subtotal = Math.round(subtotal * 100) / 100;
  const tax = Math.round(subtotal * taxRateFor(region) * 100) / 100;
  const total = Math.round((subtotal + tax) * 100) / 100;
  const band =
    Math.round(variableCost * VARIABLE_WEIGHT_BAND * (1 + taxRateFor(region)) * 100) / 100;
  return {
    subtotal,
    eaten: Math.round(eaten * 100) / 100,
    tax,
    total,
    low: Math.round((total - band) * 100) / 100,
    high: Math.round((total + band) * 100) / 100,
    variableRows,
    priced,
    unpriced: items.length - priced,
    estimates,
  };
}

/** Receipt store-name text → catalogue store slug. */
const STORE_ALIASES = /** @type {Record<string, string>} */ ({
  "trader joe": "trader-joes",
  "trader joe's": "trader-joes",
  mariano: "marianos",
  "mariano's": "marianos",
  jewel: "jewel-osco",
  "jewel-osco": "jewel-osco",
  "jewel osco": "jewel-osco",
  costco: "costco",
});

/**
 * Best catalogue store slug for a receipt's printed store name (substring
 * match on the alias table). Null when nothing recognizable, so the caller
 * @param {string} storeText
 * @param {string[]} knownStores catalogue.stores
 * @returns {string | null}
 */
export function storeSlugFromReceipt(storeText, knownStores) {
  const t = (storeText ?? "").toLowerCase();
  for (const [alias, slug] of Object.entries(STORE_ALIASES)) {
    if (t.includes(alias) && knownStores.includes(slug)) return slug;
  }
  return null;
}

/**
 * Merge a reviewed receipt into the catalogue: for one store, each receipt
 * line either updates an existing item's price (matched by word overlap) as
 * @param {PriceCatalogue} catalogue
 * @param {string} store slug
 * @param {{ name: string, price: number, size?: string }[]} lines
 * @param {string} updatedIso today, for catalogue.updated and the per-store
 *   price timestamp (`at`, fix list 3.5)
 * @returns {{ catalogue: PriceCatalogue, applied: { name: string, matchedId: string, price: number }[], added: { name: string, id: string, price: number }[], unmatched: { name: string, price: number }[] }}
 */
export function applyReceipt(catalogue, store, lines, updatedIso) {
  const items = (catalogue.items ?? []).map((i) => ({ ...i, prices: { ...i.prices } }));
  const applied = [];
  const added = [];
  const unmatched = [];
  const taken = new Set(items.map((i) => i.id));
  for (const line of lines) {
    const key = canonicalFood(line.name);
    const match = items.find((i) => i.id === key) ?? matchPrice(line.name, items);
    if (!match) {
      // not in the catalogue yet: learn it, unless the name is till junk
      const clean = String(line.name ?? "").trim();
      if (!isFoodName(clean)) {
        unmatched.push({ name: line.name, price: line.price });
        continue;
      }
      let id = key || slugId(clean);
      while (taken.has(id)) id = `${id}-2`;
      taken.add(id);
      const row = {
        id,
        name: clean.toLowerCase(),
        prices: {
          [store]: {
            price: Math.round(line.price * 100) / 100,
            ...(line.size ? { size: line.size } : {}),
            at: updatedIso,
          },
        },
      };
      items.push(row);
      added.push({ name: clean, id, price: line.price });
      continue;
    }
    match.prices[store] = {
      price: Math.round(line.price * 100) / 100,
      ...(line.size
        ? { size: line.size }
        : match.prices[store]?.size
          ? { size: match.prices[store].size }
          : {}),
      // a real receipt is the confirmed price: drop the estimate flag
      at: updatedIso,
    };
    applied.push({ name: line.name, matchedId: match.id, price: line.price });
  }
  return {
    catalogue: { ...catalogue, items, ...(updatedIso ? { updated: updatedIso } : {}) },
    applied,
    added,
    unmatched,
  };
}

/** Words a till prints that are never food. */
const TILL_JUNK = new Set([
  "subtotal",
  "total",
  "tax",
  "change",
  "cash",
  "debit",
  "credit",
  "visa",
  "mastercard",
  "balance",
  "savings",
  "tender",
  "amex",
  "discover",
  "cashback",
]);

/**
 * Till junk vs a food name we are willing to learn.
 * @param {unknown} s
 * @returns {boolean}
 */
function isFoodName(s) {
  const t = String(s ?? "").trim();
  if (t.length < 3) return false;
  if (!/[a-z]/i.test(t)) return false;
  const first =
    t
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter(Boolean)[0] || "";
  if (TILL_JUNK.has(first)) return false;
  return true;
}

/**
 * THE store slug: how a declared store name ("Pay Less", "Mariano's") maps to
 * a catalogue store key ("pay-less", "marianos"). One definition — the
 * @param {string | null | undefined} name
 * @returns {string}
 */
export function storeSlugOf(name) {
  return String(name ?? "")
    .toLowerCase()
    .replace(/'/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * THE store-resolution chain (Tribunal 2026-08-30: three ad-hoc copies had
 * already diverged, which is exactly how the trader-joes ledger bug was
 * @param {{ picked?: string, pickedDecl?: string, declared?: string, stores: string[], fallback?: string }} opts
 *   `declared` is already a slug (storeSlugOf the profile's stores[0]).
 * @returns {string}
 */
export function resolveHomeStore({
  picked = "",
  pickedDecl = "",
  declared = "",
  stores,
  fallback = "",
}) {
  const livePick = !declared || pickedDecl === declared ? picked : "";
  return (
    [livePick, declared].find((s) => s && stores.includes(s)) ??
    (fallback && stores.includes(fallback) ? fallback : (stores[0] ?? ""))
  );
}

/**
 * Stable catalogue id from a food name.
 * @param {string} s
 * @returns {string}
 */
function slugId(s) {
  return String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

/**
 * Which catalogue store runs this list cheapest, honestly: only stores that
 * price at least as many rows as the best-covered store are compared (a
 * @param {{ food: string, qty: number, unit: string }[]} items
 * @param {PriceCatalogue | null | undefined} catalogue
 * @param {{ country?: string, state?: string } | undefined} region
 * @returns {{ store: string, summary: ReturnType<typeof tripTotal> }[]}
 */
export function rankStores(items, catalogue, region) {
  const stores = catalogue?.stores ?? [];
  const ranked = stores.map((store) => ({
    store,
    summary: tripTotal(items, catalogue, store, region),
  }));
  const maxPriced = Math.max(0, ...ranked.map((r) => r.summary.priced));
  return ranked
    .filter((r) => r.summary.priced >= maxPriced)
    .sort((a, b) => a.summary.total - b.summary.total);
}
