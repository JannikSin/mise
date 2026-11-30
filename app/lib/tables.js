import { autoPlanEligible, avoidMatcher, recipeConflicts, SLOT_KEYS, SLOT_META } from "./plan.js";
import { parsePot, solveSeat, withRatio } from "./synth.js";
import { withSwaps } from "./swaps.js";
import { freshMeatFor } from "./cadence.js";
import { allergenFamilyOf } from "./targets.js";

/**
 * @typedef {{ id: string, servings: number, rawServings?: number, status?: "in" | "skipped", auto?: boolean, edited?: boolean, blocked?: string }} Seat seat id = profileId; `auto: true` marks a MACHINE-stamped skip (recomputed every run, unlike a human decline which carries); `blocked` (2026-10-16) is the reason the allergy/diet screen skipped this seat on this dish (always with auto: true); `edited: true` marks a HUMAN servings edit (patchSeat) that binds the composer while the dish is unchanged
 * @typedef {{ portionGrams?: number, plate: string[], estCalories: number, estProtein: number }} TailorSeat scale-first: portionGrams = weighed grams of the finished dish on this plate (absent/0 on pre-scale tailors)
 * @typedef {{ at: string, seats: Record<string, TailorSeat>, cook: string[] }} TableTailor AI plate-tailoring result
 * @typedef {{ id: string, name: string, date: string, slot: string, recipeId: string, seats: Seat[], tailor?: TableTailor, cookId?: string, buyerId?: string, buyerFrom?: "rule", fromBrigade?: string, fromWeekRun?: boolean, sameForEveryone?: boolean, cookedAt?: string, pot?: string, headId?: string, leftoverOf?: string, preparedOn?: string, proteinFresh?: "once" | "daily", ratio?: { protein: number, carbfat: number } }} TableEvent `buyerFrom: "rule"` marks a buyer filled from a take-turns rule's shopper (it follows the rule; a hand claim carries no marker). `fromWeekRun` is LEGACY: written only by the retired AI week run; read solely by planBrigadeWeek's shadow sweep, which clears such tables from a brigade's span. `leftoverOf` names the COOK table this meal is eaten from (a no-cook night, David 2026-09-05): its seats size the pot, it is never bought or cooked on its own. `preparedOn` (2026-09-24) marks a BATCH pot: this night's dish is cooked on that earlier date (the Sunday batch) and its later nights eat it as leftovers; its safe window runs from that date. `proteinFresh` (2026-10-25) marks a batch pot prepped all but the meat: "once" = this night cooks the meat for every night the pot feeds, "daily" = each night cooks its own share. `ratio` (2026-11-02) is the planned plating: the pot is the recipe through synth.js withRatio.
 * @typedef {{ id: string, name: string, memberIds: string[], slots: string[], cookId?: string, rotateCooks?: boolean, from: string, until: string, salt?: number, cookDays?: number[], slotRecipes?: Record<string, string[]>, batches?: { cookDay: number, feeds: number[] }[], dinnerMeat?: boolean, open?: boolean, breaks?: string, sundayMinutes?: number, sundayBatch?: boolean, sundayTwoPots?: boolean, meatDaily?: boolean, snackFirst?: boolean }} Brigade `cookDays` = weekdays (0 Sun … 6 Sat) dinner is COOKED; every other night eats leftovers of the nearest earlier cook inside the dish's safe window. Absent = cook every night. `slotRecipes` = per slot, the only recipe ids the pot may draw from ("breakfast is yogurt bowls, full stop"); absent = the whole screened pool. `batches` (David, 2026-09-24) = a second pot cooked on `cookDay` and eaten on the weekdays in `feeds` (the Sunday batch for Tue + Wed); absent = no batch. `dinnerMeat` (David, 2026-09-25) = every dinner the brigade plans is anchored on chicken, turkey, beef or pork; absent = any protein. `open` (David, 2026-10-18) = no end date: the 28-day record rolls forward (rolledRule). `breaks` = a SCHOOL_BREAKS key; the rule plans nothing on those dates. `sundayMinutes` (David, 2026-10-18) = his rough limit on Sunday cooking, shown against the estimate, never enforced. `sundayBatch` (2.0, I-14) = Sunday's dinner is the batch for Mon to Thu: Sunday cooks one pot and no second dish; absent = ON, applied by the app through sundayBatchOn before it plans (planBrigadeWeek reads only `true`), false = off. `sundayTwoPots` (David, 2026-10-25) = with the batch on, Sunday cooks TWO pots: A for Sun and Mon, B for Tue to Thu prepped all but the meat, which is cooked fresh each night; absent = ON (sundayTwoPotsOn), false = the one pot for Mon to Thu. `meatDaily` = meal B's meat is cooked each night it is eaten; absent = cooked once, on B's first night, for all of them. `snackFirst` (David, 2026-11-06) = MUFFIN FIRST: the snack is sized like a meal and breakfast smaller (slotWeightsFor); absent = the usual weights.
 * @typedef {{ tables: TableEvent[], brigades?: Brigade[] }} HouseEvents
 */

/** the storage name is legacy ("household"); the user-facing concept is house */
export const eventsPathFor = (/** @type {string} */ house) => `households/${house}/events.json`;

/** Derivation ignores tables further past than this; CRUD writes prune them. */
const RETAIN_PAST_DAYS = 14;

/** Tribunal amendment 2: servings clamp bounds (UI inputs share them). */
export const SERVINGS_MIN = 0.5;
export const SERVINGS_MAX = 10;

/**
 * Shape a freshly-read (or absent) events file. Also the self-heal point:
 * anything not recognizably a table array becomes an empty one.
 * @param {Record<string, any> | null} raw
 * @returns {HouseEvents}
 */
export function normalizeEvents(raw) {
  const brigades = Array.isArray(raw?.brigades) ? raw.brigades.filter(validBrigade) : [];
  const shopperOf = new Map(
    brigades
      .filter(
        (b) =>
          b.rotateCooks &&
          typeof b.cookId === "string" &&
          b.cookId &&
          (b.memberIds ?? []).includes(b.cookId),
      )
      .map((b) => [b.id, /** @type {string} */ (b.cookId)]),
  );
  const tables = /** @type {TableEvent[]} */ (
    Array.isArray(raw?.tables) ? raw.tables.filter(isPlainObject) : []
  ).map((t) => {
    const ruleBuyer = /** @type {any} */ (t).buyerFrom === "rule";
    const shopper = t.fromBrigade ? shopperOf.get(t.fromBrigade) : undefined;
    if (shopper && (!t.buyerId || ruleBuyer)) {
      return /** @type {TableEvent} */ ({ ...t, buyerId: shopper, buyerFrom: "rule" });
    }
    if (ruleBuyer && !shopper) {
      const rest = /** @type {any} */ ({ ...t });
      delete rest.buyerId;
      delete rest.buyerFrom;
      return /** @type {TableEvent} */ (rest);
    }
    return t;
  });
  return {
    tables,
    ...(raw?.brigades !== undefined
      ? {
          brigades: /** @type {Brigade[]} */ (brigades),
        }
      : {}),
  };
}

/** A brigade may not run longer than this without being renewed (Red Team). */
const MAX_BRIGADE_DAYS = 28;

/** @type {Record<string, { from: string, until: string, why: string }[]>} */
export const SCHOOL_BREAKS = {
  purdue: [
    { from: "2026-11-25", until: "2026-11-29", why: "Thanksgiving break" },
    { from: "2026-12-20", until: "2027-01-10", why: "Winter break" },
    { from: "2027-11-24", until: "2027-11-28", why: "Thanksgiving break" },
    { from: "2027-12-19", until: "2028-01-09", why: "Winter break" },
    { from: "2028-11-22", until: "2028-11-26", why: "Thanksgiving break" },
  ],
};

/**
 * The school break a rule is paused for on `date`, or null.
 * @param {{ breaks?: string }} b
 * @param {string} date YYYY-MM-DD
 */
export function breakOn(b, date) {
  const key = String(b?.breaks ?? "");
  if (!Object.hasOwn(SCHOOL_BREAKS, key)) return null;
  return (SCHOOL_BREAKS[key] ?? []).find((x) => date >= x.from && date <= x.until) ?? null;
}

/**
 * Is the dining hall shut to him on `date` (P10): the school is on break, so a
 * meal-plan swipe is not a meal he can eat. A currency may name its own
 * @param {{ breaks?: string } | null | undefined} currency
 * @param {string} date YYYY-MM-DD
 */
export function diningClosed(currency, date) {
  return !!breakOn({ breaks: currency?.breaks ?? "purdue" }, date);
}

/**
 * Does this rule plan shared meals on `date`: inside its dates and not on a
 * school break. Every place that asks "is the kitchen on that day" asks this.
 * @param {{ from: string, until: string, breaks?: string }} b
 * @param {string} date
 */
export function brigadeCovers(b, date) {
  return date >= b.from && date <= b.until && !breakOn(b, date);
}

/**
 * The days of a week a rule would still plan if run now. `fromIso` must be
 * planStartIso(now), the day handleRunBrigade plans from, never the bare
 * @param {{ from: string, until: string, breaks?: string }} b
 * @param {string[]} weekDates
 * @param {string} fromIso
 */
export function brigadeDaysLeft(b, weekDates, fromIso) {
  return weekDates.filter((d) => brigadeCovers(b, d) && d >= fromIso);
}

/**
 * SUNDAY PREP, ROUGHLY (David, 2026-10-18: "There should be a time limit ...
 * It can be a little bit vague now and we can set it more later"). The
 * @param {TableEvent[]} tables
 * @param {Map<string, Record<string, any>>} recipeById
 * @param {string} sundayIso
 * @returns {{ minutes: number, dishes: number }}
 */
export function sundayPrepMinutes(tables, recipeById, sundayIso) {
  const ids = new Set();
  /** meal B dishes: their meat is cooked on a later night, not Sunday */
  const fresh = new Set();
  for (const t of tables ?? []) {
    if (t.leftoverOf) continue;
    const cooksSunday = t.preparedOn ? t.preparedOn === sundayIso : t.date === sundayIso;
    if (cooksSunday && t.recipeId) ids.add(t.recipeId);
    if (cooksSunday && t.preparedOn && /** @type {any} */ (t).proteinFresh) fresh.add(t.recipeId);
  }
  let minutes = 0;
  for (const id of ids) {
    const r = recipeById.get(id);
    const prep = Number(r?.prepTime) > 0 ? Number(r?.prepTime) : 0;
    const cook = Number(r?.cookTime) > 0 ? Number(r?.cookTime) : 0;
    // meal B leaves its meat, about fifteen minutes, for the night (1.96)
    minutes += Math.max(0, prep + Math.min(cook, 15) - (fresh.has(id) ? 15 : 0));
  }
  return { minutes: Math.round(minutes), dishes: ids.size };
}

/**
 * The Plan line for Sunday prep: the estimate, and his limit when he set one.
 * @param {number} minutes
 * @param {number} [limit] his rough Sunday minutes, 0 or absent when unset
 */
export function sundayPrepLine(minutes, limit = 0) {
  if (limit > 0 && minutes > limit)
    return `Sunday prep about ${minutes} min at recipe size, over your ${limit} minutes by ${minutes - limit}.`;
  if (limit > 0) return `Sunday prep about ${minutes} min at recipe size, inside your ${limit}.`;
  return `Sunday prep about ${minutes} min at recipe size.`;
}

/**
 * An open rule's next 28-day window, or null when it does not need one yet
 * (it still reaches three weeks out) or is not open. `from` moves only in
 * @param {{ from: string, until: string, open?: boolean, rotateCooks?: boolean, memberIds?: string[] }} b
 * @param {string} todayIso
 * @returns {{ from: string, until: string } | null}
 */
export function rolledRule(b, todayIso) {
  if (b?.open !== true) return null;
  const day = (/** @type {string} */ iso, /** @type {number} */ n) => {
    const t = new Date(`${iso}T12:00:00Z`);
    t.setUTCDate(t.getUTCDate() + n);
    return t.toISOString().slice(0, 10);
  };
  if (b.until >= day(todayIso, 20)) return null;
  const step = b.rotateCooks ? Math.max(1, (b.memberIds ?? []).length) : 1;
  const behind = Math.max(
    0,
    Math.round((Date.parse(`${todayIso}T12:00:00Z`) - Date.parse(`${b.from}T12:00:00Z`)) / 86400000),
  );
  const from = day(b.from, Math.floor(behind / step) * step);
  const until = day(from, MAX_BRIGADE_DAYS - 1);
  if (from === b.from && until === b.until) return null;
  return { from, until };
}

/**
 * One brigade validated at the trust boundary, mirroring validTable.
 * @param {unknown} b
 * @returns {b is Brigade}
 */
export function validBrigade(b) {
  if (!isPlainObject(b)) return false;
  const isDate = (/** @type {any} */ d) =>
    typeof d === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(d) &&
    !Number.isNaN(+new Date(`${d}T12:00:00`));
  if (typeof b.id !== "string" || b.id.length === 0) return false;
  if (!isDate(b.from) || !isDate(b.until)) return false;
  if (b.until < b.from) return false;
  const span = (+new Date(`${b.until}T12:00:00`) - +new Date(`${b.from}T12:00:00`)) / 86400000;
  if (span > MAX_BRIGADE_DAYS) return false;
  if (!Array.isArray(b.memberIds) || b.memberIds.length < 1) return false;
  if (!b.memberIds.every((/** @type {any} */ m) => typeof m === "string" && m.length > 0))
    return false;
  if (!Array.isArray(b.slots) || b.slots.length === 0) return false;
  if (!b.slots.every((/** @type {any} */ s) => SLOT_KEYS.includes(s))) return false;
  if (b.cookDays !== undefined) {
    if (!Array.isArray(b.cookDays)) return false;
    if (!b.cookDays.every((/** @type {any} */ d) => Number.isInteger(d) && d >= 0 && d <= 6))
      return false;
  }
  if (b.open !== undefined && typeof b.open !== "boolean") return false;
  if (
    b.sundayMinutes !== undefined &&
    !(typeof b.sundayMinutes === "number" && b.sundayMinutes > 0 && b.sundayMinutes <= 1440)
  )
    return false;
  if (b.breaks !== undefined && !Object.hasOwn(SCHOOL_BREAKS, String(b.breaks))) return false;
  if (b.batches !== undefined) {
    if (!Array.isArray(b.batches)) return false;
    for (const x of b.batches) {
      if (!isPlainObject(x) || !Number.isInteger(x.cookDay) || x.cookDay < 0 || x.cookDay > 6)
        return false;
      if (
        !Array.isArray(x.feeds) ||
        !x.feeds.every((/** @type {any} */ d) => Number.isInteger(d) && d >= 0 && d <= 6)
      )
        return false;
    }
  }
  if (b.dinnerMeat !== undefined && typeof b.dinnerMeat !== "boolean") return false;
  if (b.snackFirst !== undefined && typeof b.snackFirst !== "boolean") return false;
  if (b.sundayBatch !== undefined && typeof b.sundayBatch !== "boolean") return false;
  if (b.sundayTwoPots !== undefined && typeof b.sundayTwoPots !== "boolean") return false;
  if (b.meatDaily !== undefined && typeof b.meatDaily !== "boolean") return false;
  if (b.slotRecipes !== undefined) {
    if (!isPlainObject(b.slotRecipes)) return false;
    for (const [slot, ids] of Object.entries(b.slotRecipes)) {
      if (!SLOT_KEYS.includes(slot)) return false;
      if (!Array.isArray(ids) || !ids.every((/** @type {any} */ i) => typeof i === "string"))
        return false;
    }
  }
  return true;
}

/** @param {unknown} v @returns {v is Record<string, any>} */
function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * One table validated at the trust boundary (Tribunal amendment 2): every
 * field a device could have poisoned is checked here; invalid = the table
 * @param {Record<string, any>} t
 * @returns {t is TableEvent}
 */
function validTable(t) {
  return (
    typeof t.id === "string" &&
    t.id.length > 0 && // "" would defeat main.js's !e.table strip (Red Team F1)
    typeof t.recipeId === "string" &&
    typeof t.date === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(t.date) &&
    !Number.isNaN(+new Date(`${t.date}T12:00:00`)) && // "9999-99-99" dodges retention (F7)
    SLOT_KEYS.includes(t.slot) &&
    Array.isArray(t.seats) &&
    t.seats.every(
      (/** @type {any} */ s) =>
        isPlainObject(s) && typeof s.id === "string" && Number.isFinite(Number(s.servings)),
    )
  );
}

/** @param {number} n */
const clampServings = (n) => Math.min(SERVINGS_MAX, Math.max(SERVINGS_MIN, Number(n) || 1));

/**
 * THE cook rule, exported so the money ledger can never drift from it:
 * the FIRST non-skipped seat belonging to a REAL profile that lives in the
 * @param {TableEvent} t
 * @param {string} house
 * @param {Map<string, any>} profilesById
 * @returns {Seat | null}
 */
export function cookOf(t, house, profilesById) {
  const known = (t.seats ?? []).filter((s) => s.status !== "skipped" && profilesById.has(s.id));
  const inHouse = known.filter((s) => (profilesById.get(s.id)?.household ?? "home") === house);
  const namedSeat = t.cookId
    ? (t.seats ?? []).find((s) => s.id === t.cookId && s.status !== "skipped")
    : null;
  const named =
    namedSeat &&
    profilesById.has(namedSeat.id) &&
    (profilesById.get(namedSeat.id)?.household ?? "home") === house
      ? namedSeat
      : null;
  return named ?? inHouse[0] ?? null;
}

/**
 * WHO ACTUALLY BUYS a table's groceries — the ONE rule every surface reads
 * (the derive, the claim counters, the Today claim cards), so a "nobody has
 * @param {TableEvent} t
 * @param {string} house the house whose events file holds this table
 * @param {Map<string, any>} profilesById
 * @returns {string | null} the profile who buys, or null = genuinely unclaimed
 */
export function effectiveBuyerOf(t, house, profilesById) {
  if (
    t.buyerId &&
    profilesById.has(t.buyerId) &&
    (profilesById.get(t.buyerId)?.household ?? "home") === house
  ) {
    return t.buyerId;
  }
  if (!t.fromBrigade || !t.cookId) return null;
  const seat = (t.seats ?? []).find((s) => s.id === t.cookId && s.status !== "skipped");
  if (!seat) return null;
  if (!profilesById.has(seat.id)) return null;
  if ((profilesById.get(seat.id)?.household ?? "home") !== house) return null;
  return seat.id;
}

/**
 * Everything ONE profile derives from every house's tables, computed fresh
 * at read time (a memo in main.js, never persisted):
 * @param {{ house: string, events: HouseEvents }[]} houses every house's events
 * @param {{
 *   profileId: string,
 *   diet?: string,
 *   avoid?: string[],
 *   avoidRecipes?: string[],
 *   bankById: Map<string, any>,
 *   ownEntries: Record<string, any>[],
 *   today: string,
 *   profilesById?: Map<string, any>,
 *   myTargets?: Record<string, any> | null,
 *   seatAvoid?: (profileId: string) => string[] | undefined
 * }} ctx `seatAvoid` gives each seat's avoid terms, so an optional
 *   ingredient somebody at the table cannot eat is not bought
 * @returns {{
 *   entries: Record<string, any>[],
 *   conflicts: { table: TableEvent, reasons: string[] }[],
 *   collisions: TableEvent[],
 *   cookExtras: { recipeId: string, date: string, servings: number, potFromBank?: boolean }[],
 *   allCookExtras: { cookId: string, buyerId?: string, recipeId: string, date: string, servings: number }[]
 * }}
 */
export function deriveTables(houses, ctx) {
  /** @type {Record<string, any>[]} */
  const entries = [];
  /** @type {{ table: TableEvent, reasons: string[] }[]} */
  const conflicts = [];
  /** @type {TableEvent[]} */
  const collisions = [];
  /** @type {{ recipeId: string, date: string, servings: number }[]} */
  const cookExtras = [];
  /** @type {{ cookId: string, recipeId: string, date: string, servings: number }[]} */
  const allCookExtras = [];
  const takenSlots = new Set(
    ctx.ownEntries.filter((e) => e.pinned || e.out).map((e) => `${e.date}|${e.slot}`),
  );
  const settled = new Set(
    ctx.ownEntries.map((e) => /** @type {any} */ (e).fromTable).filter(Boolean),
  );
  /** @type {Map<string, number>} */
  const leftoverServings = new Map();
  for (const { events } of houses) {
    for (const t of events.tables) {
      const src = /** @type {any} */ (t)?.leftoverOf;
      if (typeof src !== "string" || !src || !Array.isArray(t.seats)) continue;
      const eaten = t.seats
        .filter((s) => s && s.status !== "skipped" && ctx.profilesById?.has(s.id))
        .reduce((sum, s) => sum + clampServings(s.servings), 0);
      leftoverServings.set(src, (leftoverServings.get(src) ?? 0) + eaten + clampGuests(t));
    }
  }
  /** slots already filled by an earlier valid table (one pin per slot) */
  const derivedSlots = new Set();
  /** slots I am already shopping as cook — one meal is bought once */
  const cookSlots = new Set();
  const horizon = new Date(`${ctx.today}T12:00:00`);
  horizon.setDate(horizon.getDate() - RETAIN_PAST_DAYS);

  const ordered = houses.flatMap(({ house, events }) => events.tables.map((t) => ({ house, t })));
  ordered.sort(
    (a, b) =>
      a.t.date?.localeCompare(b.t.date) ||
      String(a.t.slot).localeCompare(String(b.t.slot)) ||
      (a.t.fromBrigade ? 1 : 0) - (b.t.fromBrigade ? 1 : 0) ||
      String(a.t.id).localeCompare(String(b.t.id)),
  );
  /** every table by id, so a leftover night can name the date of the pot it eats */
  const tableById = new Map(ordered.map(({ t }) => [String(t.id), t]));

  {
    for (const { house, t } of ordered) {
      if (!validTable(t)) continue;
      if (new Date(`${t.date}T12:00:00`) < horizon) continue; // retention
      if (settled.has(t.id)) continue; // my plan already holds this meal as history
      const isLeftover = typeof t.leftoverOf === "string" && t.leftoverOf.length > 0;
      const recipe = withSwaps(
        withRatio(ctx.bankById.get(t.recipeId), /** @type {any} */ (t).ratio),
        /** @type {any} */ (t).swaps,
      );
      const live = t.seats.filter((s) => s.status !== "skipped");
      const known = live.filter((s) => ctx.profilesById?.has(s.id));

      // cook rule shared with the money ledger (cookOf)
      const cook = ctx.profilesById ? cookOf(t, house, ctx.profilesById) : null;
      const slotKey = `${t.date}|${t.slot}`;
      const houseSlotKey = `${house}|${slotKey}`;
      // who buys: the ONE rule (effectiveBuyerOf) — explicit claim, else a
      // brigade table's named in-house cook, else nobody. Every claim UI
      // reads the same predicate so the nag and the list cannot disagree.
      const buyer = ctx.profilesById ? effectiveBuyerOf(t, house, ctx.profilesById) : null;
      // a leftover night buys and cooks nothing of its own: its plates were
      // added to the cook table's pot above
      if (cook && recipe && !isLeftover && !cookSlots.has(houseSlotKey)) {
        const total =
          known.reduce((sum, s) => sum + clampServings(s.servings), 0) +
          clampGuests(t) +
          (leftoverServings.get(t.id) ?? 0);
        if (total > 0) {
          cookSlots.add(houseSlotKey);
          // every table's batch with its cook and claimant — for the claim
          // buttons. Derived-only, like everything else this function returns.
          allCookExtras.push({
            cookId: cook.id,
            ...(buyer ? { buyerId: buyer } : {}),
            recipeId: t.recipeId,
            date: t.date,
            servings: total,
          });
          if (buyer === ctx.profileId) {
            const frozen = parsePot(/** @type {any} */ (t).pot, recipe);
            const cannot = ctx.seatAvoid
              ? known.map((s) => avoidMatcher(ctx.seatAvoid?.(s.id)))
              : [];
            const leftOff = (/** @type {any} */ i) =>
              i?.optional === true && cannot.some((hit) => hit(i.food));
            const trimmed = (recipe.ingredients ?? []).some(leftOff);
            cookExtras.push(
              /** @type {any} */ ({
                recipeId: t.recipeId,
                // a batch is bought for the day it is MADE (shrike item 9,
                // 10/25): JUST SOME DAYS on Sunday must buy meal B, prepped
                // Sunday, though it is first eaten Tuesday
                date: /** @type {any} */ (t).preparedOn ?? t.date,
                slot: t.slot,
                servings: total,
                potFromBank: true,
                // rung-3 top-ups are part of the buy (§11.4): appended to
                // the pot rows so the list prices and displays them like any
                // other line, absolute grams, no perServing multiply
                ...(frozen
                  ? {
                      potRows: [...frozen.rows, ...(frozen.topUps ?? [])].filter(
                        (r) =>
                          !(recipe.ingredients ?? []).some(
                            (/** @type {any} */ i) => leftOff(i) && i.food === r.food,
                          ),
                      ),
                    }
                  : recipe.ratio || recipe.swaps || trimmed
                    ? {
                        // the PLANNED plating is what gets bought (P5: never
                        // buy the protein the plan trimmed off the plate)
                        potRows: (recipe.ingredients ?? [])
                          .filter((/** @type {any} */ i) => !leftOff(i))
                          .map((/** @type {Record<string, any>} */ i) => ({
                            ...i,
                            qty: (Number(i.qty) || 0) * (total / (recipe.servings || 1)),
                          }),
                        ),
                      }
                    : {}),
              }),
            );
          }
        }
      }

      const mySeat = live.find((s) => s.id === ctx.profileId);
      if (!mySeat) continue;

      const past = t.date < ctx.today;
      if (!recipe) {
        if (!past) conflicts.push({ table: t, reasons: ["recipe not in the shared bank"] });
        continue;
      }

      const reasons = recipeConflicts(recipe, ctx.diet, ctx.avoid, ctx.avoidRecipes);
      if (reasons.length > 0) {
        if (!past) conflicts.push({ table: t, reasons });
        continue; // no pin, no macros — never a backdoor around the screen
      }
      const key = slotKey;
      if (takenSlots.has(key)) {
        collisions.push(t); // my own entry wins; pinning my own meal = declining
        continue;
      }
      if (derivedSlots.has(key)) continue; // one derived pin per slot
      derivedSlots.add(key);

      const servings = clampServings(mySeat.servings);
      const mySolve =
        recipe.assembly === "plated" && !t.sameForEveryone && ctx.myTargets
          ? solveSeat({
              recipe,
              assembly: recipe.assembly,
              seat: /** @type {any} */ (mySeat),
              targets: ctx.myTargets,
              slotShare: slotShareFor(ctx.myTargets, t.slot),
            })
          : null;
      const qtr = mySolve ? Math.max(0.25, Math.round(mySolve.beta * 4) / 4) : 1;
      const groupScale =
        mySolve && mySolve.synthMode === "solved"
          ? {
              wholeGrains: qtr,
            }
          : null;
      const myTailor = t.tailor?.seats?.[ctx.profileId];
      const n = recipe.nutrition ?? {};
      const knownTotal =
        known.reduce((sum, s2) => sum + clampServings(s2.servings), 0) +
        clampGuests(t) +
        (leftoverServings.get(t.id) ?? 0);
      entries.push({
        id: `table-${t.id}`,
        table: t.id,
        date: t.date,
        slot: t.slot,
        // viewRecipeId: lets Cook view link to the recipe WITHOUT tripping
        // deriveShoppingList/dayTotals, which key on recipeId specifically —
        // a real recipeId here would make every guest shop the dish
        viewRecipeId: t.recipeId,
        // the cook needs the BATCH total at cook time, not just their portion
        // (a leftover night has no batch: the pot was cooked on its cook night)
        ...(cook && cook.id === ctx.profileId && !isLeftover ? { cookTotal: knownTotal } : {}),
        // a no-cook night says so on the plan, and names the pot it eats from
        ...(isLeftover
          ? {
              leftoverOf: t.leftoverOf,
              // the pot's own date, for the row ("leftovers of Tue")
              ...(tableById.get(String(t.leftoverOf))?.date
                ? { leftoverDate: tableById.get(String(t.leftoverOf))?.date }
                : {}),
            }
          : {}),
        .../** @type {any} */ (
          t.preparedOn ? { preparedOn: /** @type {any} */ (t).preparedOn } : {}
        ),
        ...(isLeftover && /** @type {any} */ (tableById.get(String(t.leftoverOf)))?.preparedOn
          ? {
              leftoverPrepared: /** @type {any} */ (tableById.get(String(t.leftoverOf))).preparedOn,
            }
          : {}),
        ...(() => {
          const head = isLeftover ? tableById.get(String(t.leftoverOf)) : t;
          const mode = /** @type {any} */ (head)?.proteinFresh;
          if (!head || (mode !== "once" && mode !== "daily")) return {};
          const nightDates = [
            head.date,
            ...[...tableById.values()]
              .filter((x) => /** @type {any} */ (x).leftoverOf === head.id)
              .map((x) => x.date),
          ].sort();
          const own =
            known.reduce((sum, s2) => sum + clampServings(s2.servings), 0) + clampGuests(t);
          const servingsCooked =
            mode === "daily" ? own : isLeftover ? 0 : own + (leftoverServings.get(t.id) ?? 0);
          return {
            proteinFresh: mode,
            freshNights: nightDates,
            freshMeat: servingsCooked > 0 ? freshMeatFor(recipe, servingsCooked) : [],
          };
        })(),
        ...(() => {
          const alongside = [...tableById.values()].find(
            (x) =>
              /** @type {any} */ (x).preparedOn === t.date &&
              x.slot === t.slot &&
              x.fromBrigade === t.fromBrigade &&
              x.id !== t.id,
          );
          const dish = alongside ? ctx.bankById?.get(alongside.recipeId) : undefined;
          // the batch's OWN cook travels with it, so this row never credits
          // the batch to tonight's cook when someone else makes it (P3d)
          const batchCook =
            alongside && ctx.profilesById ? cookOf(alongside, house, ctx.profilesById) : null;
          return alongside
            ? {
                batchAlongside: {
                  name: String(dish?.name ?? alongside.recipeId),
                  date: alongside.date,
                  ...(/** @type {any} */ (alongside).proteinFresh === "once" ||
                  /** @type {any} */ (alongside).proteinFresh === "daily"
                    ? {
                        proteinFresh: /** @type {any} */ (alongside).proteinFresh,
                        freshNights: [
                          alongside.date,
                          ...[...tableById.values()]
                            .filter((x) => /** @type {any} */ (x).leftoverOf === alongside.id)
                            .map((x) => x.date),
                        ].sort(),
                      }
                    : {}),
                  ...(batchCook
                    ? {
                        cookId: batchCook.id,
                        cookName: ctx.profilesById?.get(batchCook.id)?.name ?? batchCook.id,
                      }
                    : {}),
                },
              }
            : {};
        })(),
        // the table's own COOKED confirmation, so a past day can show the tick
        // (derived-only, stripped with the rest; dayEaten never reads table rows)
        ...(t.cookedAt ? { cookedAt: t.cookedAt } : {}),
        ...(() => {
          const src = isLeftover ? tableById.get(String(t.leftoverOf)) : undefined;
          const potCook = src && ctx.profilesById ? cookOf(src, house, ctx.profilesById) : null;
          const shown = potCook ?? cook;
          return shown
            ? {
                cookId: shown.id,
                cookName: ctx.profilesById?.get(shown.id)?.name ?? shown.id,
              }
            : {};
        })(),
        freeText: `🍽 ${t.name || recipe.name}`,
        servings,
        pinned: true,
        estCalories:
          myTailor && myTailor.estCalories > 0
            ? myTailor.estCalories
            : Math.round((n.calories ?? 0) * servings),
        estProtein:
          myTailor && myTailor.estProtein > 0
            ? myTailor.estProtein
            : Math.round((n.protein ?? 0) * servings),
        // my seat's AI plate-tailoring, if the table has been tailored —
        // view-only, stripped with the rest of the derived entry
        ...(myTailor ? { plate: myTailor.plate } : {}),
        ...(groupScale ? { groupScale } : {}),
      });
    }
  }
  return { entries, conflicts, collisions, cookExtras, allCookExtras };
}

/**
 * The ONE strip predicate (Engineer seam): derived table entries must never
 * reach plans/<week>.json. Property presence, not truthiness — an empty
 * @param {Record<string, any>[]} entries
 * @returns {Record<string, any>[]}
 */
export function stripTableEntries(entries) {
  return entries.filter((e) => !("table" in e));
}

/**
 * The view merge (Engineer seam): pure plan + derived entries, with any
 * unpinned/non-OUT own entry DISPLACED from a slot a table claims (the next
 * @param {import("./plan.js").Plan} plan
 * @param {Record<string, any>[]} tableEntries
 * @param {string[]} weekDates datesOfWeek(plan.week)
 * @param {string} [today] past days are NEVER displaced: a generate would
 *   set the displaced view aside as "past history", strip the table entry,
 *   and persist a hole where a real eaten meal used to be (Engineer gate)
 * @returns {{ plan: import("./plan.js").Plan, displaced: boolean }}
 */
export function mergeViewPlan(plan, tableEntries, weekDates, today) {
  const weekSet = new Set(weekDates);
  const inWeek = tableEntries.filter((e) => weekSet.has(e.date));
  if (inWeek.length === 0) return { plan, displaced: false };
  const claimed = new Set(inWeek.map((e) => `${e.date}|${e.slot}`));
  const kept = plan.entries.filter(
    (e) =>
      e.pinned ||
      e.out ||
      (today !== undefined && e.date < today) ||
      !claimed.has(`${e.date}|${e.slot}`),
  );
  return {
    plan: { ...plan, entries: /** @type {any} */ ([...kept, ...inWeek]) },
    displaced: kept.length !== plan.entries.length,
  };
}

/** @returns {string} unique-per-device table id */
const genId = () => crypto.randomUUID().slice(0, 8);

/**
 * Add a table; also prunes past-retention tables (the documented cleanup
 * point). Pure.
 * @param {HouseEvents} events
 * @param {{ name: string, date: string, slot: string, recipeId: string, seats: Seat[] }} t
 * @param {string} today
 * @returns {HouseEvents}
 */
export function addTable(events, t, today) {
  const cleaned = pruneTables(events, today);
  return {
    ...cleaned,
    tables: [
      ...cleaned.tables,
      {
        id: genId(),
        ...t,
        seats: t.seats.map((s) => ({ ...s, servings: clampServings(s.servings) })),
      },
    ],
  };
}

/**
 * @param {HouseEvents} events
 * @param {string} id
 * @param {string} today
 * @returns {HouseEvents}
 */
export function removeTable(events, id, today) {
  const cleaned = pruneTables(events, today);
  return { ...cleaned, tables: cleaned.tables.filter((t) => t.id !== id) };
}

/**
 * Edit YOUR OWN seat (servings and/or skipped status) — the one write a
 * non-creator makes, id-keyed so it merges cleanly (amendment 5). Pure.
 * @param {HouseEvents} events
 * @param {string} tableId
 * @param {string} profileId
 * @param {Partial<Seat>} patch
 * @param {string} [today] prunes past-retention tables like every CRUD write
 * @returns {HouseEvents}
 */
export function patchSeat(events, tableId, profileId, patch, today) {
  const clean = {
    ...(patch.servings != null ? { servings: clampServings(patch.servings), edited: true } : {}),
    ...(patch.status != null ? { status: patch.status } : {}),
  };
  const base = today ? pruneTables(events, today) : events;
  return {
    ...base,
    tables: base.tables.map((t) =>
      t.id === tableId
        ? {
            ...t,
            seats: t.seats.map((s) => (s.id === profileId ? { ...s, ...clean } : s)),
          }
        : t,
    ),
  };
}

/**
 * Claim (or release) a table's GROCERY BUY. buyerId names who volunteered to
 * shop the batch — "I'll buy this" — and only that profile's derived list
 * @param {HouseEvents} events
 * @param {string} tableId
 * @param {string | null} buyerId
 * @param {string} today prune anchor, like every other CRUD write
 * @returns {HouseEvents}
 */
export function setTableBuyer(events, tableId, buyerId, today) {
  const base = pruneTables(events, today);
  return {
    ...base,
    tables: base.tables.map((t) => {
      if (t.id !== tableId) return t;
      if (!buyerId) {
        const rest = { ...t };
        delete rest.buyerId;
        return rest;
      }
      return { ...t, buyerId };
    }),
  };
}

/**
 * "Everyone eats the same tonight" — the EXCEPTION, not the default (David,
 * 2026-08-10). Tailoring now runs automatically on every upcoming table,
 * @param {HouseEvents} events
 * @param {string} tableId
 * @param {boolean} same
 * @param {string} [today] prunes past-retention tables like every CRUD write
 * @returns {HouseEvents}
 */
export function setTableSameForEveryone(events, tableId, same, today) {
  const base = today ? pruneTables(events, today) : events;
  return {
    ...base,
    tables: base.tables.map((t) => {
      if (t.id !== tableId) return t;
      if (!same) {
        const rest = { ...t };
        delete rest.sameForEveryone;
        return rest;
      }
      const rest = /** @type {Record<string, any>} */ ({ ...t, sameForEveryone: true });
      delete rest.tailor;
      delete rest.pot;
      return /** @type {TableEvent} */ (rest);
    }),
  };
}

/**
 * Write (or clear, with null) a table's FROZEN POT string (spec §10). The
 * pot is the contract for money and buying; it freezes at buy-claim or at
 * @param {HouseEvents} events
 * @param {string} tableId
 * @param {string | null} potString
 * @param {string} today
 * @returns {HouseEvents}
 */
export function setTablePot(events, tableId, potString, today) {
  const base = pruneTables(events, today);
  return {
    ...base,
    tables: base.tables.map((t) => {
      if (t.id !== tableId) return t;
      if (!potString) {
        const rest = /** @type {Record<string, any>} */ ({ ...t });
        delete rest.pot;
        return /** @type {TableEvent} */ (rest);
      }
      return /** @type {TableEvent} */ ({ ...t, pot: potString });
    }),
  };
}

/**
 * Confirm a table's meal COOKED (per-person-plates-design §7.2): the serve
 * step's button writes this, and it is the only honest adoption signal the
 * @param {HouseEvents} events
 * @param {string} tableId
 * @param {string} dateIso local YYYY-MM-DD of the confirmation
 * @param {string} today prune anchor, like every other CRUD write
 * @returns {HouseEvents}
 */
export function setTableCooked(events, tableId, dateIso, today) {
  const base = pruneTables(events, today);
  return {
    ...base,
    tables: base.tables.map((t) =>
      t.id === tableId && !t.cookedAt ? { ...t, cookedAt: dateIso } : t,
    ),
  };
}

/**
 * Take a table's COOKED confirmation back (David, 2026-11-12: "i clicked eat
 * it for a meal that i didnt eat and i cannot unclick it"). A mis-tap is not
 * @param {HouseEvents} events
 * @param {string} tableId
 * @param {string} today prune anchor, like every other CRUD write
 * @returns {HouseEvents}
 */
export function unsetTableCooked(events, tableId, today) {
  const base = pruneTables(events, today);
  return {
    ...base,
    tables: base.tables.map((t) =>
      t.id === tableId && t.cookedAt
        ? /** @type {TableEvent} */ ((({ cookedAt: _gone, ...rest }) => rest)(t))
        : t,
    ),
  };
}

/**
 * Name (or clear) the table's head — the ONE person whose plate decisions
 * win for this table (per-person-plates-design §9). Written ONLY by a
 * @param {HouseEvents} events
 * @param {string} tableId
 * @param {string | null} headId null = clear, fall back to the default chain
 * @param {string} today prune anchor, like every other CRUD write
 * @returns {HouseEvents}
 */
/**
 * Bounded guest count for a table: whole plates, 0..10. A poisoned guests
 * field must not flood the buy (same F2-class bound as seats).
 * @param {TableEvent | Record<string, any>} t
 * @returns {number}
 */
export function clampGuests(t) {
  const g = Number(/** @type {any} */ (t).guests);
  return Number.isFinite(g) ? Math.min(10, Math.max(0, Math.round(g))) : 0;
}

/**
 * THE GUEST DEFAULT PROFILE (canon P8: "'Friday it is us plus two' is the
 * same pot with two extra plates on a sensible default profile, not a
 */
export const GUEST_TARGETS = Object.freeze({
  phase: "recomp",
  mealSlots: ["breakfast", "lunch", "dinner"],
  macros: { calories: 2000, protein: 90 },
});

/**
 * A table's guests as SEATS, so they get plates like everyone else.
 * @param {TableEvent | Record<string, any>} t
 * @returns {{ id: string, servings: number, guest: true, name: string }[]}
 */
export function guestSeats(t) {
  const n = clampGuests(t);
  return Array.from({ length: n }, (_, i) => ({
    id: `guest-${String(i + 1).padStart(2, "0")}`,
    // one recipe serving each, before the solve tailors it. A guest plate is
    // an ordinary plate; it is not a smaller or a politer one.
    servings: 1,
    guest: /** @type {const} */ (true),
    name: n === 1 ? "Guest" : `Guest ${i + 1}`,
  }));
}

/**
 * Set the table's guest plates (7.4, canon P8: "Friday it is us plus two" is
 * the same pot with two extra plates, not a special event). 0 clears.
 * @param {HouseEvents} events
 * @param {string} tableId
 * @param {number} guests
 * @param {string} today prune anchor, like every other CRUD write
 * @returns {HouseEvents}
 */
export function setTableGuests(events, tableId, guests, today) {
  const base = pruneTables(events, today);
  const g = Math.min(10, Math.max(0, Math.round(Number(guests) || 0)));
  return {
    ...base,
    tables: base.tables.map((t) => {
      if (t.id !== tableId) return t;
      if (g === 0) {
        const rest = { ...t };
        delete (/** @type {any} */ (rest).guests);
        return rest;
      }
      return { ...t, guests: g };
    }),
  };
}

/**
 * Name the table's head (spec §9/B5: written only by a human tap). Pure.
 * @param {HouseEvents} events
 * @param {string} tableId
 * @param {string | null} headId null = clear, fall back to the default chain
 * @param {string} today prune anchor
 * @returns {HouseEvents}
 */
export function setTableHead(events, tableId, headId, today) {
  const base = pruneTables(events, today);
  return {
    ...base,
    tables: base.tables.map((t) => {
      if (t.id !== tableId) return t;
      if (headId === null) {
        const rest = { ...t };
        delete rest.headId;
        return rest;
      }
      return { ...t, headId };
    }),
  };
}

/**
 * Who sets this table (spec §9 resolution chain): the tapped head if they
 * are seated and present, else the effective cook, else the first present
 * @param {TableEvent} t
 * @param {Record<string, any>[]} profilesOrder profiles.json order
 * @returns {string | null}
 */
export function resolveHead(t, profilesOrder) {
  const seated = new Set((t.seats ?? []).map((s) => s.id));
  const head = t.headId;
  if (typeof head === "string" && seated.has(head)) return head;
  if (t.cookId && seated.has(t.cookId)) return t.cookId;
  for (const p of profilesOrder) if (seated.has(p.id)) return p.id;
  return null;
}

/**
 * Attach (or replace) a table's AI plate-tailoring result. Whitelisted like
 * patchSeat: only the known keys land in the file. Pure.
 * @param {HouseEvents} events
 * @param {string} tableId
 * @param {{ at: string, seats: Record<string, { plate: string[], estCalories: number, estProtein: number }>, cook: string[] }} tailor
 * @param {string} today prunes past-retention tables like every CRUD write
 * @returns {HouseEvents}
 */
export function setTableTailor(events, tableId, tailor, today) {
  const clean = {
    at: typeof tailor.at === "string" ? tailor.at : "",
    seats: tailor.seats && typeof tailor.seats === "object" ? tailor.seats : {},
    cook: Array.isArray(tailor.cook) ? tailor.cook : [],
  };
  const base = pruneTables(events, today);
  return {
    ...base,
    tables: base.tables.map((t) => (t.id === tableId ? { ...t, tailor: clean } : t)),
  };
}

/** Rough share of a day each slot carries, before a member's own slots
 * renormalize it. Exported since 2026-08-30: the day composer budgets a
 * subset-brigade (say, dinner-only) at the planned slots' share of the day
 * with the SAME weights, so the two sizings can never disagree. */
export const SLOT_WEIGHT = { breakfast: 1, lunch: 1.15, dinner: 1.3, smoothie: 0.7, snack: 0.5 };

/**
 * MUFFIN FIRST (David, 11/6: "i love muffin and think it should be maximized
 * for protein and calories too. cause it is perfect to keep in my bag... i
 * @param {{ snackFirst?: boolean } | null | undefined} brigade
 * @returns {Record<string, number>}
 */
export function slotWeightsFor(brigade) {
  return brigade?.snackFirst === true ? { ...SLOT_WEIGHT, snack: 1, breakfast: 0.6 } : SLOT_WEIGHT;
}

/** Brigade portions are tighter than hand-set table portions. */
export const BRIGADE_SERVINGS_MAX = 3;

/**
 * How many servings of `recipe` this member eats at `slot`, from their own
 * targets. This is the "same meal, different plates" rule: one pot, and
 * @param {Record<string, any> | undefined} targets that member's targets.json
 * @param {string} slot
 * @param {Record<string, any>} recipe
 * @returns {number}
 */
export function seatServingsFor(targets, slot, recipe) {
  const raw = seatServingsRaw(targets, slot, recipe);
  if (raw === null) return 1;
  const quarters = Math.round(raw * 4) / 4;
  return Math.min(BRIGADE_SERVINGS_MAX, Math.max(SERVINGS_MIN, quarters));
}

/**
 * The RAW, unrounded, unclamped appetite ratio (sigma, per-person-plates
 * spec 4.3): the solve's target side divides by THIS so it is never asked
 * @param {Record<string, any> | undefined} targets
 * @param {string} slot
 * @param {Record<string, any>} recipe
 * @param {Record<string, number>} [weights] slot weights (slotWeightsFor the rule)
 * @returns {number | null}
 */
export function seatServingsRaw(targets, slot, recipe, weights = SLOT_WEIGHT) {
  const perServing = recipe?.nutrition?.calories ?? 0;
  const dayCalories = targets?.macros?.calories ?? 0;
  if (perServing <= 0 || dayCalories <= 0) return null;
  const slots =
    Array.isArray(targets?.mealSlots) && targets.mealSlots.length > 0
      ? targets.mealSlots
      : ["breakfast", "lunch", "dinner"];
  const weightOf = (/** @type {string} */ s) => /** @type {Record<string, number>} */ (weights)[s] ?? 1;
  const total = slots.reduce((sum, /** @type {string} */ s) => sum + weightOf(s), 0);
  if (total <= 0) return null;
  const slotCalories = dayCalories * (weightOf(slot) / total);
  return slotCalories / perServing;
}

/**
 * The slot's share of a member's day (same weights seatServingsFor uses),
 * exported so the solve derives the calorie and protein targets from the
 * @param {Record<string, any> | undefined} targets
 * @param {string} slot
 * @returns {number}
 */
export function slotShareFor(targets, slot) {
  const slots =
    Array.isArray(targets?.mealSlots) && targets.mealSlots.length > 0
      ? targets.mealSlots
      : ["breakfast", "lunch", "dinner"];
  const weightOf = (/** @type {string} */ s) =>
    SLOT_WEIGHT[/** @type {keyof typeof SLOT_WEIGHT} */ (s)] ?? 1;
  const total = slots.reduce((sum, /** @type {string} */ s) => sum + weightOf(s), 0);
  if (total <= 0) return 0;
  return weightOf(slot) / total;
}

/**
 * May this person be seated on this dish? The allergy and diet screen for a
 * seat added by hand (People > add to a dinner). Fails CLOSED (Tribunal Red
 * @param {Record<string, any> | null | undefined} recipe
 * @param {Record<string, any> | null | undefined} targets
 * @returns {string[]} reasons not to seat them; empty = safe
 */
export function seatScreen(recipe, targets) {
  if (!recipe) return ["the dish could not be found"];
  if (!targets) return ["their profile could not be read"];
  return recipeConflicts(recipe, targets.diet, targets.avoidIngredients, targets.avoidRecipes);
}

/**
 * USE IT THIS WEEK (David, 2026-10-18: "a nice platform where I could just
 * give you the link to the recipe online and you generate a recipe that
 * @param {HouseEvents} events
 * @param {string} tableId
 * @param {Record<string, any>} recipe
 * @param {Map<string, Record<string, any> | null>} targetsById each seated person's targets, null when unreadable
 * @param {(id: string) => string} nameOf
 * @returns {{ events: HouseEvents } | { refused: string[] }}
 */
export function useRecipeOnTable(events, tableId, recipe, targetsById, nameOf) {
  const t = (events?.tables ?? []).find((x) => x.id === tableId);
  if (!t) return { refused: ["there is no shared dinner that night"] };
  if (t.cookedAt) return { refused: ["that dinner is already cooked"] };
  if (t.leftoverOf) return { refused: ["that night eats another night's pot; pick the night it is cooked"] };
  // a frozen pot is bought food: swapping it orphans the groceries
  if (t.pot) return { refused: ["its food is already bought"] };
  const fed = (events.tables ?? []).filter((x) => x.leftoverOf === tableId && !x.cookedAt);
  /** @type {string[]} */
  const refused = [];
  const madeOn = /** @type {any} */ (t).preparedOn ?? t.date;
  const lastNight = [t.date, ...fed.map((x) => x.date)].sort().pop() ?? t.date;
  const needDays = Math.round(
    (Date.parse(`${lastNight}T12:00:00`) - Date.parse(`${madeOn}T12:00:00`)) / 86400000,
  );
  const keeps = Number(recipe?.safeDays) > 0 ? Number(recipe.safeDays) : 3;
  if (needDays > keeps)
    refused.push(
      `${String(recipe?.name ?? recipe?.id)} keeps ${keeps} day${keeps === 1 ? "" : "s"}, and this pot is eaten for ${needDays} days after it is made. Pick a dish that keeps, or set it on a night closer to when it is eaten`,
    );
  const screened = new Set();
  for (const table of [t, ...fed]) {
    for (const seat of table.seats ?? []) {
      if (/** @type {any} */ (seat).status === "skipped" || screened.has(seat.id)) continue;
      screened.add(seat.id);
      const no = seatScreen(recipe, targetsById.get(seat.id) ?? null);
      if (no.length > 0) refused.push(`${nameOf(seat.id)}: ${no.join(", ")}`);
    }
  }
  if (refused.length > 0) return { refused };
  const fedIds = new Set(fed.map((x) => x.id));
  return {
    events: {
      ...events,
      tables: events.tables.map((x) => {
        if (x.id !== tableId && !fedIds.has(x.id)) return x;
        /** @type {Record<string, any>} */
        const next = { ...x, recipeId: String(recipe.id), ...(x.id === tableId ? { pinned: true } : {}) };
        delete next.pot;
        delete next.tailor;
        return /** @type {TableEvent} */ (next);
      }),
    },
  };
}

/** what the plate screen says when a person's targets could not be read */
export const PROFILE_UNREAD = "their profile could not be read";

/**
 * THE PLATE SCREEN, one predicate (Tribunal Red Team 2026-10-16; 2.0, I-08).
 * Why one person cannot eat one dish: their diet, their avoid terms (allergy
 * @param {Record<string, any>} meal
 * @param {any} targets the person's targets; null or undefined = not read
 * @returns {string[]} the reasons; empty = they can eat it
 */
export function plateRefusal(meal, targets) {
  return targets
    ? recipeConflicts(meal, targets.diet, targets.avoidIngredients, targets.avoidRecipes)
    : [PROFILE_UNREAD];
}

/**
 * ONE NAMED RECIPE AGAINST EVERYONE IN THE RULE (post-mortem 5, 10/18: the
 * oats used peanut butter, a housemate has a peanut allergy, and nothing said
 * @param {Record<string, any>} recipe
 * @param {{ id: string, name: string, targets: any }[]} seated
 * @returns {{ blocked: string[], unchecked: string[] }}
 */
export function ruleRecipeCheck(recipe, seated) {
  /** @type {string[]} */
  const blocked = [];
  /** @type {string[]} */
  const unchecked = [];
  for (const s of seated) {
    if (!s.targets) {
      unchecked.push(s.name);
      continue;
    }
    const no = plateRefusal(recipe, s.targets);
    if (no.length === 0) continue;
    const short = no.map((r) =>
      r.startsWith("contains ")
        ? r.slice("contains ".length)
        : r === "on their never-again list"
          ? "never again"
          : r,
    );
    blocked.push(`${s.name}: ${short.join(", ")}`);
  }
  return { blocked, unchecked };
}

/**
 * The plain line under a slot's named recipes (2.0, I-08). One usable dish
 * left means that dish every day, and it says so ("Overnight oats every day:
 * @param {string[]} chosen the named recipe ids
 * @param {(id: string) => Record<string, any> | undefined} recipeOf
 * @param {(r: Record<string, any>) => { blocked: string[], unchecked: string[] }} checkOf
 * @returns {string} "" when there is nothing to say
 */
export function namedSlotLine(chosen, recipeOf, checkOf) {
  if (chosen.length === 0) return "";
  const checks = chosen
    .map(recipeOf)
    .filter((r) => r != null)
    .map((r) => ({ r: /** @type {Record<string, any>} */ (r), c: checkOf(/** @type {any} */ (r)) }));
  const usable = checks.filter(({ c }) => c.blocked.length === 0 && c.unchecked.length === 0);
  const waiting = checks.some(({ c }) => c.blocked.length === 0 && c.unchecked.length > 0);
  const only = usable[0]?.r;
  if (usable.length === 1 && only) {
    return `${String(only.name ?? only.id)} every day: add another to vary it.${waiting ? " Some picks are not checked yet." : ""}`;
  }
  if (usable.length === 0) {
    return waiting
      ? "Not checked yet: a profile at the table could not be read, so these picks are not counted. Check signal and reopen."
      : "None of these passes everyone at the table, so SET MY WEEK uses all your recipes. Pick others, or leave it.";
  }
  return waiting ? "Some picks are not checked yet: a profile at the table could not be read." : "";
}

/**
 * SUNDAY'S DINNER IS THE BATCH (David, 2026-10-18, post-mortem P3a; 2.0,
 * I-14): one Sunday pot, eaten Mon to Thu, no second dish cooked beside it.
 * @param {Partial<Brigade> | null | undefined} b
 * @returns {boolean}
 */
export function sundayBatchOn(b) {
  return /** @type {any} */ (b)?.sundayBatch !== false;
}

/**
 * SUNDAY COOKS TWO POTS (David, 2026-10-25): meal A is Sunday's dinner and
 * Monday's leftovers; meal B is prepped Sunday, everything but the meat, and
 * @param {Partial<Brigade> | null | undefined} b
 * @returns {boolean}
 */
export function sundayTwoPotsOn(b) {
  return sundayBatchOn(b) && /** @type {any} */ (b)?.sundayTwoPots !== false;
}

/**
 * The nights Sunday's two pots feed: A eats Sunday plus the first night after
 * it, B the rest up to Thursday (day 4 from Sunday, the leftovers limit),
 * @param {number[] | undefined} cookDays
 * @returns {{ a: number[], b: number[] } | null}
 */
export function twoPotSplit(cookDays) {
  const cooks = new Set((cookDays ?? []).map(Number));
  if (!cooks.has(0)) return null;
  /** @type {number[]} */
  const fed = [];
  for (let d = 1; d <= 4 && !cooks.has(d); d++) fed.push(d);
  return fed.length >= 3 ? { a: fed.slice(0, 1), b: fed.slice(1) } : null;
}

/**
 * The `batches` a kitchen-rule SAVE writes (Tribunal Final Gate 1.95,
 * Engineer). A save is not a reason to change his saved Sunday pot: a rule
 * @param {{ sundayBatch: boolean, kept?: { cookDay: number, feeds: number[] }[], slots: string[], cookDays: number[] }} form
 *   `kept` = the rule's saved batches, carried only when it opened ON;
 *   `slots` and `cookDays` = the rule as this save writes it
 * @param {number[]} feeds the ticked Sunday-batch nights, already cleaned
 * @returns {{ cookDay: number, feeds: number[] }[] | undefined}
 */
export function batchesOnSave(form, feeds) {
  const sundayPot =
    form.slots.includes("dinner") &&
    form.cookDays.includes(0) &&
    ![0, 1, 2, 3, 4, 5, 6].every((d) => form.cookDays.includes(d));
  if (!sundayPot) return undefined;
  if (form.sundayBatch) return Array.isArray(form.kept) && form.kept.length > 0 ? form.kept : undefined;
  return feeds.length > 0 ? [{ cookDay: 0, feeds }] : undefined;
}

/**
 * Recipes every member of the brigade can eat: the INTERSECTION of their
 * screens, never the union. This is what makes "we all eat the same meal"
 * @param {Map<string, any>} bankById
 * @param {{ id: string, diet?: string, avoid?: string[], avoidRecipes?: string[], slotAvoid?: Record<string, string[]>, breakfastStyle?: string, snackPortable?: boolean, dinnerAnchor?: boolean }[]} members
 * @param {string} slot
 * @returns {Record<string, any>[]} eligible recipes, id-sorted for determinism
 */
export function brigadePool(bankById, members, slot) {
  const out = [];
  const slotTerms = members
    .flatMap((m) => m.slotAvoid?.[slot] ?? [])
    .map((t) => String(t).toLowerCase())
    .filter(Boolean);
  // grab-and-go mornings: tag lists lie (the pancakes carry meal-prep tags
  // and still need a griddle at 7am), so the screen keys on EFFORT — the
  // field that states what the eater actually does at eating time
  const noCookBreakfast =
    slot === "breakfast" && members.some((m) => m.breakfastStyle === "grab-and-go");
  const portableSnack = slot === "snack" && members.some((m) => m.snackPortable);
  const anchoredDinner = slot === "dinner" && members.some((m) => m.dinnerAnchor);
  /** @type {Record<string, any>[]} */
  const nonPortable = [];
  for (const recipe of bankById.values()) {
    if (recipe.mealType && recipe.mealType !== slot) continue;
    if ((recipe.nutrition?.calories ?? 0) <= 0) continue;
    if (!autoPlanEligible(recipe)) continue;
    // a recipe any member has banned outright (targets.avoidRecipes) never
    // reaches the shared pot — intersection, same as the diet screens
    if (members.some((m) => (m.avoidRecipes ?? []).includes(recipe.id))) continue;
    if (noCookBreakfast && recipe.effort !== "assembly" && recipe.effort !== "assemble") continue;
    if (anchoredDinner && (recipe.tags ?? []).includes("carb-forward")) continue;
    if (
      slotTerms.length > 0 &&
      (recipe.ingredients ?? []).some(
        (/** @type {any} */ ing) =>
          !ing.optional &&
          slotTerms.some((t) =>
            String(ing.food ?? "")
              .toLowerCase()
              .includes(t),
          ),
      )
    )
      continue;
    if (members.every((m) => recipeConflicts(recipe, m.diet, m.avoid).length === 0)) {
      if (portableSnack && recipe.portable !== true) nonPortable.push(recipe);
      else out.push(recipe);
    }
  }
  const pool = out.length > 0 ? out : nonPortable;
  return pool.sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

/**
 * The deterministic id of one materialized brigade meal.
 * @param {string} brigadeId @param {string} date @param {string} slot
 */
export const brigadeTableId = (brigadeId, date, slot) => `b-${brigadeId}-${date}-${slot}`;

/**
 * Add a brigade. Rejects anything validBrigade would drop, so a bad one can
 * never reach the file in the first place.
 * @param {HouseEvents} events
 * @param {Omit<Brigade, "id">} b
 * @param {string} today
 * @returns {HouseEvents}
 */
export function addBrigade(events, b, today) {
  // id is stamped LAST: the caller never supplies one, and spreading their
  // object over a generated id would let a stray `id: undefined` blank it
  const brigade = { ...b, id: genId() };
  if (!validBrigade(brigade)) return events;
  const cleaned = pruneTables(events, today);
  return { ...cleaned, brigades: [...(cleaned.brigades ?? []), brigade] };
}

/**
 * Remove a brigade AND every future table it materialized. Past meals stay:
 * they already happened, and the money ledger is entitled to them.
 * @param {HouseEvents} events
 * @param {string} id
 * @param {string} today
 * @returns {HouseEvents}
 */
export function removeBrigade(events, id, today) {
  const cleaned = pruneTables(events, today);
  return {
    ...cleaned,
    brigades: (cleaned.brigades ?? []).filter((b) => b.id !== id),
    tables: cleaned.tables.filter((t) => !(t.fromBrigade === id && t.date >= today)),
  };
}

/**
 * Change a standing brigade IN PLACE, keeping its id, so the tables it
 * already materialized stay its own and the next SET THIS WEEK reshapes
 * @param {HouseEvents} events
 * @param {string} id
 * @param {Partial<Omit<Brigade, "id">>} patch
 * @param {string} today
 * @returns {HouseEvents}
 */
export function updateBrigade(events, id, patch, today) {
  const cleaned = pruneTables(events, today);
  const cur = (cleaned.brigades ?? []).find((b) => b.id === id);
  if (!cur) return cleaned;
  /** @type {Record<string, any>} */
  const next = { ...cur, ...patch, id };
  // an explicit undefined in the patch REMOVES the field (absent = default,
  // per SCHEMAS conventions) rather than writing `undefined` into JSON
  for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
  if (!validBrigade(next)) return cleaned;
  return {
    ...cleaned,
    brigades: (cleaned.brigades ?? []).map((b) =>
      b.id === id ? /** @type {Brigade} */ (next) : b,
    ),
    tables: cleaned.tables.filter(
      (t) =>
        !(
          t.fromBrigade === id &&
          t.date >= today &&
          breakOn(next, t.date) &&
          !t.cookedAt &&
          !(/** @type {any} */ (t).pinned) &&
          !t.pot &&
          (t.seats ?? []).every((s) => next.memberIds.includes(s.id))
        ),
    ),
  };
}

/**
 * Seat one more PERSON at a table (a guest with a profile, canon P8, David
 * 2026-09-05: "add people to certain days... see how much more food we need
 * @param {HouseEvents} events
 * @param {string} tableId
 * @param {Seat} seat
 * @param {string} today
 * @returns {HouseEvents}
 */
export function addSeat(events, tableId, seat, today) {
  const base = pruneTables(events, today);
  return {
    ...base,
    tables: base.tables.map((t) => {
      if (t.id !== tableId) return t;
      if ((t.seats ?? []).some((s) => s.id === seat.id)) return t;
      return {
        ...t,
        seats: [...(t.seats ?? []), { ...seat, servings: clampServings(seat.servings) }],
      };
    }),
  };
}

/**
 * SEAT A GUEST ON ONE DAY, and say what happened in plain words (Mise 2.0,
 * D-01; David's live guest test, Sun 10/18 about 10 pm: a guest signed up,
 * @param {HouseEvents} events
 * @param {string} brigadeId
 * @param {string} date
 * @param {string[]} slots
 * @param {{ id: string, name: string }} guest
 * @param {Record<string, any> | null} targets null when they could not be read
 * @param {Map<string, Record<string, any>>} bank
 * @param {{ today: string, bankLoading?: boolean }} ctx
 * @returns {{ events: HouseEvents | null, note: string, retry: boolean }}
 */
export function seatGuestOnDay(events, brigadeId, date, slots, guest, targets, bank, ctx) {
  const { today } = ctx;
  const who = guest.name || guest.id;
  const dayName = (/** @type {string} */ iso) => {
    const [y, m, d] = iso.split("-").map(Number);
    return new Date(y ?? 0, (m ?? 1) - 1, d ?? 1).toLocaleDateString("en-US", { weekday: "long" });
  };
  const weekday = dayName(date);
  const mealOf = (/** @type {string} */ slot) => {
    const full = (SLOT_META[slot]?.full ?? slot).toLowerCase();
    return date === today && slot === "dinner" ? "tonight's dinner" : `${weekday}'s ${full}`;
  };
  const tables = slots
    .map((slot) => ({ slot, t: events.tables.find((x) => x.id === brigadeTableId(brigadeId, date, slot)) }))
    .filter((x) => x.t);
  if (tables.length === 0)
    return {
      events: null,
      note: "No shared meal is set for that day yet. SET MY WEEK on Plan first.",
      retry: false,
    };
  const open = tables.filter(({ t }) => !(t?.seats ?? []).some((s) => s.id === guest.id));
  if (open.length === 0)
    return {
      events: null,
      note: `${who} is already at ${tables.map(({ slot }) => mealOf(slot)).join(" and ")}.`,
      retry: false,
    };
  if (!targets)
    return {
      events: null,
      note:
        `${who} was not added to ${open.map(({ slot }) => mealOf(slot)).join(" and ")}: ` +
        `${who}'s profile could not be read on this phone just now, so the allergy check ` +
        "could not run. Nothing was changed. Check the phone has signal, then TRY AGAIN.",
      retry: true,
    };
  let next = events;
  /** @type {{ slot: string, name: string, kcal: number, madeOn?: string, bought: boolean }[]} */
  const added = [];
  /** @type {string[]} */
  const refused = [];
  let loading = false;
  for (const { slot, t } of open) {
    const table = /** @type {TableEvent} */ (t);
    const recipe = bank.get(table.recipeId);
    if (!recipe && ctx.bankLoading) {
      loading = true;
      refused.push(`${mealOf(slot)} (the recipes are still loading on this phone)`);
      continue;
    }
    const no = seatScreen(recipe, targets);
    if (no.length > 0) {
      // NAME THE ALLERGEN (shrike item 20, 10/25): "Japanese Chicken Curry
      // has curry roux, which has dairy (Sunday's dinner)"
      const dish = String(recipe?.name ?? table.recipeId);
      const why = no
        .map((r) => {
          const food = r.replace(/^contains /, "");
          if (food === r) return r;
          const fam = allergenFamilyOf(food, targets.avoidIngredients);
          return fam && fam !== food ? `${food}, which has ${fam}` : food;
        })
        .join("; ");
      refused.push(
        no.every((r) => r.startsWith("contains "))
          ? `${dish} has ${why} (${mealOf(slot)})`
          : `${mealOf(slot)} (${dish}: ${why})`,
      );
      continue;
    }
    const servings = seatServingsFor(targets, slot, /** @type {Record<string, any>} */ (recipe));
    next = addSeat(next, table.id, { id: guest.id, servings }, today);
    const source = table.leftoverOf ? events.tables.find((x) => x.id === table.leftoverOf) : table;
    const madeOn = source?.preparedOn ?? source?.date ?? table.date;
    added.push({
      slot,
      name: recipe?.name ?? table.recipeId,
      kcal: Math.round((recipe?.nutrition?.calories ?? 0) * servings),
      ...(source?.cookedAt || madeOn < today ? { madeOn } : {}),
      // a frozen pot is bought food: the list does not grow for them
      bought: Boolean(source?.pot),
    });
  }
  if (added.length === 0)
    return {
      events: null,
      note: `${who} was not added: ${refused.join("; ")}.${loading ? " Nothing was changed. TRY AGAIN in a moment." : ""}`,
      retry: loading,
    };
  const what = added
    .map((a) => `${mealOf(a.slot)} (${a.name}, about ${a.kcal} kcal)`)
    .join(", ");
  const made = added.filter((a) => a.madeOn);
  const bought = added.filter((a) => !a.madeOn && a.bought);
  const potLine =
    made.length === added.length
      ? `That pot was already made ${[...new Set(made.map((a) => dayName(/** @type {string} */ (a.madeOn))))].join(", ")}, so ${who}'s plate comes out of what is there; check there is enough.`
      : bought.length + made.length === added.length
        ? `Its food is already bought, so the list does not grow; check there is enough for one more plate.`
        : `The cook's pot and the list grow by ${who}'s plate.${made.length > 0 ? ` Already made, so not growing: ${made.map((a) => a.name).join(", ")}.` : ""}`;
  return {
    events: next,
    note: `${who} joins ${what}. ${potLine}${refused.length > 0 ? ` Not added to ${refused.join("; ")}.` : ""}`,
    retry: false,
  };
}

/**
 * Take a person off a table. Pure.
 * @param {HouseEvents} events
 * @param {string} tableId
 * @param {string} profileId
 * @param {string} today
 * @returns {HouseEvents}
 */
export function removeSeat(events, tableId, profileId, today) {
  const base = pruneTables(events, today);
  return {
    ...base,
    tables: base.tables.map((t) =>
      t.id === tableId ? { ...t, seats: (t.seats ?? []).filter((s) => s.id !== profileId) } : t,
    ),
  };
}

/**
 * Drop tables past the retention window. Called by every CRUD write.
 * @param {HouseEvents} events
 * @param {string} today
 * @returns {HouseEvents}
 */
export function pruneTables(events, today) {
  const horizon = new Date(`${today}T12:00:00`);
  horizon.setDate(horizon.getDate() - RETAIN_PAST_DAYS);
  return {
    ...events,
    // malformed dates are pruned too: derivation skips them anyway, they
    // would only accumulate as permanent file residue
    tables: events.tables.filter(
      (t) =>
        typeof t.date === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(t.date) &&
        !Number.isNaN(+new Date(`${t.date}T12:00:00`)) &&
        new Date(`${t.date}T12:00:00`) >= horizon,
    ),
  };
}
