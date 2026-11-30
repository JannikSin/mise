
import { pantryItems, isDatedItem, perishableStatus } from "./shopping.js";
import { canonicalFood } from "./ingredients.js";

/** @typedef {{ id: string, food: string, goodUntil: string, daysLeft: number, leaving?: boolean }} CoverageGap */

/**
 * Dated pantry perishables with no home in the CURRENT plan: nothing
 * scheduled to cook them (by canonical food key) between today and the day
 * @param {import("./plan.js").Plan} plan the plan AS IT STANDS
 * @param {Record<string, any>[]} recipes resolved pool (bank + own)
 * @param {Record<string, any>} pantry
 * @param {string} todayIso
 * @param {string | null} [drainDownIso] the household's departure date, when it has one
 * @returns {{ gaps: CoverageGap[], checked: number }}
 */
export function perishableCoverage(plan, recipes, pantry, todayIso, drainDownIso) {
  /** @type {Map<string, Record<string, any>>} */
  const byId = new Map();
  for (const r of recipes ?? []) if (r?.id) byId.set(r.id, r);
  /** @type {{ key: string, date: string }[]} */
  const uses = [];
  for (const e of plan?.entries ?? []) {
    if (e.cookedAt || e.out || !e.recipeId || !e.date) continue;
    if (e.date < todayIso) continue;
    const r = byId.get(e.recipeId);
    if (!r) continue;
    for (const ing of r.ingredients ?? []) {
      uses.push({ key: canonicalFood(String(ing.food ?? "")), date: e.date });
    }
  }
  /** @type {CoverageGap[]} */
  const gaps = [];
  let checked = 0;
  for (const it of pantryItems(pantry)) {
    if (!isDatedItem(it)) continue;
    if (it.location === "freezer") continue;
    const { goodUntil: ownDate, daysLeft } = perishableStatus(it, todayIso);
    if (ownDate == null || daysLeft == null || daysLeft < 0) continue;
    checked += 1;
    const goodUntil = drainDownIso && drainDownIso < ownDate ? drainDownIso : ownDate;
    const key = canonicalFood(String(it.food ?? ""));
    if (!uses.some((u) => u.key === key && u.date <= goodUntil)) {
      gaps.push({ id: it.id, food: it.food, goodUntil, daysLeft, leaving: goodUntil !== ownDate });
    }
  }
  gaps.sort((a, b) => a.daysLeft - b.daysLeft);
  return { gaps, checked };
}
