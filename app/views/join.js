import { html } from "htm/preact";
import { useEffect, useState } from "preact/hooks";
import { ProfileGateView } from "./profile-gate.js";
import { claimInvite, guestLogin, guestMe, inviteStatus } from "../lib/worker.js";
import { localIsoDate, parseLocalIso } from "../lib/dates.js";

/**
 * What the link's first answer says about it, so a spent or dead link says so
 * BEFORE anyone fills in the form (found 2026-11-30: a second person on a used
 * link filled in everything, then read "this link can't be used any more").
 * "unknown" (no signal, a busy server) keeps the ordinary page: the save
 * itself reports the problem.
 * @param {{ state?: string } | null} result the /invite/status answer, null when it threw
 * @param {string} [error] the thrown message
 * @returns {"open" | "used" | "dead" | "unknown"}
 */
export function linkStateOf(result, error = "") {
  if (result?.state === "unclaimed") return "open";
  if (result?.state === "claimed") return "used";
  if (/expired|does not exist/.test(error)) return "dead";
  return "unknown";
}

/**
 * This phone forgets the kitchen: the data key, the chosen profile, every
 * other Mise setting, and the cached copy of the records. Only Mise's own
 */
function forgetKitchenOnThisPhone() {
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith("mise.")) localStorage.removeItem(k);
  } catch {
    // storage refused: the reload shows what is left
  }
  try {
    indexedDB.deleteDatabase("mise");
  } catch {
    // no IndexedDB: nothing cached to forget
  }
}

/**
 * @param {{ code: string, house?: string, member?: boolean, onSignedIn?: (session: string) => void, knownName?: string, statusKnown?: boolean }} props
 *   statusKnown: the caller already asked /invite/status, so this view does
 *   not ask again (each ask counts against the address's ten-minute limit)
 */
export function JoinView({
  code,
  house = "",
  member = false,
  onSignedIn = undefined,
  knownName = undefined,
  statusKnown = false,
}) {
  const [state, setState] = useState(
    /** @type {{ kind: "form" } | { kind: "busy" } | { kind: "done", id: string, name: string, house: string } | { kind: "error", message: string }} */ ({
      kind: "form",
    }),
  );
  const [dinners, setDinners] = useState(/** @type {string[]} */ ([]));
  const [loginName, setLoginName] = useState("");
  const [pin, setPin] = useState("");
  // the server's own rule, checked here so SAVE waits until both are right
  const nameOk = /^\p{L}[\p{L} '-]*$/u.test(loginName.trim().replace(/\s+/g, " ")) &&
    loginName.trim().length >= 2 &&
    loginName.trim().length <= 30;
  const pinOk = /^\d{4}$/.test(pin);
  // an error about the login (taken, too many tries, no signal) shows by the
  // login fields; the survey stays filled in
  const [loginError, setLoginError] = useState("");
  const showLoginError = (/** @type {string} */ msg) => {
    setLoginError(msg);
    requestAnimationFrame(() =>
      document.getElementById("join-login")?.scrollIntoView({ behavior: "smooth", block: "start" }),
    );
  };
  const [forName, setForName] = useState(/** @type {string | null} */ (knownName ?? null));
  useEffect(() => {
    let alive = true;
    if (knownName !== undefined) {
      setForName(knownName);
      return;
    }
    if (!code || statusKnown) return;
    inviteStatus(code)
      .then((r) => {
        if (alive && r?.state === "unclaimed" && typeof r.forName === "string")
          setForName(r.forName);
      })
      .catch(() => {
        // no answer: the ordinary form shows, and its save reports the error
      });
    return () => {
      alive = false;
    };
  }, [code, knownName, statusKnown]);
  const nextDinners = Array.from({ length: 14 }, (_, n) => {
    const d = new Date();
    d.setDate(d.getDate() + n);
    return localIsoDate(d);
  });
  if (!code) {
    return html`<div class="view">
      <div class="hero">
        <h1>Mise<span>.</span></h1>
      </div>
      <p class="hint">This link is missing its code. Ask whoever invited you to send it again.</p>
    </div>`;
  }
  if (state.kind === "done") {
    return html`<div class="view">
      <div class="hero">
        <h1>Mise<span>.</span></h1>
        <div class="sub">you're in</div>
      </div>
      <div class="tile">
        <div class="k">${state.name}</div>
        <p class="hint">
          Your profile is saved and
          ${state.house === "guesthouse" ? "you can be seated at any table" : "you are a member of the shared kitchen"}.
          The cook sees your numbers and allergies the moment they add you to a meal.
          ${dinners.length > 0
            ? ` We told the cook you could come ${dinners.length} night${dinners.length === 1 ? "" : "s"}; they confirm it.`
            : ""}
        </p>
        <div class="actions">
          <a class="ask linkbtn" href=${`#/status?code=${encodeURIComponent(code)}`}>
            SEE MY UPCOMING MEALS
          </a>
        </div>
        <p class="hint">
          Add this page to your home screen: the same link shows your meals and your plate whenever
          you open it.
        </p>
      </div>
    </div>`;
  }
  if (state.kind === "error") {
    return html`<div class="view">
      <div class="hero">
        <h1>Mise<span>.</span></h1>
      </div>
      <div class="tile">
        <p class="hint scanerr">
          This link can't be used any more. Ask your host to send a new link.
        </p>
      </div>
    </div>`;
  }
  const loginTile = html`<div class="tile" id="join-login">
    <div class="k">Your login</div>
    <p class="hint">
      Pick any name you'll remember, like your first name and last initial. Then pick 4 digits.
      You'll type both to see your meals next time.
    </p>
    <div class="pin-form">
      <input
        aria-label="Login name"
        placeholder="your name, e.g. Sam K"
        autocomplete="username"
        value=${loginName}
        onInput=${(/** @type {any} */ e) => {
          setLoginName(e.currentTarget.value);
          setLoginError("");
        }}
      />
      <input
        class="pin-input"
        type="password"
        pattern="[0-9]*"
        aria-label="4-digit passkey"
        placeholder="4 digits you choose"
        inputmode="numeric"
        maxlength="4"
        autocomplete="new-password"
        value=${pin}
        onInput=${(/** @type {any} */ e) => setPin(e.currentTarget.value.replace(/\D/g, "").slice(0, 4))}
      />
    </div>
    ${
      (loginName || pin) &&
      !(nameOk && pinOk) &&
      html`<p class="hint">
        ${!nameOk ? "A name of 2 to 30 letters (spaces, ' and - are fine). " : ""}${!pinOk ? "Exactly 4 digits." : ""}
      </p>`
    }
    ${loginError && html`<p class="hint scanerr" role="status">${loginError}</p>`}
  </div>`;
  if (forName !== null && !onSignedIn) {
    return html`<div class="view">
      <div class="hero">
        <h1>Mise<span>.</span></h1>
        <div class="sub">${forName ? `Hi ${forName}` : "Your sign-in"}</div>
      </div>
      <div class="tile">
        <p class="hint">
          This phone opens the whole kitchen with the shared key. Your own sign-in replaces it: this
          phone forgets the key and its copy of the kitchen's records, then you pick a login name
          and 4 digits. After that it shows your own meals, your plate and the recipes.
        </p>
        <div class="actions">
          <button
            class="ask"
            onClick=${() => {
              if (!window.confirm("Forget the shared key on this phone and use your own sign-in?"))
                return;
              forgetKitchenOnThisPhone();
              location.reload();
            }}
          >
            USE MY OWN SIGN-IN
          </button>
        </div>
      </div>
    </div>`;
  }
  if (forName !== null) {
    return html`<div class="view">
      <div class="hero">
        <h1>Mise<span>.</span></h1>
        <div class="sub">${forName ? `Hi ${forName}` : "Your sign-in"}</div>
      </div>
      <div class="tile">
        <p class="hint">
          Your profile is already in this kitchen. This only sets your login, so on this phone you
          see your own meals, your plate and the recipes.
        </p>
      </div>
      ${loginTile}
      <div class="actions">
        <button
          class="ask"
          disabled=${state.kind === "busy" || !(nameOk && pinOk)}
          onClick=${async () => {
            setLoginError("");
            setState({ kind: "busy" });
            try {
              const r = await claimInvite(code, {}, {}, [], { name: loginName.trim(), pin });
              if (r.session && onSignedIn) {
                onSignedIn(r.session);
                return;
              }
              setState({ kind: "done", id: r.id, name: r.name, house: r.house });
            } catch (e) {
              const msg = e instanceof Error ? e.message : "could not save";
              if (/already used|expired|does not exist|no longer fits/.test(msg)) {
                setState({ kind: "error", message: msg });
              } else {
                setState({ kind: "form" });
                showLoginError(msg);
              }
            }
          }}
        >
          ${state.kind === "busy" ? "SAVING…" : "SAVE MY SIGN-IN"}
        </button>
      </div>
    </div>`;
  }
  const dinnerPicker = !member
      ? html`<div class="tile">
          <div class="k">Which dinners could you come to?</div>
          <div class="chips wrapchips" role="group" aria-label="Dinners you could come to">
            ${nextDinners.map((d) => {
              const on = dinners.includes(d);
              return html`<button
                key=${d}
                class=${on ? "chip on" : "chip"}
                aria-pressed=${on}
                onClick=${() => setDinners(on ? dinners.filter((x) => x !== d) : [...dinners, d])}
              >
                ${parseLocalIso(d).toLocaleDateString([], {
                  weekday: "short",
                  month: "numeric",
                  day: "numeric",
                })}
              </button>`;
            })}
          </div>
          <p class="hint">Optional. Tap every night that works, then fill in your profile below.</p>
        </div>`
      : null;
  return html`<${ProfileGateView}
    invite=${{ code, house: member ? house : "guesthouse" }}
    lead=${html`${loginTile}${dinnerPicker}`}
    busy=${state.kind === "busy"}
    extraValid=${nameOk && pinOk}
    onExtraInvalid=${() =>
      showLoginError("Almost done: add your login name (2 or more letters) and 4 digits here, then tap save again.")}
    onInviteSubmit=${async (
      /** @type {Record<string, any>} */ entry,
      /** @type {Record<string, any>} */ targets,
    ) => {
      if (!nameOk || !pinOk) {
        showLoginError("Almost done: add your login name (2 or more letters) and 4 digits here, then tap save again.");
        return;
      }
      setLoginError("");
      setState({ kind: "busy" });
      try {
        const r = await claimInvite(code, entry, targets, dinners, { name: loginName.trim(), pin });
        if (r.session && onSignedIn) {
          onSignedIn(r.session);
          return;
        }
        setState({ kind: "done", id: r.id, name: r.name, house: r.house });
      } catch (e) {
        const msg = e instanceof Error ? e.message : "could not save";
        // a dead link has nothing to retry; anything else stays on the form,
        // filled in, with the reason beside the login fields
        if (/already used|expired|does not exist/.test(msg)) {
          setState({ kind: "error", message: msg });
        } else {
          setState({ kind: "form" });
          showLoginError(msg);
        }
      }
    }}
  />`;
}

/**
 * @param {{ code: string }} props
 */
export function StatusView({ code }) {
  const [data, setData] = useState(
    /** @type {null | { state: string, name?: string, house?: string, rows?: { date: string, slot: string, dish: string, servings: number, plate: string[], cook: string }[], error?: string }} */ (
      null
    ),
  );
  useEffect(() => {
    let alive = true;
    if (!code) return;
    inviteStatus(code)
      .then((r) => alive && setData(r))
      .catch(
        (e) =>
          alive &&
          setData({ state: "error", error: e instanceof Error ? e.message : "could not load" }),
      );
    return () => {
      alive = false;
    };
  }, [code]);
  const day = (/** @type {string} */ iso) =>
    new Date(`${iso}T12:00:00`).toLocaleDateString([], {
      weekday: "short",
      month: "short",
      day: "numeric",
    });
  return html`<div class="view">
    <div class="hero">
      <h1>Mise<span>.</span></h1>
      <div class="sub">${data?.name ? `${data.name}'s meals` : "your meals"}</div>
    </div>
    ${!code && html`<p class="hint">This link is missing its code.</p>`}
    ${code && !data && html`<p class="hint">loading…</p>`}
    ${data?.state === "error" && html`<p class="hint scanerr">${data.error}</p>`}
    ${
      data?.state === "unclaimed" &&
      html`<div class="tile">
        <p class="hint">This invite has not been used yet.</p>
        <div class="actions">
          <a class="ask linkbtn" href=${`#/join?code=${encodeURIComponent(code)}`}
            >FILL IN MY PROFILE</a
          >
        </div>
      </div>`
    }
    ${
      data?.state === "claimed" &&
      html`<div>
        ${
          (data.rows ?? []).length === 0
            ? html`<p class="hint">
                Nothing on the calendar for you in the next two weeks yet. When
                your host seats you at a meal, it shows up here.
              </p>`
            : (data.rows ?? []).map(
                (r) =>
                  html`<div class="tile" key=${`${r.date}-${r.slot}`}>
                    <div class="row">
                      <span class="k">${day(r.date)} · ${r.slot}</span>
                      <span class="status">${r.cook ? `${r.cook} cooks` : ""}</span>
                    </div>
                    <div class="d">${r.dish}</div>
                    ${
                    r.plate.length > 0
                      ? r.plate.map(
                          (line, i) => html`<div class="serve-line" key=${i}>${line}</div>`,
                        )
                      : html`<div class="hint">
                          your plate: ${r.servings} serving${r.servings === 1 ? "" : "s"}
                        </div>`
                  }
                  </div>`,
              )
        }
        <p class="hint">Read-only, and only your own seats. Reload to refresh.</p>
      </div>`
    }
  </div>`;
}

const dayLabel = (/** @type {string} */ iso) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
  });

/**
 * @param {{ code: string, member?: boolean, notice?: string, onSignedIn: (session: string) => void }} props
 */
export function WelcomeView({ code, member = false, notice = "", onSignedIn }) {
  const [mode, setMode] = useState(/** @type {"choose" | "login" | "signup"} */ ("choose"));
  const [name, setName] = useState("");
  const [pin, setPin] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [forName, setForName] = useState(/** @type {string | null} */ (null));
  const [link, setLink] = useState(
    /** @type {"checking" | "open" | "used" | "dead" | "unknown"} */ ("checking"),
  );
  useEffect(() => {
    let alive = true;
    if (!code) return;
    inviteStatus(code)
      .then((r) => {
        if (!alive) return;
        if (r?.state === "unclaimed" && typeof r.forName === "string") setForName(r.forName);
        setLink(linkStateOf(r));
      })
      .catch((e) => {
        // no answer: the ordinary choice shows
        if (alive) setLink(linkStateOf(null, e instanceof Error ? e.message : ""));
      });
    return () => {
      alive = false;
    };
  }, [code]);
  // a spent or dead link offers LOG IN only: nobody fills in a form it cannot save
  const spent = link === "used" || link === "dead";
  if ((mode === "signup" || forName !== null) && code && !spent) {
    return html`<${JoinView}
      code=${code}
      member=${member}
      onSignedIn=${onSignedIn}
      knownName=${forName ?? undefined}
      statusKnown=${link !== "checking"}
    />`;
  }
  const logIn = async () => {
    setBusy(true);
    setNote("");
    try {
      const r = await guestLogin(name.trim(), pin);
      onSignedIn(r.session);
    } catch (e) {
      // a wrong try clears the digits, so the next try starts clean (A-10)
      setPin("");
      setNote(e instanceof Error ? e.message : "that did not work");
    } finally {
      setBusy(false);
    }
  };
  return html`<div class="view">
    <div class="hero">
      <h1>Mise<span>.</span></h1>
      <div class="sub">Welcome to Mise</div>
    </div>
    ${
      mode === "choose" &&
      html`<div class="tile">
        <p class="hint">
          ${link === "used"
            ? "This link was already used, and each link works for one person. If that was you, log in. If not, ask your host for a link of your own."
            : link === "dead"
              ? "This link has expired or was cancelled. Ask your host to send a new one. Been here before? Log in."
              : code
                ? "This is a guest link. New here? Sign up once. Been here before? Log in."
                : "Log in with the name and passkey you set when you signed up."}
        </p>
        ${notice && html`<p class="hint" role="status">${notice}</p>`}
        <div class="actions">
          ${
            // a link with a code is mostly a new guest: SIGN UP leads
            code && !spent
              ? html`<button class="ask" onClick=${() => setMode("signup")}>SIGN UP</button>
                  <button class="secondary" onClick=${() => setMode("login")}>LOG IN</button>`
              : html`<button class="ask" onClick=${() => setMode("login")}>LOG IN</button>`
          }
        </div>
        ${
          !code &&
          html`<p class="hint">
            To sign up, open the link your host sent you. It has to be the whole link: one that was
            cut short lands here.
          </p>`
        }
      </div>`
    }
    ${
      mode === "login" &&
      html`<div class="tile">
        <div class="k">Log in</div>
        <div class="pin-form">
          <input
            aria-label="Login name"
            placeholder="login name"
            autocomplete="username"
            value=${name}
            onInput=${(/** @type {any} */ e) => setName(e.currentTarget.value)}
          />
          <input
            class="pin-input"
            type="password"
            pattern="[0-9]*"
            aria-label="4-digit passkey"
            placeholder="4-digit passkey"
            inputmode="numeric"
            maxlength="4"
            autocomplete="current-password"
            value=${pin}
            onInput=${(/** @type {any} */ e) => setPin(e.currentTarget.value.replace(/\D/g, "").slice(0, 4))}
          />
        </div>
        <div class="actions">
          <button
            class="ask"
            disabled=${busy || name.trim().length < 2 || pin.length !== 4}
            onClick=${logIn}
          >
            ${busy ? "LOGGING IN…" : "LOG IN"}
          </button>
          <button class="secondary" onClick=${() => setMode("choose")}>BACK</button>
        </div>
        ${note && html`<p class="hint scanerr" role="status">${note}</p>`}
      </div>`
    }
  </div>`;
}

/**
 * @param {{ session: string, onSignOut: (expired?: boolean) => void }} props
 */
export function GuestHomeView({ session, onSignOut }) {
  const [data, setData] = useState(/** @type {null | Awaited<ReturnType<typeof guestMe>>} */ (null));
  const [error, setError] = useState("");
  const [open, setOpen] = useState(/** @type {string | null} */ (null));
  useEffect(() => {
    let alive = true;
    guestMe(session)
      .then((r) => alive && setData(r))
      .catch((e) => {
        if (!alive) return;
        const msg = e instanceof Error ? e.message : "could not load";
        if (/signed out/.test(msg)) onSignOut(true);
        else setError(msg);
      });
    return () => {
      alive = false;
    };
  }, [session]);
  return html`<div class="view">
    <div class="hero">
      <h1>Mise<span>.</span></h1>
      <div class="sub">${data?.name ? `${data.name}'s meals` : "your meals"}</div>
    </div>
    ${!data && !error && html`<p class="hint">loading…</p>`}
    ${error && html`<p class="hint scanerr">${error}</p>`}
    ${
      data?.profile &&
      (() => {
        const p = data.profile;
        const eats = [p.diet, ...p.loves].filter(Boolean);
        const not = [...p.allergens, ...p.avoid, ...p.dislike, ...p.avoids].filter(Boolean);
        return html`<div class="tile">
          <div class="k">Your profile</div>
          ${eats.length > 0 && html`<p class="hint">You eat: ${eats.join(", ")}</p>`}
          <p class="hint">You don't eat: ${not.length > 0 ? not.join(", ") : "nothing listed"}</p>
          ${
            p.calories &&
            html`<p class="hint">
              Your numbers: about ${p.calories.toLocaleString()} calories${p.protein ? ` and ${p.protein} g protein` : ""} a day
            </p>`
          }
          <p class="hint">To change these, ask your host for a new link.</p>
        </div>`;
      })()
    }
    ${
      data &&
      (data.rows.length === 0
        ? html`<p class="hint">
            Nothing on the calendar for you yet. When your host adds you to a meal, it shows up
            here.
          </p>`
        : data.rows.map((r) => {
            const key = `${r.date}-${r.slot}`;
            const recipe = data.recipes?.[r.recipeId];
            const isOpen = open === key;
            return html`<div class="tile" key=${key}>
              <button
                class="personrow"
                aria-expanded=${isOpen}
                onClick=${() => setOpen(isOpen ? null : key)}
              >
                <span class="k">${dayLabel(r.date)} · ${r.slot}</span>
                <span class="status">${r.cook ? `${r.cook} cooks` : ""}</span>
              </button>
              <div class="d">${r.dish}</div>
              ${
                r.plate.length > 0
                  ? r.plate.map((line, i) => html`<div class="serve-line" key=${i}>${line}</div>`)
                  : html`<div class="hint">
                      your plate: ${r.servings} serving${r.servings === 1 ? "" : "s"}
                    </div>`
              }
              ${
                isOpen &&
                recipe &&
                html`<div class="personpanel">
                  <div class="sub">Ingredients (makes ${recipe.servings})</div>
                  ${recipe.ingredients.map(
                    (i, n) =>
                      html`<div class="hint" key=${n}>
                        ${i.qty ? `${i.qty} ${i.unit} ` : ""}${i.food}${i.note ? `, ${i.note}` : ""}
                      </div>`,
                  )}
                  <div class="sub">Steps</div>
                  ${recipe.steps.map((s, n) => html`<p class="hint" key=${n}>${n + 1}. ${s}</p>`)}
                </div>`
              }
              ${
                recipe
                  ? // a real button: the line itself is what a guest taps (A-11)
                    html`<button
                      class="secondary"
                      aria-expanded=${isOpen}
                      onClick=${() => setOpen(isOpen ? null : key)}
                    >
                      ${isOpen ? "hide the recipe" : "tap for the recipe"}
                    </button>`
                  : html`<p class="hint">Recipe not added yet</p>`
              }
            </div>`;
          }))
    }
    <div class="actions">
      <button class="secondary" onClick=${() => onSignOut(false)}>SIGN OUT</button>
    </div>
    <p class="hint">Only your own meals. Reload to refresh.</p>
  </div>`;
}
