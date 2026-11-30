import { html } from "htm/preact";
import { rotateComponents, rotates, rotationNoun } from "../lib/rotate.js";
import { leftOffFor } from "../lib/tailor.js";
import { localIsoDate } from "../lib/dates.js";
import { useEffect, useState } from "preact/hooks";
import { cookFor, cookPlan, scaleQty, COOK_FOR_MAX, COOK_FOR_MIN } from "../lib/portions.js";
import { formatRecipeQty } from "../lib/shopping.js";
import { stepView, hasInlineAmounts } from "../lib/stepview.js";
import { whoIsEating, portionsLabel } from "../lib/whoseating.js";
import { EQUIPMENT } from "../lib/equipment.js";
import { keepAwake } from "../lib/awake.js";
import { labelChecks, untrustedForAutoPlan } from "../lib/plan.js";

// ?from=<key> in the recipe hash → where the backlink returns; unknown or
// absent keys fall back to the cookbook (the historical behavior)
const ORIGINS = /** @type {Record<string, { hash: string, label: string }>} */ ({
  // #/today is a legacy alias kept for recipe URLs bookmarked before Plan
  // absorbed Cook; both land on the merged tab
  plan: { hash: "#/plan", label: "← PLAN" },
  today: { hash: "#/plan", label: "← PLAN" },
  remedies: { hash: "#/remedies", label: "← REMEDIES" },
});
const DEFAULT_ORIGIN = { hash: "#/cookbook", label: "← COOKBOOK" };

/** @param {string | undefined} from */
const originOf = (from) => (from && ORIGINS[from]) || DEFAULT_ORIGIN;

const TIMER_KEY = "mise.cookTimer";
/** @returns {{ entryId: string, startedAt: number, accumulatedMs: number, running: boolean } | null} */
function readTimer() {
  try {
    return JSON.parse(localStorage.getItem(TIMER_KEY) ?? "null");
  } catch {
    return null;
  }
}
/** @param {{ entryId: string, startedAt: number, accumulatedMs: number, running: boolean } | null} t */
function writeTimer(t) {
  try {
    if (t) localStorage.setItem(TIMER_KEY, JSON.stringify(t));
    else localStorage.removeItem(TIMER_KEY);
  } catch {
    // storage blocked: the timer just does not survive a reload
  }
}
/** @param {number} ms */
const clockOf = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/**
 * START / PAUSE / END on a planned entry. END records the span AND marks the
 * meal cooked (the rehomed COOKED write); a cooked entry shows recorded vs
 * @param {{ entry: Record<string, any>, statedMinutes?: number, onCooked: (entryId: string, seconds?: number) => void, onUncooked?: (entry: Record<string, any>) => void, onCookComment?: (entryId: string, text: string) => void }} props
 */
function CookTimer({ entry, statedMinutes, onCooked, onUncooked = undefined, onCookComment }) {
  const [timer, setTimer] = useState(readTimer);
  const [, setTick] = useState(0);
  const [comment, setComment] = useState(/** @type {string} */ (entry.cookComment ?? ""));
  const mine = timer != null && timer.entryId === entry.id;
  const running = mine && timer.running;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [running]);
  const elapsedMs = mine
    ? timer.accumulatedMs + (timer.running ? Date.now() - timer.startedAt : 0)
    : 0;
  const start = () => {
    const t = { entryId: entry.id, startedAt: Date.now(), accumulatedMs: 0, running: true };
    writeTimer(t);
    setTimer(t);
  };
  const pause = () => {
    const t = { .../** @type {any} */ (timer), accumulatedMs: elapsedMs, running: false };
    writeTimer(t);
    setTimer(t);
  };
  const resume = () => {
    const t = { .../** @type {any} */ (timer), startedAt: Date.now(), running: true };
    writeTimer(t);
    setTimer(t);
  };
  const end = () => {
    const secs = Math.round(elapsedMs / 1000);
    writeTimer(null);
    setTimer(null);
    onCooked(entry.id, secs);
  };
  if (entry.cookedAt) {
    const took = entry.cookSeconds > 0 ? Math.round(entry.cookSeconds / 60) : null;
    return html`<div class="tile">
      <div class="row">
        <span class="k"
          >COOKED
          ✓${took != null ? ` · took ${took}m` : ""}${statedMinutes ? ` · plan said ${statedMinutes}m` : ""}</span
        >
        ${
          onUncooked &&
          html`<button
            class="linktext"
            aria-label="Undo: not cooked"
            onClick=${() => onUncooked(entry)}
          >
            undo
          </button>`
        }
      </div>
      ${
        onCookComment &&
        html`<div class="token-form">
          <input
            aria-label="Cook note"
            placeholder="optional note: why it ran long/short (burned the first batch)"
            value=${comment}
            onInput=${(/** @type {{ currentTarget: HTMLInputElement }} */ e) => setComment(e.currentTarget.value)}
          />
          <button class="primary" onClick=${() => onCookComment(entry.id, comment)}>
            ${entry.cookComment ? "UPDATE" : "SAVE"}
          </button>
        </div>`
      }
    </div>`;
  }
  return html`<div class="tile">
    <div class="row">
      <span class="k"
        >cook
        timer${statedMinutes ? html` <span class="hint">plan says ${statedMinutes}m</span>` : ""}</span
      >
      ${mine && html`<span class="status num">${clockOf(elapsedMs)}${running ? "" : " · paused"}</span>`}
    </div>
    <div class="actions">
      ${!mine && html`<button class="primary" onClick=${start}>▶ START${timer != null ? " (replaces the running timer)" : ""}</button>`}
      ${running && html`<button onClick=${pause}>⏸ PAUSE</button>`}
      ${mine && !running && html`<button onClick=${resume}>▶ RESUME</button>`}
      ${mine && html`<button class="primary" onClick=${end}>■ END: SERVED, MARK COOKED</button>`}
      ${
        !mine &&
        html`<button class="secondary" onClick=${() => onCooked(entry.id)}>
          ✓ COOKED IT (no timer)
        </button>`
      }
    </div>
    <p class="hint">
      START/END times the cook and records the real span. Already ate it? ✓ COOKED IT records it
      after the fact, no timer needed.
    </p>
  </div>`;
}

/**
 * @param {{ recipe: Record<string, any> | undefined, loading: boolean, from?: string, servings?: number, date?: string, tableId?: string, tableUnresolved?: boolean, potRows?: { food: string, unit: string, qty: number }[], unshopped?: boolean, onPromote?: (recipe: Record<string, any>) => Promise<void>, avoided?: boolean, onAvoid?: (id: string, avoid: boolean) => Promise<void>, entry?: Record<string, any>, onCooked?: (entryId: string, seconds?: number) => void, onUncooked?: (entry: Record<string, any>) => void, onCookComment?: (entryId: string, text: string) => void, serve?: import("../lib/serve.js").ServeModel | null, tableCooked?: boolean, onCookedTable?: (tableId: string) => void, avoid?: string[] | null, cookNight?: boolean, mealBLines?: string[], people?: { id: string, name: string, emoji?: string }[], onReadTargets?: (ids: string[]) => Promise<Record<string, any>> }} props `people` = the household the viewer may cook for; `onReadTargets` reads their targets (null = unreadable); `mealBLines` = a second-Sunday-dish night's own lines (the Plan row's); `cookNight` = this page is the shared pot's own cook night; `avoid` = the viewer's avoid list (null = unread); picks they avoid are left off
 */
export function RecipeView({
  recipe,
  loading,
  from,
  servings,
  date = undefined,
  tableId,
  tableUnresolved = false,
  potRows,
  unshopped = false,
  onPromote,
  avoided = false,
  onAvoid = undefined,
  avoid = [],
  cookNight = false,
  mealBLines = [],
  entry = undefined,
  onCooked = undefined,
  onUncooked = undefined,
  onCookComment = undefined,
  serve = null,
  tableCooked = false,
  onCookedTable = undefined,
  people = [],
  onReadTargets = undefined,
}) {
  const [avoidBusy, setAvoidBusy] = useState(false);
  const [promoting, setPromoting] = useState(
    /** @type {null | "busy" | "done" | "error"} */ (null),
  );
  // COOK FOR N (D-03): null follows the plan or the table; a number is the
  // cook's own choice, and only then do the amounts leave the plan's
  const [cookN, setCookN] = useState(/** @type {number | null} */ (null));
  const [eaterIds, setEaterIds] = useState(/** @type {string[]} */ ([]));
  const [guests, setGuests] = useState(/** @type {{ id: string, name: string }[]} */ ([]));
  const [guestName, setGuestName] = useState("");
  const [targetsById, setTargetsById] = useState(/** @type {Record<string, any>} */ ({}));
  const haveKey = `mise.have.${recipe?.id ?? ""}`;
  const [have, setHave] = useState(() => {
    try {
      return /** @type {string[]} */ (JSON.parse(localStorage.getItem(haveKey) ?? "[]"));
    } catch {
      return /** @type {string[]} */ ([]);
    }
  });
  const toggleHave = (/** @type {string} */ food) => {
    const next = have.includes(food) ? have.filter((f) => f !== food) : [...have, food];
    setHave(next);
    try {
      localStorage.setItem(haveKey, JSON.stringify(next));
    } catch {
      // storage refused: the ticks just do not survive a reload
    }
  };
  const origin = originOf(from);
  // the recipe page holds the screen as well as Cook mode. Reading the steps
  // off THIS page with full hands is exactly when it used to sleep, because
  // only Cook mode ever asked for a lock.
  const [awake, setAwake] = useState(
    /** @type {import("../lib/awake.js").AwakeState} */ ({
      held: false,
      supported: true,
      reason: "",
      via: "none",
    }),
  );
  useEffect(() => keepAwake(setAwake), []);
  if (!recipe)
    return html`<div class="empty">
      ${loading ? "loading…" : "recipe not found"}, <a href=${origin.hash}>go back</a>
    </div>`;
  const n = recipe.nutrition ?? {};
  // portion-aware: cook exactly what the plan says to eat, not the whole
  // recipe (the fix for cooking a serves-2 dish and eating both portions)
  const basePlan = cookPlan(recipe, servings);
  const plan = (() => {
    const ings = basePlan.ingredients ?? [];
    if (basePlan.mode === "bowl") return basePlan;
    if (!potRows || potRows.length !== ings.length) return basePlan;
    const merged = ings.map((ing, i) => {
      const p = potRows[i];
      return p && p.food === ing.food && p.unit === ing.unit ? { ...ing, qty: p.qty } : null;
    });
    if (merged.some((x) => x === null)) return basePlan;
    return {
      ...basePlan,
      ingredients: /** @type {Record<string, any>[]} */ (merged),
      mode: basePlan.mode === "batch" ? basePlan.mode : "scaled",
      note: basePlan.mode === "batch" ? basePlan.note : "Amounts for tonight's table.",
    };
  })();
  const scalable = !rotates(recipe) && plan.mode !== "bowl";
  const planned = Boolean(servings) || plan !== basePlan;
  const makes = Math.max(1, Number(recipe.servings) || 1);
  const baseN = planned ? Math.max(COOK_FOR_MIN, Math.round(plan.cookServings)) : makes;
  const eating = whoIsEating(recipe, [
    ...eaterIds
      .filter((id) => id in targetsById)
      .map((id) => ({
        id,
        name: people.find((p) => p.id === id)?.name ?? id,
        targets: targetsById[id],
      })),
    ...guests.map((g) => ({ ...g, guest: true })),
  ]);
  const pickedAny = eaterIds.length + guests.length > 0;
  const togglePerson = async (/** @type {string} */ id) => {
    if (eaterIds.includes(id)) {
      const next = eaterIds.filter((x) => x !== id);
      setEaterIds(next);
      setCookN(null);
      return;
    }
    setEaterIds([...eaterIds, id]);
    setCookN(null);
    if (!(id in targetsById) && onReadTargets) {
      const got = /** @type {Record<string, any>} */ (await onReadTargets([id]).catch(() => ({})));
      setTargetsById((cur) => ({ ...cur, [id]: got?.[id] ?? null }));
    }
  };
  const addGuest = () => {
    const name = guestName.trim().slice(0, 30);
    if (!name) return;
    setGuests([...guests, { id: `guest:${Date.now()}`, name }]);
    setGuestName("");
    setCookN(null);
  };
  // people picked and no manual tap since: the pot follows the people
  const peopleN = pickedAny && eating.cookPortions > 0 ? eating.cookPortions : null;
  const wantN = cookN ?? peopleN;
  const forN = scalable && wantN !== null ? cookFor(recipe, wantN) : null;
  const shownN = forN ? forN.portions : baseN;
  const forLine = scalable ? cookFor(recipe, shownN) : null;
  const ingredients = forN ? forN.ingredients : plan.ingredients;
  // an optional row the viewer avoids never refuses the dish (plan.js), so it
  // is left off their list here, and the page says so (1.96 Final Gate, Red
  // Team F2: Elliot read "peanut butter (sweet option)" with nothing around it)
  const optionalOff = leftOffFor(
    ingredients.filter((/** @type {any} */ i) => i.optional),
    avoid,
  ).left;
  const step = (/** @type {number} */ by) =>
    setCookN(Math.min(COOK_FOR_MAX, Math.max(COOK_FOR_MIN, shownN + by)));
  return html`
    <div class="view detail">
      <a class="backlink" href=${origin.hash}>${origin.label}</a>
      <h1>${recipe.name}</h1>
      <div class="meta num">
        ${recipe.totalTime}m ·${" "}
        ${
          forN
            ? html`cooking for ${forN.portions}`
            : plan.mode === "bowl"
              ? html`one portion, yours`
              : plan.mode === "single"
                ? html`your plate`
                : plan.mode === "scaled"
                  ? html`the whole pot`
                  : html`makes extra on purpose`
        }
        · ${recipe.effort}
        ${(recipe.purpose ?? []).map((/** @type {string} */ p) => html`<span class="tag ${p}">${p === "pre-activity" ? "pre-act" : p}</span>`)}
        ${
          (recipe.tags ?? []).includes("ai-special") &&
          html`<span class="tag">✨ AI special · estimated macros</span>`
        }
        ${
          (recipe.tags ?? []).includes("hbp-annotated") &&
          html`<span class="tag">📖 scanned recipe · estimated macros</span>`
        }
      </div>
      <p class="hint">${recipe.description}</p>
      ${
        typeof recipe.synopsis === "string" &&
        recipe.synopsis.trim() &&
        html`<div class="tile synopsis" role="note">
          <div class="k">GAME PLAN</div>
          <p>${recipe.synopsis}</p>
        </div>`
      }
      ${
        entry &&
        onCooked &&
        html`<${CookTimer}
          entry=${entry}
          statedMinutes=${recipe.totalTime}
          onCooked=${onCooked}
          onUncooked=${onUncooked}
          onCookComment=${onCookComment}
        />`
      }
      ${
        onPromote &&
        untrustedForAutoPlan(recipe) &&
        html`<div class="actions">
          <button
            class="primary"
            disabled=${promoting === "busy"}
            onClick=${async () => {
              setPromoting("busy");
              try {
                await onPromote(recipe);
                setPromoting("done");
              } catch {
                setPromoting("error");
              }
            }}
          >
            ${promoting === "busy" ? "PROMOTING…" : "LET THE PLANNER USE THIS"}
          </button>
          <p class="hint">
            until then it stays choosable by hand and never auto-planned into anyone's week.
          </p>
          ${promoting === "error" && html`<p class="hint scanerr">could not save, try again</p>`}
        </div>`
      }
      ${
        promoting === "done" &&
        html`<p class="hint" role="status">promoted: the planner can use this recipe now.</p>`
      }
      ${
        onAvoid &&
        recipe?.id &&
        html`<div class="actions">
          <button
            class=${avoided ? "primary" : ""}
            disabled=${avoidBusy}
            onClick=${async () => {
              setAvoidBusy(true);
              try {
                await onAvoid(recipe.id, !avoided);
              } finally {
                setAvoidBusy(false);
              }
            }}
          >
            ${
              avoidBusy
                ? "SAVING…"
                : avoided
                  ? "ON YOUR NEVER-AGAIN LIST, TAP TO ALLOW IT BACK"
                  : "NEVER SUGGEST THIS AGAIN"
            }
          </button>
          <p class="hint">
            ${
              avoided
                ? "the week generator skips this, and it stays off your shopping list."
                : "keeps the recipe, but the week generator stops choosing it for you."
            }
          </p>
        </div>`
      }

      <div class="macros4">
        <div class="tile">
          <div class="k">kcal</div>
          <div class="v">${n.calories}</div>
        </div>
        <div class="tile">
          <div class="k">Protein</div>
          <div class="v">${n.protein}<small>g</small></div>
        </div>
        <div class="tile">
          <div class="k">Carbs</div>
          <div class="v">${n.carbs}<small>g</small></div>
        </div>
        <div class="tile">
          <div class="k">Fat</div>
          <div class="v">${n.fat}<small>g</small></div>
        </div>
      </div>

      ${
        !forN &&
        plan.note &&
        html`<div class="tile portion ${plan.mode}" role="note">
          <div class="k">
            ${
              plan.mode === "batch"
                ? "🍲 batch, save the extra"
                : plan.mode === "bowl"
                  ? "🥣 one portion, yours"
                  : plan.mode === "single"
                    ? "🍽️ cooking your portion"
                    : plan.mode === "scaled"
                      ? "👨‍🍳 family batch, amounts scaled up"
                      : "portion"
            }
          </div>
          <div class="d">${plan.note}</div>
        </div>`
      }
      ${!awake.held && awake.reason && html`<p class="hint awakewhy">☀ ${awake.reason}</p>`}
      ${
        tableUnresolved &&
        html`<div class="tile serve">
          <div class="serve-title">SERVE</div>
          <p class="hint">
            this table hasn't synced to this device yet, who-gets-what and the COOKED tap appear
            once it loads (or on the device that set the table up).
          </p>
        </div>`
      }
      ${
        tableId &&
        onCookedTable &&
        html`<div class="tile serve">
          <div class="serve-title">
            SERVE${serve && serve.rows.length > 0 ? "" : " · same plate for everyone"}
          </div>
          ${serve && serve.rows.length > 0 && html`<div class="serve-sub">Amounts for tonight's table.</div>`}
          ${(serve?.rows ?? []).map((r) =>
            r.kind === "aside"
              ? html`<div class="serve-seat aside" key=${r.id}>
                  <div class="serve-name">SET ASIDE</div>
                  <div class="serve-line">
                    ${r.name.toUpperCase()}'s portion, ${r.fraction}, set
                    apart${
                      // "not for Sam: ... Do not plate it." is its own sentence
                      // (1.96 re-gate, Engineer F7)
                      r.note
                        ? /^not for /.test(r.note)
                          ? `. ${r.note.replace(/^n/, "N")}`
                          : ` (${r.note})`
                        : ""
                    }
                  </div>
                </div>`
              : html`<div class="serve-seat" key=${r.id}>
                  <div class="serve-name">${r.name.toUpperCase()}</div>
                  ${
                    r.lines && r.lines.length > 0
                      ? r.lines.map(
                          (line, i) => html`<div class="serve-line" key=${i}>${line}</div>`,
                        )
                      : html`<div class="serve-line">${r.fraction}</div>`
                  }
                  ${r.note && html`<div class="serve-line hint">${r.note}</div>`}
                </div>`,
          )}
          ${(serve?.cookNotes ?? []).map((c, i) => html`<div class="hint" key=${i}>👨‍🍳 ${c}</div>`)}
          <div class="actions">
            ${
              tableCooked
                ? html`<span class="k">COOKED ✓</span> ${
                      onUncooked &&
                      html`<button
                        class="linktext"
                        aria-label="Undo: the table is not cooked"
                        onClick=${() => onUncooked({ table: tableId, date })}
                      >
                        undo
                      </button>`
                    }`
                : html`<button class="primary" onClick=${() => onCookedTable(tableId)}>
                    ■ SERVED: MARK THE TABLE COOKED
                  </button>`
            }
          </div>
        </div>`
      }
      ${
        // MEAL B NIGHT: the rest was prepped Sunday and only the meat cooks
        // tonight, so the stored batch text ("cook the whole pot Sunday") is
        // replaced by the Plan row's own lines, and the two screens agree
        mealBLines.length > 0 &&
        html`<div class="tile portion batch" role="note">
          <div class="k">🥩 Tonight: the rest was prepped Sunday</div>
          ${mealBLines.map((line, i) => html`<div class="d" key=${`mb${i}`}>${line}</div>`)}
        </div>`
      }
      ${
        recipe.batchPrep &&
        mealBLines.length === 0 &&
        html`<div class="tile portion batch" role="note">
          ${
            recipe.batchPrep.sundayComponent &&
            html`<div>
              <div class="k">
                ${
                  // ON THE NIGHT THE POT IS COOKED the steps below ARE the cook
                  // (shrike item 13): telling him they assume it was done ahead
                  // was wrong on exactly the night he makes it
                  cookNight
                    ? "🍲 Tonight you make the whole pot: follow every step below"
                    : "🍲 BATCH PREP: cook this AHEAD, the steps below assume it's done"
                }
              </div>
              <div class="d">${recipe.batchPrep.sundayComponent}</div>
            </div>`
          }
          ${
            recipe.batchPrep.weekdayAssembly &&
            html`<div>
              <div class="k">
                ${cookNight ? "The nights after, from the fridge" : "Day-of assembly"}
              </div>
              <div class="d">${recipe.batchPrep.weekdayAssembly}</div>
            </div>`
          }
        </div>`
      }
      ${
        rotates(recipe) &&
        (() => {
          const rotationDate = entry?.date ?? date ?? localIsoDate(new Date());
          const noun = rotationNoun(recipe);
          const chosen = rotateComponents(recipe.rotation, rotationDate);
          // a pick the viewer avoids is left off and named (shrike item 3)
          const kept = leftOffFor(chosen.kept, avoid);
          const rot = leftOffFor(chosen.rotated, avoid);
          const leftOff = [...kept.left, ...rot.left];
          const ratio = plan.eatServings / Math.max(1, Number(recipe.servings) || 1);
          const q = (/** @type {any} */ c) =>
            formatRecipeQty(scaleQty(Number(c.qty) || 0, c.unit, ratio), c.unit);
          const picked = new Set(chosen.picks.map((/** @type {any} */ c) => c.food));
          const offShelf = (recipe.rotation.pool ?? [])
            .filter((/** @type {any} */ c) => !picked.has(c.food))
            .map((/** @type {any} */ c) => c.food);
          return html`<div class="card rotation">
            <h2 class="block-title">Ingredients · today's ${noun}</h2>
            <p class="hint">
              ${`${chosen.rotated.length} of ${recipe.rotation.pool.length} toppings, chosen for ${rotationDate}. Same day, same ${noun}. Put in exactly these, at these amounts.`}
            </p>
            <div>
              ${kept.mine.map(
                (/** @type {any} */ c) =>
                  html`<div class="ing staple" key=${c.food}>
                    <span>${c.food} <span class="pantry-mark">every day</span></span>
                    <span class="q">${q(c)}</span>
                  </div>`,
              )}
              ${rot.mine.map(
                (/** @type {any} */ c) =>
                  html`<div class="ing" key=${c.food}>
                    <span>${c.food}</span>
                    <span class="q">${q(c)}</span>
                  </div>`,
              )}
            </div>
            <div class="row">
              <span class="k">This ${noun} comes to</span>
              <span class="status num"
                >${`${Math.round(chosen.macros.calories * ratio)} kcal · ${Math.round(chosen.macros.protein * ratio)} g`}</span
              >
            </div>
            ${
              chosen.withinTolerance
                ? null
                : html`<p class="hint">
                    ⚠️ No combination of these hits the stated macros. This is the closest, and the
                    pool or the tolerance needs a look.
                  </p>`
            }
            ${
              leftOff.length > 0 &&
              html`<p class="hint redflag" role="note">
                ${
                  avoid === null
                    ? "Not checked: your profile could not be read, so nothing is listed. Check signal and reopen."
                    : `Left off for you: ${leftOff.map((/** @type {any} */ c) => c.food).join(", ")}.`
                }
              </p>`
            }
            ${
              offShelf.length > 0 &&
              html`<p class="hint offshelf">
                ${`Not in today's ${noun}, keep them on the shelf for other days: ${offShelf.join(" · ")}`}
              </p>`
            }
          </div>`;
        })()
      }
      ${
        // CHECK THE LABEL (shrike item 8): a packaged food whose allergen
        // status is the brand's, for the viewer who avoids that allergen
        labelChecks(recipe, avoid ?? []).map(
          (line, i) =>
            html`<p class="hint redflag" role="note" key=${`lbl${i}`}>
              ${line.replace(/^check/, "Check")}.
            </p>`,
        )
      }
      ${
        forLine &&
        html`<div class="tile cookfor" role="group" aria-label="Cook for">
          <div class="cookfor-row">
            <span class="k">COOK FOR</span>
            <button
              class="cookfor-btn"
              aria-label="One portion fewer"
              disabled=${shownN <= COOK_FOR_MIN}
              onClick=${() => step(-1)}
            >
              −
            </button>
            <span class="cookfor-n num" aria-live="polite"
              >${!forN && planned && plan.cookServings !== baseN ? "about " : ""}${shownN}</span
            >
            <button
              class="cookfor-btn"
              aria-label="One portion more"
              disabled=${shownN >= COOK_FOR_MAX}
              onClick=${() => step(1)}
            >
              +
            </button>
            <span class="k">portion${shownN === 1 ? "" : "s"}</span>
          </div>
          <p class="hint">
            ${
              // a reheat night cooks nothing: "what the plan cooks" was
              // wrong there (1.96 re-gate round 2, Usability R2-2)
              forN || !planned || mealBLines.length > 0 || (tableId && !cookNight)
                ? forLine.line
                : `${forLine.asWritten} The amounts below are what the plan cooks; tap + or − to cook a different number.`
            }
          </p>
          ${
            forN &&
            html`<p class="hint">
              ${
                hasInlineAmounts(recipe)
                  ? "The amounts below and in the steps are scaled."
                  : "The amounts below are scaled; the steps are written for the recipe as written."
              }
            </p>`
          }
          ${
            (people.length > 0 || pickedAny) &&
            html`<div class="eaters">
              <div class="k">WHO'S EATING</div>
              <div class="eater-chips">
                ${people.map(
                  (p) =>
                    html`<button
                      key=${p.id}
                      class="chip ${eaterIds.includes(p.id) ? "on" : ""}"
                      aria-pressed=${eaterIds.includes(p.id)}
                      onClick=${() => togglePerson(p.id)}
                    >
                      ${p.emoji ? `${p.emoji} ` : ""}${p.name}
                    </button>`,
                )}
                ${guests.map(
                  (g) =>
                    html`<button
                      key=${g.id}
                      class="chip on"
                      aria-label=${`Remove ${g.name}`}
                      onClick=${() => {
                        const next = guests.filter((x) => x.id !== g.id);
                        setGuests(next);
                        setCookN(null);
                      }}
                    >
                      ${g.name} ×
                    </button>`,
                )}
              </div>
              <div class="eater-add">
                <input
                  type="text"
                  placeholder="add a name"
                  aria-label="Add someone without a profile"
                  value=${guestName}
                  maxlength="30"
                  onInput=${(/** @type {any} */ e) => setGuestName(e.currentTarget.value)}
                  onKeyDown=${(/** @type {KeyboardEvent} */ e) => {
                    if (e.key === "Enter") addGuest();
                  }}
                />
                <button class="secondary" onClick=${addGuest} disabled=${!guestName.trim()}>
                  ADD
                </button>
              </div>
              ${eating.rows.map(
                (r) =>
                  html`<p class="hint eater-line ${r.blocked.length ? "redflag" : ""}" key=${r.id}>
                    ${
                      r.blocked.length
                        ? `${r.name}: not counted, ${r.blocked.join("; ")}`
                        : `${r.name}: ${portionsLabel(r.portions)}${r.kcal ? `, about ${r.kcal} kcal` : ""}${r.protein ? ` and ${r.protein} g protein` : ""}`
                    }
                  </p>`,
              )}
              ${eaterIds
                .filter((id) => !(id in targetsById))
                .map(
                  (id) =>
                    html`<p class="hint" key=${`l${id}`}>
                      reading ${people.find((p) => p.id === id)?.name ?? id}…
                    </p>`,
                )}
              ${
                eating.total > 0 &&
                html`<p class="hint">
                  ${`Together ${portionsLabel(Math.round(eating.total * 100) / 100)}; cooking ${portionsLabel(eating.cookPortions)}. A typed name counts 1 portion; a profile counts its own.`}
                </p>`
              }
            </div>`
          }
          ${
            forN &&
            planned &&
            html`<div class="actions">
              <button class="secondary" onClick=${() => setCookN(null)}>
                BACK TO THE PLAN'S AMOUNTS
              </button>
            </div>`
          }
        </div>`
      }
      ${
        !rotates(recipe) &&
        html`${(() => {
            const labels = [
              ...(Array.isArray(recipe.equipment) ? recipe.equipment : [])
                .map((/** @type {string} */ id) => EQUIPMENT.find((e) => e.id === id)?.label)
                .filter(Boolean),
              ...(Array.isArray(recipe.tools) ? recipe.tools : []).filter(
                (/** @type {any} */ t) => typeof t === "string" && t.trim(),
              ),
            ];
            return (
              labels.length > 0 &&
              html`<h2 class="block-title">Equipment</h2>
                <p class="hint equipment">${labels.join(" · ")}</p>`
            );
          })()}
          <h2 class="block-title">Ingredients</h2>
          ${
            optionalOff.length > 0 &&
            html`<p class="hint redflag" role="note">
              ${
                avoid === null
                  ? "Not checked: your profile could not be read, so the optional extras are not listed. Check signal and reopen."
                  : `Left off for you: ${optionalOff.map((/** @type {any} */ c) => c.food).join(", ")}.`
              }
            </p>`
          }
          <div>
            ${ingredients
              .filter((/** @type {any} */ i) => !optionalOff.includes(i))
              .map(
                (/** @type {Record<string, any>} */ i) => html`
                  <div
                    class="ing ${i.staple ? "staple" : ""} ${have.includes(i.food) ? "have" : ""}"
                    role="checkbox"
                    aria-checked=${have.includes(i.food)}
                    tabindex="0"
                    onClick=${() => toggleHave(i.food)}
                    onKeyDown=${(/** @type {KeyboardEvent} */ e) => {
                      if (e.key === " " || e.key === "Enter") {
                        e.preventDefault();
                        toggleHave(i.food);
                      }
                    }}
                  >
                    <span>
                      <span class="tick" aria-hidden="true"
                        >${have.includes(i.food) ? "✓" : ""}</span
                      >
                      ${i.food}${i.note ? html` <span class="note">(${i.note})</span>` : ""}
                      ${i.staple ? html` <span class="pantry-mark">pantry</span>` : ""}
                    </span>
                    <span class="q">${formatRecipeQty(i.qty, i.unit)}</span>
                  </div>
                `,
              )}
          </div>`
      }

      <h2 class="block-title">Steps</h2>
      ${
        unshopped &&
        html`<p class="hint receiptnote">
          No receipt scanned for this week yet, so nothing here is confirmed bought. Cook it anyway
          if you already have the food.
          <a class="secondary linkbtn receiptbtn" href="#/list">SCAN THE RECEIPT →</a>
        </p>`
      }
      <ol class="steps">
        ${(recipe.instructions ?? []).map(
          (/** @type {{ step: number, text: string, notes?: string[] }} */ s) => {
            const v = stepView(s, ingredients, {
              asWritten: ingredients.every(
                (/** @type {any} */ row, /** @type {number} */ k) =>
                  Number(row?.qty) === Number(recipe.ingredients?.[k]?.qty),
              ),
              hbp: (recipe.tags ?? []).includes("hbp-annotated"),
            });
            return html`<li key=${s.step}>
              <div>
                ${v.text}
                ${v.notes.map((note, k) => html`<p class="step-note" key=${k}>${note}</p>`)}
              </div>
            </li>`;
          },
        )}
      </ol>
    </div>
  `;
}
