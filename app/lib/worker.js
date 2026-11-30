
import { getToken, DATA_REPO, dataRepoOverridden, dataBranch } from "./github.js";
import { narrationWav } from "./scan.js";

const WORKER_URL = "https://mise-worker.janniksin.workers.dev";

const MAX_EDGE = 1280;

/**
 * Downscale a camera photo to a small JPEG the Worker will accept —
 * iPhone originals are 3-4MB; ~1280px at 0.8 is plenty for itemizing.
 * @param {File | Blob} file
 * @returns {Promise<{ image: string, mediaType: string }>} base64 + type
 */
async function downscalePhoto(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d"));
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.8));
  if (!blob) throw new Error("could not encode photo");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return { image: btoa(bin), mediaType: "image/jpeg" };
}

/**
 * @param {string} path
 * @param {Record<string, any>} body
 */
async function post(path, body) {
  const token = getToken();
  if (!token) throw new Error("connect token in SYS first");
  if (!navigator.onLine) throw new Error("no signal, the offline tools above still work");
  let res;
  const startedAt = Date.now();
  try {
    res = await fetch(WORKER_URL + path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-mise-auth": token,
        ...(dataRepoOverridden() ? { "x-mise-repo": `${DATA_REPO.owner}/${DATA_REPO.repo}` } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(180000),
    });
  } catch (err) {
    // some engines surface an abort as TypeError/Error rather than a
    // DOMException; match on the name, not the class
    const name = err instanceof Error || err instanceof DOMException ? err.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      throw new Error("that took too long and timed out. Try again in a minute.", { cause: err });
    }
    // iOS Safari gives up on a long-silent request around 60s and surfaces
    // it as a plain network error. If we had been going a while, that is a
    // drop, not a missing signal; saying "no signal" there is a lie.
    if (Date.now() - startedAt > 20000) {
      throw new Error(
        "the connection dropped mid-request (locking the phone or switching apps can do this). Try again.",
        { cause: err },
      );
    }
    throw new Error("no connection, try again when you have signal", { cause: err });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // validator rejects (422) carry the specific reasons in `details`;
    // append them so the view can show WHY instead of a generic sentence
    const details = Array.isArray(data.details) ? ` (${data.details.join("; ")})` : "";
    throw new Error((data.error ?? `worker error ${res.status}`) + details);
  }
  return data;
}

/**
 * Photo → sanitized item candidates for review.
 * @param {File | Blob} file
 * @returns {Promise<{ name: string, kind: string, qty: string }[]>}
 */
export async function scanPhoto(file) {
  const { image, mediaType } = await downscalePhoto(file);
  const data = await post("/scan", { image, mediaType });
  return Array.isArray(data.items) ? data.items : [];
}

/**
 * THE WALK'S NARRATION, the browser half (P6, David 2026-10-18: "show
 * everything and also narrate everything"). Decodes the video file's own
 * @param {File | Blob} file
 * @returns {Promise<{ wav: Uint8Array, trimmed: boolean } | { reason: "no-audio" | "decode-failed" }>}
 */
export async function extractNarration(file) {
  const Ctx =
    /** @type {any} */ (globalThis).OfflineAudioContext ??
    /** @type {any} */ (globalThis).webkitOfflineAudioContext;
  if (!Ctx) return { reason: "decode-failed" };
  if (file.size > 250 * 1024 * 1024) return { reason: "decode-failed" };
  try {
    const bytes = await file.arrayBuffer();
    // an OfflineAudioContext decodes without touching the speaker or asking
    // for the microphone; its own length is irrelevant to decoding
    const ctx = new Ctx(1, 1, 16000);
    const audio = await new Promise((resolve, reject) => {
      const p = ctx.decodeAudioData(bytes, resolve, reject);
      if (p && typeof p.then === "function") p.then(resolve, reject);
    });
    return narrationWav(/** @type {any} */ (audio));
  } catch {
    return { reason: "decode-failed" };
  }
}

/**
 * The narration WAV to text through the Worker's /transcribe.
 * @param {Uint8Array} wav
 * @returns {Promise<string>}
 */
export async function transcribeNarration(wav) {
  let s = "";
  for (let i = 0; i < wav.length; i += 0x8000) s += String.fromCharCode(...wav.subarray(i, i + 0x8000));
  const data = await post("/transcribe", { audio: btoa(s), mediaType: "audio/wav" });
  return typeof data.text === "string" ? data.text : "";
}

/**
 * WALK THE FRIDGE, the browser half (P6, David 2026-10-18): stills from a
 * video he filmed along the shelves, taken at the times `timesFor` picks
 * @param {File | Blob} file
 * @param {(duration: number) => number[]} timesFor
 * @returns {Promise<Blob[]>}
 */
export async function sampleVideoFrames(file, timesFor) {
  const cannot =
    "this phone's browser could not read frames from that video. Take a few photos with SCAN instead, or say what you have below.";
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;
  /** @param {string} ev @param {number} ms */
  const once = (ev, ms) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(cannot)), ms);
      video.addEventListener(
        ev,
        () => {
          clearTimeout(t);
          resolve(undefined);
        },
        { once: true },
      );
      video.addEventListener(
        "error",
        () => {
          clearTimeout(t);
          reject(new Error(cannot));
        },
        { once: true },
      );
    });
  try {
    await once("loadedmetadata", 15000);
    // iOS paints no frame until the clip has played once, even muted
    try {
      await video.play();
      video.pause();
    } catch {
      // autoplay refused: seeking still works on most engines
    }
    const times = timesFor(video.duration);
    if (times.length === 0) throw new Error(cannot);
    const scale = Math.min(1, MAX_EDGE / Math.max(video.videoWidth || 1, video.videoHeight || 1));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round((video.videoWidth || 1) * scale));
    canvas.height = Math.max(1, Math.round((video.videoHeight || 1) * scale));
    const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d"));
    /** @type {Blob[]} */
    const frames = [];
    for (const t of times) {
      const seeked = once("seeked", 8000);
      video.currentTime = t;
      await seeked;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.8));
      if (blob) frames.push(/** @type {Blob} */ (blob));
    }
    if (frames.length === 0) throw new Error(cannot);
    return frames;
  } finally {
    video.removeAttribute("src");
    URL.revokeObjectURL(url);
  }
}

/**
 * Each frame through the SAME /scan the photo scan uses (one image per
 * request, so no Worker change), three at a time so a walk of 8 waits about
 * @param {Blob[]} frames
 * @param {(done: number, total: number) => void} [onProgress]
 * @param {(file: Blob) => Promise<{ name: string, kind: string, qty: string }[]>} [scan] test seam
 * @returns {Promise<{ items: { name: string, kind: string, qty: string }[][], failed: number, limited: number }>}
 */
export async function scanFrames(frames, onProgress, scan = scanPhoto) {
  /** @type {{ name: string, kind: string, qty: string }[][]} */
  const items = [];
  let failed = 0;
  let limited = 0;
  let done = 0;
  let next = 0;
  /** @type {Error | null} */
  let lastErr = null;
  const lane = async () => {
    while (next < frames.length) {
      const i = next++;
      try {
        items[i] = await scan(/** @type {Blob} */ (frames[i]));
      } catch (e) {
        failed++;
        lastErr = e instanceof Error ? e : new Error("scan failed");
        if (/slow down|\b429\b|rate.?limit/i.test(lastErr.message)) limited++;
        items[i] = [];
      }
      done++;
      onProgress?.(done, frames.length);
    }
  };
  await Promise.all([lane(), lane(), lane()]);
  if (frames.length > 0 && failed === frames.length && lastErr) throw lastErr;
  return { items, failed, limited };
}

/**
 * Grocery-receipt photo(s) → the store and its priced food lines, for the
 * price-catalogue freshness loop. Same downscale + auth path as the pantry
 * @param {File | Blob | (File | Blob)[]} files one photo, or several in order
 *   from the top of the receipt to the bottom
 * @returns {Promise<{ store: string, items: { name: string, price: number, size: string }[] }>}
 */
export async function scanReceipt(files) {
  const list = Array.isArray(files) ? files : [files];
  if (list.length === 0) throw new Error("no photo to read");
  const images = [];
  for (const f of list) images.push(await downscalePhoto(f));
  const data = await post("/receipt", { images });
  return {
    store: typeof data.store === "string" ? data.store : "",
    items: Array.isArray(data.items) ? data.items : [],
  };
}

/**
 * One turn of the chat onboarder. Sends the running message history plus the
 * partial gate survey; gets back either the assistant's next question
 * @param {{ role: string, content: string }[]} messages
 * @param {Record<string, any>} survey
 * @returns {Promise<{ reply: string, profile: Record<string, any> | null }>}
 */
export async function onboardTurn(messages, survey) {
  const data = await post("/onboard", { messages, survey });
  return {
    reply: typeof data.reply === "string" ? data.reply : "",
    profile: data.profile && typeof data.profile === "object" ? data.profile : null,
  };
}

/**
 * Tray photo at the dining court → matched published items + portions +
 * macros (P1, P10). The Worker computes matched macros from Purdue's own
 * @param {File | Blob} file
 * @param {{ id: string, name: string, calories: number, protein: number, servingSize?: string }[]} items this meal's published items
 * @returns {Promise<{ picks: { name: string, servings: number, calories: number, protein: number, servingSize: string }[], extras: { name: string, calories: number, protein: number }[], calories: number, protein: number, notes: string[] }>}
 */
export async function scanHallPlate(file, items) {
  const { image, mediaType } = await downscalePhoto(file);
  const data = await post("/hallplate", { image, mediaType, items });
  return {
    picks: Array.isArray(data.picks) ? data.picks : [],
    extras: Array.isArray(data.extras) ? data.extras : [],
    calories: Number(data.calories) || 0,
    protein: Number(data.protein) || 0,
    notes: Array.isArray(data.notes) ? data.notes : [],
  };
}

/**
 * POST with NO token: the two open invite routes. The invitee's phone holds
 * no PAT and must never be asked for one.
 * @param {string} path
 * @param {Record<string, any>} body
 */
async function postOpen(path, body) {
  if (!navigator.onLine) throw new Error("no signal, try again when you are online");
  let res;
  try {
    res = await fetch(WORKER_URL + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });
  } catch (err) {
    throw new Error("no connection, try again when you have signal", { cause: err });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok)
    throw new Error(typeof data.error === "string" ? data.error : `request failed (${res.status})`);
  return data;
}

/**
 * The host mints an invite (their token, their data branch).
 * @param {"member" | "guest"} kind a roommate joins the host's kitchen; a guest lives in the guesthouse
 * @param {string} hostHouse the host's household slug
 * @param {string} by the host's profile id
 * @param {string} [forProfile] a housemate already in the kitchen: the link
 *   only sets their login name and passkey (2026-11-09)
 * @returns {Promise<{ code: string, house: string, expiresAt: string }>}
 */
export async function newInvite(kind, hostHouse, by, forProfile = undefined) {
  const data = await post("/invite/new", {
    house: kind,
    hostHouse,
    by,
    ...(forProfile ? { forProfile } : {}),
  });
  return {
    code: String(data.code ?? ""),
    house: String(data.house ?? ""),
    expiresAt: String(data.expiresAt ?? ""),
  };
}

/**
 * The invitee claims: the Worker writes their profile for them.
 * @param {string} code
 * @param {Record<string, any>} entry
 * @param {Record<string, any>} targets
 * @param {string[]} [dinners] YYYY-MM-DD dinners they can make (2026-10-18)
 * @param {{ name: string, pin: string }} [login] sign up with a login (v1.6)
 * @returns {Promise<{ id: string, name: string, house: string, session: string }>}
 */
export async function claimInvite(code, entry, targets, dinners = [], login = undefined) {
  const data = await postOpen("/invite/claim", {
    code,
    entry,
    targets,
    dinners,
    ...(login ? { login } : {}),
  });
  return {
    id: String(data.id ?? ""),
    name: String(data.name ?? ""),
    house: String(data.house ?? ""),
    session: typeof data.session === "string" ? data.session : "",
  };
}

const GUEST_SESSION = "mise.guest.session";

/** @returns {string} the stored guest session, or "" */
export function guestSession() {
  try {
    return localStorage.getItem(GUEST_SESSION) ?? "";
  } catch {
    return "";
  }
}

/** @param {string} session "" signs out */
export function setGuestSession(session) {
  try {
    if (session) localStorage.setItem(GUEST_SESSION, session);
    else localStorage.removeItem(GUEST_SESSION);
  } catch {
    // a browser refusing storage: the guest logs in again next time
  }
}

/**
 * @param {string} name
 * @param {string} pin
 * @returns {Promise<{ session: string, name: string }>}
 */
export async function guestLogin(name, pin) {
  const data = await postOpen("/guest/login", { name, pin });
  return { session: String(data.session ?? ""), name: String(data.name ?? "") };
}

/**
 * The signed-in guest's own upcoming meals and their recipes.
 * @param {string} session
 * @returns {Promise<{ name: string, rows: { date: string, slot: string, dish: string, recipeId: string, servings: number, plate: string[], cook: string }[], recipes: Record<string, { name: string, servings: number, ingredients: { qty: number | null, unit: string, food: string, note: string }[], steps: string[] }>, profile?: { name: string, diet: string, allergens: string[], avoid: string[], dislike: string[], loves: string[], avoids: string[], calories: number | null, protein: number | null } }>}
 */
export async function guestMe(session) {
  return /** @type {any} */ (await postOpen("/guest/me", { session }));
}

/**
 * The invitee's read-only status: their upcoming seats and plates.
 * @param {string} code
 * @returns {Promise<{ state: string, name?: string, forName?: string, house?: string, rows?: { date: string, slot: string, dish: string, servings: number, plate: string[], cook: string }[] }>}
 */
export async function inviteStatus(code) {
  return /** @type {any} */ (await postOpen("/invite/status", { code }));
}

/**
 * One shared table dish → per-seat plate specs (scale-first: weighed base
 * portion + measured adjustments) + sequenced cook notes. The caller
 * @param {{ name: string, servings: number, calories: number, protein: number, carbs: number, fat: number, ingredients: string[] }} recipe
 * @param {{ id: string, name: string, goal: string, calories: number, protein: number, diet: string, avoid: string[] }[]} seats
 * @returns {Promise<{ seats: Record<string, { portionGrams?: number, plate: string[], estCalories: number, estProtein: number }>, cook: string[] }>}
 */
export async function tailorTable(recipe, seats) {
  const data = await post("/tailor", { recipe, seats });
  return {
    seats: data.seats && typeof data.seats === "object" ? data.seats : {},
    cook: Array.isArray(data.cook) ? data.cook : [],
  };
}

/**
 * Test the notification pipeline: sends one live ntfy ping and returns the
 * whole day's would-fire schedule plus whether the cron is fully configured.
 * @returns {Promise<{ pinged: boolean, ntfyStatus: number, ntfyError: string, topicSet: boolean, cronReady: boolean, preview: { title: string, body: string }[] }>}
 */
export async function notifyTest() {
  const data = await post("/notify-test", {});
  return {
    pinged: Boolean(data.pinged),
    ntfyStatus: Number(data.ntfyStatus) || 0,
    ntfyError: typeof data.ntfyError === "string" ? data.ntfyError : "",
    topicSet: Boolean(data.topicSet),
    cronReady: Boolean(data.cronReady),
    preview: Array.isArray(data.preview) ? data.preview : [],
  };
}

/**
 * HBP Recipe Scan: URL or photo in, an annotated recipe (or a hard stop /
 * refusal / verdict) out. Nothing is persisted by the scan itself (A3): the
 * @param {{ url?: string, file?: File | Blob, objective: string, diners: Record<string, any>[], context: { plan: string[], pantry: string[], macros: string } }} args
 * @returns {Promise<Record<string, any>>} { result, transcription, extracted, path, refusalTokens, saveEligible } or { hardStop, path }
 */
export async function annotateRecipe({ url, file, objective, diners, context }) {
  /** @type {Record<string, any>} */
  const body = { objective, diners, context };
  if (file) {
    const { image, mediaType } = await downscalePhoto(file);
    body.image = image;
    body.mediaType = mediaType;
  } else {
    body.url = url;
  }
  return post("/annotate", body);
}

/**
 * Save a scan to the cookbook: server-side revalidate-then-write (D3). The
 * Worker re-runs the fail-closed validator, maps to the canonical recipe
 * @param {{ result: Record<string, any>, transcription: string, extracted: string, path: string, sourceUrl: string, pantryStaples: string[] }} payload
 * @returns {Promise<{ recipe: Record<string, any> }>}
 */
export async function saveAnnotation(payload) {
  if (dataBranch() !== "main") {
    throw new Error("the sandbox can scan but not save to the cookbook yet");
  }
  const data = await post("/annotate-save", payload);
  if (!data.recipe || typeof data.recipe !== "object") throw new Error("save came back empty");
  return { recipe: data.recipe };
}

/**
 * Live Kroger product search at one store (the PICK half of the confirm-once
 * pin flow, fix list 3.2). Quota discipline: called once per unresolved
 * @param {string} term
 * @param {string} locationId
 * @returns {Promise<import("./kroger.js").KrogerProduct[]>}
 */
export async function krogerSearch(term, locationId) {
  const data = await post("/kroger/search", { term, locationId, limit: 30 });
  return Array.isArray(data.products) ? data.products : [];
}

/**
 * Current prices for pinned UPCs at one store (the weekly refresh, fix list
 * 3.5). `failed` lists UPCs the API no longer returns — those pins render
 * @param {string[]} upcs
 * @param {string} locationId
 * @returns {Promise<{ products: import("./kroger.js").KrogerProduct[], failed: string[], requested: number }>}
 */
export async function krogerPricesById(upcs, locationId) {
  const data = await post("/kroger/byId", { upcs, locationId });
  return {
    products: Array.isArray(data.products) ? data.products : [],
    failed: Array.isArray(data.failed) ? data.failed : [],
    requested: typeof data.requested === "number" ? data.requested : upcs.length,
  };
}

/**
 * One general-question turn against the /ask endpoint: freeform answer
 * grounded in the compact context snapshot the caller composes.
 * @param {{ role: string, content: string }[]} messages
 * @param {Record<string, any>} context
 * @returns {Promise<{ reply: string }>}
 */
export async function askTurn(messages, context) {
  const data = await post("/ask", { messages, context });
  return { reply: typeof data.reply === "string" ? data.reply : "" };
}

/**
 * One court's published menu for one ISO date.
 * @param {string} court
 * @param {string} date ISO yyyy-mm-dd
 * @returns {Promise<Record<string, any>>}
 */
export async function hallDay(court, date) {
  const { day } = await post("/hall/day", { court, date });
  return day;
}

/**
 * Nutrition for many dishes in ONE round trip. The item endpoint is the only
 * place nutrition lives, so a dinner menu is ~40 lookups; batching them is the
 * @param {string[]} ids
 * @returns {Promise<Record<string, any>[]>}
 */
export async function hallItems(ids) {
  const { items } = await post("/hall/items", { ids });
  return Array.isArray(items) ? items : [];
}
