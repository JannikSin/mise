import { LIVE_VERSION, PALETTE } from "../lib/release.js";
import { weekSwapLine } from "../lib/swaps.js";
import { html } from "htm/preact";
import { useRef, useState } from "preact/hooks";
import { targetsSanity } from "../lib/targets.js";
import { mealBLines, mealBSundayLines } from "../lib/cadence.js";
import {
  ateBannerDay,
  cookLine,
  dayAte,
  isFreeTextMeal,
  datesOfWeek,
  dayTotals,
  entriesAt,
  entryNutrition,
  outEntryAt,
  recipesById,
  sameDishEveryDay,
  SLOT_KEYS,
  SLOT_META,
} from "../lib/plan.js";
import { parseLocalIso } from "../lib/dates.js";
import { brigadeCovers as ruleCovers, sundayPrepLine, sundayPrepMinutes } from "../lib/tables.js";
import { isPerBowl } from "../lib/portions.js";
import { manifestDrifted, manifestLines } from "../lib/manifest.js";
import { CookBlocks } from "./cook-blocks.js";
import { brigadeRunLines } from "./brigade-lines.js";
import { rotateComponents, rotates } from "../lib/rotate.js";
import { isParked } from "../lib/parked.js";

/** days answered NOT ALL on the "Did you eat everything" banner, this app session only */
const ateBannerSkipped = /** @type {Set<string>} */ (new Set());

/**
 * TODAY'S TOPPINGS on the plan row (David, 2026-09-06: "each day just has
 * different ingredients"). A rotating recipe (the yogurt bowl) keeps its
 * @param {Record<string, any> | null | undefined} recipe
 * @param {string} date
 * @returns {string}
 */
function toppingsLine(recipe, date) {
  if (!rotates(recipe)) return "";
  const chosen = rotateComponents(/** @type {any} */ (recipe).rotation, date);
  return chosen.rotated.map((c) => c.food).join(" · ");
}

/** "2026-09-08" as "Tue", for the who-cooks chip */
const weekdayShort = (/** @type {string} */ iso) =>
  parseLocalIso(iso).toLocaleDateString([], { weekday: "short" });

const SLOTS = SLOT_KEYS.map((key) => ({ key, ...(SLOT_META[key] ?? { label: key, full: key }) }));

/**
 * A row's numbers, the same ones its day adds up (entryNutrition): a shared
 * meal shows his own plate, a solo one its portion (2026-11-26, 2026-11-30).
 * @param {import("../lib/plan.js").PlanEntry} entry
 * @param {any} recipe
 */
function rowNumbers(entry, recipe) {
  const n = entryNutrition(entry, recipe);
  const hasEst = entry.estCalories != null || entry.estProtein != null;
  if (n?.est && hasEst) return `~${Math.round(n.calories)} · ${Math.round(n.protein)}P`;
  if (!recipe?.nutrition) return "";
  const per = `${recipe.nutrition?.calories} · ${recipe.nutrition?.protein}P`;
  return entry.recipeId && entry.servings !== 1 ? `${entry.servings} × ${per}` : per;
}

/**
 * @param {string} isoDate
 */
function monthDay(isoDate) {
  return parseLocalIso(isoDate).toLocaleDateString([], {
    month: "short",
    day: "numeric",
  });
}

/**
 * SUNDAY'S POT, said on Sunday's row (shrike 2026-10-25): which nights the pot
 * cooked on this row feeds, for how many, and the nights of the second dish
 * @param {Record<string, any>} entry
 * @param {Record<string, any>[]} entries the week's plan entries
 * @param {{ id: string, seats?: { status?: string }[], guests?: number }[]} tables the brigade's tables
 * @param {(iso: string) => string} dayName
 * @returns {string[]}
 */
function potLines(entry, entries, tables, dayName) {
  if (!entry.table || entry.leftoverOf) return [];
  const nights = [
    entry.date,
    ...entries.filter((e) => e.leftoverOf === entry.table).map((e) => e.date),
  ].sort();
  if (nights.length < 2) return [];
  const list = (/** @type {string[]} */ ds) => {
    const names = ds.map((d) => dayName(d));
    return names.length > 1
      ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
      : (names[0] ?? "");
  };
  const t = tables.find((x) => x.id === entry.table);
  const seats = (t?.seats ?? []).filter((s) => s.status !== "skipped").length + (Number(t?.guests) || 0);
  const bNights = entry.batchAlongside?.freshNights;
  return [
    `Makes ${list(nights)} dinners${seats > 0 ? ` for ${seats}` : ""}.${
      Array.isArray(bNights) && bNights.length > 1
        ? ` The second dish is for ${list(bNights)}.`
        : ""
    }`,
  ];
}

/**
 * The weekly plan (blueprint §6.3), rebuilt 2026-07-27 around what David
 * actually does with it.
 * @param {{
 *   recipes: Record<string, any>[],
 *   identityRecipes?: Record<string, any>[],
 *   plan: import("../lib/plan.js").Plan,
 *   targets: Record<string, any> | null,
 *   poolReport: { counts: Record<string, number>, warnings: string[] } | null,
 *   weekId: string,
 *   todayIso: string,
 *   onWeek: (delta: number) => void,
 *   onSwitch: (id: string) => void,
 *   onPickMeal?: (date: string, slot: string, recipeId: string) => void,
 *   onSizeDay?: (date: string) => void,
 *   onOpen: (entry: Record<string, any>) => void,
 *   onCooked?: (entry: Record<string, any>) => void,
 *   onUncooked?: (entry: Record<string, any>) => void,
 *   onToggleOut: (date: string, slot: string) => void,
 *   onSwipeEaten?: (date: string, slot: string) => void,
 *   onAteDay?: (date: string, ate: boolean) => void,
 *   onGenerateWeek: (reroll?: boolean) => void,
 *   bankReady?: boolean,
 *   buildReport: import("../lib/weekbuilder.js").WeekReport | null,
 *   tableStale: boolean,
 *   tableIssues: number,
 *   tableConflicts: { table: import("../lib/tables.js").TableEvent, reasons: string[] }[],
 *   daily: { days?: Record<string, any>[] },
 *   pantry: Record<string, any>,
 *   onPatchDay: (patch: Record<string, any>) => void,
 *   occasionBanner?: {
 *     emoji: string, name: string, when: string, label: string, note: string
 *   } | null,
 *   coverageGaps?: import("../lib/coverage.js").CoverageGap[],
 *   onRestoreFallback?: (() => void) | undefined,
 *   lastWeekReview?: ReturnType<typeof import("../lib/review.js").composeWeekReview> | null,
 *   brigade?: {
 *     active: import("../lib/tables.js").Brigade,
 *     tables: import("../lib/tables.js").TableEvent[],
 *     profiles: Record<string, any>[],
 *     me: string,
 *   } | null,
 *   brigadeRun?: Record<string, any> | null,
 *   seatClashes?: Record<string, { name: string, reasons: string[] }[]>,
 *   endedBrigade?: import("../lib/tables.js").Brigade | null,
 *   onAddGuest?: (date: string, profileId: string, slots: string[]) => Promise<{ note: string, retry: boolean }>,
 *   onRemoveGuest?: (date: string, profileId: string) => void,
 *   onNewGuestProfile?: () => void,
 *   profileId?: string,
 *   onInviteLink?: (kind: "member" | "guest") => Promise<string>
 * }} props `brigade` (2026-09-05): my house's standing arrangement and its
 *   tables for this week, so GENERATE can say it plans the shared meals and
 *   every day can show who is eating and take one more person. `brigadeRun`:
 *   what the last GENERATE's brigade run did, in the same lines the Table tab
 *   prints.
 */
export function PlannerView({
  recipes,
  identityRecipes = undefined,
  plan,
  targets,
  poolReport,
  weekId,
  todayIso,
  onWeek,
  onSwitch,
  onPickMeal = undefined,
  onSizeDay = undefined,
  onOpen,
  onCooked = undefined,
  onUncooked = undefined,
  onToggleOut,
  onSwipeEaten = undefined,
  onAteDay = undefined,
  onGenerateWeek,
  bankReady = true,
  buildReport,
  tableStale,
  tableIssues,
  tableConflicts,
  daily,
  pantry,
  onPatchDay,
  occasionBanner = null,
  coverageGaps = [],
  onRestoreFallback = undefined,
  lastWeekReview = null,
  brigade = null,
  brigadeRun = null,
  seatClashes = {},
  endedBrigade = null,
  profileId = "",
}) {
  const rootRef = useRef(/** @type {HTMLElement | null} */ (null));
  const [openDays, setOpenDays] = useState(/** @type {Record<string, boolean>} */ ({}));
  const [picking, setPicking] = useState(
    /** @type {{ date: string, slot: string } | null} */ (null),
  );
  const todayRef = useRef(todayIso);
  todayRef.current = todayIso;

  // identity pool when provided: an existing entry must resolve (and count
  // its macros) even when a screen has since removed its recipe from the
  // pickable pool; `recipes` stays the pool SWITCH and the tray pick from
  const byId = recipesById(identityRecipes ?? recipes);
  const dates = datesOfWeek(weekId);
  const brigadeDays = new Set((brigade?.tables ?? []).map((t) => t.date));
  const shownSlots = new Set(
    [
      .../** @type {string[]} */ (targets?.mealSlots ?? ["breakfast", "lunch", "dinner"]),
      .../** @type {string[]} */ (brigade?.active?.slots ?? []),
    ].filter((k) => k !== "smoothie"),
  );
  const brigadeCovers =
    brigade != null &&
    dates.some(
      (d) => brigadeDays.has(d) || ruleCovers(brigade.active, d),
    );
  const kcalTarget = Number(targets?.macros?.calories) || null;
  const proteinTarget = Number(targets?.macros?.protein) || null;
  const noTargets = kcalTarget == null || proteinTarget == null;
  // 7.11: expiring balances (dining swipes etc.) — the planner shows
  // used-of-perWeek so a use-or-lose currency is never silently wasted
  const currencies = /** @type {any[]} */ (targets?.currencies ?? []);
  const hasBuffet = currencies.some((c) => c.venue === "buffet");
  // 7.12: the soft targets gate — loud advisory only when the stated target
  // sits outside the physiological band AND no reason is written down
  const sanity = targetsSanity(targets);
  // a past day is read-only: never a drop target, never re-rolled
  // (generateWeek leaves it alone). Only the current week has any.
  const isPast = (/** @type {string} */ d) => Boolean(todayRef.current) && d < todayRef.current;
  const firstLive = dates.find((d) => !isPast(d));
  const midWeek = firstLive != null && dates.some((d) => isPast(d));
  // the one day expanded by default: today when this week is shown, else the
  // week's first live day (a fully past week opens nothing)
  const defaultOpenDate = dates.includes(todayRef.current ?? "") ? todayRef.current : firstLive;

  // what ATE EVERYTHING marks on a day: every meal of today or an earlier
  // day not yet confirmed, the swipe included
  const openOf = (/** @type {string} */ date) => ({
    meals:
      date > todayIso
        ? []
        : plan.entries.filter(
            (e) =>
              e.date === date &&
              !e.out &&
              !e.cookedAt &&
              (byId.get(String(e.recipeId ?? /** @type {any} */ (e).viewRecipeId ?? "")) ||
                isFreeTextMeal(e)),
          ),
    swipes:
      date > todayIso
        ? []
        : plan.entries.filter(
            (e) =>
              e.date === date &&
              e.out &&
              /** @type {any} */ (e).currency &&
              !(/** @type {any} */ (e).eatenAt),
          ),
  });
  const ateEverything = (/** @type {string} */ date) => {
    const { meals, swipes } = openOf(date);
    for (const e of meals) onCooked?.(e);
    for (const e of swipes) onSwipeEaten?.(date, String(e.slot));
    onAteDay?.(date, true);
  };
  const ateBtn = (
    /** @type {Record<string, any>} */ entry,
    /** @type {string} */ name,
    /** @type {boolean} */ eaten,
  ) =>
    eaten
      ? onUncooked &&
        html`<button
          class="cooktap on"
          aria-pressed="true"
          aria-label="${name} is marked eaten: tap to undo"
          onClick=${() => onUncooked(entry)}
        >
          ✓ ATE IT
        </button>`
      : onCooked &&
        html`<button
          class="cooktap"
          aria-pressed="false"
          aria-label="Ate ${name}: mark it eaten"
          onClick=${() => onCooked(entry)}
        >
          ATE IT
        </button>`;
  const ateAsk = onAteDay
    ? ateBannerDay(
        plan,
        dates,
        todayIso,
        new Date().getHours(),
        (d) => {
          const o = openOf(d);
          return o.meals.length + o.swipes.length;
        },
        ateBannerSkipped,
      )
    : null;

  const weekPlanned = plan.entries.some(
    (e) => e.recipeId || /** @type {any} */ (e).viewRecipeId || e.table,
  );
  const setOnTop = !(dates.includes(todayIso) && weekPlanned);
  const setBlock = html`
      <div class="actions planacts">
        <button
          class="ask"
          aria-label="Set my week: fill what is missing, keep every meal already set"
          onClick=${() => onGenerateWeek(false)}
          disabled=${recipes.length === 0 || !bankReady || firstLive == null || noTargets}
        >
          ✦ SET MY WEEK
          <small>
            ${
              !bankReady
                ? "loading the recipes, one moment"
                : firstLive == null
                ? "this week is over, nothing left to plan"
                : brigadeCovers
                  ? `fills empty meals, keeps the ones already set`
                  : midWeek
                    ? firstLive === dates[6]
                      ? "plans today only · earlier days already eaten"
                      : `plans ${parseLocalIso(firstLive).toLocaleDateString([], { weekday: "short" })}–Sat · earlier days already eaten`
                    : "overlapping ingredients → fewer, bulkier buys"
            }
          </small>
        </button>
        ${
          !isParked("reroll") &&
          !(/** @type {any} */ (plan)?.fallback) &&
          html`<button
            class="secondary"
            aria-label="Pick different meals for everything not bought or cooked"
            onClick=${() => onGenerateWeek(true)}
            disabled=${recipes.length === 0 || !bankReady || firstLive == null || noTargets}
          >
            PICK DIFFERENT MEALS
            <small>replaces every meal not bought or cooked yet, even ones already set</small>
          </button>`
        }
        ${
          html`<a class="secondary linkbtn" href="#/annotate">
            ADD A RECIPE FROM A LINK
            <small>paste a link; it is fitted to you and checked for everyone's allergies</small>
          </a>`
        }
      </div>`;
  return html`
    <div class="view" ref=${rootRef}>
      <div class="hero weeknav">
        <button class="wk" aria-label="Previous week" onClick=${() => onWeek(-1)}>‹</button>
        <div class="wkmid">
          <h1>Plan <span class="num">${weekId.split("-")[1]}</span></h1>
          <div class="sub num">${monthDay(dates[0] ?? "")} – ${monthDay(dates[6] ?? "")}</div>
          <div class="sub num relmark" aria-label=${`Mise version ${LIVE_VERSION}, colors ${PALETTE}`}>
            v${LIVE_VERSION} · ${PALETTE}
          </div>
        </div>
        <button class="wk" aria-label="Next week" onClick=${() => onWeek(1)}>›</button>
      </div>

      ${
        occasionBanner &&
        html`<div class="occbanner" role="status">
          <b>${occasionBanner.emoji} ${occasionBanner.name}${occasionBanner.when}</b>
          ${occasionBanner.label}${occasionBanner.note ? html` ${occasionBanner.note}` : ""}
          ${" "}<a href="#/occasions">open</a>
        </div>`
      }
      ${
        coverageGaps.length > 0 &&
        html`<div class="tile lockbanner" role="status">
          <div class="k">⚠ bought food with no meal before it dies</div>
          <div class="d">
            ${coverageGaps.map((/** @type {any} */ g, /** @type {number} */ i) => html`<span key=${g.id}>${i > 0 ? " · " : ""}<b>${g.food}</b> <span class="num">(${g.daysLeft}d)</span></span>`)}
            ${" "}Add a meal that uses it, move one earlier, or freeze it.
            ${onRestoreFallback && html`<button class="linktext" onClick=${onRestoreFallback}>↩ back to the shopped plan</button>`}
          </div>
        </div>`
      }
      ${
        noTargets &&
        html`<div class="tile lockbanner" role="status">
          <div class="k">⚠ this profile has no calorie or protein target</div>
          <div class="d">
            Mise will not aim a week at a person it cannot read, so GENERATE is off until a target
            exists. The day numbers below are what the plan delivers, measured against nothing. Run
            the target setup, or set <span class="num">macros.calories</span> and
            <span class="num">macros.protein</span> on this profile.
          </div>
        </div>`
      }
      ${
        sanity.verdict === "outside" &&
        html`<div class="tile lockbanner" role="status">
          <div class="k">⚠ target outside the computed band</div>
          <div class="d">
            Your ${kcalTarget} kcal target sits outside ${sanity.low}–${sanity.high} (computed
            maintenance ≈ ${sanity.maintenance}). That can be deliberate, a fast, a weight-cut, a
            training block, but it needs a written reason: add
            <span class="num">targetReason</span> to your targets, or re-run the target setup.
            Nothing is blocked; the week still generates to your number.
          </div>
        </div>`
      }
      ${
        // an ENDED shared arrangement, said where the week is set (P2): left
        // unsaid, SET MY WEEK plans only you and the house's shared meals vanish
        endedBrigade &&
        html`
          <div class="tile buildreport endedbrigade" role="status">
            <div class="k">🍽 ${endedBrigade.name} ended ${parseLocalIso(endedBrigade.until).toLocaleDateString([], { month: "short", day: "numeric" })}</div>
            <div class="d">
              SET MY WEEK will plan only you. To plan the shared meals again, renew it on the Table
              tab, then SET THIS WEEK there.
            </div>
            <a class="ask scanbtn" href="#/tables">RENEW ON THE TABLE TAB →</a>
          </div>
        `
      }
      ${setOnTop && setBlock}
      ${
        brigadeRun &&
        brigade &&
        (/** @type {any} */ (brigadeRun).outOfRange ||
          (/** @type {any} */ (brigadeRun).made === 0 &&
            (/** @type {any} */ (brigadeRun).thin ?? []).some(
              (/** @type {any} */ t) => t.available === 0,
            ))) &&
        html`<div class="tile lockbanner" role="status">
          ${brigadeRunLines(/** @type {any} */ (brigadeRun), {
            runWeek: weekId,
            todayIso,
            nameOf: (id) => brigade.profiles.find((p) => p.id === id)?.name ?? id,
          }).map((l, i) => html`<div class="d" key=${i}>${l}</div>`)}
        </div>`
      }
      ${
        (() => {
          const run = /** @type {any} */ (brigadeRun);
          if (!run || !brigade) return "";
          const failed =
            run.outOfRange ||
            (run.made === 0 && (run.thin ?? []).some((/** @type {any} */ t) => t.available === 0));
          if (failed) return "";
          const lines = brigadeRunLines(run, {
            runWeek: weekId,
            todayIso,
            nameOf: (id) => brigade.profiles.find((p) => p.id === id)?.name ?? id,
          });
          const shown = lines.filter((l, i) => i === 0 || l.startsWith("🍳 Cook"));
          return html`<div class="tile buildreport setresult" role="status">
            ${shown.map((l, i) => html`<div class="d" key=${i}>${l}</div>`)}
          </div>`;
        })()
      }
      ${
        (/** @type {any} */ (brigadeRun)?.notes ?? [])
          .filter((/** @type {string} */ n) => n.includes("more than one pan holds"))
          .map(
            (/** @type {string} */ n, /** @type {number} */ i) =>
              html`<p class="hint" role="note" key=${`pan-${i}`}>🍲 ${n}</p>`,
          )
      }
      ${
        (() => {
          const b = /** @type {any} */ (brigade);
          const sw = weekSwapLine(b?.tables ?? [], dates, (id) =>
            String(byId.get(id)?.name ?? id),
          );
          return sw ? html`<p class="hint" role="note" data-testid="swap-line">♻ ${sw.line}</p>` : "";
        })()
      }
      ${
        (() => {
          const b = /** @type {any} */ (brigade);
          const sunday = dates[0];
          if (!b?.active || !sunday) return "";
          const est = sundayPrepMinutes(
            b.tables ?? [],
            new Map(recipes.map((r) => [r.id, r])),
            sunday,
          );
          if (est.dishes === 0) return "";
          const limit = Number(b.active.sundayMinutes) > 0 ? Number(b.active.sundayMinutes) : 0;
          return html`<p class="hint" role="note">⏱ ${sundayPrepLine(est.minutes, limit)}</p>`;
        })()
      }
      ${
        // THE SAME MEAL EVERY DAY, said plainly (2.0, I-08; post-mortem 5):
        // a week of one breakfast was found at the store, not here
        sameDishEveryDay(/** @type {any} */ (plan.entries), dates, (id) => byId.get(id)).map(
          (r) =>
            html`<p class="hint" role="note" key=${`same-${r.slot}`}>
              ${
                // one string: htm drops the whitespace between a value and a
                // line break, so "Muffins" ran into "every day" (1.95 too)
                `⚠ ${SLOT_META[r.slot]?.full ?? r.slot} is ${r.name} ${
                  r.days === dates.length ? "every day this week" : "every day it is planned this week"
                }. ${
                  brigade?.active?.slots?.includes(r.slot)
                    ? "To vary it, add another to the kitchen rule on the People tab."
                    : "To vary it, SWITCH one of the days."
                }`
              }
            </p>`,
        )
      }
      ${
        tableStale &&
        html`<p class="hint">
          ⚠ a shared dinner landed after this week was set, SET MY WEEK again to plan around
          it and rebuild the list.
        </p>`
      }
      ${
        tableIssues > 0 &&
        html`<p class="hint">
          🍽 ${tableIssues} table ${tableIssues === 1 ? "issue" : "issues"} (diet conflict or a taken
          slot), details on the People tab.
        </p>`
      }
      ${
        ateAsk &&
        html`<div class="tile atebanner" role="status">
          <div class="k">Did you eat everything planned ${ateAsk.word}?</div>
          <div class="atebtns">
            <button
              class="ateall"
              aria-label=${`Yes, I ate everything planned ${ateAsk.word}`}
              onClick=${() => ateEverything(ateAsk.date)}
            >
              YES, ALL OF IT
            </button>
            <button
              class="secondary"
              aria-label=${`Not all: open ${ateAsk.word} to mark single meals`}
              onClick=${() => {
                ateBannerSkipped.add(ateAsk.date);
                setOpenDays({ ...openDays, [ateAsk.date]: true });
                requestAnimationFrame(() =>
                  rootRef.current
                    ?.querySelector(`[data-day="${ateAsk.date}"]`)
                    ?.scrollIntoView({ block: "start", behavior: "smooth" }),
                );
              }}
            >
              NOT ALL
            </button>
          </div>
        </div>`
      }
      ${dates.map((date) => {
        const past = isPast(date);
        const exact = dayTotals(/** @type {any} */ (plan.entries), byId, date);
        const totals = {
          calories: Math.round(exact.calories),
          protein: Math.round(exact.protein),
        };
        const kcalPct = kcalTarget
          ? Math.min(100, Math.round((totals.calories / kcalTarget) * 100))
          : 0;
        const pPct = proteinTarget
          ? Math.min(100, Math.round((totals.protein / proteinTarget) * 100))
          : 0;
        const kcalOk = kcalTarget ? totals.calories / kcalTarget >= 0.9 : true;
        const pOk = proteinTarget ? totals.protein / proteinTarget >= 0.9 : true;
        const isOpen = openDays[date] ?? date === defaultOpenDate;
        const dayName = parseLocalIso(date).toLocaleDateString([], { weekday: "short" });
        const cookable = plan.entries.filter(
          (e) => e.date === date && e.recipeId && !e.out && !e.table,
        );
        // a day marked eaten in full (plan.ateDays, from ATE EVERYTHING or
        // the phone's "Ate everything") reads as eaten, every meal on it too.
        // A day marked from the phone does not consume the pantry.
        const marked = dayAte(plan, date);
        const dayEaten = marked || (cookable.length > 0 && cookable.every((e) => e.cookedAt));
        const dayUnlogged = cookable.length > 0 && !dayEaten;
        return html`
          <details
            class="day dayrow ${past ? "past" : ""}"
            key=${date}
            data-day=${date}
            open=${isOpen}
            onToggle=${(/** @type {any} */ e) =>
              setOpenDays({ ...openDays, [date]: e.currentTarget.open })}
          >
            <summary
              aria-label="${dayName} ${monthDay(date)}: ${totals.calories}${kcalTarget ? ` of ${kcalTarget}` : ""} calories, ${totals.protein}${proteinTarget ? ` of ${proteinTarget}` : ""} grams protein${dayEaten ? ", eaten" : dayUnlogged && past ? ", past, cooking not logged" : past ? ", past" : ""}"
            >
              <span class="dsum-day">
                ${dayName}
                <small class="num">${monthDay(date)}</small>
              </span>
              <span class="dsum-meters">
                <span class="mline ${kcalOk ? "" : "warn"}">
                  <b class="num">${totals.calories}${kcalTarget ? ` / ${kcalTarget}` : ""}</b>
                  <span class="meter" aria-hidden="true">
                    <i style=${`width:${kcalPct}%`}></i>
                  </span>
                </span>
                <span class="mline ${pOk ? "" : "warn"}">
                  <b class="num">${totals.protein}${proteinTarget ? ` / ${proteinTarget}` : ""}P</b>
                  <span class="meter" aria-hidden="true">
                    <i style=${`width:${pPct}%`}></i>
                  </span>
                </span>
                ${
                  (past || marked) &&
                  (dayEaten || dayUnlogged) &&
                  html`<span class="dsum-whisper">
                    <span class="eaten">${dayEaten ? "✓ eaten" : "not logged"}</span>
                  </span>`
                }
              </span>
              <span class="dsum-status ${past ? "" : kcalOk && pOk ? "ok" : "shortfall"}">
                ${past ? "" : kcalOk && pOk ? "✓" : "short"}
              </span>
            </summary>
            <div class="daymeals">
              ${
                (() => {
                  if (date > todayIso) return "";
                  const canUndo =
                    onAteDay && !(cookable.length > 0 && cookable.every((e) => e.cookedAt));
                  if (marked)
                    return html`<p class="atedone" role="status">
                      ✓ you ate everything${canUndo ? " · " : ""}${
                        canUndo &&
                        html`<button
                          class="linktext"
                          aria-label=${`Undo: ${dayName} ${monthDay(date)} not eaten in full`}
                          onClick=${() => onAteDay?.(date, false)}
                        >
                          undo
                        </button>`
                      }
                    </p>`;
                  const { meals, swipes } = openOf(date);
                  if (meals.length + swipes.length < 2 || (!onCooked && !onSwipeEaten)) return "";
                  return html`<button
                    class="ateall"
                    aria-label=${`Ate everything planned ${dayName} ${monthDay(date)}`}
                    onClick=${() => ateEverything(date)}
                  >
                    ✓ ATE EVERYTHING ${date === todayIso ? "TODAY" : dayName.toUpperCase()}
                  </button>`;
                })()
              }
              <div class="slotgrid">
                ${SLOTS.map(({ key, label, full }) => {
                  const outEntry = outEntryAt(plan.entries, date, key);
                  const stacked = entriesAt(plan.entries, date, key).filter((e) => !e.out);
                  if (!outEntry && stacked.length === 0 && !shownSlots.has(key)) return null;
                  const awayBtn =
                    html`<button
                      class="outbtn ${outEntry ? "on" : ""}"
                      aria-pressed=${Boolean(outEntry)}
                      aria-label=${
                        outEntry
                          ? /** @type {any} */ (outEntry).currency
                            ? `${full} ${monthDay(date)} is a dining swipe (buffet, load up on protein), tap to clear`
                            : hasBuffet
                              ? `${full} ${monthDay(date)} is eating out, tap to make it a dining swipe`
                              : `${full} ${monthDay(date)} is eating out, tap to plan a meal again`
                          : `Mark ${full} ${monthDay(date)} as eating out: clears the slot, nothing shopped or re-rolled`
                      }
                      onClick=${() => onToggleOut(date, key)}
                    >
                      ${/** @type {any} */ (outEntry)?.currency ? "🎫" : "🍴"}
                    </button>`;
                  const swipeHint =
                    outEntry && !(/** @type {any} */ (outEntry).currency) && hasBuffet
                      ? " · tap 🍴 again for a meal swipe"
                      : "";
                  const swipeBtn =
                    onSwipeEaten &&
                    /** @type {any} */ (outEntry)?.currency &&
                    date <= todayIso &&
                    // a day marked eaten in full (the phone's "Ate
                    // everything") already covers the swipe
                    !(dayAte(plan, date) && !(/** @type {any} */ (outEntry)?.eatenAt)) &&
                    html`<button
                      class=${/** @type {any} */ (outEntry)?.eatenAt ? "cooktap on" : "cooktap"}
                      aria-pressed=${Boolean(/** @type {any} */ (outEntry)?.eatenAt)}
                      aria-label=${`Mark the ${full} ${monthDay(date)} swipe eaten`}
                      onClick=${() => onSwipeEaten(date, key)}
                    >
                      ${/** @type {any} */ (outEntry)?.eatenAt ? "✓ ATE IT" : "ATE IT"}
                    </button>`;
                  if (past) {
                    return html`
                      <div class="slotrow" key=${key}>
                        <span class="t" aria-label=${full}>${label}</span>
                        ${
                          outEntry &&
                          html`<span class="outslot">
                            ${/** @type {any} */ (outEntry).currency ? "🎫 meal swipe" : "🍴 ate out"}
                            ${
                              outEntry.estCalories != null
                                ? html` ·
                                    <span class="num"
                                      >~${outEntry.estCalories} · ${outEntry.estProtein}P</span
                                    >`
                                : ""
                            }
                            ${swipeHint}
                          </span>`
                        }
                        ${!outEntry && stacked.length === 0 && html`<span class="emptyslot">-</span>`}
                        ${
                          stacked.length > 0 &&
                          html`<div class="stack">
                            ${stacked.map((entry) => {
                              const rid = entry.recipeId ?? entry.viewRecipeId;
                              const recipe = rid ? byId.get(rid) : null;
                              const name = recipe ? recipe.name : entry.freeText;
                              return html`
                                <div class="stackline" key=${entry.id}>
                                  <button
                                    class="fill mealbtn"
                                    disabled=${!recipe}
                                    aria-label=${
                                      recipe ? `Open ${name}` : /** @type {string} */ (name)
                                    }
                                    onClick=${() => recipe && onOpen(entry)}
                                  >
                                    <span class="chipbody">
                                      <span class="n">
                                        ${name}
                                        ${
                                          // the chip only where no button carries the tick
                                          (entry.cookedAt || marked) &&
                                          !((recipe || isFreeTextMeal(entry)) && onUncooked) &&
                                          html` <span class="usesoon cookedchip">✓ ate it</span>`
                                        }
                                        ${
                                          toppingsLine(recipe, date) &&
                                          html`<span class="hint plateline"
                                            >🥣 ${toppingsLine(recipe, date)}</span
                                          >`
                                        }
                                      </span>
                                      ${
                                        // who cooks, under the name, not clipped by its two-line clamp (shrike item 19)
                                        cookLine(entry, profileId, weekdayShort, isPerBowl(recipe)) &&
                                        html`<span class="usesoon cookchip"
                                          >${cookLine(entry, profileId, weekdayShort, isPerBowl(recipe))}</span
                                        >`
                                      }
                                      ${
                                        recipe &&
                                        html`<span class="m num">${rowNumbers(entry, recipe)}</span>`
                                      }
                                    </span>
                                  </button>
                                  ${
                                    (recipe || isFreeTextMeal(entry)) &&
                                    ateBtn(entry, String(name), Boolean(entry.cookedAt || marked))
                                  }
                                </div>
                              `;
                            })}
                          </div>`
                        }
                        ${
                          !(marked && stacked.length > 0) &&
                          !stacked.some((e) => e.cookedAt) &&
                          awayBtn
                        }
                        ${swipeBtn}
                      </div>
                    `;
                  }
                  return html`
                    <div class="slotrow ${outEntry ? "isout" : ""}" key=${key}>
                      <span class="t" aria-label=${full}>${label}</span>
                      ${
                        /** @type {any} */ (outEntry)?.currency
                          ? html`<a
                              class="fill mealbtn swipecard"
                              href=${`#/hall?date=${date}&meal=${key}`}
                              aria-label=${`Meal swipe, ${full} ${monthDay(date)}: pick my tray`}
                            >
                              <span class="chipbody">
                                <span class="n">🎫 Meal swipe <span class="usesoon">pick my tray</span></span>
                                ${
                                  outEntry?.estCalories != null &&
                                  html`<span class="m num"
                                    >~${outEntry.estCalories} · ${outEntry.estProtein}P</span
                                  >`
                                }
                              </span>
                            </a>`
                          : outEntry &&
                            html`<span class="outslot">
                              🍴 eating out
                              ${
                                outEntry.estCalories != null
                                  ? html` · <span class="num">~${outEntry.estCalories} · ${outEntry.estProtein}P</span>`
                                  : ""
                              }
                              ${swipeHint}
                            </span>`
                      }
                      ${!outEntry && stacked.length === 0 && html`<span class="emptyslot">-</span>`}
                      ${
                        // real entries render even next to a placeholder: a
                        // two-device merge can resurrect a meal into an out
                        // slot, and hiding it would leave it silently shopped
                        stacked.length > 0 &&
                        html`<div class="stack">
                          ${stacked.map((entry) => {
                            // a table entry's dish is openable through
                            // viewRecipeId without entering the shopping or
                            // dayTotals recipeId paths
                            const rid = entry.recipeId ?? entry.viewRecipeId;
                            const recipe = rid ? byId.get(rid) : null;
                            const name = recipe ? recipe.name : entry.freeText;
                            return html`
                              <div class="stackline" key=${entry.id}>
                                <button
                                  class="fill mealbtn"
                                  disabled=${!recipe}
                                  aria-label=${
                                    recipe ? `Open ${name}` : /** @type {string} */ (name)
                                  }
                                  onClick=${() => recipe && onOpen(entry)}
                                >
                                  <span class="chipbody">
                                    <span class="n">
                                      ${name}
                                      ${(entry.cookedAt || marked) && !((recipe || isFreeTextMeal(entry)) && onUncooked) && html` <span class="usesoon cookedchip">✓ ate it</span>`}
                                      ${
                                        /** @type {any} */ (entry).plate &&
                                        html`<span class="hint plateline"
                                          >✨ ${/** @type {any} */ (entry).plate.join(" · ")}</span
                                        >`
                                      }
                                      ${
                                        toppingsLine(recipe, date) &&
                                        html`<span class="hint plateline"
                                          >🥣 today: ${toppingsLine(recipe, date)}</span
                                        >`
                                      }
                                    </span>
                                    ${
                                      // who cooks, under the name, not clipped by its two-line clamp (shrike item 19)
                                      cookLine(entry, profileId, weekdayShort, isPerBowl(recipe)) &&
                                      html`<span class="usesoon cookchip"
                                        >${cookLine(entry, profileId, weekdayShort, isPerBowl(recipe))}</span
                                      >`
                                    }
                                    ${
                                      recipe &&
                                      html`<span class="m num">${rowNumbers(entry, recipe)}</span>`
                                    }
                                    ${
                                      !recipe &&
                                      entry.table &&
                                      html`<span class="m num"
                                        >~${entry.estCalories} · ${entry.estProtein}P · table</span
                                      >`
                                    }
                                  </span>
                                </button>
                                ${
                                  (recipe || isFreeTextMeal(entry)) &&
                                  date <= todayIso &&
                                  ateBtn(entry, String(name), Boolean(entry.cookedAt || marked))
                                }
                                ${
                                  !entry.table &&
                                  entry.recipeId &&
                                  html`<button
                                    class="switchbtn"
                                    aria-label="Switch ${name} for another ${full.toLowerCase()}"
                                    aria-expanded=${
                                      onPickMeal
                                        ? picking?.date === date && picking?.slot === key
                                        : undefined
                                    }
                                    onClick=${() =>
                                      onPickMeal && !entry.cookedAt
                                        ? setPicking(
                                            picking?.date === date && picking?.slot === key
                                              ? null
                                              : { date, slot: key },
                                          )
                                        : onSwitch(entry.id)}
                                  >
                                    ⇄
                                  </button>`
                                }
                              </div>
                              ${potLines(entry, plan.entries, brigade?.tables ?? [], weekdayShort).map(
                                (line, i) =>
                                  html`<p class="hint mealbline" key=${`${entry.id}-p${i}`}>🥘 ${line}</p>`,
                              )}
                              ${
                                [
                                  ...mealBSundayLines(/** @type {any} */ (entry).batchAlongside, weekdayShort),
                                  ...mealBLines(entry, weekdayShort),
                                ].map(
                                  (line, i) =>
                                    html`<p class="hint mealbline" key=${`${entry.id}-b${i}`}>🥩 ${line}</p>`,
                                )
                              }
                              ${
                                (seatClashes[String(entry.table ?? "")] ?? []).map(
                                  (c) =>
                                    html`<p class="hint seatclash" role="note" key=${`${entry.id}-x${c.name}`}>
                                      ⚠ ${c.name} cannot eat this: ${c.reasons.join(", ")}. SET MY WEEK plans around it.
                                    </p>`,
                                )
                              }
                            `;
                          })}
                        </div>`
                      }
                      ${
                        // PICK: the meal he is making, from the meals that fit
                        // him for this slot. Not on a shared table meal, an
                        // eaten meal or an eating-out mark.
                        onPickMeal &&
                        !outEntry &&
                        stacked.length === 0 &&
                        html`<button
                          class="switchbtn pickbtn"
                          aria-expanded=${picking?.date === date && picking?.slot === key}
                          aria-label=${`Pick the ${full.toLowerCase()} for ${dayName} ${monthDay(date)}`}
                          onClick=${() =>
                            setPicking(
                              picking?.date === date && picking?.slot === key
                                ? null
                                : { date, slot: key },
                            )}
                        >
                          +
                        </button>`
                      }
                      ${awayBtn} ${swipeBtn}
                    </div>
                    ${
                      picking?.date === date &&
                      picking?.slot === key &&
                      html`<div class="picklist" role="group" aria-label=${`${full} choices`}>
                        ${
                          recipes.filter((r) => r.mealType === key).length === 0
                            ? html`<p class="hint">no ${full.toLowerCase()} recipes fit you yet</p>`
                            : recipes
                                .filter((r) => r.mealType === key)
                                .sort((a, b) => String(a.name).localeCompare(String(b.name)))
                                .map(
                                  (r) =>
                                    html`<button
                                      class="pickrow"
                                      key=${r.id}
                                      aria-label=${`Make ${r.name} the ${full.toLowerCase()}`}
                                      onClick=${() => {
                                        onPickMeal?.(date, key, String(r.id));
                                        setPicking(null);
                                      }}
                                    >
                                      <span class="n">${r.name}</span>
                                      <span class="m num"
                                        >${r.nutrition?.calories} · ${r.nutrition?.protein}P</span
                                      >
                                    </button>`,
                                )
                        }
                      </div>`
                    }
                  `;
                })}
              </div>
              ${
                // SIZE THIS DAY (P1): his own uneaten meals, portioned to his numbers
                !past &&
                onSizeDay &&
                !noTargets &&
                !marked &&
                plan.entries.some(
                  (e) =>
                    e.date === date && e.recipeId && !e.out && !e.table && !e.fromTable && !e.cookedAt,
                ) &&
                html`<button
                  class="secondary sizeday"
                  aria-label=${`Size the portions for ${dayName} ${monthDay(date)} to ${kcalTarget} calories and my protein range`}
                  onClick=${() => onSizeDay(date)}
                >
                  SIZE ${date === todayIso ? "TODAY" : dayName.toUpperCase()} TO MY NUMBERS
                  <small>keeps these meals, sets the portions</small>
                </button>`
              }
            </div>
          </details>
        `;
      })}
      ${!setOnTop && setBlock}
      <${CookBlocks}
        recipes=${identityRecipes ?? recipes}
        plan=${plan}
        tableConflicts=${tableConflicts}
        daily=${daily}
        pantry=${pantry}
        onPatchDay=${onPatchDay}
        tables=${brigade?.tables ?? []}
      />
      ${
        (brigadeRun || buildReport || /** @type {any} */ (plan).manifest || poolReport?.warnings?.length || plan.buffer || lastWeekReview?.hasData) &&
        html`<details class="engineinfo">
          <summary class="hint">ⓘ how this week was built</summary>
      ${
        brigadeRun &&
        brigade &&
        html`
          <div class="tile buildreport" role="status">
            <div class="k">🍽 ${brigade.active.name}: the shared meals</div>
            ${brigadeRunLines(/** @type {any} */ (brigadeRun), {
              runWeek: weekId,
              todayIso,
              nameOf: (id) => brigade.profiles.find((p) => p.id === id)?.name ?? id,
            }).map((l, i) => html`<div class="d" key=${i}>${l}</div>`)}
          </div>
        `
      }
      ${
        buildReport &&
        html`
          <div class="tile buildreport" role="status">
            <div class="k">This week shares</div>
            <div class="d num">
              ${
                buildReport.shared
                  .slice(0, 6)
                  .map((s) => `${s.food} ×${s.count}`)
                  .join(" · ") || "no overlap found"
              }
            </div>
            <div class="d num">${buildReport.distinctItems} distinct items to shop</div>
            ${
              buildReport.proteinShortDays.length > 0 &&
              html`<div class="d num redflag">
                ⚠ protein short:${" "}
                ${buildReport.proteinShortDays
                  .map(
                    (s) =>
                      `${parseLocalIso(s.date).toLocaleDateString([], { weekday: "short" })} ${s.protein}g`,
                  )
                  .join(" · ")}
                / ${buildReport.proteinShortDays[0]?.target}g, stack a slot or add a snack
              </div>`
            }
            ${
              buildReport.calorieShortDays.length > 0 &&
              html`<div class="d num redflag">
                ⚠ calories short:${" "}
                ${buildReport.calorieShortDays
                  .map(
                    (s) =>
                      `${parseLocalIso(s.date).toLocaleDateString([], { weekday: "short" })} ${s.calories}`,
                  )
                  .join(" · ")}
                / ${buildReport.calorieShortDays[0]?.target}, stack a slot or add a snack
              </div>`
            }
            ${
              buildReport.foodGroupGapsWeekly.length > 0 &&
              html`<div class="d num redflag">
                ⚠ nutrient gaps (week):${" "}
                ${buildReport.foodGroupGapsWeekly
                  .map((g) => `${g.group} ${g.have}/${g.target}`)
                  .join(" · ")}
              </div>`
            }
            ${
              buildReport.poolInsufficient.length > 0 &&
              html`<div class="d num redflag">
                ⚠ recipe pool:${" "}
                ${buildReport.poolInsufficient.map((p) => `${p.reason}: ${p.suggestion}`).join(" · ")}
              </div>`
            }
            ${
              (buildReport.outDays ?? []).length > 0 &&
              html`<div class="d num">
                🍴 eating out:${" "}
                ${buildReport.outDays
                  .map(
                    (o) =>
                      `${parseLocalIso(o.date).toLocaleDateString([], { weekday: "short" })} ${o.slots
                        .map((s) => SLOT_META[s]?.label ?? s)
                        .join("+")} ~${o.estCalories} kcal assumed`,
                  )
                  .join(" · ")}
                · not shopped, rest of the day planned around it
              </div>`
            }
            ${
              buildReport.calorieOverDays.length > 0 &&
              html`<div class="d num">
                day over calorie ceiling:${" "}
                ${buildReport.calorieOverDays
                  .map(
                    (s) =>
                      `${parseLocalIso(s.date).toLocaleDateString([], { weekday: "short" })} ${s.calories}`,
                  )
                  .join(" · ")}
                / ${buildReport.calorieOverDays[0]?.ceiling} ceiling
              </div>`
            }
            ${
              // P5, the money axis: protein above the ceiling is budget spent
              // for nothing, and a day the trim could not fit without breaking
              // a floor says so rather than passing quietly.
              (buildReport.proteinOverDays ?? []).length > 0 &&
              html`<div class="d num">
                day over protein ceiling:${" "}
                ${buildReport.proteinOverDays
                  .map((s) => {
                    const day = parseLocalIso(s.date).toLocaleDateString([], { weekday: "short" });
                    return s.eaten != null && Math.round(s.eaten) !== Math.round(s.protein)
                      ? `${day} ${Math.round(s.protein)} bought of ${Math.round(s.eaten)} eaten`
                      : `${day} ${Math.round(s.protein)}`;
                  })
                  .join(" · ")}
                / ${buildReport.proteinOverDays[0]?.ceiling} g bought-ceiling · every gram over is
                bought
              </div>`
            }
          </div>
        `
      }
      ${
        /** @type {any} */ (plan).manifest &&
        html`
          <details class="tile manifesttile">
            <summary class="block-title">
              ⚙ Generation manifest
              <span class="hint"
                >what every engine did, ${/** @type {any} */ (plan).manifest.generatedAt}</span
              >
            </summary>
            ${
              // drift: never let the report silently describe a plan that no
              // longer exists (PF.1; the fluid week makes edits normal)
              manifestDrifted(/** @type {any} */ (plan).manifest, plan) === true &&
              html`<div class="d num redflag">
                <strong>drift</strong>: plan has CHANGED since this report was composed, its
                numbers describe the plan as generated, not as it stands
              </div>`
            }
            ${manifestLines(/** @type {any} */ (plan).manifest, plan, todayIso).map(
              (l) => html`
                <div class="d num ${l.missing ? "redflag" : ""}" key=${l.key}>
                  <strong>${l.key}</strong>: ${l.text}
                </div>
              `,
            )}
          </details>
        `
      }
      ${
        // pool-adequacy warnings (new/edited profiles): the bank may simply
        // lack recipes for this profile's filters or calorie tier — say so
        // here, where the mystery of repeats would otherwise surface
        poolReport &&
        poolReport.warnings.length > 0 &&
        html`<div class="tile" role="status">
          <div class="k">⚠ recipe pool check</div>
          ${poolReport.warnings.map((w) => html`<div class="d num redflag" key=${w}>${w}</div>`)}
          <div class="d">
            fix: add recipes to the bank that fit this profile's diet/phase, or relax its filters in
            SYS.
          </div>
        </div>`
      }
      ${
        plan.buffer &&
        byId.get(plan.buffer.recipeId) &&
        html`<div class="tile buffer">
          <div class="k">🧺 weekly buffer snack</div>
          <div class="d num">
            ${byId.get(plan.buffer.recipeId).name} · ${plan.buffer.portions} portions
            ${midWeek ? "batched at next chance" : "batched Sunday"} ·
            ~${byId.get(plan.buffer.recipeId).nutrition?.calories} kcal ·
            ${byId.get(plan.buffer.recipeId).nutrition?.protein}P each · tally on COOK
          </div>
        </div>`
      }
      ${
        lastWeekReview?.hasData &&
        html`<div class="tile buildreport" role="note">
          <div class="k">Last week, reviewed</div>
          <div class="d num">
            cooked ${lastWeekReview.cooked.done} of ${lastWeekReview.cooked.planned} planned
            ${lastWeekReview.spend ? html` · spent $${lastWeekReview.spend.total.toFixed(2)}${lastWeekReview.spend.budget ? ` of $${lastWeekReview.spend.budget}` : ""} (${lastWeekReview.spend.receipts} receipt${lastWeekReview.spend.receipts === 1 ? "" : "s"})` : html` · spend: no receipts scanned`}
            ${lastWeekReview.tossed.count > 0 ? html` · tossed ${lastWeekReview.tossed.count}: ${lastWeekReview.tossed.foods.join(", ")}` : html` · nothing tossed ✓`}
            ${lastWeekReview.time ? html` · ${lastWeekReview.time.timed} timed cook${lastWeekReview.time.timed === 1 ? "" : "s"}: ${lastWeekReview.time.recordedMin}m real vs ${lastWeekReview.time.statedMin}m stated` : html` · no cooks timed`}${" "}
            · weigh-ins ${lastWeekReview.weighIns.count}/${lastWeekReview.weighIns.days}
          </div>
        </div>`
      }

        </details>`
      }
    </div>
  `;
}
