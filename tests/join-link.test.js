import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/** @type {Map<string, string>} */
const kv = new Map();
globalThis.localStorage = /** @type {any} */ ({
  getItem: (/** @type {string} */ k) => kv.get(k) ?? null,
  setItem: (/** @type {string} */ k, /** @type {string} */ v) => kv.set(k, String(v)),
  removeItem: (/** @type {string} */ k) => kv.delete(k),
});

const { linkStateOf } = await import("../app/views/join.js");

test("a join link says what it is before anyone fills in the form (found live 2026-11-30)", () => {
  assert.equal(linkStateOf({ state: "unclaimed" }), "open");
  // a second person on a spent link: LOG IN only, never the form
  assert.equal(linkStateOf({ state: "claimed" }), "used");
  // the Worker's own words for an expired and a cancelled or mistyped code
  assert.equal(linkStateOf(null, "this invite has expired, ask for a new one"), "dead");
  assert.equal(linkStateOf(null, "that invite does not exist"), "dead");
  // no signal or a busy server proves nothing about the link: the form stays
  assert.equal(linkStateOf(null, "no signal, try again when you are online"), "unknown");
  assert.equal(linkStateOf(null, "slow down, try again in a few minutes"), "unknown");
  assert.equal(linkStateOf(null), "unknown");
});

test("the Worker's 'save again' answer keeps the form: the join page treats only a dead link as final", () => {
  const join = readFileSync(new URL("../app/views/join.js", import.meta.url), "utf8");
  const worker = readFileSync(new URL("../worker/src/index.js", import.meta.url), "utf8");
  const busy = /const INVITE_BUSY = "([^"]+)"/.exec(worker)?.[1] ?? "";
  assert.ok(busy, "the Worker names its busy answer");
  const finals = [...join.matchAll(/if \(\/([^/]+)\/\.test\(msg\)\)/g)]
    .map((m) => m[1])
    .filter((src) => src.includes("already used"))
    .map((src) => new RegExp(src));
  assert.equal(finals.length, 2, "both save handlers decide what is final");
  for (const re of finals) assert.doesNotMatch(busy, re);
});

test("a name with no Latin letters is not refused on the join form (spelling check; the browser run is the proof)", () => {
  const gate = readFileSync(new URL("../app/views/profile-gate.js", import.meta.url), "utf8");
  assert.match(gate, /if \(!invite && \(!id \|\| profiles\.some/);
  assert.doesNotMatch(gate, /if \(!id \|\| \(!invite &&/);
});
