import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const sw = readFileSync(root + "sw.js", "utf8");

test("sw.js SHELL precache matches the real app files exactly", () => {
  const shellMatch = sw.match(/const SHELL = \[([\s\S]*?)\];/);
  assert.ok(shellMatch, "SHELL array not found in sw.js");
  const listed = [...shellMatch[1].matchAll(/"\.\/(app\/[^"]+)"/g)].map((m) => m[1]).sort();

  const actual = [
    "app/styles.css",
    ...readdirSync(root + "app")
      .filter((f) => f.endsWith(".js"))
      .map((f) => `app/${f}`),
    ...readdirSync(root + "app/lib")
      .filter((f) => f.endsWith(".js"))
      .map((f) => `app/lib/${f}`),
    ...readdirSync(root + "app/views")
      .filter((f) => f.endsWith(".js"))
      .map((f) => `app/views/${f}`),
  ].sort();

  assert.deepEqual(listed, actual);
});

test("sw.js has the auto-bumped CACHE_VERSION marker the pre-commit hook rewrites", () => {
  assert.match(sw, /const CACHE_VERSION = "mise-shell-v\d+"/);
});

test("every sw.js SHELL entry exists on disk (vendor, icons and the root files included)", () => {
  const shellMatch = sw.match(/const SHELL = \[([\s\S]*?)\];/);
  assert.ok(shellMatch);
  const { existsSync } = require("node:fs");
  const entries = [...shellMatch[1].matchAll(/"\.\/([^"]*)"/g)].map((m) => m[1]);
  const missing = entries.filter((e) => e !== "" && !existsSync(root + e));
  assert.deepEqual(missing, [], "SHELL lists files that do not exist");
  for (const must of ["index.html", "manifest.webmanifest", "suggest.js", "suggest.css"]) {
    assert.ok(entries.includes(must), `${must} must be precached`);
  }
});
