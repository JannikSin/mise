import { test } from "node:test";
import assert from "node:assert/strict";
import { PARKED, isParked } from "../app/lib/parked.js";

test("the parked set is exactly what David parked on 2026-10-12 and 2026-10-16, less the re-roll", () => {
  assert.deepEqual(
    [...PARKED].sort(),
    [
      "cart",
      "cookbook",
      "dinnerchat",
      "liveprices",
      "menu",
      "money",
      "occasions",
      "remedies",
      "tableweek",
      "tour",
    ],
  );
  assert.equal(isParked("menu"), true);
  assert.equal(isParked("hall"), false, "hall trays were kept, never parked");
  assert.equal(isParked("invite"), false, "invites were kept, never parked");
  assert.equal(isParked("reroll"), false, "PICK DIFFERENT MEALS is back (2026-10-18)");
});

test("the tour offer is gated on the tour being parked", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../app/main.js", import.meta.url), "utf8");
  assert.match(src, /const tourOfferVisible =\s*!isParked\("tour"\) &&/);
});

test("fridge components are never auto-planned", async () => {
  const { autoPlanEligible } = await import("../app/lib/plan.js");
  assert.equal(autoPlanEligible({ id: "raita", mealType: "snack", tags: ["fridge-component"] }), false);
  assert.equal(autoPlanEligible({ id: "muffin", mealType: "snack", tags: ["batch-friendly"] }), true);
});
