import test from "node:test";
import assert from "node:assert/strict";
import worker, { setGhRetryScaleForTests } from "../worker/src/index.js";

setGhRetryScaleForTests(0);

const CODE = "k3m7pq2xvta4bcdefgh2";
const SANDBOX = "https://mise-next.pages.dev";
const LIVE = "https://janniksin.github.io";

/** a tiny GitHub Contents API: files per branch, shas, 409 on a stale sha */
function fakeRepo(seed) {
  /** @type {Record<string, Record<string, { obj: any, sha: string }>>} */
  const files = { main: {}, sandbox: {} };
  let n = 0;
  for (const [branch, paths] of Object.entries(seed)) {
    for (const [path, obj] of Object.entries(paths)) files[branch][path] = { obj, sha: `s${++n}` };
  }
  const calls = [];
  const fetchStub = async (/** @type {any} */ input, /** @type {any} */ init = {}) => {
    const url = new URL(String(input));
    calls.push(`${init.method ?? "GET"} ${url.pathname}${url.search}`);
    const m = url.pathname.match(/^\/repos\/[^/]+\/[^/]+\/contents\/(.+)$/);
    if (!m) return new Response("not found", { status: 404 });
    const path = decodeURIComponent(m[1]);
    const method = init.method ?? "GET";
    const headers = new Headers(init.headers ?? {});
    if (method === "GET") {
      const branch = url.searchParams.get("ref") ?? "main";
      const f = files[branch]?.[path];
      if (!f) return new Response("{}", { status: 404 });
      if ((headers.get("accept") ?? "").includes("raw")) return Response.json(f.obj);
      const content = btoa(unescape(encodeURIComponent(JSON.stringify(f.obj, null, 2))));
      return Response.json({ content, sha: f.sha });
    }
    if (method === "PUT") {
      const body = JSON.parse(init.body);
      const branch = body.branch ?? "main";
      const cur = files[branch][path];
      if (cur && body.sha !== cur.sha)
        return Response.json({ message: "sha mismatch" }, { status: 409 });
      if (!cur && body.sha)
        return Response.json({ message: "sha wasn't supplied" }, { status: 422 });
      const obj = JSON.parse(decodeURIComponent(escape(atob(body.content))));
      files[branch][path] = { obj, sha: `s${++n}` };
      return Response.json({ content: { sha: files[branch][path].sha } });
    }
    return new Response("nope", { status: 405 });
  };
  return { files, calls, fetchStub };
}

const invite = (over = {}) => ({
  code: CODE,
  house: "guesthouse",
  hostHouse: "wayne",
  branch: "sandbox",
  createdBy: "david",
  createdAt: "2026-09-14T20:00:00.000Z",
  expiresAt: "2099-01-01T00:00:00.000Z",
  ...over,
});
/** a date N days from today, ISO, in the Worker's own (Chicago) calendar sense: near enough for a 14-day window */
const plusDays = (n) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const PRIYA = {
  entry: { name: "Priya", emoji: "🌶", household: "wayne" },
  targets: {
    macros: { calories: 2300, protein: 120, fat: 70, carbs: 280 },
    phase: "recomp",
    allergens: ["peanuts"],
    avoidIngredients: ["peanut"],
  },
};
const req = (path, body, origin = SANDBOX, ip = "1.1.1.1") =>
  new Request(`https://mise-worker.janniksin.workers.dev${path}`, {
    method: "POST",
    headers: { origin, "content-type": "application/json", "cf-connecting-ip": ip },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const ENV = { MISE_INVITE_TOKEN: "write-token", MISE_DATA_TOKEN: "read-token" };

async function withRepo(seed, fn) {
  const repo = fakeRepo(seed);
  const real = globalThis.fetch;
  globalThis.fetch = /** @type {any} */ (repo.fetchStub);
  try {
    return await fn(repo);
  } finally {
    globalThis.fetch = real;
  }
}

test("a claim spends the code FIRST, then writes both targets files and one profile row, on the invite's branch only", async () => {
  await withRepo(
    {
      sandbox: {
        "invites.json": { invites: [invite()] },
        "profiles.json": { profiles: [{ id: "david", name: "David", household: "wayne" }] },
      },
      main: { "invites.json": { invites: [] }, "profiles.json": { profiles: [{ id: "david" }] } },
    },
    async (repo) => {
      const res = await worker.fetch(req("/invite/claim", { code: CODE, ...PRIYA }), ENV);
      const text = await res.text();
      assert.equal(res.status, 200, text);
      const out = JSON.parse(text);
      assert.deepEqual(out, { ok: true, id: "priya", name: "Priya", house: "guesthouse" });
      const sb = repo.files.sandbox;
      const stamped = sb["invites.json"].obj.invites[0];
      assert.equal(stamped.profileId, "priya");
      assert.ok(
        stamped.usedAt && stamped.statusUntil > stamped.usedAt,
        "status grant has its own lifetime",
      );
      assert.deepEqual(sb["profiles/priya/profile/targets.json"].obj.macros, PRIYA.targets.macros);
      assert.deepEqual(
        sb["profiles/priya/fitness/targets.json"].obj,
        sb["profiles/priya/profile/targets.json"].obj,
        "mirrored pair identical",
      );
      const row = sb["profiles.json"].obj.profiles.find((p) => p.id === "priya");
      assert.equal(
        row.household,
        "guesthouse",
        "the body's household is ignored; the invite decides",
      );
      assert.deepEqual(row.capabilities, []);
      assert.equal(row.wantsDinners, undefined, "no dinners picked, no field");
      // the LIVE branch was never written
      assert.equal(repo.files.main["profiles.json"].obj.profiles.length, 1);
      assert.equal(repo.files.main["profiles/priya/profile/targets.json"], undefined);
      // ordering: the invites.json stamp is the first PUT
      const puts = repo.calls.filter((c) => c.startsWith("PUT"));
      assert.match(puts[0], /invites\.json/);
      assert.ok(puts.every((c) => !/main/.test(c)));
    },
  );
});

test("the same code a second time is 410; a claim whose stamp keeps losing the file is told to save again, never that the link is dead", async () => {
  await withRepo(
    {
      sandbox: {
        "invites.json": { invites: [invite()] },
        "profiles.json": { profiles: [] },
      },
    },
    async (repo) => {
      const first = await worker.fetch(
        req("/invite/claim", { code: CODE, ...PRIYA }, SANDBOX, "2.2.2.2"),
        ENV,
      );
      assert.equal(first.status, 200);
      const again = await worker.fetch(
        req("/invite/claim", { code: CODE, ...PRIYA }, SANDBOX, "2.2.2.3"),
        ENV,
      );
      assert.equal(again.status, 410);
      assert.equal(
        repo.files.sandbox["profiles.json"].obj.profiles.length,
        1,
        "one profile, not two",
      );
      // every stamp write loses the file to someone else while this code is
      // still unspent: nothing is created, and the answer says save again,
      // never "already used" (the link is still good)
      repo.files.sandbox["invites.json"] = {
        obj: { invites: [invite({ code: "aaaaaaaaaaaaaaaaaaaa" })] },
        sha: "fresh",
      };
      const realStub = globalThis.fetch;
      globalThis.fetch = /** @type {any} */ (
        async (input, init) => {
          if ((init?.method ?? "GET") === "PUT" && String(input).includes("invites.json")) {
            return Response.json({ message: "sha mismatch" }, { status: 409 });
          }
          return realStub(input, init);
        }
      );
      const raced = await worker.fetch(
        req("/invite/claim", { code: "aaaaaaaaaaaaaaaaaaaa", ...PRIYA }, SANDBOX, "2.2.2.4"),
        ENV,
      );
      assert.equal(raced.status, 503);
      assert.match((await raced.json()).error, /tap save again/);
      assert.equal(
        repo.files.sandbox["profiles.json"].obj.profiles.length,
        1,
        "nothing created when the stamp lost",
      );
    },
  );
});

test("two friends with DIFFERENT links saving in the same second both get in (found live 2026-11-30)", async () => {
  const OTHER = "bbbbbbbbbbbbbbbbbbbb";
  await withRepo(
    {
      sandbox: {
        "invites.json": { invites: [invite(), invite({ code: OTHER })] },
        "profiles.json": { profiles: [] },
      },
    },
    async (repo) => {
      // the other friend's claim lands between this claim's read and its
      // stamp: the first stamp PUT finds the file changed under it
      const realStub = globalThis.fetch;
      let interfered = false;
      globalThis.fetch = /** @type {any} */ (
        async (input, init) => {
          if (
            !interfered &&
            (init?.method ?? "GET") === "PUT" &&
            String(input).includes("invites.json")
          ) {
            interfered = true;
            const f = repo.files.sandbox["invites.json"];
            repo.files.sandbox["invites.json"] = {
              obj: {
                invites: f.obj.invites.map((i) =>
                  i.code === OTHER ? { ...i, usedAt: "2026-11-30T23:00:00.000Z", profileId: "sam" } : i,
                ),
              },
              sha: "moved",
            };
          }
          return realStub(input, init);
        }
      );
      const res = await worker.fetch(
        req("/invite/claim", { code: CODE, ...PRIYA }, SANDBOX, "2.2.3.1"),
        ENV,
      );
      assert.equal(res.status, 200, "the slower friend is not told a good link is dead");
      const rows = repo.files.sandbox["invites.json"].obj.invites;
      assert.equal(rows.find((i) => i.code === CODE).profileId, "priya");
      assert.equal(rows.find((i) => i.code === OTHER).profileId, "sam", "the other claim's stamp survives");
      assert.equal(repo.files.sandbox["profiles.json"].obj.profiles.length, 1);
    },
  );
});

test("the SAME link raced by two people: the stamp that lost re-reads, sees it spent, and answers 410 with nothing created", async () => {
  await withRepo(
    {
      sandbox: { "invites.json": { invites: [invite()] }, "profiles.json": { profiles: [] } },
    },
    async (repo) => {
      const realStub = globalThis.fetch;
      let interfered = false;
      globalThis.fetch = /** @type {any} */ (
        async (input, init) => {
          if (
            !interfered &&
            (init?.method ?? "GET") === "PUT" &&
            String(input).includes("invites.json")
          ) {
            interfered = true;
            repo.files.sandbox["invites.json"] = {
              obj: { invites: [invite({ usedAt: "2026-11-30T23:00:00.000Z", profileId: "sam" })] },
              sha: "moved",
            };
          }
          return realStub(input, init);
        }
      );
      const res = await worker.fetch(
        req("/invite/claim", { code: CODE, ...PRIYA }, SANDBOX, "2.2.3.2"),
        ENV,
      );
      assert.equal(res.status, 410);
      assert.equal(repo.files.sandbox["profiles.json"].obj.profiles.length, 0);
      assert.equal(repo.files.sandbox["invites.json"].obj.invites[0].profileId, "sam");
    },
  );
});

test("two friends with the SAME NAME and different links, saving in the same second, get two profiles; neither link ever shows the other's meals (review 2026-11-30)", async () => {
  const OTHER = "bbbbbbbbbbbbbbbbbbbb";
  await withRepo(
    {
      sandbox: {
        "invites.json": { invites: [invite(), invite({ code: OTHER })] },
        "profiles.json": { profiles: [] },
      },
    },
    async (repo) => {
      // the other Priya stamps her code (id "priya") between this claim's
      // read and its stamp; her profile row is not written yet
      const realStub = globalThis.fetch;
      let interfered = false;
      globalThis.fetch = /** @type {any} */ (
        async (input, init) => {
          if (
            !interfered &&
            (init?.method ?? "GET") === "PUT" &&
            String(input).includes("invites.json")
          ) {
            interfered = true;
            const f = repo.files.sandbox["invites.json"];
            repo.files.sandbox["invites.json"] = {
              obj: {
                invites: f.obj.invites.map((i) =>
                  i.code === OTHER
                    ? { ...i, usedAt: "2026-11-30T23:00:00.000Z", profileId: "priya" }
                    : i,
                ),
              },
              sha: "moved",
            };
          }
          return realStub(input, init);
        }
      );
      const res = await worker.fetch(
        req("/invite/claim", { code: CODE, ...PRIYA }, SANDBOX, "2.2.3.3"),
        ENV,
      );
      const text = await res.text();
      assert.equal(res.status, 200, text);
      assert.equal(JSON.parse(text).id, "priya-2", "the slower one takes the next free id");
      const rows = repo.files.sandbox["invites.json"].obj.invites;
      assert.equal(rows.find((i) => i.code === CODE).profileId, "priya-2");
      assert.equal(rows.find((i) => i.code === OTHER).profileId, "priya");
      assert.ok(repo.files.sandbox["profiles/priya-2/profile/targets.json"]);
      assert.equal(repo.files.sandbox["profiles/priya/profile/targets.json"], undefined, "the other person's files are hers to write");
    },
  );
});

test("an id another invite row already carries is never handed out, even before that person's profile row exists", async () => {
  await withRepo(
    {
      sandbox: {
        "invites.json": {
          invites: [
            invite(),
            invite({ code: "bbbbbbbbbbbbbbbbbbbb", usedAt: "2026-11-30T23:00:00.000Z", profileId: "priya" }),
          ],
        },
        "profiles.json": { profiles: [] },
      },
    },
    async (repo) => {
      const res = await worker.fetch(req("/invite/claim", { code: CODE, ...PRIYA }, SANDBOX, "2.2.3.4"), ENV);
      assert.equal(res.status, 200);
      assert.equal((await res.json()).id, "priya-2");
      assert.equal(repo.files.sandbox["invites.json"].obj.invites[0].profileId, "priya-2");
    },
  );
});

test("names with no Latin letters save through a claim, each with its own id (小明 then Зоя)", async () => {
  const OTHER = "bbbbbbbbbbbbbbbbbbbb";
  await withRepo(
    {
      sandbox: {
        "invites.json": { invites: [invite(), invite({ code: OTHER })] },
        "profiles.json": { profiles: [] },
      },
    },
    async (repo) => {
      const a = await worker.fetch(
        req("/invite/claim", { code: CODE, entry: { name: "小明", emoji: "🙂" }, targets: PRIYA.targets }, SANDBOX, "2.2.3.5"),
        ENV,
      );
      const b = await worker.fetch(
        req("/invite/claim", { code: OTHER, entry: { name: "Зоя", emoji: "🙂" }, targets: PRIYA.targets }, SANDBOX, "2.2.3.5"),
        ENV,
      );
      assert.equal(a.status, 200);
      assert.equal(b.status, 200);
      assert.deepEqual([(await a.json()).id, (await b.json()).id], ["guest", "guest-2"]);
      const rows = repo.files.sandbox["profiles.json"].obj.profiles;
      assert.deepEqual(rows.map((p) => p.name), ["小明", "Зоя"]);
    },
  );
});

test("a write that loses only because the BRANCH moved (someone wrote another file in the same moment) is sent again; no file is re-read and the join succeeds (measured live 2026-11-30)", async () => {
  await withRepo(
    {
      sandbox: { "invites.json": { invites: [invite()] }, "profiles.json": { profiles: [] } },
    },
    async (repo) => {
      const realStub = globalThis.fetch;
      /** @type {Record<string, number>} */
      const refused = {};
      globalThis.fetch = /** @type {any} */ (
        async (input, init) => {
          const key = `${init?.method ?? "GET"} ${new URL(String(input)).pathname.split("/contents/")[1]}`;
          // every PUT is refused twice with GitHub's branch-moved answer first
          if (key.startsWith("PUT") && (refused[key] ?? 0) < 2) {
            refused[key] = (refused[key] ?? 0) + 1;
            return Response.json(
              { message: "is at 8ded2a6759dbcfbe4c2b9213d2d66ce6241b961b but expected 6907229e463bf25e686f8528d9a51594b6397933" },
              { status: 409 },
            );
          }
          return realStub(input, init);
        }
      );
      const res = await worker.fetch(
        req("/invite/claim", { code: CODE, ...PRIYA, login: { name: "Priya S", pin: "4821" } }, SANDBOX, "2.2.4.1"),
        ENV,
      );
      const text = await res.text();
      assert.equal(res.status, 200, text);
      assert.deepEqual(Object.keys(refused).sort(), [
        "PUT guests.json",
        "PUT invites.json",
        "PUT profiles.json",
        "PUT profiles/priya/fitness/targets.json",
        "PUT profiles/priya/profile/targets.json",
      ]);
      const sb = repo.files.sandbox;
      assert.equal(sb["invites.json"].obj.invites[0].profileId, "priya");
      assert.equal(sb["profiles.json"].obj.profiles.length, 1);
      assert.equal(sb["guests.json"].obj.logins.length, 1);
      assert.equal(repo.calls.filter((c) => c === "GET /repos/JannikSin/mise-data/contents/invites.json?ref=sandbox").length, 1, "the invite list is read once: a moved branch is not a changed file");
    },
  );
});

test("a branch that never stops moving ends the write after a bounded number of tries, and a changed FILE is never blindly re-sent", async () => {
  await withRepo(
    {
      sandbox: { "invites.json": { invites: [invite()] }, "profiles.json": { profiles: [] } },
    },
    async (repo) => {
      const realStub = globalThis.fetch;
      let puts = 0;
      globalThis.fetch = /** @type {any} */ (
        async (input, init) => {
          if ((init?.method ?? "GET") === "PUT") {
            puts++;
            return Response.json({ message: "is at aaaaaaaaaa but expected bbbbbbbbbb" }, { status: 409 });
          }
          return realStub(input, init);
        }
      );
      const busy = await worker.fetch(req("/invite/claim", { code: CODE, ...PRIYA }, SANDBOX, "2.2.4.2"), ENV);
      assert.equal(busy.status, 503);
      assert.match((await busy.json()).error, /tap save again/);
      assert.ok(puts <= 30, `bounded by the call budget: ${puts} writes`);
      assert.equal(repo.files.sandbox["invites.json"].obj.invites[0].usedAt, undefined, "nothing spent");
      // the other 409 ("does not match") goes straight back to the caller
      puts = 0;
      globalThis.fetch = /** @type {any} */ (
        async (input, init) => {
          if ((init?.method ?? "GET") === "PUT") {
            puts++;
            return Response.json({ message: "invites.json does not match 2e61d2d8e2f6803702d6a02878ba2dc817203499" }, { status: 409 });
          }
          return realStub(input, init);
        }
      );
      const again = await worker.fetch(req("/invite/claim", { code: CODE, ...PRIYA }, SANDBOX, "2.2.4.3"), ENV);
      assert.equal(again.status, 503);
      assert.equal(puts, 6, "one write per read, six reads");
    },
  );
});

test("however badly the branch keeps moving, one join never makes more than 50 GitHub calls (the Worker's limit: call 51 throws and would strand a spent code)", async () => {
  for (const refuseEvery of [2, 3, 5, 1000]) {
    await withRepo(
      {
        sandbox: {
          "invites.json": { invites: [invite()] },
          "profiles.json": { profiles: [] },
          "guests.json": { logins: [] },
        },
      },
      async (repo) => {
        const realStub = globalThis.fetch;
        let puts = 0;
        globalThis.fetch = /** @type {any} */ (
          async (input, init) => {
            // all but every Nth write is refused with the branch-moved answer
            if ((init?.method ?? "GET") === "PUT" && ++puts % refuseEvery !== 0) {
              return Response.json({ message: "is at aaaaaaaaaa but expected bbbbbbbbbb" }, { status: 409 });
            }
            return realStub(input, init);
          }
        );
        const res = await worker.fetch(
          req("/invite/claim", { code: CODE, ...PRIYA, login: { name: "Priya S", pin: "4821" } }, SANDBOX, `2.2.5.${refuseEvery % 250}`),
          ENV,
        );
        assert.ok(repo.calls.length + (puts - repo.calls.filter((c) => c.startsWith("PUT")).length) <= 50, `refuseEvery ${refuseEvery}: ${puts} writes`);
        const spent = Boolean(repo.files.sandbox["invites.json"].obj.invites[0].usedAt);
        // never an unhandled throw: either joined, or told to save again with nothing spent, or the honest spent failure
        assert.ok([200, 502, 503].includes(res.status), `status ${res.status}`);
        if (res.status === 503) assert.equal(spent, false, "save again is only said while nothing is spent");
        if (res.status === 200) assert.equal(repo.files.sandbox["guests.json"].obj.logins.length, 1);
      },
    );
  }
});

test("a re-read that comes back without the row, or without the file, for a moment does not end a good link: the claim reads again and joins (three live races, 2026-11-30)", async () => {
  for (const glitch of ["404", "no row", "throws"]) {
    await withRepo(
      {
        sandbox: {
          "invites.json": { invites: [invite(), invite({ code: "bbbbbbbbbbbbbbbbbbbb" })] },
          "profiles.json": { profiles: [] },
        },
      },
      async (repo) => {
        const realStub = globalThis.fetch;
        let reads = 0;
        let lost = false;
        globalThis.fetch = /** @type {any} */ (
          async (input, init) => {
            const isInvites = String(input).includes("invites.json");
            const method = init?.method ?? "GET";
            if (isInvites && method === "PUT" && !lost) {
              // the other friend stamps first
              lost = true;
              const f = repo.files.sandbox["invites.json"];
              repo.files.sandbox["invites.json"] = {
                obj: { invites: f.obj.invites.map((i) => (i.code === CODE ? i : { ...i, usedAt: "2026-11-30T23:00:00.000Z", profileId: "sam" })) },
                sha: "moved",
              };
            }
            if (isInvites && method === "GET" && ++reads === 2) {
              // the first RE-read is answered from the middle of that write
              if (glitch === "404") return new Response("{}", { status: 404 });
              if (glitch === "throws") return new Response("boom", { status: 500 });
              const content = btoa(JSON.stringify({ invites: [] }));
              return Response.json({ content, sha: "ghost" });
            }
            return realStub(input, init);
          }
        );
        const res = await worker.fetch(req("/invite/claim", { code: CODE, ...PRIYA }, SANDBOX, "2.2.6.1"), ENV);
        assert.equal(res.status, 200, `${glitch}: ${await res.clone().text()}`);
        const rows = repo.files.sandbox["invites.json"].obj.invites;
        assert.equal(rows.find((i) => i.code === CODE).profileId, "priya", glitch);
        assert.equal(rows.find((i) => i.code !== CODE).profileId, "sam", glitch);
      },
    );
  }
});

test("a link cancelled while its form was open: the save is told to try again, and the next try reads that it does not exist; nothing is ever created", async () => {
  await withRepo(
    {
      sandbox: { "invites.json": { invites: [invite()] }, "profiles.json": { profiles: [] } },
    },
    async (repo) => {
      const realStub = globalThis.fetch;
      let lost = false;
      globalThis.fetch = /** @type {any} */ (
        async (input, init) => {
          if (String(input).includes("invites.json") && (init?.method ?? "GET") === "PUT" && !lost) {
            lost = true;
            repo.files.sandbox["invites.json"] = { obj: { invites: [] }, sha: "revoked" };
          }
          return realStub(input, init);
        }
      );
      const first = await worker.fetch(req("/invite/claim", { code: CODE, ...PRIYA }, SANDBOX, "2.2.6.2"), ENV);
      assert.equal(first.status, 503);
      const second = await worker.fetch(req("/invite/claim", { code: CODE, ...PRIYA }, SANDBOX, "2.2.6.2"), ENV);
      assert.equal(second.status, 404);
      assert.match((await second.json()).error, /does not exist/);
      assert.equal(repo.files.sandbox["profiles.json"].obj.profiles.length, 0);
      assert.deepEqual(repo.files.sandbox["invites.json"].obj.invites, []);
    },
  );
});

test("six friends on one wifi can each open their link twice and save inside ten minutes (found live 2026-11-30: the third was refused)", async () => {
  const codes = ["c", "d", "e", "f", "g", "h"].map((ch) => ch.repeat(20));
  await withRepo(
    {
      sandbox: {
        "invites.json": { invites: codes.map((code) => invite({ code })) },
        "profiles.json": { profiles: [] },
      },
    },
    async (repo) => {
      const ip = "9.9.9.9";
      for (const [n, code] of codes.entries()) {
        for (let k = 0; k < 2; k++) {
          const st = await worker.fetch(req("/invite/status", { code }, SANDBOX, ip), ENV);
          assert.equal(st.status, 200, `friend ${n + 1} opens the link`);
        }
        const res = await worker.fetch(
          req(
            "/invite/claim",
            { code, entry: { name: `Friend ${n + 1}`, emoji: "🙂" }, targets: PRIYA.targets },
            SANDBOX,
            ip,
          ),
          ENV,
        );
        assert.equal(res.status, 200, `friend ${n + 1} saves`);
      }
      assert.equal(repo.files.sandbox["profiles.json"].obj.profiles.length, 6);
      // the limit still exists: the same address is stopped soon after
      const more = [];
      for (let k = 0; k < 4; k++) {
        more.push((await worker.fetch(req("/invite/status", { code: codes[0] }, SANDBOX, ip), ENV)).status);
      }
      assert.ok(more.includes(429), `a claimed link's page still costs more: ${more}`);
    },
  );
});

test("a forged Origin cannot move a sandbox code onto the live branch, and a row whose branch disagrees is refused", async () => {
  await withRepo(
    {
      sandbox: { "invites.json": { invites: [invite()] }, "profiles.json": { profiles: [] } },
      main: {
        "invites.json": { invites: [invite({ branch: "sandbox" })] },
        "profiles.json": { profiles: [] },
      },
    },
    async (repo) => {
      // the live origin looks in main's invites.json; the row there says branch sandbox -> refused
      const res = await worker.fetch(
        req("/invite/claim", { code: CODE, ...PRIYA }, LIVE, "3.3.3.3"),
        ENV,
      );
      assert.equal(res.status, 404);
      assert.equal(
        repo.calls.filter((c) => c.startsWith("PUT")).length,
        0,
        "nothing written anywhere",
      );
      const local = await worker.fetch(
        req("/invite/claim", { code: CODE, ...PRIYA }, "http://127.0.0.1:8378", "3.3.3.4"),
        ENV,
      );
      assert.equal(local.status, 403, "a local server may not write");
    },
  );
});

test("open routes: no write token = 503 and no GitHub call, bad code = 404 with no GitHub call, oversized body = 413", async () => {
  await withRepo({ sandbox: { "invites.json": { invites: [invite()] } } }, async (repo) => {
    const noTok = await worker.fetch(
      req("/invite/claim", { code: CODE, ...PRIYA }, SANDBOX, "4.4.4.1"),
      { MISE_DATA_TOKEN: "read-only" },
    );
    assert.equal(noTok.status, 503, "the cron's read-only token is never used to write");
    const bad = await worker.fetch(
      req("/invite/claim", { code: "../etc/passwd", ...PRIYA }, SANDBOX, "4.4.4.2"),
      ENV,
    );
    assert.equal(bad.status, 404);
    assert.equal(repo.calls.length, 0, "no GitHub traffic for junk");
    const big = await worker.fetch(
      req(
        "/invite/claim",
        JSON.stringify({ code: CODE, pad: "x".repeat(70 * 1024) }),
        SANDBOX,
        "4.4.4.3",
      ),
      ENV,
    );
    assert.equal(big.status, 413);
    assert.equal(repo.calls.length, 0);
    const junk = await worker.fetch(
      req(
        "/invite/claim",
        { code: CODE, entry: { name: "", emoji: "" }, targets: {} },
        SANDBOX,
        "4.4.4.4",
      ),
      ENV,
    );
    assert.equal(junk.status, 400);
    assert.equal(repo.calls.filter((c) => c.startsWith("PUT")).length, 0);
  });
});

test("status: unclaimed before, then only this person's live seats with their plate; expired grant is 410", async () => {
  const used = invite({
    usedAt: "2026-09-14T21:00:00.000Z",
    profileId: "priya",
    statusUntil: "2099-01-01T00:00:00.000Z",
  });
  await withRepo(
    {
      sandbox: {
        "invites.json": { invites: [invite({ code: "bbbbbbbbbbbbbbbbbbbb" }), used] },
        "profiles.json": {
          profiles: [
            { id: "david", name: "David" },
            { id: "priya", name: "Priya", household: "guesthouse" },
          ],
        },
        "households/wayne/events.json": {
          tables: [
            {
              id: "t1",
              date: plusDays(2),
              slot: "dinner",
              recipeId: "chicken-piccata",
              cookId: "david",
              seats: [
                { id: "david", servings: 1 },
                { id: "priya", servings: 1.25 },
              ],
              tailor: {
                seats: {
                  david: { plate: ["DAVID SECRET"] },
                  priya: { plate: ["add 100 g pasta"] },
                },
              },
            },
            {
              id: "t2",
              date: plusDays(3),
              slot: "dinner",
              recipeId: "stew",
              cookId: "david",
              seats: [{ id: "david", servings: 1 }],
            },
          ],
        },
        "recipes/chicken-piccata.json": { name: "Chicken Piccata" },
      },
    },
    async () => {
      const before = await worker.fetch(
        req("/invite/status", { code: "bbbbbbbbbbbbbbbbbbbb" }, SANDBOX, "5.5.5.1"),
        ENV,
      );
      assert.deepEqual(await before.json(), { state: "unclaimed" });
      const res = await worker.fetch(
        req("/invite/status", { code: CODE }, SANDBOX, "5.5.5.2"),
        ENV,
      );
      assert.equal(res.status, 200);
      const out = await res.json();
      assert.equal(out.state, "claimed");
      assert.equal(out.name, "Priya");
      assert.equal(out.rows.length, 1, "the table she is not seated at is not returned");
      assert.equal(out.rows[0].dish, "Chicken Piccata");
      assert.deepEqual(out.rows[0].plate, ["add 100 g pasta"]);
      assert.ok(!JSON.stringify(out).includes("DAVID SECRET"), "no other seat's plate leaks");
      assert.equal(out.rows[0].cook, "your host");
    },
  );
  await withRepo(
    {
      sandbox: {
        "invites.json": {
          invites: [
            invite({
              usedAt: "2026-01-01T00:00:00.000Z",
              profileId: "priya",
              statusUntil: "2026-03-01T00:00:00.000Z",
            }),
          ],
        },
      },
    },
    async () => {
      const res = await worker.fetch(
        req("/invite/status", { code: CODE }, SANDBOX, "5.5.5.3"),
        ENV,
      );
      assert.equal(res.status, 410);
    },
  );
});

test("an open-route failure never echoes internal detail", async () => {
  await withRepo({ sandbox: {} }, async (repo) => {
    // invites.json missing on the branch -> the Worker's reader returns no data -> 404, not a stack
    const res = await worker.fetch(
      req("/invite/claim", { code: CODE, ...PRIYA }, SANDBOX, "6.6.6.6"),
      ENV,
    );
    assert.equal(res.status, 404);
    const text = await res.text();
    assert.ok(!/failed: \d{3}|api\.github|token/i.test(text), text);
    assert.equal(repo.calls.filter((c) => c.startsWith("PUT")).length, 0);
  });
});

test("the dinners a guest picks on the form land on their profile row (2026-10-18)", async () => {
  await withRepo(
    {
      sandbox: {
        "invites.json": { invites: [invite()] },
        "profiles.json": { profiles: [{ id: "david", name: "David", household: "wayne" }] },
      },
      main: { "invites.json": { invites: [] }, "profiles.json": { profiles: [] } },
    },
    async (repo) => {
      const res = await worker.fetch(
        req("/invite/claim", { code: CODE, ...PRIYA, dinners: [plusDays(3), plusDays(1), "junk", plusDays(40)] }),
        ENV,
      );
      assert.equal(res.status, 200, await res.text());
      const row = repo.files.sandbox["profiles.json"].obj.profiles.find((p) => p.id === "priya");
      assert.deepEqual(row.wantsDinners, [plusDays(1), plusDays(3)]);
    },
  );
});

test("a roommate invite never carries picked dinners onto the profile (2026-10-18)", async () => {
  await withRepo(
    {
      sandbox: {
        "invites.json": { invites: [invite({ house: "wayne" })] },
        "profiles.json": { profiles: [{ id: "david", name: "David", household: "wayne" }] },
      },
      main: { "invites.json": { invites: [] }, "profiles.json": { profiles: [] } },
    },
    async (repo) => {
      const res = await worker.fetch(
        req("/invite/claim", { code: CODE, ...PRIYA, dinners: [plusDays(2)] }),
        ENV,
      );
      assert.equal(res.status, 200, await res.text());
      const row = repo.files.sandbox["profiles.json"].obj.profiles.find((p) => p.id === "priya");
      assert.equal(row.household, "wayne");
      assert.equal(row.wantsDinners, undefined);
    },
  );
});
