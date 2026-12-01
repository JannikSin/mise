
import {
  corsFor,
  buildScanRequest,
  buildReceiptRequest,
  buildOnboardRequest,
  buildHallPlateRequest,
  validateHallPlate,
  buildTailorRequest,
  branchForOrigin,
  wavBytesFrom,
  mintInviteCode,
  INVITE_TTL_MS,
  INVITE_CODE_RE,
  slugOf,
  sanitizeInviteEntry,
  sanitizeInviteTargets,
  sanitizeInviteDinners,
  guestNameKey,
  validGuestPin,
  hashGuestPin,
  verifyGuestPin,
  signGuestSession,
  verifyGuestSession,
  guestLocked,
  guestAfterFail,
  findGuestLogin,
  firstNameOf,
  guestRecipe,
  guestProfileSummary,
  GUEST_DUMMY_SALT,
  GUEST_LOCK_MS,
  slugForName,
  findInvite,
  inviteState,
  inviteStatusRows,
  parseToolUse,
  parseOnboardResponse,
  validateScanItems,
  validateReceiptItems,
  validateTailor,
  sanitizePeople,
  screenTailorAvoid,
  allowRequest,
  buildNotifications,
  isoWeekIdOf,
  shiftIsoDays,
  isIsoDate,
  openMealCount,
  ntfyActionsHeader,
  ateSignature,
  verifyAteSignature,
  buildAskRequest,
  parseAskResponse,
  sanitizeAskContext,
  OBJECTIVES,
  normalize,
  refusalHits,
  screenSourceAvoid,
  extractRecipeFromHtml,
  buildTranscribeRequest,
  validateTranscription,
  buildAnnotateRequest,
  validateAnnotation,
  saveEligible,
  annotationToRecipe,
  sanitizeAnnotateContext,
  hbpSlug,
} from "./lib.js";

import { callModel, providerConfigured, transcribeLocal } from "./provider.js";
import { handleKroger } from "./kroger.js";
import { handleHall } from "./hall.js";

const DATA_REPO = "JannikSin/mise-data";

/** this Worker's own address, for links it hands out (the "Ate everything" button) */
const WORKER_BASE_URL = "https://mise-worker.janniksin.workers.dev";

/**
 * The key that signs "Ate everything" links: the Worker's write credential
 * joined with the ntfy topic (no new secret). Empty when either is missing,
 * @param {{ MISE_INVITE_TOKEN?: string, NTFY_TOPIC?: string }} env
 * @returns {string}
 */
function ateSecretOf(env) {
  return env.MISE_INVITE_TOKEN && env.NTFY_TOPIC
    ? `${env.MISE_INVITE_TOKEN}:${env.NTFY_TOPIC}`
    : "";
}

/**
 * Which data repos this Worker will authenticate against (B4, friend groups).
 * @param {any} env
 * @returns {string[]} lowercased "owner/repo"
 */
export function allowedRepos(env) {
  const extra = String(env?.MISE_DATA_REPOS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^[\w.-]+\/[\w.-]+$/.test(s));
  return [DATA_REPO.toLowerCase(), ...extra];
}

/**
 * The data repo this REQUEST claims, validated against the allowlist.
 * An absent or unrecognised header falls back to the family repo, so an old
 * @param {Request} req
 * @param {any} env
 * @returns {string} "owner/repo"
 */
export function repoForRequest(req, env) {
  const asked = String(req.headers.get("x-mise-repo") ?? "")
    .trim()
    .toLowerCase();
  if (!asked) return DATA_REPO;
  return allowedRepos(env).includes(asked) ? asked : DATA_REPO;
}

const DEFAULT_MODEL = "claude-sonnet-5";
const AUTH_TTL_MS = 10 * 60 * 1000;
const MAX_BODY_BYTES = 16 * 1024 * 1024; // ~12MB of image after base64
/** A long receipt takes several overlapping photos; 6 covers a very long one
 *  and keeps the request inside MAX_BODY_BYTES at the client's 1280px cap
 *  (~400KB base64 each). Extra shots are dropped rather than erroring: five
 *  sixths of a receipt beats a failed scan at the till. */
const MAX_RECEIPT_PHOTOS = 6;
/** truthful outbound UA for recipe fetches; ONE home so a rename is one line */
const RECIPE_FETCH_UA = "mise-recipe-scan (+https://janniksin.github.io/mise/)";

/** token-hash -> expiry; per-isolate, so worst case is one extra GitHub call */
const authCache = new Map();
/** token-hash -> fixed-window request counter (see allowRequest) */
const rateState = new Map();

/** @param {string} token */
async function tokenKey(token) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The presented PAT must be able to see the PRIVATE data repo it claims.
 * @param {string | null} token
 * @param {string} [repo] "owner/repo"; defaults to the family data repo
 */
async function isAuthorized(token, repo = DATA_REPO) {
  if (!token) return "no";
  // the cache key is token AND repo: a token authorised for one repo must not
  // ride that cache entry into another one
  const key = `${await tokenKey(token)}|${repo}`;
  const cached = authCache.get(key);
  if (cached && cached > Date.now()) return "ok";
  const res = await fetch(`https://api.github.com/repos/${repo}`, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "user-agent": "mise-worker",
    },
  });
  if (!res.ok) {
    if (res.status >= 500) return "retry";
    if (res.status === 403 || res.status === 429) {
      const remaining = res.headers.get("x-ratelimit-remaining");
      const body = await res.text().catch(() => "");
      if (remaining === "0" || /rate limit|abuse|secondary/i.test(body)) return "retry";
    }
    return "no";
  }
  const meta = await res.json();
  // PRIVATE, always. A public repo anyone can read would make "can you see
  // this repo" prove nothing about who is asking.
  if (meta?.private !== true) return "no";
  authCache.set(key, Date.now() + AUTH_TTL_MS);
  return "ok";
}

/**
 * @param {number} status
 * @param {Record<string, any>} body
 * @param {Record<string, string>} cors
 */
function json(status, body, cors) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...cors },
  });
}

// ---- notification cron helpers -------------------------------------------

/**
 * Read one file from the private data repo via the Contents API (the one
 * sanctioned data path). 404 → null.
 * @param {string} path
 * @param {string} token
 * @returns {Promise<Record<string, any> | null>}
 */
async function ghReadJson(path, token) {
  const res = await fetch(`https://api.github.com/repos/${DATA_REPO}/contents/${path}`, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github.raw+json",
      "user-agent": "mise-worker",
    },
  });
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

/**
 * ghReadJson on a named branch (the invite routes read the branch their
 * origin owns). 404 → null.
 * @param {string} path
 * @param {string} token
 * @param {string} branch
 * @returns {Promise<Record<string, any> | null>}
 */
async function ghReadJsonRef(path, token, branch) {
  const res = await fetch(
    `https://api.github.com/repos/${DATA_REPO}/contents/${path}?ref=${encodeURIComponent(branch)}`,
    {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github.raw+json",
        "user-agent": "mise-worker",
      },
    },
  );
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

/** the open invite routes read at most this much (H3): a claim is a few KB of profile */
const INVITE_MAX_BODY_BYTES = 64 * 1024;
/** how long a claimed code keeps opening the status page (M1) */
const INVITE_STATUS_TTL_MS = 60 * 24 * 60 * 60 * 1000;
/** the answer when four tries in a row lost the file to other writers: nothing is spent, save again works */
const INVITE_BUSY = "Lots of people are joining right now. Nothing was lost: tap save again.";

/** @type {Map<string, { value: any, until: number }>} */
const memCache = new Map();

/**
 * @param {string} key
 * @returns {Promise<any>}
 */
async function cacheGet(key) {
  const m = memCache.get(key);
  if (m && m.until > Date.now()) return m.value;
  const store = /** @type {any} */ (globalThis).caches?.default;
  if (store) {
    const hit = await store.match(key).catch(() => null);
    return hit ? hit.json().catch(() => null) : null;
  }
  return null;
}

/**
 * @param {string} key
 * @param {any} value
 * @param {number} seconds
 */
async function cachePut(key, value, seconds) {
  memCache.set(key, { value, until: Date.now() + seconds * 1000 });
  const store = /** @type {any} */ (globalThis).caches?.default;
  if (store) {
    await store
      .put(
        key,
        new Response(JSON.stringify(value), {
          headers: { "cache-control": `max-age=${seconds}` },
        }),
      )
      .catch(() => {});
  }
}

/** @param {string} key */
async function cacheDelete(key) {
  memCache.delete(key);
  const store = /** @type {any} */ (globalThis).caches?.default;
  if (store) await store.delete(key).catch(() => {});
}

/** tests only: the in-isolate cache and limits must not carry one test into the next */
export function resetGuestCachesForTests() {
  memCache.clear();
  rateState.clear();
}

/** the guest logins, read at most once a minute per isolate */
const guestsKey = (/** @type {string} */ branch) => `https://mise-worker.internal/guests/${branch}`;

/**
 * @param {string} token
 * @param {string} branch
 * @returns {Promise<{ logins: any[] }>}
 */
async function cachedGuests(token, branch) {
  const hit = await cacheGet(guestsKey(branch));
  if (hit) return hit;
  const res = await fetch(
    `https://api.github.com/repos/${DATA_REPO}/contents/guests.json?ref=${encodeURIComponent(branch)}`,
    {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github.raw+json",
        "user-agent": "mise-worker",
      },
    },
  );
  if (!res.ok && res.status !== 404) throw new Error(`guests ${res.status}`);
  const file = res.ok ? await res.json() : { logins: [] };
  const clean = { logins: Array.isArray(file?.logins) ? file.logins : [] };
  await cachePut(guestsKey(branch), clean, 60);
  return clean;
}

/**
 * A recipe as a guest sees it (guestRecipe), cached an hour under its own key.
 * @param {string} id
 * @param {string} token
 * @param {string} branch
 */
async function cachedGuestRecipe(id, token, branch) {
  const key = `https://mise-worker.internal/recipe-guest/${branch}/${id}`;
  const hit = await cacheGet(key);
  if (hit) return hit;
  const r = guestRecipe(await ghReadJsonRef(`recipes/${id}.json`, token, branch));
  if (r) await cachePut(key, r, 3600);
  return r;
}

/**
 * A recipe read through the Cache API when the platform has one (an hour),
 * so the status page cannot turn one code into a GitHub read storm (H4).
 * @param {string} id
 * @param {string} token
 * @param {string} branch
 * @returns {Promise<Record<string, any> | null>}
 */
async function cachedRecipe(id, token, branch) {
  const key = `https://mise-worker.internal/recipe-name/${branch}/${id}`;
  const store = /** @type {any} */ (globalThis).caches?.default;
  if (store) {
    const hit = await store.match(key).catch(() => null);
    if (hit) return hit.json().catch(() => null);
  }
  const r = await ghReadJsonRef(`recipes/${id}.json`, token, branch);
  const slim = r?.name ? { name: String(r.name) } : null;
  if (store && slim) {
    await store
      .put(
        key,
        new Response(JSON.stringify(slim), { headers: { "cache-control": "max-age=3600" } }),
      )
      .catch(() => {});
  }
  return slim;
}

/** local wall clock in David's timezone */
function chicagoNow() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    hour: "numeric",
    hour12: false,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const get = (/** @type {string} */ t) => parts.find((p) => p.type === t)?.value ?? "";
  return {
    hour: Number(get("hour")) % 24,
    weekday: get("weekday"),
    dateIso: `${get("year")}-${get("month")}-${get("day")}`,
  };
}

/**
 * Compute this hour's notifications from live data and post them to ntfy.
 * @param {string} token repo-read token
 * @param {string} topic ntfy topic
 * @param {{ hour: number, weekday: string, dateIso: string }} now
 * @param {boolean} send false = preview only (the SYS test button)
 * @param {string} [ateSecret] signs the "Ate everything" buttons (ateSecretOf);
 *   empty = no buttons, the old notifications
 * @returns {Promise<{ sent: number, preview: { title: string, body: string }[] }>}
 */
async function runNotifications(token, topic, now, send, ateSecret = "") {
  const weekId = isoWeekIdOf(now.dateIso);
  const rawPlan = await ghReadJson(`plans/${weekId}.json`, token);
  /** @type {Record<string, any> | null} */
  let events = null;
  /** @type {Record<string, any>[]} */
  const shared = [];
  /** @type {string[]} batch pots cooked TODAY for a later night (their recipe ids) */
  const batchesToday = [];
  const profiles = await ghReadJson("profiles.json", token);
  const house = String(
    (profiles?.profiles ?? []).find((/** @type {any} */ p) => p?.id === "david")?.household ??
      "",
  );
  if (/^[a-z0-9-]+$/.test(house)) {
    events = await ghReadJson(`households/${house}/events.json`, token);
    const mine = (/** @type {any} */ t) => !t?.cookId || t.cookId === "david";
    for (const t of events?.tables ?? []) {
      if (
        t?.slot === "dinner" &&
        t?.preparedOn === now.dateIso &&
        t?.date !== now.dateIso &&
        mine(t)
      )
        batchesToday.push(String(t.recipeId));
      if (t?.date !== now.dateIso) continue;
      const seat = (t.seats ?? []).find((/** @type {any} */ x) => x?.id === "david");
      if (!seat || seat.status === "skipped") continue;
      shared.push({
        id: `table-${t.id}`,
        date: t.date,
        slot: t.slot,
        table: t.id,
        tableRecipeId: t.recipeId,
        // a batch pot made on an earlier day is a reheat tonight, like a leftover
        leftover: Boolean(t.leftoverOf || (t.preparedOn && t.preparedOn !== t.date)),
        mine: mine(t),
        ...(t.cookedAt ? { cookedAt: t.cookedAt } : {}),
      });
    }
  }
  let plan = rawPlan || shared.length > 0
    ? { ...(rawPlan ?? {}), entries: [...(rawPlan?.entries ?? []), ...shared] }
    : null;
  const wantsShopping = now.weekday === "Sat" || now.weekday === "Sun";
  const shopping = wantsShopping ? await ghReadJson("shopping.json", token) : null;
  // resolve only the recipe names today's entries actually need
  /** @type {Record<string, string>} */
  const names = {};
  const todaysIds = [
    ...new Set(
      (plan?.entries ?? [])
        .filter((/** @type {any} */ e) => e.date === now.dateIso && (e.recipeId || e.tableRecipeId))
        .map((/** @type {any} */ e) => String(e.recipeId ?? e.tableRecipeId))
        .concat(batchesToday)
        // defense-in-depth: recipe ids are slugs; anything else never
        // reaches a URL (no path/query traversal via a poisoned plan file)
        .filter((/** @type {string} */ id) => /^[a-z0-9-]+$/.test(id)),
    ),
  ].slice(0, 12);
  for (const id of todaysIds) {
    const r = await ghReadJson(`recipes/${id}.json`, token);
    if (r?.name) names[id] = String(r.name);
  }
  const recipeName = (/** @type {string} */ id) => names[id] ?? id;
  // a shared meal reads as its dish, a leftover night says so
  let batchNamed = false;
  for (const e of shared) {
    e.freeText = `${recipeName(String(e.tableRecipeId))}${e.leftover ? " (leftovers, reheat)" : ""}`;
    // the prep day's dinner names the batch he cooks alongside it
    if (e.slot === "dinner" && !e.leftover && e.mine && batchesToday.length > 0) {
      e.freeText += `, plus the batch: ${batchesToday.map(recipeName).join(", ")}`;
      batchNamed = true;
    }
  }
  // his batch on someone else's dinner night still gets its ping, on its own
  if (batchesToday.length > 0 && !batchNamed) {
    shared.push({
      id: "batch-today",
      date: now.dateIso,
      slot: "dinner",
      table: "batch",
      mine: true,
      batchOnly: true,
      freeText: `the batch: ${batchesToday.map(recipeName).join(", ")}`,
    });
    plan = { ...(plan ?? {}), entries: [...(plan?.entries ?? []), shared[shared.length - 1]] };
  }

  /** @type {{ dateIso: string, open: number, ateDays: string[] } | undefined} */
  let yesterday;
  const yIso = shiftIsoDays(now.dateIso, -1);
  if (!send || now.hour === 7) {
    const yWeek = isoWeekIdOf(yIso);
    const yPlan = yWeek === weekId ? rawPlan : await ghReadJson(`plans/${yWeek}.json`, token);
    /** @type {Record<string, any>[]} */
    const yShared = [];
    for (const t of events?.tables ?? []) {
      if (t?.date !== yIso) continue;
      const seat = (t.seats ?? []).find((/** @type {any} */ x) => x?.id === "david");
      if (!seat || seat.status === "skipped") continue;
      if ((yPlan?.entries ?? []).some((/** @type {any} */ e) => e?.out && e.fromTable === t.id))
        continue;
      yShared.push({
        date: t.date,
        slot: t.slot,
        table: t.id,
        ...(t.cookedAt ? { cookedAt: t.cookedAt } : {}),
      });
    }
    yesterday = {
      dateIso: yIso,
      open: openMealCount(
        [...(Array.isArray(yPlan?.entries) ? yPlan.entries : []), ...yShared],
        yIso,
      ),
      ateDays: Array.isArray(yPlan?.ateDays) ? yPlan.ateDays : [],
    };
  }
  // the "Ate everything" button's signed links, today's and yesterday's
  /** @type {Record<string, string>} */
  const sigs = {};
  if (ateSecret) {
    for (const d of [now.dateIso, yIso]) sigs[d] = await ateSignature(ateSecret, "david", d);
  }
  const ateUrl = ateSecret
    ? (/** @type {string} */ d) => `${WORKER_BASE_URL}/ate?d=${d}&k=${sigs[d] ?? ""}`
    : undefined;

  const notifications = send
    ? buildNotifications({ ...now, plan, shopping, recipeName, ateUrl, yesterday })
    : // preview mode: the whole day's schedule at once, so the SYS button
      // shows what WOULD fire instead of an empty list at off-hours
      [7, 10, 11, 12, 15, 17, 20].flatMap((hour) =>
        buildNotifications({ ...now, hour, plan, shopping, recipeName, ateUrl, yesterday }),
      );

  let sent = 0;
  if (send && topic) {
    for (const n of notifications) {
      /** @type {Record<string, string>} */
      const headers = {
        Title: n.title,
        Priority: n.priority,
        Tags: n.tags,
        Click: n.click,
      };
      // the long-press button (ntfy http action): POSTs the signed link and
      // clears the notification once it lands
      const actions = ntfyActionsHeader(n.actions);
      if (actions) headers.Actions = actions;
      const res = await fetch(`https://ntfy.sh/${topic}`, {
        method: "POST",
        headers,
        body: n.body,
      });
      if (res.ok) sent++;
    }
  }
  return { sent, preview: notifications.map((n) => ({ title: n.title, body: n.body })) };
}

/** how many times one write is re-sent when only the branch moved under it */
const GH_BRANCH_RETRIES = 5;
/**
 * A claim's budget of GitHub calls. A Worker request may make 50 outbound
 * calls and the 51st throws, which after the stamp would strand the person
 * (code spent, no profile; review 2026-11-30). So a claim counts every read
 * and write against `left`, and a write is re-sent only while more than
 * `keep` remain: `keep` is what the steps still to come need.
 * @typedef {{ left: number, keep: number }} GhMeter
 */
const CLAIM_GH_CALLS = 42;
const GH_BRANCH_MOVED = /is at [0-9a-f]{7,} but expected [0-9a-f]{7,}/;
/** tests set this to 0 so a retried write does not sleep */
let ghRetryScale = 1;
/** tests only */
export function setGhRetryScaleForTests(/** @type {number} */ n) {
  ghRetryScale = n;
}
/** a random wait that widens each try, so two writers stop arriving together */
const ghRetryWaitMs = (/** @type {number} */ attempt) =>
  ghRetryScale * Math.min(1500, 80 + Math.random() * 220 * (attempt + 1));

/**
 * Write one JSON file to the private data repo. Passes the sha so a concurrent
 * write 409s instead of silently clobbering, per the project data rules.
 * @param {string} path
 * @param {Record<string, any>} data
 * @param {string | undefined} sha
 * @param {string} token
 * @param {string} message
 * @param {string} [branch] write this branch instead of the repo default
 * @param {GhMeter} [meter] a claim's call budget: counts this write, and
 *   replaces the fixed number of re-sends with "while the budget allows"
 */
async function ghWriteJson(path, data, sha, token, message, branch = undefined, meter = undefined) {
  /** @type {Record<string, string>} */
  const body = {
    message,
    content: btoa(unescape(encodeURIComponent(JSON.stringify(data, null, 2)))),
  };
  if (sha) body.sha = sha;
  // the invite routes write the branch their ORIGIN owns (sandbox or main);
  // every older caller passes nothing and keeps the repo default
  if (branch) body.branch = branch;
  // GitHub answers 409 in two different cases. "<path> does not match <sha>":
  // THIS FILE changed, and the caller must re-read it. "is at X but expected
  // Y": the BRANCH moved while the commit was being made, because some other
  // file was written in the same moment (two friends joining at once write
  // ten files between them; measured 2026-11-30, most of their writes hit
  // this). The file's own sha is still good, so the same write is sent again
  // after a short random wait. If the file did change too, the next answer is
  // the first kind and goes back to the caller.
  for (let attempt = 0; ; attempt++) {
    if (meter) meter.left--;
    const res = await fetch(`https://api.github.com/repos/${DATA_REPO}/contents/${path}`, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "user-agent": "mise-worker",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (res.status !== 409) return res;
    if (meter ? meter.left <= meter.keep : attempt >= GH_BRANCH_RETRIES) return res;
    const why = await res
      .clone()
      .text()
      .catch(() => "");
    if (!GH_BRANCH_MOVED.test(why)) return res;
    await new Promise((done) => setTimeout(done, ghRetryWaitMs(attempt)));
  }
}

/**
 * Read a file WITH its sha (ghReadJson deliberately returns raw content only).
 * @param {string} path
 * @param {string} token
 * @param {string} [branch] read this branch instead of the repo default
 * @returns {Promise<{ data: Record<string, any> | null, sha: string | undefined }>}
 */
async function ghReadWithSha(path, token, branch = undefined) {
  const ref = branch ? `?ref=${encodeURIComponent(branch)}` : "";
  const res = await fetch(`https://api.github.com/repos/${DATA_REPO}/contents/${path}${ref}`, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "user-agent": "mise-worker",
    },
  });
  if (res.status === 404) return { data: null, sha: undefined };
  if (!res.ok) throw new Error(`read ${path} failed: ${res.status}`);
  const meta = await res.json();
  /** @type {Record<string, any> | null} */
  let data;
  try {
    data = JSON.parse(
      decodeURIComponent(escape(atob(String(meta.content ?? "").replace(/\n/g, "")))),
    );
  } catch {
    data = null;
  }
  return { data, sha: meta.sha };
}

/**
 * Fetch a recipe URL behind the real SSRF fence (P2 gate G2). workerd has no
 * DNS resolver to pin, so the fence is: https-only, manual redirects with a
 * @param {string} rawUrl
 * @returns {Promise<string>} the page text
 */
async function fetchRecipeUrl(rawUrl) {
  const MAX_FETCH_BYTES = 3 * 1024 * 1024;
  let url;
  try {
    url = new URL(String(rawUrl));
  } catch {
    throw new Error("that is not a valid URL");
  }
  for (let hop = 0; hop < 4; hop++) {
    if (url.protocol !== "https:") throw new Error("only https recipe URLs are fetched");
    if (url.username || url.password) throw new Error("credentialed URLs are not fetched");
    const res = await fetch(url.toString(), {
      redirect: "manual",
      signal: AbortSignal.timeout(12000),
      headers: {
        "user-agent": RECIPE_FETCH_UA,
        accept: "text/html,text/plain",
      },
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw new Error(`the page redirected nowhere (${res.status})`);
      url = new URL(loc, url); // re-checked https at the top of the next hop
      continue;
    }
    if (res.status === 429) {
      throw new Error("that site is rate-limiting; wait a few minutes and try again");
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        "that site blocks automated readers. Photograph the page instead (photo scans render but do not save yet)",
      );
    }
    if (!res.ok) {
      throw new Error(
        `the page answered ${res.status}; photograph it instead (photo scans render but do not save yet)`,
      );
    }
    const type = (res.headers.get("content-type") ?? "").toLowerCase();
    if (!type.includes("text/html") && !type.includes("text/plain")) {
      throw new Error(`the page is ${type.split(";")[0] || "not text"}, recipe pages only`);
    }
    // streamed read, aborted past the cap
    const reader = res.body?.getReader();
    if (!reader) return await res.text();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_FETCH_BYTES) {
        await reader.cancel();
        throw new Error("the page is over 3 MB, recipe pages only");
      }
      chunks.push(value);
    }
    const buf = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) {
      buf.set(c, at);
      at += c.byteLength;
    }
    return new TextDecoder().decode(buf);
  }
  throw new Error("too many redirects");
}

/**
 * /invite/claim for a SIGN-IN LINK (invite.forProfile, 2026-11-09): an
 * existing housemate sets a login name and passkey for their own profile, so
 * @param {Record<string, any>} invite the matched row (branch already checked)
 * @param {{ data: any, sha?: string }} inv invites.json as the route read it
 * @param {any} body
 * @param {string} writeToken MISE_INVITE_TOKEN
 * @param {number} nowMs
 * @param {Record<string, string>} cors
 * @param {(e: unknown) => Response} fail
 * @returns {Promise<Response>}
 */
async function claimSignIn(invite, inv, body, writeToken, nowMs, cors, fail) {
  const branch = String(invite.branch);
  const code = String(invite.code);
  const id = String(invite.forProfile);
  const nowIso = new Date(nowMs).toISOString();
  const nameKey = guestNameKey(body?.login?.name);
  if (!nameKey || !validGuestPin(body?.login?.pin)) {
    return json(400, { error: "pick a login name of 2 to 30 letters and a 4-digit passkey" }, cors);
  }
  try {
    // invites.json, profiles.json and guests.json are read before the stamp;
    // after it one login write remains, with a re-read if the file moved
    /** @type {GhMeter} */
    const meter = { left: CLAIM_GH_CALLS - 3, keep: 4 };
    // the person must still be in the host's kitchen, and not an admin
    const profs = await ghReadJsonRef("profiles.json", writeToken, branch);
    const p = (Array.isArray(profs?.profiles) ? profs.profiles : []).find(
      (/** @type {any} */ x) => x?.id === id,
    );
    const hostHouse = slugOf(invite.hostHouse) || "home";
    if (!p || (slugOf(p.household) || "home") !== hostHouse || p.admin === true) {
      return json(410, { error: "this link no longer fits anyone here, ask for a new one" }, cors);
    }
    const guests = await ghReadWithSha("guests.json", writeToken, branch);
    const taken = findGuestLogin(guests.data, nameKey);
    if (taken && taken.profileId !== id) {
      if (!allowRequest(rateState, `claimname:${code}`, Date.now(), 6)) {
        return json(
          429,
          { error: "Too many names tried. Wait a few minutes, or ask your host for help." },
          cors,
        );
      }
      return json(409, { error: "that login name is taken; add your last initial" }, cors);
    }
    const { salt, hash } = await hashGuestPin(String(body.login.pin));
    const name = String(body.login.name).normalize("NFKC").trim().replace(/\s+/g, " ");

    // spend the code first, against the sha it was read at: the one write
    // that decides the race (a 409 means someone else spent or wrote first)
    // no status page (statusUntil = now): they have a login now, and a link
    // lying in a chat must not keep showing their meals (review 11/9)
    const stamp = await stampInvite(
      inv,
      code,
      async () => ({
        patch: { usedAt: nowIso, profileId: id, statusUntil: nowIso },
        message: `sign-in link claimed for ${id}`,
      }),
      writeToken,
      branch,
      meter,
    );
    if (stamp.state === "used") return json(410, { error: "this invite was already used" }, cors);
    if (stamp.state === "busy") return json(503, { error: INVITE_BUSY }, cors);
    if (stamp.state !== "ok") return fail(new Error(`stamp ${stamp.status}`));

    const row = {
      nameKey,
      name,
      salt,
      hash,
      profileId: id,
      house: hostHouse,
      hostHouse,
      branch,
      createdAt: nowIso,
    };
    meter.keep = 0;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt > 0) meter.left--;
      const cur = attempt === 0 ? guests : await ghReadWithSha("guests.json", writeToken, branch);
      const logins = (Array.isArray(cur.data?.logins) ? cur.data.logins : []).filter(
        (/** @type {any} */ l) => l && l.profileId !== id,
      );
      if (findGuestLogin({ logins }, nameKey)) {
        console.log("sign-in claim: login name taken in a race");
        return json(502, { error: "something went wrong, ask for a new link" }, cors);
      }
      const next = { ...(cur.data ?? {}), logins: [...logins, row] };
      const res = await ghWriteJson(
        "guests.json",
        next,
        cur.sha,
        writeToken,
        `sign-in for ${id}`,
        branch,
        meter,
      );
      if (res.ok) {
        await cachePut(guestsKey(branch), { logins: next.logins }, 60);
        const session = await signGuestSession({ p: id, b: branch, v: nowIso }, writeToken, nowMs);
        return json(
          200,
          { ok: true, id, name: firstNameOf(p.name ?? id), house: hostHouse, session },
          cors,
        );
      }
      if (res.status !== 409 || attempt === 3 || meter.left < 2) {
        console.log("sign-in claim failed after the stamp", res.status);
        return json(502, { error: "something went wrong, ask for a new link" }, cors);
      }
    }
    return json(502, { error: "something went wrong, ask for a new link" }, cors);
  } catch (e) {
    return fail(e);
  }
}

/**
 * Spend one code in invites.json, against the sha it was read at. GitHub
 * answers 409 whenever the FILE changed, and another person claiming a
 * different code in the same second changes it too (found live 2026-11-30:
 * the slower of two friends was told a good link was dead). So a 409 re-reads:
 * the code is lost only when its own row is spent or gone.
 * `make` builds the stamp from the VERSION OF THE FILE BEING WRITTEN AGAINST,
 * every attempt: a new profile's id is only unique if no other row of that
 * same version already carries it (review 2026-11-30: two friends with one
 * name would otherwise both stamp the same id, and the loser's link would
 * show the winner's meals). null from `make` = no stamp is possible.
 * @param {{ data: any, sha?: string }} inv invites.json as first read
 * @param {string} code
 * @param {(invites: any) => Promise<{ patch: Record<string, any>, message: string } | null>} make
 * @param {string} writeToken
 * @param {string} branch
 * @param {GhMeter} meter the claim's call budget
 * @returns {Promise<{ state: "ok" | "used" | "busy" | "fail" | "noid", status: number }>}
 */
async function stampInvite(inv, code, make, writeToken, branch, meter) {
  let cur = inv;
  for (let attempt = 0; attempt < 6; attempt++) {
    if (attempt > 0) {
      // a re-read and its write must both fit above what the later steps need
      if (meter.left <= meter.keep + 1) return { state: "busy", status: 409 };
      // a short random wait first: it lets the other writer's commit settle
      // and stops two losers arriving together again
      await new Promise((done) => setTimeout(done, ghRetryWaitMs(attempt)));
      meter.left--;
      /** @type {{ data: any, sha?: string }} */
      let again;
      try {
        again = await ghReadWithSha("invites.json", writeToken, branch);
      } catch (e) {
        console.log("invite stamp re-read failed", attempt, e instanceof Error ? e.message : String(e));
        continue;
      }
      const row = findInvite(again.data, code);
      console.log(
        "invite stamp re-read",
        attempt,
        row ? (row.usedAt ? "spent" : "open") : again.data ? "row missing" : "file unreadable",
      );
      // ONLY a row that says it is spent ends the claim as used. The first
      // read found this row, so a re-read without it (or without the file)
      // is an answer from the middle of someone else's write, not a fact:
      // three live races on 2026-11-30 each ended a good link that way. Read
      // again; if it never comes back the person is told to save again, and
      // a link that really was cancelled says so on that next try.
      if (row?.usedAt) return { state: "used", status: 409 };
      if (!row) continue;
      cur = again;
    }
    const made = await make(cur.data);
    if (!made) return { state: "noid", status: 409 };
    const { patch, message } = made;
    const res = await ghWriteJson(
      "invites.json",
      {
        ...(cur.data ?? {}),
        invites: (cur.data?.invites ?? []).map((/** @type {any} */ i) =>
          i?.code === code ? { ...i, ...patch } : i,
        ),
      },
      cur.sha,
      writeToken,
      message,
      branch,
      meter,
    );
    if (res.ok) return { state: "ok", status: res.status };
    if (res.status !== 409) return { state: "fail", status: res.status };
    console.log("invite stamp lost the file", attempt);
  }
  return { state: "busy", status: 409 };
}

/** how far back an "Ate everything" link still works, in days */
const ATE_MAX_AGE_DAYS = 3;

/**
 * POST /ate: the "Ate everything"
 * button on the phone notification (2026-11-09, P11 + P1). An OPEN route, no
 * @param {URL} url
 * @param {Request} request
 * @param {{ MISE_INVITE_TOKEN?: string, NTFY_TOPIC?: string }} env
 * @returns {Promise<Response>}
 */
async function handleAte(url, request, env) {
  const text = (/** @type {number} */ status, /** @type {string} */ body) =>
    new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  if (!allowRequest(rateState, `ate:${ip}`, Date.now(), 3)) {
    return text(429, "Slow down, try again in a few minutes.");
  }
  const secret = ateSecretOf(env);
  const writeToken = env.MISE_INVITE_TOKEN;
  if (!secret || !writeToken) return text(503, "This button is not switched on yet.");
  const d = url.searchParams.get("d") ?? "";
  const k = url.searchParams.get("k") ?? "";
  const today = chicagoNow().dateIso;
  const refused = () => text(403, "This link is not valid. Open Mise and mark the day on Plan.");
  if (!isIsoDate(d) || d > today || d < shiftIsoDays(today, -ATE_MAX_AGE_DAYS)) return refused();
  if (!(await verifyAteSignature(secret, "david", d, k))) return refused();

  const path = `plans/${isoWeekIdOf(d)}.json`;
  try {
    // one retry on 409: another device wrote the file between read and write
    for (let attempt = 0; attempt < 2; attempt++) {
      const { data, sha } = await ghReadWithSha(path, writeToken, "main");
      // a file that exists but does not parse is never overwritten
      if (sha && !data) throw new Error("plan file unreadable");
      const days = Array.isArray(data?.ateDays)
        ? data.ateDays.filter((/** @type {unknown} */ x) => isIsoDate(x))
        : [];
      if (days.includes(d)) return text(200, `Marked: ate everything on ${d}.`);
      const next = data
        ? { ...data, ateDays: [...new Set([...days, d])].sort() }
        : { week: isoWeekIdOf(d), entries: [], ateDays: [d] };
      const res = await ghWriteJson(
        path,
        next,
        sha,
        writeToken,
        `ate everything ${d} (phone)`,
        "main",
      );
      if (res.ok) return text(200, `Marked: ate everything on ${d}.`);
      if (res.status !== 409) throw new Error(`write ${res.status}`);
    }
    throw new Error("409 twice");
  } catch (e) {
    console.log("ate route failed", e instanceof Error ? e.message : String(e));
    return text(502, "Could not reach the records, try again in a minute.");
  }
}

export default {
  /**
   * Hourly cron (wrangler.toml): compute this hour's notifications and post
   * them to ntfy. Silent no-op until both secrets exist: MISE_DATA_TOKEN (a
   * @param {{ cron: string }} controller
   * @param {{ MISE_DATA_TOKEN?: string, MISE_INVITE_TOKEN?: string, NTFY_TOPIC?: string }} env
   */
  async scheduled(controller, env) {
    if (!env.MISE_DATA_TOKEN || !env.NTFY_TOPIC) return;
    try {
      await runNotifications(
        env.MISE_DATA_TOKEN,
        env.NTFY_TOPIC,
        chicagoNow(),
        true,
        ateSecretOf(env),
      );
    } catch {
      // one bad fetch must not take down the hour's cron; the next hour
      // runs fresh and the SYS test button surfaces persistent breakage
    }
  },

  /**
   * @param {Request} request
   * @param {{ ANTHROPIC_API_KEY?: string, SCAN_MODEL?: string, MISE_DATA_TOKEN?: string, MISE_INVITE_TOKEN?: string, NTFY_TOPIC?: string, LOCAL_BASE_URL?: string, LOCAL_API_KEY?: string, LOCAL_TIMEOUT_MS?: string, LOCAL_PHOTOS?: string, LOCAL_VOICE?: string, AI?: { run: (model: string, input: any) => Promise<any> } }} env
   */
  async fetch(request, env) {
    const cors = corsFor(request.headers.get("origin"));

    if (request.method === "OPTIONS") {
      return new Response(null, { status: cors ? 204 : 403, headers: cors ?? {} });
    }
    const url = new URL(request.url);

    if (url.pathname === "/ate" && request.method === "POST") {
      return handleAte(url, request, env);
    }
    if (request.method === "GET") {
      return new Response("not found", { status: 404 });
    }

    if (!cors) return json(403, { error: "origin not allowed" }, {});

    if (
      request.method !== "POST" ||
      (![
        "/scan",
        "/transcribe",
        "/receipt",
        "/onboard",
        "/hallplate",
        "/tailor",
        "/ask",
        "/annotate",
        "/annotate-save",
        "/invite/new",
        "/invite/claim",
        "/invite/status",
        "/guest/login",
        "/guest/me",
        "/notify-test",
        "/hall/day",
        "/hall/items",
      ].includes(url.pathname) &&
        !url.pathname.startsWith("/kroger/"))
    ) {
      return json(404, { error: "not found" }, cors);
    }

    if (url.pathname === "/guest/login" || url.pathname === "/guest/me") {
      const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
      const isLogin = url.pathname === "/guest/login";
      if (!allowRequest(rateState, `${isLogin ? "guestlogin" : "guestme"}:${ip}`, Date.now(), isLogin ? 3 : 1)) {
        return json(429, { error: "slow down, try again in a few minutes" }, cors);
      }
      const branch = branchForOrigin(request.headers.get("origin"));
      if (!branch) return json(403, { error: "not available from this origin" }, cors);
      const writeToken = env.MISE_INVITE_TOKEN;
      if (!writeToken) return json(503, { error: "guest log in is not switched on yet" }, cors);
      /** @type {any} */
      let body;
      try {
        const raw = await request.text();
        if (raw.length > 4096) return json(413, { error: "too large" }, cors);
        body = JSON.parse(raw);
      } catch {
        return json(400, { error: "bad json" }, cors);
      }
      const nope = () =>
        json(
          401,
          {
            error:
              "That name and passkey don't match. Check the spelling, or ask your host for a new link.",
          },
          cors,
        );
      const paused = () =>
        json(
          429,
          { error: "Too many tries for that name. Log in is paused for a few minutes; wait, then try again." },
          cors,
        );
      if (url.pathname === "/guest/login") {
        const limitKey = guestNameKey(body?.name) ?? "invalid";
        if (!allowRequest(rateState, `guestname:${branch}:${limitKey}`, Date.now(), 6)) {
          return paused();
        }
      }
      try {
        const guests = await cachedGuests(writeToken, branch);
        const nowMs = Date.now();

        if (url.pathname === "/guest/login") {
          const nameKey = guestNameKey(body?.name);
          const pin = typeof body?.pin === "string" ? body.pin : "";
          const failKey = `https://mise-worker.internal/guest-fail/${branch}/${nameKey ?? "invalid"}`;
          const fails = await cacheGet(failKey);
          const row = nameKey ? findGuestLogin(guests, nameKey) : null;
          // the hash always runs, so every answer costs the same
          const good =
            row && validGuestPin(pin) && !guestLocked(fails, nowMs)
              ? await verifyGuestPin(pin, String(row.salt), String(row.hash))
              : (await hashGuestPin(validGuestPin(pin) ? pin : "0000", GUEST_DUMMY_SALT), false);
          if (guestLocked(fails, nowMs)) return paused();
          if (!good || !row) {
            if (nameKey && !guestLocked(fails, nowMs)) {
              await cachePut(failKey, guestAfterFail(fails, nowMs), Math.ceil(GUEST_LOCK_MS / 1000));
            }
            return nope();
          }
          await cacheDelete(failKey);
          const session = await signGuestSession(
            { p: String(row.profileId), b: branch, v: String(row.createdAt ?? "") },
            writeToken,
            nowMs,
          );
          return json(200, { session, name: firstNameOf(row.name) }, cors);
        }

        // /guest/me
        const s = await verifyGuestSession(body?.session, writeToken, branch, nowMs);
        const row = s ? (guests.logins ?? []).find((l) => l && l.profileId === s.p) : null;
        if (!s || !row) return json(401, { error: "signed out" }, cors);
        if (typeof s.v !== "string" || s.v !== String(row.createdAt ?? ""))
          return json(401, { error: "signed out" }, cors);
        const hostHouse = slugOf(row.hostHouse);
        const events = hostHouse
          ? await ghReadJsonRef(`households/${hostHouse}/events.json`, writeToken, branch)
          : null;
        const profs = await ghReadJsonRef("profiles.json", writeToken, branch);
        const people = new Map(
          (profs?.profiles ?? []).map((/** @type {any} */ p) => [String(p.id), String(p.name ?? "")]),
        );
        const rows = inviteStatusRows(
          Array.isArray(events?.tables) ? events.tables : [],
          s.p,
          (id) => id,
          (id) => firstNameOf(people.get(id) ?? ""),
          chicagoNow().dateIso,
        );
        /** @type {Record<string, any>} */
        const recipes = {};
        const ids = [
          ...new Set(rows.map((r) => r.dish).filter((id) => /^[a-z0-9-]+$/.test(id))),
        ].slice(0, 6);
        for (const id of ids) {
          const r = await cachedGuestRecipe(id, writeToken, branch);
          if (r && JSON.stringify(recipes).length < 120_000) recipes[id] = r;
        }
        /** @type {ReturnType<typeof guestProfileSummary>} */
        let profile = null;
        if (/^[a-z0-9-]+$/.test(s.p)) {
          profile = guestProfileSummary(
            await ghReadJsonRef(`profiles/${s.p}/profile/targets.json`, writeToken, branch).catch(
              () => null,
            ),
            firstNameOf(row.name),
          );
        }
        return json(
          200,
          {
            name: firstNameOf(row.name),
            rows: rows.map((r) => ({
              ...r,
              recipeId: r.dish,
              dish: recipes[r.dish]?.name ?? r.dish.replace(/-/g, " "),
            })),
            recipes,
            ...(profile ? { profile } : {}),
          },
          cors,
        );
      } catch (e) {
        console.log("guest route failed", url.pathname, e instanceof Error ? e.message : String(e));
        return json(502, { error: "could not reach the kitchen's records, try again in a minute" }, cors);
      }
    }

    if (url.pathname === "/invite/claim" || url.pathname === "/invite/status") {
      const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
      // 30 per address per 10 minutes. A claim costs 3. Opening a link costs 1,
      // and a claimed link's status page costs 5 more below, where its extra
      // reads happen. (Status used to cost 6 up front, so one join was 15 and
      // the third friend on one wifi in ten minutes was refused, 2026-11-30.)
      const weight = url.pathname === "/invite/status" ? 1 : 3;
      if (!allowRequest(rateState, `open:${ip}`, Date.now(), weight)) {
        return json(429, { error: "slow down, try again in a few minutes" }, cors);
      }
      const originBranch = branchForOrigin(request.headers.get("origin"));
      if (!originBranch)
        return json(403, { error: "invites are not available from this origin" }, cors);
      const writeToken = env.MISE_INVITE_TOKEN;
      if (!writeToken) {
        return json(503, { error: "invites are not switched on yet" }, cors);
      }
      /** @type {any} */
      let body;
      try {
        const raw = await request.text();
        if (raw.length > INVITE_MAX_BODY_BYTES) return json(413, { error: "too large" }, cors);
        body = JSON.parse(raw);
      } catch {
        return json(400, { error: "bad json" }, cors);
      }
      const code = typeof body?.code === "string" ? body.code.trim().toLowerCase() : "";
      if (!INVITE_CODE_RE.test(code))
        return json(404, { error: "that invite does not exist" }, cors);
      const fail = (/** @type {unknown} */ e) => {
        console.log(
          "invite route failed",
          url.pathname,
          e instanceof Error ? e.message : String(e),
        );
        return json(
          502,
          { error: "could not reach the kitchen's records, try again in a minute" },
          cors,
        );
      };
      try {
        const inv = await ghReadWithSha("invites.json", writeToken, originBranch);
        const invite = findInvite(/** @type {any} */ (inv.data), code);
        if (!invite) return json(404, { error: "that invite does not exist" }, cors);
        // H2: the row's branch was written under the host's PAT; the Origin
        // header only got us here. They must agree.
        const branch = /** @type {any} */ (invite).branch;
        if (branch !== originBranch)
          return json(404, { error: "that invite does not exist" }, cors);
        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();

        if (url.pathname === "/invite/status") {
          if (!invite.usedAt || !invite.profileId) {
            return inviteState(invite, nowIso) === "expired"
              ? json(410, { error: "this invite has expired, ask for a new one" }, cors)
              : json(
                  200,
                  {
                    state: "unclaimed",
                    // a sign-in link for an existing person: the join page
                    // asks only for a login name and passkey
                    ...(invite.forProfile ? { forName: firstNameOf(String(invite.forName ?? "")) } : {}),
                  },
                  cors,
                );
          }
          const until = /** @type {any} */ (invite).statusUntil;
          if (typeof until === "string" && until < nowIso) {
            return json(410, { error: "this link has expired, ask for a new one" }, cors);
          }
          if (!allowRequest(rateState, `open:${ip}`, Date.now(), 5)) {
            return json(429, { error: "slow down, try again in a few minutes" }, cors);
          }
          const profs = await ghReadJsonRef("profiles.json", writeToken, branch);
          const people = new Map(
            (profs?.profiles ?? []).map((/** @type {any} */ p) => [
              String(p.id),
              String(p.name ?? p.id),
            ]),
          );
          const house = slugOf(invite.hostHouse) || "home";
          const events = await ghReadJsonRef(`households/${house}/events.json`, writeToken, branch);
          const tables = Array.isArray(events?.tables) ? events.tables : [];
          const todayIso = chicagoNow().dateIso;
          const rows = inviteStatusRows(
            tables,
            invite.profileId,
            (id) => id,
            (id) => people.get(id) ?? id,
            todayIso,
          );
          // H4: at most four dish-name reads, each cached for an hour
          /** @type {Record<string, string>} */
          const names = {};
          const ids = [
            ...new Set(rows.map((r) => r.dish).filter((id) => /^[a-z0-9-]+$/.test(id))),
          ].slice(0, 4);
          for (const id of ids) {
            const r = await cachedRecipe(id, writeToken, branch);
            if (r?.name) names[id] = String(r.name);
          }
          return json(
            200,
            {
              state: "claimed",
              name: people.get(invite.profileId) ?? invite.profileId,
              house,
              rows: rows.map((r) => ({
                ...r,
                dish:
                  names[r.dish] ??
                  r.dish
                    .split("-")
                    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
                    .join(" "),
              })),
            },
            cors,
          );
        }

        // /invite/claim
        const state = inviteState(invite, nowIso);
        if (state === "used") {
          console.log("invite claim: the code was spent at first read");
          return json(410, { error: "this invite was already used" }, cors);
        }
        if (state === "expired")
          return json(410, { error: "this invite has expired, ask for a new one" }, cors);
        if (invite.forProfile) {
          return claimSignIn(/** @type {any} */ (invite), inv, body, writeToken, nowMs, cors, fail);
        }
        const entry = sanitizeInviteEntry(body.entry);
        const targets = sanitizeInviteTargets(body.targets);
        if (!entry) return json(400, { error: "a name and an emoji are required" }, cors);
        if (!targets) return json(400, { error: "the profile could not be saved: check the numbers, and keep the allergy and avoid lists to a few hundred foods" }, cors);
        const house = slugOf(/** @type {any} */ (invite).house) || "guesthouse";
        // only a dinner guest picks dinners; a roommate eats every shared meal
        const dinners =
          house === "guesthouse" ? sanitizeInviteDinners(body.dinners, nowIso.slice(0, 10)) : [];

        // invites.json is read; before the stamp `keep` holds back what the
        // five writes after it need, with room for each to be re-sent
        /** @type {GhMeter} */
        const meter = { left: CLAIM_GH_CALLS - 1, keep: 12 };
        /** @type {null | { nameKey: string, name: string, salt: string, hash: string }} */
        let login = null;
        /** @type {{ data: any, sha?: string } | null} */
        let guestsFile = null;
        if (body.login !== undefined) {
          const nameKey = guestNameKey(body.login?.name);
          if (!nameKey || !validGuestPin(body.login?.pin)) {
            return json(
              400,
              { error: "pick a login name of 2 to 30 letters and a 4-digit passkey" },
              cors,
            );
          }
          meter.left--;
          guestsFile = await ghReadWithSha("guests.json", writeToken, branch);
          if (findGuestLogin(guestsFile.data, nameKey)) {
            // one unspent code must not become a name-probing tool: five
            // "taken" answers per code per 10 minutes, then a plain stop
            if (!allowRequest(rateState, `claimname:${code}`, Date.now(), 6)) {
              return json(
                429,
                { error: "Too many names tried. Wait a few minutes, or ask your host for help." },
                cors,
              );
            }
            return json(409, { error: "that login name is taken; add your last initial" }, cors);
          }
          const { salt, hash } = await hashGuestPin(String(body.login.pin));
          login = {
            nameKey,
            name: String(body.login.name).normalize("NFKC").trim().replace(/\s+/g, " "),
            salt,
            hash,
          };
        }

        // 1. a free id: absent from profiles.json, carried by no other invite
        //    row (a claim that has stamped but not yet written its profile),
        //    AND with no files under profiles/<id>/ (H5: a recycled id would
        //    inherit a stranger's targets)
        meter.left--;
        const profs = await ghReadWithSha("profiles.json", writeToken, branch);
        const list = Array.isArray(profs.data?.profiles) ? profs.data.profiles : [];
        let id = "";
        const pickId = async (/** @type {any} */ invites) => {
          const taken = new Set([
            ...list.map((/** @type {any} */ p) => String(p.id)),
            ...(Array.isArray(invites?.invites) ? invites.invites : [])
              .map((/** @type {any} */ i) => String(i?.profileId ?? ""))
              .filter(Boolean),
          ]);
          if (id && !taken.has(id)) return id;
          for (let tries = 0; tries < 5; tries++) {
            if (meter.left <= meter.keep + 3) return "";
            meter.left -= 2;
            const cand = slugForName(entry.name, taken);
            // both files of the mirrored pair must be absent: a recycled id
            // with one file left behind would leave the pair divergent
            const pair = await Promise.all(
              [`profiles/${cand}/profile/targets.json`, `profiles/${cand}/fitness/targets.json`].map(
                (path) => ghReadWithSha(path, writeToken, branch),
              ),
            );
            if (pair.every((f) => f.sha === undefined)) return cand;
            taken.add(cand);
          }
          return "";
        };

        // 2. SPEND THE CODE FIRST, with the sha: the one write that decides
        //    the race, and the one that makes the id this person's alone
        const stamp = await stampInvite(
          inv,
          code,
          async (invites) => {
            id = await pickId(invites);
            if (!id) return null;
            return {
              patch: {
                usedAt: nowIso,
                profileId: id,
                statusUntil: new Date(nowMs + INVITE_STATUS_TTL_MS).toISOString(),
              },
              message: `invite claimed: ${id} joins ${house}`,
            };
          },
          writeToken,
          branch,
          meter,
        );
        if (stamp.state === "noid")
          return json(409, { error: "could not find a free name, try a different one" }, cors);
        if (stamp.state === "used") {
          console.log("invite claim: the code was spent by someone else during the stamp");
          return json(410, { error: "this invite was already used" }, cors);
        }
        if (stamp.state === "busy") return json(503, { error: INVITE_BUSY }, cors);
        if (stamp.status === 401 || stamp.status === 403) {
          return json(503, { error: "invites are not switched on yet" }, cors);
        }
        if (stamp.state !== "ok") return fail(new Error(`stamp ${stamp.status}`));
        // from here the code is SPENT: a later failure must not invite a retry
        // that can only answer 410. Diagnosable server side, honest client side.
        const spentFail = (/** @type {unknown} */ e) => {
          console.log(
            "invite claim failed after the stamp",
            e instanceof Error ? e.message : String(e),
          );
          return json(
            502,
            { error: "something went wrong saving your profile; ask for a new link" },
            cors,
          );
        };

        // 3. the targets, both mirrored files; every write checked
        for (const path of [
          `profiles/${id}/profile/targets.json`,
          `profiles/${id}/fitness/targets.json`,
        ]) {
          // held back: the writes still to come (targets twin, profile row, login)
          meter.keep = path.includes("/profile/") ? 3 : 2;
          const res = await ghWriteJson(
            path,
            targets,
            undefined,
            writeToken,
            `invite: targets for ${id}`,
            branch,
            meter,
          );
          if (!res.ok) return spentFail(new Error(`targets ${res.status}`));
        }

        // 4. the profile row, against the REAL list (409 = someone else wrote:
        //    several friends joining in the same minute; re-read and retry)
        const row = {
          id,
          name: entry.name,
          emoji: entry.emoji,
          phase: targets.phase,
          capabilities: [],
          household: house,
          ...(entry.family ? { family: entry.family } : {}),
          // the dinners they said they can make; the host seats them with one tap
          ...(dinners.length > 0 ? { wantsDinners: dinners } : {}),
        };
        meter.keep = login ? 2 : 0;
        for (let attempt = 0; attempt < 4; attempt++) {
          if (attempt > 0) meter.left--;
          const cur =
            attempt === 0 ? profs : await ghReadWithSha("profiles.json", writeToken, branch);
          const curList = Array.isArray(cur.data?.profiles) ? cur.data.profiles : [];
          if (curList.some((/** @type {any} */ p) => p?.id === id)) break;
          const res = await ghWriteJson(
            "profiles.json",
            { ...(cur.data ?? {}), profiles: [...curList, row] },
            cur.sha,
            writeToken,
            `invite claimed: ${id} joins ${house}`,
            branch,
            meter,
          );
          if (res.ok) break;
          if (res.status !== 409 || attempt === 3 || meter.left <= meter.keep + 1)
            return spentFail(new Error(`profiles ${res.status}`));
        }

        // 5. the login, LAST, against the sha read before the stamp; one
        //    re-read retry that checks the name again (two sign-ups racing for
        //    one name: the loser's code is already spent, so spentFail)
        if (login) {
          const row = {
            ...login,
            profileId: id,
            house,
            hostHouse: slugOf(/** @type {any} */ (invite).hostHouse) || "home",
            branch,
            createdAt: nowIso,
          };
          let saved = null;
          meter.keep = 0;
          for (let attempt = 0; attempt < 4; attempt++) {
            if (attempt > 0 || !guestsFile) meter.left--;
            const cur =
              attempt === 0 && guestsFile
                ? guestsFile
                : await ghReadWithSha("guests.json", writeToken, branch);
            const logins = Array.isArray(cur.data?.logins) ? cur.data.logins : [];
            if (findGuestLogin({ logins }, login.nameKey))
              return spentFail(new Error("login name taken in a race"));
            const next = { ...(cur.data ?? {}), logins: [...logins, row] };
            const res = await ghWriteJson(
              "guests.json",
              next,
              cur.sha,
              writeToken,
              `guest login for ${id}`,
              branch,
              meter,
            );
            if (res.ok) {
              saved = next;
              break;
            }
            if (res.status !== 409 || attempt === 3 || meter.left < 2)
              return spentFail(new Error(`guests ${res.status}`));
          }
          // the fresh file goes in the cache now, so /guest/me finds them at once
          if (saved) await cachePut(guestsKey(branch), { logins: saved.logins }, 60);
          const session = await signGuestSession({ p: id, b: branch, v: nowIso }, writeToken, nowMs);
          return json(200, { ok: true, id, name: entry.name, house, session }, cors);
        }
        return json(200, { ok: true, id, name: entry.name, house }, cors);
      } catch (e) {
        return fail(e);
      }
    }

    const token = request.headers.get("x-mise-auth");
    const auth = await isAuthorized(token, repoForRequest(request, env));
    if (auth === "retry") {
      return json(
        503,
        {
          error:
            "GitHub is rate-limiting right now (a burst of edits can do this), wait two minutes and try again. Your token is fine.",
        },
        cors,
      );
    }
    if (auth !== "ok") {
      return json(401, { error: "unauthorized" }, cors);
    }
    if (
      !allowRequest(
        rateState,
        await tokenKey(/** @type {string} */ (token)),
        Date.now(),
        url.pathname === "/annotate"
          ? 4
          : url.pathname === "/kroger/byId" || url.pathname === "/transcribe"
            ? 2
            : 1,
      )
    ) {
      return json(429, { error: "slow down, try again in a few minutes" }, cors);
    }

    // notification test (SYS button): reads with the PRESENTED token, sends
    // one live ping, returns the whole day's would-fire schedule. Needs no
    // Anthropic key — only the ntfy topic.
    if (url.pathname === "/notify-test") {
      try {
        const now = chicagoNow();
        const result = await runNotifications(
          /** @type {string} */ (token),
          env.NTFY_TOPIC ?? "",
          now,
          false,
          ateSecretOf(env),
        );
        let pinged = false;
        // why a ping failed, shown on the SYS button (11/24: topic set, ping
        // false, and nothing said why); the topic itself is never echoed
        let ntfyStatus = 0;
        let ntfyError = "";
        if (env.NTFY_TOPIC) {
          const res = await fetch(`https://ntfy.sh/${env.NTFY_TOPIC}`, {
            method: "POST",
            headers: { Title: "Mise notifications are wired", Tags: "tada", Priority: "default" },
            body: `Test ping ${now.dateIso} ${now.hour}:00. Today's schedule has ${result.preview.length} notification(s).`,
          });
          pinged = res.ok;
          ntfyStatus = res.status;
          if (!res.ok) ntfyError = (await res.text().catch(() => "")).slice(0, 200);
        }
        return json(
          200,
          {
            pinged,
            ntfyStatus,
            ntfyError,
            topicSet: Boolean(env.NTFY_TOPIC),
            cronReady: Boolean(env.MISE_DATA_TOKEN && env.NTFY_TOPIC),
            preview: result.preview,
          },
          cors,
        );
      } catch (e) {
        return json(502, { error: e instanceof Error ? e.message : "notify test failed" }, cors);
      }
    }

    // /invite/new: the host mints a single-use code with THEIR token, on the
    // data branch their origin owns. Nothing is created until someone claims it.
    if (url.pathname === "/invite/new") {
      const branch = branchForOrigin(request.headers.get("origin"));
      if (!branch) return json(403, { error: "invites are not available from this origin" }, cors);
      /** @type {any} */
      let body;
      try {
        body = await request.json();
      } catch {
        body = {};
      }
      const hostHouse = slugOf(body?.hostHouse) || "home";
      // where the new person LIVES: the host's own kitchen (a roommate) or the
      // guesthouse (a dinner guest). Nothing else is accepted.
      const house = body?.house === "member" ? hostHouse : "guesthouse";
      const createdBy = slugOf(body?.by) || "unknown";
      const forProfile = body?.forProfile === undefined ? "" : slugOf(body.forProfile);
      if (body?.forProfile !== undefined && !forProfile)
        return json(400, { error: "who is this link for?" }, cors);
      /** @type {string} */
      let forName = "";
      if (forProfile) {
        const profs = await ghReadJsonRef("profiles.json", /** @type {string} */ (token), branch);
        const p = (Array.isArray(profs?.profiles) ? profs.profiles : []).find(
          (/** @type {any} */ x) => x?.id === forProfile,
        );
        if (
          !p ||
          (slugOf(p.household) || "home") !== hostHouse ||
          p.admin === true ||
          forProfile === createdBy
        )
          return json(400, { error: "a sign-in link is only for someone in your kitchen" }, cors);
        forName = String(p.name ?? forProfile);
      }
      const bytes = new Uint8Array(20);
      crypto.getRandomValues(bytes);
      const code = mintInviteCode(bytes);
      const now = Date.now();
      try {
        const cur = await ghReadWithSha("invites.json", /** @type {string} */ (token), branch);
        const invites = Array.isArray(cur.data?.invites) ? cur.data.invites : [];
        // housekeeping: drop invites spent or expired more than 30 days ago
        const keepAfter = new Date(now - 30 * 24 * 3600 * 1000).toISOString();
        const kept = invites.filter(
          (/** @type {any} */ i) =>
            !(i?.usedAt && i.usedAt < keepAfter) && !(i?.expiresAt && i.expiresAt < keepAfter),
        );
        const row = {
          code,
          house,
          hostHouse,
          // the branch this code lives on, decided here under the host's PAT;
          // the open routes require it to match the origin they are called from
          branch,
          createdBy,
          createdAt: new Date(now).toISOString(),
          expiresAt: new Date(now + INVITE_TTL_MS).toISOString(),
          ...(forProfile ? { forProfile, forName, house: hostHouse } : {}),
        };
        const res = await ghWriteJson(
          "invites.json",
          { invites: [...kept, row] },
          cur.sha,
          /** @type {string} */ (token),
          `invite minted by ${createdBy} for ${house}`,
          branch,
        );
        if (!res.ok) return json(502, { error: `could not save the invite (${res.status})` }, cors);
        return json(200, { code, house, expiresAt: row.expiresAt }, cors);
      } catch (e) {
        return json(502, { error: e instanceof Error ? e.message : "invite failed" }, cors);
      }
    }

    // /annotate-save is a pure revalidate-then-write and /kroger/* talks to
    // Kroger, not Anthropic: neither needs the AI key
    if (
      url.pathname !== "/annotate-save" &&
      url.pathname !== "/invite/new" &&
      // transcription runs on Workers AI (the AI binding), not the chat key
      url.pathname !== "/transcribe" &&
      !url.pathname.startsWith("/kroger/") &&
      !url.pathname.startsWith("/hall/") &&
      !providerConfigured(env)
    ) {
      return json(503, { error: "AI provider not configured yet" }, cors);
    }

    // size-cap on the ACTUAL bytes read, not the client-claimed header
    let body;
    try {
      const raw = await request.text();
      if (raw.length > MAX_BODY_BYTES) {
        return json(413, { error: "photo too large, retake or lower quality" }, cors);
      }
      body = JSON.parse(raw);
    } catch {
      return json(400, { error: "invalid JSON body" }, cors);
    }
    if (typeof body !== "object" || body === null) {
      return json(400, { error: "invalid JSON body" }, cors);
    }

    {
      const kr = await handleKroger(url.pathname, body, env, (s, b) => json(s, b, cors));
      if (kr) return kr;
    }

    {
      const hall = await handleHall(url.pathname, body, (s, b) => json(s, b, cors));
      if (hall) return hall;
    }

    if (url.pathname === "/transcribe") {
      const cloud = Boolean(env.AI && typeof env.AI.run === "function");
      const local = Boolean(env.LOCAL_BASE_URL) && env.LOCAL_VOICE !== "0";
      if (!cloud && !local) {
        return json(503, { error: "transcription is not switched on yet" }, cors);
      }
      const bytes = wavBytesFrom(body);
      if (bytes === "too-large") return json(413, { error: "that narration is too long" }, cors);
      if (!bytes) return json(400, { error: "a WAV narration (audio/wav) is required" }, cors);
      const mac = await transcribeLocal(bytes, env);
      if (mac !== null) return json(200, { text: mac.slice(0, 4000) }, cors);
      if (!cloud || !env.AI) return json(502, { error: "could not hear that narration, try again" }, cors);
      try {
        const out = await env.AI.run("@cf/openai/whisper", { audio: [...bytes] });
        const text = typeof out?.text === "string" ? out.text.trim().slice(0, 4000) : "";
        return json(200, { text }, cors);
      } catch {
        return json(502, { error: "could not hear that narration, try again" }, cors);
      }
    }

    try {
      if (url.pathname === "/scan") {
        const image = typeof body.image === "string" ? body.image : "";
        const mediaType = ["image/jpeg", "image/png", "image/webp"].includes(body.mediaType)
          ? body.mediaType
          : "";
        if (!image || !mediaType) return json(400, { error: "image + mediaType required" }, cors);
        const resp = await callModel(
          buildScanRequest({ image, mediaType, model: env.SCAN_MODEL ?? DEFAULT_MODEL }),
          env,
        );
        return json(200, { items: validateScanItems(parseToolUse(resp, "record_items")) }, cors);
      }
      if (url.pathname === "/receipt") {
        // one photo (older app builds) or several overlapping shots of one
        // long receipt, which always travel together in a single request
        const OK_TYPES = ["image/jpeg", "image/png", "image/webp"];
        const raw = Array.isArray(body.images)
          ? body.images
          : [{ image: body.image, mediaType: body.mediaType }];
        const images = raw
          .filter(
            (/** @type {any} */ s) =>
              s && typeof s.image === "string" && s.image && OK_TYPES.includes(s.mediaType),
          )
          .slice(0, MAX_RECEIPT_PHOTOS)
          .map((/** @type {any} */ s) => ({ image: s.image, mediaType: s.mediaType }));
        if (images.length === 0) return json(400, { error: "image + mediaType required" }, cors);
        const resp = await callModel(
          buildReceiptRequest({ images, model: env.SCAN_MODEL ?? DEFAULT_MODEL }),
          env,
        );
        return json(200, validateReceiptItems(parseToolUse(resp, "record_receipt")), cors);
      }
      if (url.pathname === "/onboard") {
        const messages = Array.isArray(body.messages) ? body.messages.slice(-40) : [];
        const survey = typeof body.survey === "object" && body.survey ? body.survey : {};
        if (messages.length === 0) return json(400, { error: "messages required" }, cors);
        const resp = await callModel(
          buildOnboardRequest({ messages, survey, model: env.SCAN_MODEL ?? DEFAULT_MODEL }),
          env,
        );
        return json(200, parseOnboardResponse(resp), cors);
      }
      if (url.pathname === "/hallplate") {
        // tray photo -> matched menu items + portions; macros computed from
        // the published numbers in validateHallPlate, never by the model
        const image = typeof body.image === "string" ? body.image : "";
        const mediaType = ["image/jpeg", "image/png", "image/webp"].includes(body.mediaType)
          ? body.mediaType
          : "";
        if (!image || !mediaType) return json(400, { error: "image + mediaType required" }, cors);
        /** @type {Map<string, { id: string, name: string, calories: number, protein: number, servingSize?: string }>} */
        const itemsById = new Map();
        for (const i of Array.isArray(body.items) ? body.items.slice(0, 80) : []) {
          if (typeof i !== "object" || i === null) continue;
          const id = typeof i.id === "string" ? i.id.trim().slice(0, 40) : "";
          const name = typeof i.name === "string" ? i.name.trim().slice(0, 80) : "";
          const calories = Number(i.calories);
          const protein = Number(i.protein);
          if (!id || !name || !Number.isFinite(calories) || !Number.isFinite(protein)) continue;
          itemsById.set(id, {
            id,
            name,
            calories: Math.min(3000, Math.max(0, Math.round(calories))),
            protein: Math.min(200, Math.max(0, Math.round(protein))),
            servingSize: typeof i.servingSize === "string" ? i.servingSize.slice(0, 30) : "",
          });
        }
        if (itemsById.size === 0) return json(400, { error: "items required" }, cors);
        const resp = await callModel(
          buildHallPlateRequest({
            image,
            mediaType,
            items: [...itemsById.values()],
            model: env.SCAN_MODEL ?? DEFAULT_MODEL,
          }),
          env,
        );
        return json(
          200,
          validateHallPlate(parseToolUse(resp, "record_hall_plate"), itemsById),
          cors,
        );
      }
      if (url.pathname === "/tailor") {
        const r = typeof body.recipe === "object" && body.recipe !== null ? body.recipe : {};
        const recipe = {
          name: typeof r.name === "string" ? r.name.trim().slice(0, 80) : "",
          servings: typeof r.servings === "number" && isFinite(r.servings) ? r.servings : 1,
          calories: typeof r.calories === "number" && isFinite(r.calories) ? r.calories : 0,
          protein: typeof r.protein === "number" && isFinite(r.protein) ? r.protein : 0,
          carbs: typeof r.carbs === "number" && isFinite(r.carbs) ? r.carbs : 0,
          fat: typeof r.fat === "number" && isFinite(r.fat) ? r.fat : 0,
          ingredients: (Array.isArray(r.ingredients) ? r.ingredients : [])
            .filter((/** @type {any} */ s) => typeof s === "string" && s.trim())
            .map((/** @type {string} */ s) => s.trim().slice(0, 60))
            .slice(0, 30),
        };
        const seats = sanitizePeople(body.seats).filter((s) => s.id);
        if (!recipe.name) return json(400, { error: "recipe required" }, cors);
        if (seats.length === 0) return json(400, { error: "seats required" }, cors);
        const resp = await callModel(
          buildTailorRequest({ recipe, seats, model: env.SCAN_MODEL ?? DEFAULT_MODEL }),
          env,
        );
        // deterministic avoid screen AFTER the model — never an AI judgment
        return json(
          200,
          screenTailorAvoid(
            validateTailor(
              parseToolUse(resp, "record_tailor"),
              seats.map((s) => s.id),
            ),
            seats,
          ),
          cors,
        );
      }
      if (url.pathname === "/ask") {
        const messages = Array.isArray(body.messages) ? body.messages.slice(-30) : [];
        if (messages.length === 0) return json(400, { error: "messages required" }, cors);
        const context = sanitizeAskContext(body.context);
        const resp = await callModel(
          buildAskRequest({ messages, context, model: env.SCAN_MODEL ?? DEFAULT_MODEL }),
          env,
        );
        return json(200, parseAskResponse(resp), cors);
      }
      if (url.pathname === "/annotate") {
        const objective = OBJECTIVES.includes(body.objective) ? body.objective : "fit-the-plan";
        if (
          Array.isArray(body.diners) &&
          body.diners.some((/** @type {any} */ d) => d?.unconfirmed === true)
        ) {
          return json(
            422,
            { error: "a diner's restrictions are unconfirmed; sync and retry, or unpick them" },
            cors,
          );
        }
        const diners = sanitizePeople(body.diners).filter((d) => d.id);
        const context = sanitizeAnnotateContext(body.context);
        const started = Date.now();

        /** @type {"url" | "photo"} */
        let path;
        let extracted = "";
        let image = "";
        let mediaType = "";
        if (typeof body.url === "string" && body.url.trim()) {
          path = "url";
          let page;
          try {
            page = await fetchRecipeUrl(body.url.trim());
          } catch (e) {
            return json(
              422,
              { error: e instanceof Error ? e.message : "could not fetch that page" },
              cors,
            );
          }
          extracted = extractRecipeFromHtml(page);
          if (normalize(extracted).length < 80) {
            return json(
              422,
              {
                error:
                  "no readable recipe on that page; photograph it instead (photo scans render but do not save yet)",
              },
              cors,
            );
          }
        } else {
          image = typeof body.image === "string" ? body.image : "";
          mediaType = ["image/jpeg", "image/png", "image/webp"].includes(body.mediaType)
            ? body.mediaType
            : "";
          if (!image || !mediaType)
            return json(400, { error: "url or image + mediaType required" }, cors);
          path = "photo";
        }

        // gate 2 pre-model (coarse, Worker-capped lists; the client re-screens
        // the transcription on the UNTRUNCATED expanded lists, C2)
        if (path === "url") {
          const hits = screenSourceAvoid(normalize(extracted), diners);
          if (hits.length > 0) {
            return json(200, { hardStop: { reasons: hits }, path }, cors);
          }
        }

        // call 1: transcription (A1)
        const t = await callModel(
          buildTranscribeRequest({
            ...(path === "photo" ? { image, mediaType } : { source: extracted }),
            model: env.SCAN_MODEL ?? DEFAULT_MODEL,
          }),
          env,
        );
        const transcription = validateTranscription(parseToolUse(t, "record_transcription"));
        if (!transcription) {
          return json(
            422,
            {
              error:
                "could not transcribe a recipe from that; try a flatter, brighter shot or a different page",
            },
            cors,
          );
        }
        const transcriptNorm = normalize(transcription);
        const extractedNorm = path === "url" ? normalize(extracted) : "";

        // §0 gates on the source (URL: the extracted buffer; photo: the
        // transcription is the only text there is)
        const gateText = path === "url" ? extractedNorm : transcriptNorm;
        const refusal = refusalHits(gateText);
        const avoidHits = screenSourceAvoid(transcriptNorm, diners);
        if (avoidHits.length > 0) {
          return json(200, { hardStop: { reasons: avoidHits }, path }, cors);
        }

        // call 2: annotation, validated fail-closed, one retry (H2)
        /** @type {ReturnType<typeof validateAnnotation>} */
        let v = { ok: false, errors: ["not run"] };
        /** @type {Record<string, any> | null} */
        let priorAttempt = null;
        for (let attempt = 0; attempt < 2 && !v.ok; attempt++) {
          const resp = await callModel(
            buildAnnotateRequest({
              source: transcription,
              objective,
              diners,
              context,
              refusalForced: refusal.length > 0,
              // the retry is INFORMED: attempt 2 sees attempt 1's own output
              // and the validator's reasons, so it corrects instead of
              // resampling blind
              priorErrors: attempt > 0 ? v.errors : undefined,
              priorAttempt: attempt > 0 ? priorAttempt : undefined,
              model: env.SCAN_MODEL ?? DEFAULT_MODEL,
            }),
            env,
          );
          priorAttempt = parseToolUse(resp, "record_annotation");
          v = validateAnnotation(priorAttempt, {
            objective,
            transcriptNorm,
            extractedNorm,
            path,
            refusalForced: refusal.length > 0,
          });
        }
        if (!v.ok) {
          console.log(
            JSON.stringify({ hbp: "reject", path, objective, errors: v.errors.slice(0, 6) }),
          );
          return json(
            422,
            {
              error: "the scan could not be verified as safe to show. Try again.",
              details: v.errors.slice(0, 6),
            },
            cors,
          );
        }
        const save = saveEligible(v.result, path);
        // the ledger line (H1): operability metadata only, never source text
        console.log(
          JSON.stringify({
            hbp: "run",
            path,
            objective,
            mode: v.result.mode,
            score: v.result.score,
            refusalTokens: refusal.length,
            saveEligible: save.ok,
            ms: Date.now() - started,
          }),
        );
        return json(
          200,
          {
            result: v.result,
            transcription,
            extracted: path === "url" ? extracted : "",
            path,
            sourceUrl: path === "url" ? String(body.url).trim().slice(0, 300) : "",
            refusalTokens: refusal,
            saveEligible: save,
          },
          cors,
        );
      }
      if (url.pathname === "/annotate-save") {
        const path = body.path === "url" ? "url" : "photo";
        const transcription = typeof body.transcription === "string" ? body.transcription : "";
        const extracted = typeof body.extracted === "string" ? body.extracted : "";
        const sourceUrl =
          typeof body.sourceUrl === "string" ? body.sourceUrl.trim().slice(0, 300) : "";
        const input = typeof body.result === "object" && body.result !== null ? body.result : null;
        const objective = OBJECTIVES.includes(input?.objective) ? input.objective : "fit-the-plan";
        const v = validateAnnotation(input, {
          objective,
          transcriptNorm: normalize(transcription),
          extractedNorm: normalize(extracted),
          path,
          // the refusal net re-runs on the write path too (loop 2 R7): a
          // replayed refusal-class source with a laundered mode must not write
          refusalForced:
            refusalHits(`${normalize(transcription)} ${normalize(extracted)}`).length > 0,
        });
        if (!v.ok)
          return json(
            422,
            { error: "revalidation failed, nothing written", details: v.errors.slice(0, 6) },
            cors,
          );
        const save = saveEligible(v.result, path);
        if (!save.ok) return json(422, { error: save.reason }, cors);
        if (!sourceUrl) return json(400, { error: "sourceUrl required" }, cors);

        const pantryStaples = (Array.isArray(body.pantryStaples) ? body.pantryStaples : [])
          .filter((/** @type {any} */ s) => typeof s === "string")
          .slice(0, 80);
        const dateIso = chicagoNow().dateIso;
        const id = `hbp-${hbpSlug(v.result.title)}-${dateIso}`;
        const recipe = annotationToRecipe(v.result, {
          id,
          sourceUrl,
          transcription,
          pantryStaples,
        });
        const ghPath = `recipes/${id}.json`;
        const writeToken = /** @type {string} */ (token);
        for (let attempt = 0; attempt < 2; attempt++) {
          const { sha } = await ghReadWithSha(ghPath, writeToken).catch(() => ({ sha: undefined }));
          const res = await ghWriteJson(
            ghPath,
            recipe,
            sha,
            writeToken,
            `hbp scan: ${v.result.title}`,
          );
          if (res.ok) {
            console.log(
              JSON.stringify({ hbp: "save", id, mode: v.result.mode, score: v.result.score }),
            );
            return json(200, { recipe }, cors);
          }
          if (res.status !== 409 && res.status !== 422) {
            return json(502, { error: `cookbook write failed: ${res.status}` }, cors);
          }
        }
        return json(409, { error: "write conflict twice, try again" }, cors);
      }
      return json(404, { error: "not found" }, cors);
    } catch (e) {
      return json(502, { error: e instanceof Error ? e.message : "upstream error" }, cors);
    }
  },
};
