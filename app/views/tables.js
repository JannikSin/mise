import { html } from "htm/preact";
import { tokenBroken } from "../lib/github.js";
import { useEffect, useState } from "preact/hooks";
import { recipesById, shiftWeek, SLOT_KEYS, SLOT_META } from "../lib/plan.js";
import { parseLocalIso } from "../lib/dates.js";
import {
  brigadeCovers,
  namedSlotLine,
  ruleRecipeCheck,
  sundayBatchOn,
  sundayTwoPotsOn,
  twoPotSplit,
  batchesOnSave,
} from "../lib/tables.js";
import { autoPlanEligible } from "../lib/plan.js";
import { cookDaysLabel } from "./brigade-lines.js";
import { PeopleSection } from "./people.js";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** [2, 3, 4] -> "Tue, Wed and Thu" */
const dayList = (/** @type {number[] | undefined} */ ds) => {
  const names = (ds ?? []).map((d) => WEEKDAYS[d] ?? "");
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : (names[0] ?? "");
};
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

/** @param {string} iso @param {number} n */
const plusDays = (iso, n) => {
  const t = new Date(`${iso}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

const SLOTS = SLOT_KEYS.map((key) => ({ key, ...(SLOT_META[key] ?? { label: key, full: key }) }));

/**
 * Tables tab: every shared meal I'm part of, managed in one place (moved off
 * the top of Plan, where a mid-week table used to hijack the feed). Lists
 * @param {{
 *   houseEvents: { house: string, events: import("../lib/tables.js").HouseEvents }[],
 *   profiles: Record<string, any>[],
 *   me: string,
 *   todayIso: string,
 *   hasToken: boolean,
 *   repo: Record<string, any> | null,
 *   bankRecipes: Record<string, any>[],
 *   onTailorTable: (house: string, tableId: string) => Promise<void>,
 *   weekId: string,
 *   onCreateBrigade: (b: { name: string, memberIds: string[], slots: string[], cookId?: string, from: string, until: string, cookDays?: number[], slotRecipes?: Record<string, string[]> }) => void,
 *   onUpdateBrigade?: (id: string, patch: Record<string, any>) => void,
 *   onRemoveBrigade: (id: string) => void,
 *   onAddToDinner?: (date: string, profileId: string) => Promise<{ note: string, retry: boolean }>,
 *   onRemoveFromDinner?: (date: string, profileId: string) => void,
 *   onLinkRoommate?: (profileId: string) => Promise<string>,
 *   onInviteLink?: (kind: "member" | "guest") => Promise<string>,
 *   onAddAllergy?: (profileId: string, key: string) => Promise<string>,
 *   askConfirm?: (message: string) => Promise<boolean>,
 *   onReadTargets?: (ids: string[]) => Promise<Record<string, any>>
 * }} props `onReadTargets` (2.0, I-08): each id's targets, null when the file
 *   could not be read, so the rule's recipe picks run the plate screen
 */
export function TablesView({
  askConfirm = async (/** @type {string} */ m) => window.confirm(m),
  houseEvents,
  profiles,
  me,
  todayIso,
  hasToken,
  repo,
  bankRecipes,
  onTailorTable,
  weekId,
  onCreateBrigade,
  onUpdateBrigade = undefined,
  onRemoveBrigade,
  onAddToDinner = undefined,
  onRemoveFromDinner = undefined,
  onLinkRoommate = undefined,
  onInviteLink = undefined,
  onAddAllergy = undefined,
  onReadTargets = undefined,
}) {
  const byId = recipesById(bankRecipes ?? []);
  const myHouse = /** @type {string} */ (
    (profiles ?? []).find((p) => p.id === me)?.household ?? "home"
  );
  // every upcoming table relevant to me: I'm seated, or it's at my house.
  // Past tables are the money ledger's business, not this list's.
  const myTables = (houseEvents ?? [])
    .flatMap(({ house, events }) =>
      events.tables
        .filter(
          (t) =>
            typeof t.date === "string" &&
            t.date >= todayIso &&
            (house === myHouse || (t.seats ?? []).some((s) => s.id === me)),
        )
        .map((t) => ({ house, t })),
    )
    .sort(
      (a, b) =>
        a.t.date.localeCompare(b.t.date) ||
        // meal order within a day (breakfast before smoothie before dinner),
        // not alphabetical; unknown slots sort last
        (SLOT_KEYS.indexOf(a.t.slot) + 1 || 99) - (SLOT_KEYS.indexOf(b.t.slot) + 1 || 99),
    );
  const tokenBlocked = !hasToken || tokenBroken(repo?.auth);

  // AI plate-tailoring per table: busy flag + last error, keyed by table id
  const [tailorBusy, setTailorBusy] = useState(/** @type {string | null} */ (null));
  const [tailorErr, setTailorErr] = useState(/** @type {Record<string, string>} */ ({}));
  const runTailor = async (/** @type {string} */ house, /** @type {string} */ tableId) => {
    if (tailorBusy) return;
    setTailorBusy(tableId);
    setTailorErr({ ...tailorErr, [tableId]: "" });
    try {
      await onTailorTable(house, tableId);
    } catch (err) {
      setTailorErr({
        ...tailorErr,
        [tableId]: err instanceof Error ? err.message : "tailoring failed, try again",
      });
    }
    setTailorBusy(null);
  };

  const [tried, setTried] = useState(/** @type {Record<string, boolean>} */ ({}));
  useEffect(() => {
    if (tokenBlocked || tailorBusy) return;
    const ownsTailoring = (/** @type {any} */ t) => {
      const live = (t.seats ?? []).filter((/** @type {any} */ sx) => sx.status !== "skipped");
      const namedOk = live.some((/** @type {any} */ sx) => sx.id === t.cookId);
      return (namedOk ? t.cookId : live[0]?.id) === me;
    };
    const next = myTables.find(
      ({ house, t }) =>
        house === myHouse &&
        !t.tailor &&
        !t.sameForEveryone &&
        !tried[t.id] &&
        (t.seats ?? []).some((sx) => sx.status !== "skipped") &&
        ownsTailoring(t),
    );
    if (!next) return;
    setTried((cur) => ({ ...cur, [next.t.id]: true }));
    void runTailor(next.house, next.t.id);
  });

  // BRIGADE state. A brigade is a standing table: people who live together
  // and eat the same meals. Only same-house profiles can be members, which is
  // enforced in the lib as well — this just keeps the picker honest.
  const houseMates = (profiles ?? []).filter((p) => (p.household ?? "home") === myHouse);
  const myBrigades = (houseEvents ?? []).find((h) => h.house === myHouse)?.events?.brigades ?? [];
  const [brigadeForm, setBrigadeForm] = useState(
    /** @type {null | { editId: string | null, name: string, memberIds: string[], slots: string[], cookId: string, rotateCooks: boolean, from: string, until: string, open: boolean, sundayMinutes: string, cookDays: number[], slotRecipes: Record<string, string[]>, batchFeeds: number[], keptBatches?: { cookDay: number, feeds: number[] }[], sundayBatch: boolean, sundayTwoPots: boolean, meatDaily: boolean, dinnerMeat: boolean, snackFirst: boolean }} */ (
      null
    ),
  );
  // the run's result, one line per fact — a 7-day 2-person report as a single
  // semicolon-joined sentence was an unreadable wall on a phone (Final Gate)
  const [brigadeNote, setBrigadeNote] = useState(/** @type {string[]} */ ([]));
  // the rule form as it opened, to tell an edited form from an untouched one
  const [formStart, setFormStart] = useState("");
  const [ruleTargets, setRuleTargets] = useState(/** @type {Record<string, any>} */ ({}));
  const ruleMemberKey = brigadeForm ? [...brigadeForm.memberIds].sort().join(",") : "";
  useEffect(() => {
    if (!ruleMemberKey || !onReadTargets) return;
    let live = true;
    void onReadTargets(ruleMemberKey.split(","))
      .then((got) => {
        if (live) setRuleTargets((cur) => ({ ...cur, ...got }));
      })
      .catch(() => {
        // a failed read leaves everyone unchecked: fails closed
      });
    return () => {
      live = false;
    };
  }, [ruleMemberKey]);

  /**
   * @param {Partial<import("../lib/tables.js").Brigade>} [seed] renew path: prefill from the ended record
   * @param {boolean} [editing] EDIT path (2026-09-05): change the standing rule in place — cook
   *   nights, named breakfasts, who is in it — without ending it and starting another
   */
  const openBrigadeForm = (seed, editing = false) => {
    setTimeout(
      () => document.getElementById("rule-form")?.scrollIntoView({ behavior: "smooth", block: "start" }),
      60,
    );
    const until = new Date(`${todayIso}T12:00:00`);
    until.setDate(until.getDate() + 27); // the lib caps a brigade at four weeks
    const form = {
      editId: editing && seed?.id ? seed.id : null,
      name: seed?.name ?? "",
      memberIds:
        seed?.memberIds?.filter((id) => houseMates.some((p) => p.id === id)) ??
        houseMates.filter((p) => p.id === me).map((p) => p.id),
      slots: seed?.slots ?? ["dinner"],
      cookId: seed?.cookId ?? me,
      rotateCooks: Boolean(seed?.rotateCooks),
      from: editing && seed?.from ? seed.from : todayIso,
      until: editing && seed?.until ? seed.until : until.toISOString().slice(0, 10),
      open: seed?.open !== false,
      sundayMinutes: Number(seed?.sundayMinutes) > 0 ? String(seed?.sundayMinutes) : "",
      cookDays:
        Array.isArray(seed?.cookDays) && seed.cookDays.length > 0
          ? [...seed.cookDays]
          : [...ALL_DAYS],
      slotRecipes: { ...(seed?.slotRecipes ?? {}) },
      // ON unless saved off (2.0, I-14); ON, there is no second Sunday pot
      sundayBatch: sundayBatchOn(seed),
      sundayTwoPots: sundayTwoPotsOn(seed),
      meatDaily: /** @type {any} */ (seed)?.meatDaily === true,
      batchFeeds: [...(seed?.batches?.find((b) => b.cookDay === 0)?.feeds ?? [])],
      ...(sundayBatchOn(seed) && Array.isArray(seed?.batches) ? { keptBatches: seed.batches } : {}),
      dinnerMeat: seed?.dinnerMeat === true,
      snackFirst: /** @type {any} */ (seed)?.snackFirst === true,
    };
    setBrigadeForm(form);
    setFormStart(JSON.stringify(form));
    setBrigadeNote([]);
  };
  // leaving the rule with unsaved changes asks first (2.0, I-07)
  const cancelBrigadeForm = async () => {
    if (
      brigadeForm &&
      JSON.stringify(brigadeForm) !== formStart &&
      !(await askConfirm("Leave without saving your changes to the rule?"))
    ) {
      return;
    }
    setBrigadeForm(null);
  };

  const toggleIn = (/** @type {string[]} */ list, /** @type {string} */ value) =>
    list.includes(value) ? list.filter((v) => v !== value) : [...list, value];

  const submitBrigade = () => {
    if (!brigadeForm) return;
    if (brigadeForm.memberIds.length < 1) {
      setBrigadeNote(["Pick who eats: one person is fine, cooking for one is a kitchen too."]);
      return;
    }
    if (brigadeForm.slots.length === 0) {
      setBrigadeNote(["Pick at least one meal to share."]);
      return;
    }
    // members stored in the picker's display order, so the rotation cycles
    // exactly the way the chip row reads — toggling someone off and on can't
    // silently reshuffle who cooks which night
    const orderedMembers = houseMates
      .map((p) => p.id)
      .filter((id) => brigadeForm.memberIds.includes(id));
    // cook nights: all seven means "no rule", stored absent; named recipes:
    // only slots that are shared AND have a non-empty list are kept
    const everyNight = ALL_DAYS.every((d) => brigadeForm.cookDays.includes(d));
    const slotRecipes = Object.fromEntries(
      Object.entries(brigadeForm.slotRecipes)
        .map(([slot, ids]) => [slot, [...new Set((ids ?? []).filter((id) => typeof id === "string" && id))]])
        .filter(
          ([slot, ids]) =>
            brigadeForm.slots.includes(/** @type {string} */ (slot)) &&
            Array.isArray(ids) &&
            ids.length > 0,
        ),
    );
    const batchFeeds =
      !brigadeForm.sundayBatch &&
      brigadeForm.slots.includes("dinner") &&
      brigadeForm.cookDays.includes(0) &&
      !everyNight
        ? [...brigadeForm.batchFeeds].filter((d) => !brigadeForm.cookDays.includes(d)).sort()
        : [];
    const batches = batchesOnSave(
      {
        sundayBatch: brigadeForm.sundayBatch,
        kept: brigadeForm.keptBatches,
        slots: brigadeForm.slots,
        cookDays: brigadeForm.cookDays,
      },
      batchFeeds,
    );
    const rule = {
      name: brigadeForm.name.trim() || "Brigade",
      memberIds: orderedMembers,
      slots: brigadeForm.slots,
      cookId: orderedMembers.includes(brigadeForm.cookId) ? brigadeForm.cookId : orderedMembers[0],
      ...(brigadeForm.rotateCooks ? { rotateCooks: true } : {}),
      from: brigadeForm.from,
      // an open rule stores a 28-day window that rolls itself forward
      // (rolledRule); every app version accepts a window that long
      until: brigadeForm.open ? plusDays(brigadeForm.from, 27) : brigadeForm.until,
      // stored either way: an absent `open` is an old rule the app turns on once
      ...(brigadeForm.open ? { open: true, breaks: "purdue" } : { open: false }),
      ...(Number(brigadeForm.sundayMinutes) > 0
        ? { sundayMinutes: Math.min(1440, Math.round(Number(brigadeForm.sundayMinutes))) }
        : {}),
      ...(everyNight || !brigadeForm.slots.includes("dinner")
        ? {}
        : { cookDays: [...brigadeForm.cookDays].sort() }),
      ...(Object.keys(slotRecipes).length > 0 ? { slotRecipes } : {}),
      // the Sunday batch: only nights that are NOT cook nights can eat it
      ...(batches ? { batches } : {}),
      ...(brigadeForm.dinnerMeat && brigadeForm.slots.includes("dinner")
        ? { dinnerMeat: true }
        : {}),
      // only OFF is stored: absent is the default, ON (sundayBatchOn)
      ...(brigadeForm.sundayBatch ? {} : { sundayBatch: false }),
      // the same for two pots: only the one-pot choice is stored
      ...(brigadeForm.sundayBatch && !brigadeForm.sundayTwoPots ? { sundayTwoPots: false } : {}),
      ...(brigadeForm.meatDaily ? { meatDaily: true } : {}),
      ...(brigadeForm.snackFirst &&
      brigadeForm.slots.includes("snack") &&
      brigadeForm.slots.includes("breakfast")
        ? { snackFirst: true }
        : {}),
    };
    if (brigadeForm.editId && onUpdateBrigade) {
      onUpdateBrigade(brigadeForm.editId, {
        ...rule,
        // an unset rule must be REMOVED from the record, not left as it was
        rotateCooks: brigadeForm.rotateCooks ? true : undefined,
        open: brigadeForm.open,
        sundayMinutes:
          Number(brigadeForm.sundayMinutes) > 0
            ? Math.min(1440, Math.round(Number(brigadeForm.sundayMinutes)))
            : undefined,
        breaks: brigadeForm.open ? "purdue" : undefined,
        cookDays: /** @type {any} */ (rule).cookDays ?? undefined,
        slotRecipes: /** @type {any} */ (rule).slotRecipes ?? undefined,
        batches: /** @type {any} */ (rule).batches ?? undefined,
        dinnerMeat: /** @type {any} */ (rule).dinnerMeat ?? undefined,
        sundayBatch: /** @type {any} */ (rule).sundayBatch ?? undefined,
        sundayTwoPots: /** @type {any} */ (rule).sundayTwoPots ?? undefined,
        meatDaily: /** @type {any} */ (rule).meatDaily ?? undefined,
        snackFirst: /** @type {any} */ (rule).snackFirst ?? undefined,
      });
      setBrigadeNote([
        "Saved. SET MY WEEK on the Plan tab fills empty meals from it and swaps any set meal the rule no longer allows.",
      ]);
    } else {
      onCreateBrigade(rule);
    }
    setBrigadeForm(null);
  };

  const activeBrigade =
    ((houseEvents ?? []).find((h) => h.house === myHouse)?.events?.brigades ?? [])
      .filter((b) => (b.until ?? "9999-12-31") >= todayIso)
      // two overlapping brigades (one expiring today): the longest-running
      // one owns the week run
      .sort((a, b) => (b.until ?? "").localeCompare(a.until ?? ""))[0] ?? null;
  // who is a GUEST at which coming dinner: seated on my kitchen's dinner and
  // not a member of the kitchen (the People tab's day chips read this)
  /** @type {Record<string, string[]>} */
  const dinnerGuests = {};
  for (const t of (houseEvents ?? []).find((h) => h.house === myHouse)?.events?.tables ?? []) {
    if (t.slot !== "dinner" || !t.fromBrigade || typeof t.date !== "string" || t.date < todayIso)
      continue;
    for (const st of t.seats ?? []) {
      if (st.status === "skipped" || activeBrigade?.memberIds.includes(st.id)) continue;
      dinnerGuests[t.date] = [...new Set([...(dinnerGuests[t.date] ?? []), st.id])];
    }
  }

  return html`
    <div class="view">
      <div class="hero">
        <h1>People<span>.</span></h1>
        <div class="sub">who eats from your kitchen, and who comes to dinner</div>
      </div>

      <${PeopleSection}
        profiles=${profiles}
        me=${me}
        todayIso=${todayIso}
        weekId=${weekId}
        nextWeekId=${shiftWeek(weekId, 1)}
        kitchenMemberIds=${activeBrigade?.memberIds ?? [me]}
        dinnerGuests=${dinnerGuests}
        onAddToDinner=${onAddToDinner}
        onRemoveFromDinner=${onRemoveFromDinner}
        onLinkRoommate=${onLinkRoommate}
        onInviteLink=${onInviteLink}
        onAddAllergy=${onAddAllergy}
      />

      ${
        (myBrigades.length > 0 || brigadeForm) &&
        html`<h2 class="block-title">Your kitchen's dinners</h2>
          <p class="hint">Who cooks, which nights, and the Sunday batch. SET MY WEEK on Plan uses it.</p>`
      }
      ${(activeBrigade
        ? // a running kitchen hides the ended ones (2026-10-16): two dead
          // "renew it" cards above the live one read as three kitchens
          myBrigades.filter((x) => (x.until ?? "9999-12-31") >= todayIso)
        : myBrigades
      ).map((b) => {
        const names = b.memberIds.map((id) => {
          const p = (profiles ?? []).find((x) => x.id === id);
          return `${p?.emoji ?? ""} ${p?.name ?? id}`.trim();
        });
        const cook = (profiles ?? []).find((p) => p.id === b.cookId);
        const rotation = [];
        if (b.rotateCooks && b.memberIds.length > 0) {
          const start = new Date(`${todayIso}T12:00:00`); // noon: UTC slice can't day-shift
          for (let i = 0; i < 7 && rotation.length < 4; i++) {
            const d = new Date(start);
            d.setDate(d.getDate() + i);
            const iso = d.toISOString().slice(0, 10);
            if (!brigadeCovers(b, iso)) continue;
            if ((b.cookDays ?? []).length > 0 && !(b.cookDays ?? []).includes(d.getDay())) continue;
            const off = Math.round((Date.parse(iso) - Date.parse(b.from)) / 86400000);
            const id =
              b.memberIds[((off % b.memberIds.length) + b.memberIds.length) % b.memberIds.length];
            const p = (profiles ?? []).find((x) => x.id === id);
            rotation.push(
              `${d.toLocaleDateString([], { weekday: "short" })} ${p?.name ?? id}${id === me ? " (you)" : ""}`,
            );
          }
        }
        // an ENDED arrangement must say so and offer renewal — live SET
        // buttons on an expired brigade sent mom "flip Plan to that week"
        // advice about a week that no longer exists (Final Gate Usability)
        if (b.until < todayIso) {
          return html`
            <div class="tile" key=${b.id}>
              <div class="k">${b.name}</div>
              <div class="sub">${names.join(" · ")}</div>
              <div class="sub">
                ended
                ${" "}${parseLocalIso(b.until).toLocaleDateString([], { month: "short", day: "numeric" })},
               renew it to keep planning shared weeks
              </div>
              <div class="actions">
                <button class="primary" onClick=${() => openBrigadeForm(b)}>
                  RENEW (same people and meals)
                </button>
                <button class="secondary" onClick=${() => onRemoveBrigade(b.id)}>REMOVE</button>
              </div>
            </div>
          `;
        }
        return html`
          <div class="tile" key=${b.id}>
            <div class="k">${b.name}</div>
            <div class="sub">${names.join(" · ")}</div>
            <div class="sub">
              ${b.slots.map((s) => SLOT_META[s]?.full ?? s).join(", ")} ·
              ${" "}${
                b.open
                  ? `no end date${b.breaks ? ", off for school breaks" : ""}`
                  : `through ${parseLocalIso(b.until).toLocaleDateString([], { month: "short", day: "numeric" })}`
              }
              ${
                b.rotateCooks
                  ? html` · cooks take turns, ${cook?.name ?? "the shopper"} buys`
                  : cook
                    ? html` · ${cook.name ?? cook.id} shops`
                    : ""
              }
            </div>
            ${
              (cookDaysLabel(b.cookDays) || Object.keys(b.slotRecipes ?? {}).length > 0) &&
              html`<div class="sub">
                ${cookDaysLabel(b.cookDays) && html`🍳 cook dinner ${cookDaysLabel(b.cookDays)} · the nights after eat that pot`}
                ${
                  // ON (the default), Sunday's own pot is the batch and a saved
                  // second Sunday pot is not cooked (2.0, I-14)
                  sundayTwoPotsOn(b) && twoPotSplit(b.cookDays) && cookDaysLabel(b.cookDays)
                    ? html`<span>
                        ${` · 🥘 Sunday cooks two pots: one for Sun and ${dayList(twoPotSplit(b.cookDays)?.a)}, one for ${dayList(twoPotSplit(b.cookDays)?.b)} with the meat cooked ${/** @type {any} */ (b).meatDaily ? "each night" : `on ${WEEKDAYS[twoPotSplit(b.cookDays)?.b[0] ?? 2]}`}`}</span
                      >`
                    : sundayBatchOn(b) && (b.cookDays ?? []).includes(0) && cookDaysLabel(b.cookDays)
                      ? html`<span> · 🥘 Sunday dinner is the batch</span>`
                      : ""
                }
                ${(b.batches ?? [])
                  .filter((x) => !(sundayBatchOn(b) && x.cookDay === 0))
                  .map(
                    (x, i) =>
                      html`<span key=${`batch${i}`}>
                        · 🥘 ${WEEKDAYS[x.cookDay]} batch for ${cookDaysLabel(x.feeds)}</span
                      >`,
                  )}
                ${Object.entries(b.slotRecipes ?? {}).map(
                  ([slot, ids]) =>
                    html`<span key=${slot}>
                      ${cookDaysLabel(b.cookDays) ? " · " : ""}${SLOT_META[slot]?.full ?? slot}:
                      only ${" "}${(ids ?? []).map((id) => byId.get(id)?.name ?? id).join(", ")}
                    </span>`,
                )}
              </div>`
            }
            <div class="sub">${rotation.length > 0 && html`👨‍🍳 ${rotation.join(" · ")}`}</div>
            <div class="actions">
              ${
                onUpdateBrigade &&
                html`<button class="secondary" onClick=${() => openBrigadeForm(b, true)}>
                  EDIT
                </button>`
              }
              <button class="secondary" onClick=${() => onRemoveBrigade(b.id)}>END</button>
            </div>
          </div>
        `;
      })}
      ${
        brigadeNote.length > 0 &&
        html`<div class="tile buffer" role="status">
          ${brigadeNote.map((line, i) => html`<p class="hint" key=${i}>${line}</p>`)}
        </div>`
      }
      ${
        !brigadeForm
          ? !activeBrigade &&
            html`<div class="actions">
              <button class="secondary" onClick=${() => openBrigadeForm()}>
                + SET WHO COOKS
                <small>the standing arrangement, SET THIS WEEK then plans the whole week</small>
              </button>
            </div>`
          : html`<div
              class="tile tableform"
              id="rule-form"
              data-unsaved=${JSON.stringify(brigadeForm) !== formStart ? "1" : "0"}
            >
              <div class="k">
                ${brigadeForm.editId ? "Change the standing rule" : "Set who cooks"}
              </div>
              <input
                aria-label="Brigade name"
                placeholder="e.g. Mom + Lena"
                value=${brigadeForm.name}
                onInput=${(/** @type {any} */ e) =>
                  setBrigadeForm({ ...brigadeForm, name: e.currentTarget.value })}
              />
              <div class="sub">Who is in it</div>
              <div class="chips wrapchips">
                ${houseMates.map(
                  (p) => html`
                    <button
                      key=${p.id}
                      class=${brigadeForm.memberIds.includes(p.id) ? "chip on" : "chip"}
                      aria-pressed=${brigadeForm.memberIds.includes(p.id)}
                      onClick=${() =>
                        setBrigadeForm({
                          ...brigadeForm,
                          memberIds: toggleIn(brigadeForm.memberIds, p.id),
                        })}
                    >
                      ${p.emoji ?? ""} ${p.name ?? p.id}
                    </button>
                  `,
                )}
              </div>
              <div class="sub">Which meals they share</div>
              <div class="chips wrapchips">
                ${SLOTS.filter(
                  ({ key }) => key !== "smoothie" || brigadeForm.slots.includes(key),
                ).map(
                  (s) => html`
                    <button
                      key=${s.key}
                      class=${brigadeForm.slots.includes(s.key) ? "chip on" : "chip"}
                      aria-pressed=${brigadeForm.slots.includes(s.key)}
                      onClick=${() =>
                        setBrigadeForm({
                          ...brigadeForm,
                          slots: toggleIn(brigadeForm.slots, s.key),
                        })}
                    >
                      ${s.full}
                    </button>
                  `,
                )}
              </div>
              ${
                brigadeForm.slots.includes("dinner") &&
                html`<div class="sub">Nights you cook dinner</div>
                  <div class="chips wrapchips">
                    ${ALL_DAYS.map(
                      (d) => html`
                        <button
                          key=${d}
                          class=${brigadeForm.cookDays.includes(d) ? "chip on" : "chip"}
                          aria-pressed=${brigadeForm.cookDays.includes(d)}
                          onClick=${() =>
                            setBrigadeForm({
                              ...brigadeForm,
                              cookDays: brigadeForm.cookDays.includes(d)
                                ? brigadeForm.cookDays.filter((x) => x !== d)
                                : [...brigadeForm.cookDays, d],
                            })}
                        >
                          ${WEEKDAYS[d]}
                        </button>
                      `,
                    )}
                  </div>
                  <p class="hint">
                    ${
                      brigadeForm.cookDays.length === 7
                        ? "Every night cooks fresh. Untap the busy nights and they eat leftovers: the cook night makes a bigger pot, sized for the plates it feeds."
                        : brigadeForm.cookDays.length === 0
                          ? "Pick at least one cook night."
                          : `Cook ${cookDaysLabel([...brigadeForm.cookDays].sort())}. Each other night eats the most recent pot, so a Tuesday cook is Wednesday's dinner; a pot stretches only as far as its dish keeps, and a night no pot can reach cooks after all.`
                    }
                  </p>
                  ${
                    brigadeForm.cookDays.includes(0) &&
                    brigadeForm.cookDays.length < 7 &&
                    html`<div class="sub">Sunday cooks</div>
                      <div class="chips wrapchips">
                        ${[
                          { key: "two", label: "Two pots: Sun and Mon, then Tue to Thu", batch: true, two: true },
                          { key: "one", label: "One pot for Mon to Thu", batch: true, two: false },
                          { key: "pick", label: "Pick the nights", batch: false, two: false },
                        ].map((o) => {
                          const on = o.batch
                            ? brigadeForm.sundayBatch && brigadeForm.sundayTwoPots === o.two
                            : !brigadeForm.sundayBatch;
                          return html`<button
                            key=${o.key}
                            class=${on ? "chip on" : "chip"}
                            aria-pressed=${on}
                            onClick=${() =>
                              setBrigadeForm(
                                !o.batch
                                  ? { ...brigadeForm, sundayBatch: false }
                                  : brigadeForm.sundayBatch
                                    ? { ...brigadeForm, sundayTwoPots: o.two }
                                    : {
                                        ...brigadeForm,
                                        sundayBatch: true,
                                        sundayTwoPots: o.two,
                                        // Mon to Thu eat Sunday's cooking, so they do not cook
                                        cookDays: brigadeForm.cookDays.filter((d) => d < 1 || d > 4),
                                        batchFeeds: [],
                                      },
                              )}
                          >
                            ${o.label}
                          </button>`;
                        })}
                      </div>
                      ${
                        brigadeForm.sundayBatch && brigadeForm.sundayTwoPots && twoPotSplit(brigadeForm.cookDays)
                          ? html`<p class="hint">
                                ${`Sunday cooks dinner for Sunday and ${dayList(twoPotSplit(brigadeForm.cookDays)?.a)}, and preps a second dish for ${dayList(twoPotSplit(brigadeForm.cookDays)?.b)}: everything except the meat.`}
                              </p>
                              <div class="sub">The second dish's meat</div>
                              <div class="chips wrapchips">
                                ${[
                                  { daily: false, label: `Cook it once, on ${WEEKDAYS[twoPotSplit(brigadeForm.cookDays)?.b[0] ?? 2]}` },
                                  { daily: true, label: "Cook it each night" },
                                ].map(
                                  (o) => html`<button
                                    key=${String(o.daily)}
                                    class=${brigadeForm.meatDaily === o.daily ? "chip on" : "chip"}
                                    aria-pressed=${brigadeForm.meatDaily === o.daily}
                                    onClick=${() => setBrigadeForm({ ...brigadeForm, meatDaily: o.daily })}
                                  >
                                    ${o.label}
                                  </button>`,
                                )}
                              </div>
                              <p class="hint">
                                ${
                                  brigadeForm.meatDaily
                                    ? "Each night cooks its own meat in about 15 minutes. The later nights' meat waits in the freezer."
                                    : "That night cooks all of the meat in about 15 to 20 minutes; the next nights reheat it."
                                }
                              </p>`
                          : brigadeForm.sundayBatch
                          ? html`<p class="hint">
                              ${(() => {
                                // the nights after Sunday that eat its pot: up
                                // to Thursday, stopping at the first cook night
                                /** @type {number[]} */
                                const fed = [];
                                for (let d = 1; d <= 4 && !brigadeForm.cookDays.includes(d); d++)
                                  fed.push(d);
                                const cooks = [1, 2, 3, 4].filter((d) => brigadeForm.cookDays.includes(d));
                                return fed.length === 0
                                  ? `Monday cooks, so Sunday's pot feeds no other night. Untick ${cookDaysLabel(cooks)} above for Sunday's dinner to be the batch.`
                                  : `Sunday cooks one pot, a dish that keeps and reheats, and ${cookDaysLabel(fed)} eat it. No second dish on Sunday.${cooks.length > 0 ? ` ${cookDaysLabel(cooks)} cook, so the pot stops there.` : ""}`;
                              })()}
                            </p>`
                          : html`<div class="sub">Sunday also cooks a batch for</div>
                              <div class="chips wrapchips">
                                ${ALL_DAYS.filter((d) => !brigadeForm.cookDays.includes(d)).map(
                                  (d) => html`
                                    <button
                                      key=${d}
                                      class=${brigadeForm.batchFeeds.includes(d) ? "chip on" : "chip"}
                                      aria-pressed=${brigadeForm.batchFeeds.includes(d)}
                                      onClick=${() =>
                                        setBrigadeForm({
                                          ...brigadeForm,
                                          batchFeeds: brigadeForm.batchFeeds.includes(d)
                                            ? brigadeForm.batchFeeds.filter((x) => x !== d)
                                            : [...brigadeForm.batchFeeds, d],
                                        })}
                                    >
                                      ${WEEKDAYS[d]}
                                    </button>
                                  `,
                                )}
                              </div>
                              <p class="hint">
                                ${
                                  brigadeForm.batchFeeds.length === 0
                                    ? "Optional. Tap the nights that should eat a second Sunday pot instead of Sunday's dinner."
                                    : `Sunday cooks two dishes: dinner, and a batch for ${cookDaysLabel([...brigadeForm.batchFeeds].sort())} that keeps in the fridge until then.`
                                }
                              </p>`
                      }
                      <label class="row">
                        <span>Sunday cooking: about</span>
                        <input
                          type="number"
                          inputmode="numeric"
                          min="1"
                          max="1440"
                          aria-label="Sunday cooking minutes"
                          value=${brigadeForm.sundayMinutes}
                          onInput=${(/** @type {any} */ e) =>
                            setBrigadeForm({ ...brigadeForm, sundayMinutes: e.currentTarget.value })}
                        />
                        <span>minutes</span>
                      </label>
                      <p class="hint">Rough is fine; tune later. Plan shows the week's Sunday against it.</p>`
                  }
                  <div class="chips wrapchips">
                    <button
                      class=${brigadeForm.dinnerMeat ? "chip on" : "chip"}
                      aria-pressed=${brigadeForm.dinnerMeat}
                      onClick=${() =>
                        setBrigadeForm({ ...brigadeForm, dinnerMeat: !brigadeForm.dinnerMeat })}
                    >
                      Every dinner has meat
                    </button>
                  </div>
                  <p class="hint">
                    ${
                      brigadeForm.dinnerMeat
                        ? "Every dinner is built on chicken, turkey, beef or pork. Fish and bean dinners sit out."
                        : "Optional. Tap it and bean-only, fish and vegetable dinners sit out."
                    }
                  </p>`
              }
              ${
                brigadeForm.slots.includes("snack") &&
                brigadeForm.slots.includes("breakfast") &&
                html`<div class="chips wrapchips">
                    <button
                      class=${brigadeForm.snackFirst ? "chip on" : "chip"}
                      aria-pressed=${brigadeForm.snackFirst}
                      onClick=${() =>
                        setBrigadeForm({ ...brigadeForm, snackFirst: !brigadeForm.snackFirst })}
                    >
                      Snack first
                    </button>
                  </div>
                  <p class="hint">
                    ${
                      brigadeForm.snackFirst
                        ? "The snack carries more of the day and breakfast less: more muffins for the bag, a smaller jar. Calories and protein still land."
                        : "Optional. Tap it to make the snack bigger and breakfast smaller."
                    }
                  </p>`
              }
              ${
                brigadeForm.slots.map((slot) => {
                  const options = (bankRecipes ?? []).filter(
                    (r) => r.mealType === slot && autoPlanEligible(r),
                  );
                  const chosen = brigadeForm.slotRecipes[slot] ?? [];
                  if (options.length === 0) return "";
                  // the plate screen against everyone in the rule (I-08)
                  const seated = brigadeForm.memberIds.map((id) => ({
                    id,
                    name: String((profiles ?? []).find((p) => p.id === id)?.name ?? id),
                    targets: ruleTargets[id],
                  }));
                  const checkOf = (/** @type {Record<string, any>} */ r) => ruleRecipeCheck(r, seated);
                  const slotLine = namedSlotLine(chosen, (id) => byId.get(id), checkOf);
                  return html`<details class="slotonly" key=${slot}>
                    <summary class="sub">
                      Only these ${SLOT_META[slot]?.full?.toLowerCase() ?? slot} recipes
                      <span class="hint">
                        ${chosen.length > 0 ? `${chosen.length} named` : "optional · none = the whole pool"}
                      </span>
                    </summary>
                    <div class="chips wrapchips">
                      ${options.map((r) => {
                        const c = checkOf(r);
                        // greyed, never hidden: a pick already named can
                        // still be unticked, and the reason is in view
                        const why =
                          c.blocked.length > 0
                            ? c.blocked.join(" · ")
                            : c.unchecked.length > 0
                              ? `not checked: ${c.unchecked.join(", ")}`
                              : "";
                        return html`
                          <button
                            key=${r.id}
                            class=${`${chosen.includes(r.id) ? "chip on" : "chip"}${why ? " blocked" : ""}`}
                            aria-pressed=${chosen.includes(r.id)}
                            aria-label=${why ? `${r.name}, ${why}` : undefined}
                            onClick=${() =>
                              setBrigadeForm({
                                ...brigadeForm,
                                slotRecipes: {
                                  ...brigadeForm.slotRecipes,
                                  [slot]: toggleIn(chosen, r.id),
                                },
                              })}
                          >
                            ${r.name}${why && html`<small class="why">${why}</small>`}
                          </button>
                        `;
                      })}
                    </div>
                  </details>
                  ${
                    // outside the fold: one dish every day is said whether
                    // or not the list is open
                    slotLine && html`<p class="hint" role="note" key=${`${slot}-line`}>${slotLine}</p>`
                  }`;
                })
              }
              <div class="sub">Who cooks and shops</div>
              <div class="chips wrapchips">
                <button
                  class=${brigadeForm.rotateCooks ? "chip on" : "chip"}
                  aria-pressed=${brigadeForm.rotateCooks}
                  onClick=${() =>
                    setBrigadeForm({ ...brigadeForm, rotateCooks: !brigadeForm.rotateCooks })}
                >
                  🔄 take turns
                </button>
              </div>
              ${
                brigadeForm.rotateCooks &&
                html`<p class="hint">
                  The cook rotates day by day in the order people are listed above. The shopping
                  does not: one list, bought by the person below.
                </p>`
              }
              <select
                aria-label=${brigadeForm.rotateCooks ? "Who buys" : "Cook"}
                value=${brigadeForm.cookId}
                onChange=${(/** @type {any} */ e) =>
                  setBrigadeForm({ ...brigadeForm, cookId: e.currentTarget.value })}
              >
                ${brigadeForm.memberIds.map((id) => {
                  const p = (profiles ?? []).find((x) => x.id === id);
                  return html`<option key=${id} value=${id}>
                    ${p?.name ?? id}${brigadeForm.rotateCooks ? " buys" : ""}
                  </option>`;
                })}
              </select>
              <label class="row checkline">
                <input
                  type="checkbox"
                  checked=${brigadeForm.open}
                  onChange=${(/** @type {any} */ e) =>
                    setBrigadeForm({ ...brigadeForm, open: e.currentTarget.checked })}
                />
                <span>No end date (off for Thanksgiving and winter break)</span>
              </label>
              <div class="row">
                <input
                  type="date"
                  aria-label="Starts"
                  min=${todayIso}
                  value=${brigadeForm.from}
                  onInput=${(/** @type {any} */ e) =>
                    setBrigadeForm({ ...brigadeForm, from: e.currentTarget.value })}
                />
                ${
                  !brigadeForm.open &&
                  html`<input
                    type="date"
                    aria-label="Ends"
                    min=${brigadeForm.from}
                    value=${brigadeForm.until}
                    onInput=${(/** @type {any} */ e) =>
                      setBrigadeForm({ ...brigadeForm, until: e.currentTarget.value })}
                  />`
                }
              </div>
              <p class="hint">
                ${brigadeForm.open
                  ? "It keeps going until you change it, and pauses for Purdue's Thanksgiving and winter breaks."
                  : "Without that box it runs up to four weeks, then you renew it."}
                Portions come from each person's own targets, so one pot serves different plates.
              </p>
              <div class="actions sticky-save">
                <button class="secondary" onClick=${cancelBrigadeForm}>CANCEL</button>
                <button
                  class="primary"
                  disabled=${brigadeForm.slots.includes("dinner") && brigadeForm.cookDays.length === 0}
                  onClick=${submitBrigade}
                >
                  ${brigadeForm.editId ? "SAVE" : "START"}
                </button>
              </div>
            </div>`
      }

    </div>
  `;
}
