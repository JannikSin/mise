
import { deriveShoppingList } from "./shopping.js";
import { recipeServingCost } from "./money.js";
import { tripTotal } from "./prices.js";
import { dayTotals, dayBought } from "./plan.js";
import { enforcedCeilings, enforcedFloors } from "./targets.js";

/**
 * What a plan actually costs to eat this week, at one store.
 * `eaten` is the figure the budget judges: a non-perishable bought in excess
 * @param {Record<string, any>} plan
 * @param {Map<string, any>} recipesById
 * @param {Record<string, any>} pantry
 * @param {Record<string, any> | null} catalogue
 * @param {string} store
 * @param {{ country?: string, state?: string } | undefined} region a targets.region block
 * @param {string} [fromDate]
 * @param {Map<string, any>} [bankById]
 */
export function priceWeek(plan, recipesById, pantry, catalogue, store, region, fromDate, bankById) {
  const list = deriveShoppingList(
    /** @type {any} */ (plan),
    recipesById,
    pantry,
    null,
    fromDate,
    undefined,
    bankById,
  );
  const t = tripTotal(list.items, /** @type {any} */ (catalogue), store, region);
  return { ...t, items: list.items.length };
}

/**
 * Can this entry be swapped at all? Pinned, past, away, table and FIXED
 * entries are somebody's decision or somebody else's meal, and the budget
 */
function swappable(/** @type {any} */ e, /** @type {string|undefined} */ today) {
  return (
    Boolean(e.recipeId) && !e.pinned && !e.out && !e.table && !e.fixed && !(today && e.date < today)
  );
}

/**
 * Would putting `recipeId` in this entry break what the person agreed to?
 * Floors and the ceiling, on that day only, against the plan as it stands.
 */
function breaksDay(
  /** @type {any[]} */ entries,
  /** @type {Map<string, any>} */ recipesById,
  /** @type {string} */ date,
  /** @type {{ calories: number, protein: number }} */ floors,
  /** @type {number} */ ceiling,
) {
  const t = dayTotals(/** @type {any} */ (entries), recipesById, date);
  if (t.calories < floors.calories) return true;
  if (t.protein < floors.protein) return true;
  if (ceiling > 0 && t.calories > ceiling) return true;
  return false;
}

/**
 * Change the week until it fits the weekly dollar number, or say by how much
 * it cannot.
 *
 * @param {{
 *   plan: Record<string, any>,
 *   recipes: Record<string, any>[],
 *   recipesById: Map<string, any>,
 *   pantry: Record<string, any>,
 *   catalogue: Record<string, any> | null,
 *   store: string,
 *   region: { country?: string, state?: string } | undefined,
 *   budgetUsd: number,
 *   targets: Record<string, any> | null,
 *   fromDate?: string,
 *   today?: string,
 *   bankById?: Map<string, any>,
 *   maxSwaps?: number
 * }} args
 * @returns {{
 *   plan: Record<string, any>,
 *   fits: boolean,
 *   ran: boolean,
 *   eaten: number,
 *   startedAt: number,
 *   budget: number,
 *   over: number,
 *   swaps: { date: string, slot: string, from: string, to: string, saved: number }[],
 *   reason: string
 * }}
 */
export function swapToFit(args) {
  const {
    recipes,
    recipesById,
    pantry,
    catalogue,
    store,
    region,
    budgetUsd,
    targets,
    fromDate,
    today,
    bankById,
    // measured on the live bank: the search runs out of legal moves at 20 to
    // 23 swaps, so a cap of 30 is a runaway guard rather than a real limit
    maxSwaps = 30,
  } = args;
  let plan = args.plan;

  const price = (/** @type {Record<string, any>} */ p) =>
    priceWeek(p, recipesById, pantry, catalogue, store, region, fromDate, bankById);

  const budget = Number(budgetUsd);
  const first = price(plan);
  const startedAt = first.eaten;
  /** @type {{ date: string, slot: string, from: string, to: string, saved: number }[]} */
  const swaps = [];

  // A profile with no budget is not over budget. Silence is correct here: the
  // number is optional and inventing one would be the invented-person bug in
  // another costume.
  if (!(budget > 0)) {
    return {
      plan,
      fits: true,
      ran: false,
      eaten: startedAt,
      startedAt,
      budget: 0,
      over: 0,
      swaps,
      reason: "no weekly budget set on this profile, so nothing to fit",
    };
  }

  const floors = enforcedFloors(targets?.macros);
  const ceiling = enforcedCeilings(targets?.macros).calories;

  // Per-serving cost of every recipe in the pool, computed once. This is the
  // ranking signal; the real shopping list is what decides, because pack sizes
  // and pantry overlap mean a cheaper recipe can still cost more to buy for.
  /** @type {Map<string, number>} */
  const perServing = new Map();
  const costOf = (/** @type {string} */ id) => {
    if (perServing.has(id)) return /** @type {number} */ (perServing.get(id));
    const r = recipesById.get(id);
    const c = r ? recipeServingCost(r, /** @type {any} */ (catalogue), store).perServing : 0;
    perServing.set(id, c);
    return c;
  };

  let eaten = startedAt;
  let exhausted = false;
  while (eaten > budget && swaps.length < maxSwaps) {
    /** @type {{ entry: any, to: string, est: number }[]} */
    const candidates = [];
    for (const e of plan.entries ?? []) {
      if (!swappable(e, today)) continue;
      const from = recipesById.get(e.recipeId);
      if (!from) continue;
      const current = costOf(e.recipeId);
      for (const r of recipes) {
        if (r.id === e.recipeId) continue;
        if (r.mealType !== from.mealType) continue;
        const keeps =
          (r.nutrition?.calories ?? 0) >= (from.nutrition?.calories ?? 0) * 0.9 &&
          (r.nutrition?.protein ?? 0) >= (from.nutrition?.protein ?? 0) * 0.9 &&
          (r.nutrition?.protein ?? 0) <= (from.nutrition?.protein ?? 0) * 1.1;
        if (!keeps) continue;
        const est = (current - costOf(r.id)) * (Number(e.servings) || 1);
        if (est > 0.01) candidates.push({ entry: e, to: r.id, est });
      }
    }
    candidates.sort((a, b) => b.est - a.est);

    let applied = false;
    for (const c of candidates.slice(0, 40)) {
      const next = {
        ...plan,
        entries: plan.entries.map((/** @type {any} */ e) =>
          e.id === c.entry.id ? { ...e, recipeId: c.to } : e,
        ),
      };
      // never buy the budget with a broken promise
      if (breaksDay(next.entries, recipesById, c.entry.date, floors, ceiling)) continue;
      if (
        dayBought(next.entries, recipesById, c.entry.date) >
        dayBought(plan.entries, recipesById, c.entry.date) + 0.01
      ) {
        continue;
      }
      const after = price(next);
      // the ranking is an estimate; the shopping list is the truth. A swap
      // that does not actually reduce the bill is not a saving, it is churn.
      if (after.eaten >= eaten - 0.01) continue;
      swaps.push({
        date: c.entry.date,
        slot: c.entry.slot,
        from: recipesById.get(c.entry.recipeId)?.name ?? c.entry.recipeId,
        to: recipesById.get(c.to)?.name ?? c.to,
        saved: Math.round((eaten - after.eaten) * 100) / 100,
      });
      plan = next;
      eaten = after.eaten;
      applied = true;
      break;
    }
    if (!applied) {
      exhausted = true;
      break;
    }
  }

  const fits = eaten <= budget;
  const over = Math.round(Math.max(0, eaten - budget) * 100) / 100;
  return {
    plan,
    fits,
    ran: true,
    eaten: Math.round(eaten * 100) / 100,
    startedAt: Math.round(startedAt * 100) / 100,
    budget,
    over,
    swaps,
    reason: fits
      ? swaps.length === 0
        ? "the week was already inside the budget"
        : `${swaps.length} swap${swaps.length === 1 ? "" : "s"} brought the week inside the budget`
      : exhausted
        ? `no further swap fits without breaking a floor or a ceiling: still $${over.toFixed(2)} over`
        : `stopped after ${maxSwaps} swaps: still $${over.toFixed(2)} over`,
  };
}

/**
 * One person's own weekly number, in dollars.
 * A targets file saved since 2026-11-27 carries `budgetPer: "person"` and its
 * @param {Record<string, any> | null | undefined} targets
 * @param {number} [people] how many people his kitchen feeds (older files only)
 * @returns {number | null}
 */
export function personBudget(targets, people = 1) {
  const n = Number(targets?.weeklyBudgetUsd);
  if (!(n > 0)) return null;
  if (targets?.budgetPer === "person") return n;
  return Math.round((n / Math.max(1, Math.floor(people) || 1)) * 100) / 100;
}

/**
 * The house's week: every person's own number added up. Somebody who has set
 * none pays what the others pay on average ("they pay their own 50").
 * @param {(Record<string, any> | null | undefined)[]} memberTargets one per person eating from the List
 * @returns {{ house: number, perPerson: number, people: number } | null}
 */
export function houseBudget(memberTargets) {
  const people = Math.max(1, memberTargets.length);
  const own = memberTargets.map((t) => personBudget(t, people) ?? 0).filter((n) => n > 0);
  if (own.length === 0) return null;
  const perPerson = Math.round((own.reduce((a, b) => a + b, 0) / own.length) * 100) / 100;
  return { house: Math.round(perPerson * people * 100) / 100, perPerson, people };
}

/**
 * What a shopped week actually cost: receipt totals when any were approved
 * (the real number), else the List's estimate recorded at GOING TO THE STORE.
 * @param {Record<string, any> | null | undefined} plan
 * @returns {{ total: number, cap: number | null, estimate: boolean } | null}
 */
export function tripSpent(plan) {
  const rows = Array.isArray(plan?.spend)
    ? plan.spend.filter((/** @type {any} */ r) => Number(r?.total) > 0)
    : [];
  if (rows.length === 0) return null;
  const real = rows.filter((/** @type {any} */ r) => r.estimate !== true);
  const use = real.length > 0 ? real : rows;
  const total = Math.round(use.reduce((a, r) => a + Number(r.total), 0) * 100) / 100;
  const caps = rows.map((/** @type {any} */ r) => Number(r.cap)).filter((n) => n > 0);
  return {
    total,
    cap: caps.length > 0 ? (caps[caps.length - 1] ?? null) : null,
    estimate: real.length === 0,
  };
}

/**
 * This week's trip cap, after last week's overage.
 * @param {number | undefined} weeklyBudgetUsd the HOUSE's week (houseBudget().house)
 * @param {Record<string, any> | null | undefined} prevPlan the previous week's plan
 * @returns {{ base: number, carried: number, cap: number, eatenCap: number, lastTrip: ReturnType<typeof tripSpent>, bulkCharge: number, bulkCarry: { perWeek: number, weeksLeft: number }[] } | null}
 *   `bulkCharge` is this week's share of food bought ahead for the month
 *   (bulk.js), already taken off `cap`; `bulkCarry` is what is still owed
 *   after this week, stamped on this week's plan at GOING TO THE STORE
 */
export function weekBudget(weeklyBudgetUsd, prevPlan) {
  const base = Number(weeklyBudgetUsd);
  if (!(base > 0)) return null;
  const lastTrip = tripSpent(prevPlan);
  const lastCap = lastTrip?.cap ?? base;
  const carried = lastTrip ? Math.round(Math.max(0, lastTrip.total - lastCap) * 100) / 100 : 0;
  const owed = Array.isArray(prevPlan?.bulk)
    ? prevPlan.bulk.filter(
        (/** @type {any} */ b) => Number(b?.weeksLeft) > 0 && Number(b?.perWeek) > 0,
      )
    : [];
  const bulkCharge =
    Math.round(
      owed.reduce((/** @type {number} */ a, /** @type {any} */ b) => a + Number(b.perWeek), 0) *
        100,
    ) / 100;
  const bulkCarry = owed
    .map((/** @type {any} */ b) => ({
      perWeek: Number(b.perWeek),
      weeksLeft: Number(b.weeksLeft) - 1,
    }))
    .filter((/** @type {any} */ b) => b.weeksLeft > 0);
  const cap = Math.round(Math.max(0, base - carried - bulkCharge) * 100) / 100;
  return {
    base,
    carried,
    bulkCharge,
    bulkCarry,
    cap,
    eatenCap: Math.round(base * 100) / 100,
    lastTrip: lastTrip ?? null,
  };
}

/**
 * GOING TO THE STORE records the List's priced trip on the week, as an
 * estimate (`estimate: true`) stamped with the cap it was shopped against.
 * @param {Record<string, any>} plan
 * @param {{ store: string, date: string, total: number, cap?: number, bulk?: { perWeek: number, weeksLeft: number }[] }} trip
 *   `bulk`: what later weeks still owe for food bought ahead (bulk.js),
 *   stored on the plan for next week's weekBudget
 * @returns {Record<string, any>}
 */
export function recordTripEstimate(plan, trip) {
  const kept = Array.isArray(plan.spend)
    ? plan.spend.filter((/** @type {any} */ r) => r?.estimate !== true)
    : [];
  const row = {
    store: trip.store,
    date: trip.date,
    total: Math.round(Number(trip.total) * 100) / 100,
    estimate: true,
    ...(Number(trip.cap) > 0 ? { cap: Math.round(Number(trip.cap) * 100) / 100 } : {}),
  };
  const bulk = (trip.bulk ?? []).filter((b) => Number(b.perWeek) > 0 && Number(b.weeksLeft) > 0);
  const rest = { ...plan };
  delete rest.bulk;
  return { ...rest, spend: [...kept, row], ...(bulk.length > 0 ? { bulk } : {}) };
}
