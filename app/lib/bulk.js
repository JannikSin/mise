
import { itemCost, parsePackSize } from "./prices.js";
import { locationForBuy, sectionOf, shelfLifeDays } from "./shopping.js";
import { canonicalFood, toGrams } from "./ingredients.js";
import { parseLocalIso } from "./dates.js";

/** "Keeps for a month": the shortest shelf life a month buy may have. */
export const MONTH_DAYS = 28;

/**
 * Weeks from the trip date to the end of its month, this week included.
 * @param {string} tripIso YYYY-MM-DD
 * @returns {number}
 */
export function weeksLeftInMonth(tripIso) {
  const d = parseLocalIso(tripIso);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  const days = Math.round((last.getTime() - d.getTime()) / 86400000) + 1;
  return Math.max(1, Math.ceil(days / 7));
}

/**
 * How long a List row's food keeps where it will be put away.
 * @param {{ food: string, section?: string }} row
 */
export function keepsDays(row) {
  return shelfLifeDays(row.food, locationForBuy(row.section ?? sectionOf(row.food), row.food));
}

/**
 * What a bought row puts on the shelf: the whole package for a food that
 * keeps a month, else null (the row's own need, as before).
 * @param {{ food: string, qty: number, unit: string, section?: string }} row
 * @param {any} catalogue
 * @param {string} store
 * @returns {string | null} e.g. "3 lb"
 */
export function boughtQty(row, catalogue, store) {
  if (!catalogue || !store || keepsDays(row) < MONTH_DAYS) return null;
  const c = itemCost({ food: row.food, qty: Number(row.qty), unit: row.unit }, catalogue, store);
  if (!c || c.estimate || !c.packs || !c.size) return null;
  const pack = parsePackSize(c.size);
  if (!pack || !(pack.qty > 0)) return null;
  const total = Math.round(c.packs * pack.qty * 100) / 100;
  return `${total} ${pack.unit}`;
}

/**
 * @typedef {{ id: string, food: string, weeks: number, cost: number, thisWeek: number, later: number, size: string }} MonthCover
 *   `weeks` this package covers at this week's need; `thisWeek` the eaten
 *   share; `later` the value of the later weeks' food in it (not stock past
 *   the month)
 */

/**
 * The List rows whose package covers more than this week.
 * @param {{ id: string, food: string, qty: number, unit: string, section?: string, manual?: boolean }[]} items
 * @param {any} catalogue
 * @param {string} store
 * @param {string} tripIso
 * @returns {{ covers: MonthCover[], later: number, perWeek: number, weeks: number, avoided: number }}
 *   `avoided`: what the later weeks would have spent buying these packages
 *   again had the rest of each package gone unrecorded (the old behavior),
 *   if those weeks need them too
 */
export function monthCover(items, catalogue, store, tripIso) {
  const left = weeksLeftInMonth(tripIso);
  /** @type {MonthCover[]} */
  const covers = [];
  if (left < 2 || !catalogue || !store) {
    return { covers, later: 0, perWeek: 0, weeks: left, avoided: 0 };
  }
  for (const it of items ?? []) {
    const qty = Number(it?.qty);
    if (!it || !(qty > 0) || !it.unit || it.unit === "x") continue;
    const keeps = keepsDays(it);
    if (keeps < MONTH_DAYS) continue;
    const c = itemCost({ food: it.food, qty, unit: it.unit }, catalogue, store);
    if (!c || c.estimate || !c.packs || !c.size) continue;
    const pack = parsePackSize(c.size);
    if (!pack) continue;
    const key = canonicalFood(it.food);
    const needG = toGrams(qty, it.unit, key);
    const packG = toGrams(c.packs * pack.qty, pack.unit, key);
    if (needG == null || packG == null || !(needG > 0)) continue;
    const weeks = Math.min(left, Math.floor(keeps / 7), Math.floor(packG / needG));
    if (weeks < 2) continue;
    const thisWeek = Math.min(c.cost, c.eaten);
    const later = Math.min(c.cost - thisWeek, thisWeek * (weeks - 1));
    if (!(later > 0.01)) continue;
    covers.push({
      id: it.id,
      food: it.food,
      weeks,
      cost: c.cost,
      thisWeek: Math.round(thisWeek * 100) / 100,
      later: Math.round(later * 100) / 100,
      size: `${c.packs} × ${c.size}`,
    });
  }
  covers.sort((a, b) => b.later - a.later);
  const later = Math.round(covers.reduce((a, c) => a + c.later, 0) * 100) / 100;
  // each later week's share: what the covers hold for one more week
  const perWeek = Math.round(covers.reduce((a, c) => a + c.later / (c.weeks - 1), 0) * 100) / 100;
  const weeks = covers.reduce((a, c) => Math.max(a, c.weeks), 0);
  const avoided = Math.round(covers.reduce((a, c) => a + c.cost * (c.weeks - 1), 0) * 100) / 100;
  return { covers, later, perWeek, weeks, avoided };
}

/**
 * The budget's view of a month buy: what of this trip is later weeks' food,
 * what each of those weeks carries, and for how many.
 * @param {ReturnType<typeof monthCover>} cover
 * @returns {{ prepaid: number, perWeek: number, weeks: number }}
 */
export function bulkPrepaid(cover) {
  return { prepaid: cover.later, perWeek: cover.perWeek, weeks: cover.weeks };
}
