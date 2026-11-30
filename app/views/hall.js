import { html } from "htm/preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { COURTS, MEALS, loadMeal, mealsOn, quotaFor } from "../lib/hall.js";
import { composeTray } from "../lib/dininghall.js";
import { scanHallPlate } from "../lib/worker.js";
import { localIsoDate } from "../lib/dates.js";

/**
 * THE DINING HALL, made reachable (P10).
 * @param {{
 *   targets?: Record<string, any> | null,
 *   onAddToPlan?: (meal: string, tray: Record<string, any>, court: string, date: string, slot: string) => void,
 *   forDate?: string,
 *   forMeal?: string
 * }} props
 */
export function HallView({ targets = null, onAddToPlan, forDate = "", forMeal = "" }) {
  const today = localIsoDate(new Date());
  const [court, setCourt] = useState(COURTS[0]?.id ?? "Earhart");
  // opened from a swipe slot: the date and meal are already decided, so they
  // are the starting values rather than another two questions
  const [date, setDate] = useState(forDate || today);
  const [meal, setMeal] = useState(
    forMeal ? forMeal.charAt(0).toUpperCase() + forMeal.slice(1).toLowerCase() : "Dinner",
  );
  const [state, setState] = useState(/** @type {"idle"|"loading"|"done"|"error"} */ ("idle"));
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [err, setErr] = useState("");
  const [loaded, setLoaded] = useState(/** @type {any} */ (null));
  // what the rest of the day already provides, typed by the person: the app
  // cannot know what a buffet plate weighed
  const [eatenCal, setEatenCal] = useState("");
  const [eatenPro, setEatenPro] = useState("");
  const [plateBusy, setPlateBusy] = useState(false);
  const [plateErr, setPlateErr] = useState("");
  const [plate, setPlate] = useState(/** @type {any} */ (null));
  const plateRef = useRef(/** @type {HTMLInputElement | null} */ (null));
  const abortRef = useRef(/** @type {AbortController | null} */ (null));

  const scanPlate = async (/** @type {any} */ e) => {
    const file = e.currentTarget.files?.[0];
    e.currentTarget.value = "";
    if (!file || !loaded?.priced?.length || plateBusy) return;
    setPlateBusy(true);
    setPlateErr("");
    setPlate(null);
    try {
      const items = loaded.priced.map((/** @type {any} */ i) => ({
        id: i.id,
        name: i.name,
        calories: i.calories,
        protein: i.protein,
        servingSize: i.servingSize ?? "",
      }));
      setPlate(await scanHallPlate(file, items));
    } catch (err) {
      setPlateErr(err instanceof Error ? err.message : "that scan failed, try again");
    }
    setPlateBusy(false);
  };

  useEffect(() => () => abortRef.current?.abort(), []);

  const dayTarget = {
    calories: Number(targets?.macros?.calories) || 0,
    protein: Number(targets?.macros?.protein) || 0,
  };
  const already = { calories: Number(eatenCal) || 0, protein: Number(eatenPro) || 0 };
  const slotCount = Array.isArray(targets?.mealSlots) ? targets.mealSlots.length : 3;
  const [mealsLeftDraft, setMealsLeft] = useState(/** @type {string | null} */ (null));
  const mealsLeft = mealsLeftDraft ?? String(Math.max(1, slotCount));
  const evenQuota = quotaFor(dayTarget, already, Number(mealsLeft) || 1);
  const isSwipe = Boolean(forDate && forMeal);
  const statedTray = (() => {
    const cur = (Array.isArray(targets?.currencies) ? targets.currencies : []).find(
      (/** @type {any} */ c) => c?.venue === "buffet" && Number(c?.estProtein) > 0,
    );
    if (!cur) return null;
    return {
      calories:
        Number(cur.estCalories) > 0 ? Math.round(Number(cur.estCalories)) : evenQuota.calories,
      protein: Math.round(Number(cur.estProtein)),
    };
  })();
  const quota = isSwipe
    ? (statedTray ?? {
        calories: Math.round(evenQuota.calories * 1.15),
        protein: Math.round(evenQuota.protein * 1.5),
      })
    : evenQuota;
  const avoid = Array.isArray(targets?.avoidAllergens) ? targets.avoidAllergens : [];

  const load = async () => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setState("loading");
    setErr("");
    setLoaded(null);
    setProgress({ done: 0, total: 0 });
    try {
      const r = await loadMeal(court, date, meal, {
        onProgress: (done, total) => setProgress({ done, total }),
      });
      // a stale request must not overwrite a newer one: the fetch itself is
      // no longer abortable (it goes through the Worker), so the guard moves
      // here rather than disappearing
      if (ac.signal.aborted) return;
      setLoaded(r);
      setState("done");
    } catch (e) {
      if (ac.signal.aborted) return;
      setErr(e instanceof Error ? e.message : "that did not load");
      setState("error");
    }
  };

  const tray = loaded?.priced?.length
    ? composeTray(loaded.priced, quota, { avoidAllergens: avoid })
    : null;

  const availableMeals = loaded?.day ? mealsOn(loaded.day) : MEALS;

  return html`
    <section class="card">
      <h2>🎫 Meal swipe · pick my tray</h2>
      <p class="hint">Pick the court; the tray comes from what it is serving today.</p>

      <div class="row">
        <span class="k">Court</span>
        <select
          aria-label="Dining court"
          value=${court}
          onChange=${(/** @type {any} */ e) => setCourt(e.currentTarget.value)}
        >
          ${COURTS.map((c) => html`<option key=${c.id} value=${c.id}>${c.label}</option>`)}
        </select>
      </div>
      <div class="row">
        <span class="k">Meal</span>
        <select
          aria-label="Meal"
          value=${meal}
          onChange=${(/** @type {any} */ e) => setMeal(e.currentTarget.value)}
        >
          ${availableMeals.map((m) => html`<option key=${m} value=${m}>${m}</option>`)}
        </select>
      </div>
      <div class="row">
        <span class="k">Date</span>
        <input
          type="date"
          aria-label="Date"
          value=${date}
          onInput=${(/** @type {any} */ e) => setDate(e.currentTarget.value)}
        />
      </div>

      ${
        !(isSwipe && statedTray) &&
        html`<p class="hint">
            Already eaten today, if you know it. Leave blank and the tray aims at your whole day,
            which is only right if this is your first meal.
          </p>
          <div class="row">
            <span class="k">kcal so far</span>
            <input
              inputmode="numeric"
              aria-label="Calories already eaten today"
              placeholder="0"
              value=${eatenCal}
              onInput=${(/** @type {any} */ e) => setEatenCal(e.currentTarget.value)}
            />
          </div>
          <div class="row">
            <span class="k">protein so far</span>
            <input
              inputmode="numeric"
              aria-label="Protein already eaten today"
              placeholder="0"
              value=${eatenPro}
              onInput=${(/** @type {any} */ e) => setEatenPro(e.currentTarget.value)}
            />
          </div>
          <div class="row">
            <span class="k">meals left today</span>
            <input
              inputmode="numeric"
              aria-label="Meals left to eat today, including this one"
              value=${mealsLeft}
              onInput=${(/** @type {any} */ e) => setMealsLeft(e.currentTarget.value)}
            />
          </div>
          <p class="hint">
            Including this one. Set it to 1 if this is your last meal of the day and the tray
            should carry everything you have left.
          </p>`
      }

      <div class="row">
        <span class="k">This tray aims at</span>
        <span class="status num">${quota.calories} kcal · ${quota.protein} g</span>
      </div>
      ${
        isSwipe &&
        html`<p class="hint">
          Load up on protein here: it is free at the hall, and the rest of the day is planned
          around this tray.
        </p>`
      }

      <div class="actions">
        <button class="primary" onClick=${load} disabled=${state === "loading"}>
          ${state === "loading" ? "READING THE MENU…" : "BUILD MY TRAY"}
        </button>
      </div>

      ${
        state === "loading" &&
        progress.total > 0 &&
        html`<p class="hint">
          reading ${progress.done} of ${progress.total} dishes, each one's numbers are a separate
          lookup, which is why this is not instant
        </p>`
      }
      ${state === "error" && html`<p class="hint">⚠️ ${err}</p>`}
      ${
        state === "done" &&
        loaded &&
        loaded.published === false &&
        html`<p class="hint">⚠️ ${court} has not published this menu yet.</p>`
      }
      ${
        state === "done" &&
        loaded &&
        loaded.listed.length === 0 &&
        html`<p class="hint">${court} is not serving ${meal} on ${date}.</p>`
      }
    </section>

    ${
      tray &&
      html`<section class="card">
        <h3>${court} · ${meal}</h3>
        <p class="hint">
          ${loaded.priced.length} of ${loaded.listed.length} dishes published numbers. The rest
          cannot be composed with and are listed below.
        </p>

        ${
          tray.picks.length === 0
            ? html`<p class="hint">
                Nothing on this menu can meet that quota without breaking your allergen rules. Try
                another court, or another meal.
              </p>`
            : html`<ul class="tray">
                ${tray.picks.map(
                  (/** @type {any} */ p) => html`<li key=${p.name}>
                    <strong>${p.servings}×</strong> ${p.name}
                    <small class="hint">
                      ${
                        p.servingSize ? `${p.servingSize} each · ` : ""
                      }${Math.round(p.calories)} kcal · ${Math.round(p.protein)} g protein</small
                    >
                  </li>`,
                )}
              </ul>`
        }

        <div class="row">
          <span class="k">Tray total</span>
          <span class="status num"
            >${Math.round(tray.calories)} kcal · ${Math.round(tray.protein)} g</span
          >
        </div>
        <div class="row">
          <span class="k">Against the quota</span>
          <span class="status ${tray.meets.calories && tray.meets.protein ? "ok" : "warn"}">
            ${tray.meets.protein ? "protein ✓" : "protein short"} ·
            ${tray.meets.calories ? "calories ✓" : "calories short"}
          </span>
        </div>

        <p class="hint">⚠️ ${tray.caution}</p>

        ${
          tray.excluded.length > 0 &&
          html`<details>
            <summary class="hint">${tray.excluded.length} dishes it could not use</summary>
            <ul class="hint">
              ${tray.excluded
                .slice(0, 25)
                .map(
                  (/** @type {any} */ x) =>
                    html`<li key=${x.name}>${x.name}: ${x.because.join(", ")}</li>`,
                )}
            </ul>
          </details>`
        }

        ${
          onAddToPlan &&
          tray.picks.length > 0 &&
          html`<div class="actions">
            <button class="secondary" onClick=${() => onAddToPlan(meal, tray, court, date, forMeal || "")}>
              PUT THIS ON ${date === today ? "TODAY" : "THAT DAY"}'S PLAN
            </button>
          </div>`
        }

        <div class="actions">
          <button
            class="secondary"
            disabled=${plateBusy}
            onClick=${() => plateRef.current?.click()}
          >
            ${plateBusy ? "READING THE TRAY…" : "📷 SCAN MY PLATE"}
          </button>
          <input
            ref=${plateRef}
            class="visuallyhidden"
            type="file"
            accept="image/*"
            capture="environment"
            tabindex="-1"
            aria-hidden="true"
            disabled=${plateBusy}
            onChange=${scanPlate}
          />
        </div>
        <p class="hint">
          sat down with your real tray: photograph it and the plate is matched to what this court
          published today, portions counted, macros from Purdue's own numbers.
        </p>
        ${plateErr && html`<p class="hint scanerr" role="status">${plateErr}</p>`}
        ${
          plate &&
          html`<section class="card" role="status">
            <h3>📷 your plate</h3>
            ${
              plate.picks.length === 0 && plate.extras.length === 0
                ? html`<p class="hint">nothing on the photo matched, try a clearer shot</p>`
                : html`<ul class="tray">
                    ${plate.picks.map(
                      (/** @type {any} */ p) => html`<li key=${p.name}>
                        <strong>${p.servings}×</strong> ${p.name}
                        <small class="hint">
                          ${p.servingSize ? `${p.servingSize} each · ` : ""}${p.calories} kcal ·
                          ${p.protein} g protein</small
                        >
                      </li>`,
                    )}
                    ${plate.extras.map(
                      (/** @type {any} */ x) => html`<li key=${x.name}>
                        ${x.name}
                        <small class="hint">
                          not on the published menu · ~${x.calories} kcal · ~${x.protein} g</small
                        >
                      </li>`,
                    )}
                  </ul>`
            }
            <div class="row">
              <span class="k">Plate total</span>
              <span class="status num">${plate.calories} kcal · ${plate.protein} g protein</span>
            </div>
            ${plate.notes.map((/** @type {string} */ n, /** @type {number} */ i) => html`<p class="hint" key=${i}>${n}</p>`)}
            <p class="hint">
              a court serving is whatever the server put on the plate, this is an estimate of an
              estimate, honest about it.
            </p>
            ${
              onAddToPlan &&
              (plate.picks.length > 0 || plate.extras.length > 0) &&
              html`<div class="actions">
                <button
                  class="secondary"
                  onClick=${() =>
                    onAddToPlan(
                      meal,
                      { ...plate, picks: [...plate.picks, ...plate.extras] },
                      court,
                      date,
                      forMeal || "",
                    )}
                >
                  LOG THIS AS ${date === today ? "TODAY" : "THAT DAY"}'S ${meal.toUpperCase()}
                </button>
              </div>`
            }
          </section>`
        }
      </section>`
    }
  `;
}
