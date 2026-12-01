# The Release Train: a live Mise and a sandbox Mise, merged on Sunday

Why (David, 2026-09-07): the week he bought for must never be disturbed by work in
progress, for him or his roommate, and a change must be usable on his real phone, against
the real shape of his kitchen, before it counts. Tribunal-gated 2026-09-07; the full
design record is in git history (this file before 2026-11-30).

## The shape

| | LIVE | SANDBOX |
|---|---|---|
| Code branch | `main` | `next` |
| Host | GitHub Pages, `https://janniksin.github.io/mise/` | Cloudflare Pages `mise-next`, production branch `next`, `https://mise-next.pages.dev/` |
| Data | `JannikSin/mise-data`, branch `main` | same repo, branch `sandbox`, re-seeded from `main` |
| Phone | the Mise icon | **Mise NEXT**, different colour and badged icon |
| Who writes the code | the Sunday release, or a hotfix | every weekday session |

- **A second origin, not a second path.** localStorage, IndexedDB, Cache Storage and the
  service worker are per origin; under one origin the two builds would evict each other's
  shells. The origin must be stable: every deploy targets the production branch `next`.
- **The branch comes from the origin**, in `app/lib/github.js` `dataBranch()`, never from a
  setting. `contentsUrl()` is the one chokepoint (`?ref=sandbox`, `branch` in the PUT). Any
  other origin, a local server included, refuses writes. The Worker takes `x-mise-branch`,
  allowlisted to `main` and `sandbox` and checked against the Origin.
- **The sandbox deploy ships an allowlist, never the working tree.**
  `tools/sandbox-deploy.ps1` stages `git archive next`, copies only the shell set in
  `sw.js`, refuses any secret or personal path, rewrites the copy into "Mise NEXT", and
  verifies the served bytes and URL. Never `wrangler pages deploy .` (it ignores
  `.gitignore`).
- **Re-seed:** `tools/seed-sandbox-data.ps1` only ever writes `sandbox`, needs a confirm
  flag, pushes with `--force-with-lease`, and writes `sandbox-seed.json`. On a new seed the
  sandbox app clears its IndexedDB and says so. No data-repo token ever lives on a CI runner.
- **Schema changes are read-time heals:** a new optional field plus a tolerant reader;
  normalizers carry unknown fields through. A true rename or deletion is a one-off script
  David runs outside the train, never on a Sunday.
- **A bought week is data the train never touches.** The release changes code only.
- **Worker CORS:** exactly the literal `https://mise-next.pages.dev`, never a pattern
  (`*.pages.dev` is a public suffix).

## The week

- **Mon to Sat:** sessions work on `next`, run the gates (tests, lint, typecheck, a
  read-only run against fixtures or `sandbox`), deploy the sandbox once per session, and say
  what changed. David uses live for his week and opens Mise NEXT to see a change.
- **Saturday:** the Crystal digest lists what is on `next` and not on `main`, re-runs the
  gates against `sandbox` data, and asks David for his yes.
- **Sunday morning:** the release, then David plans and buys the new week on live.

## Mechanics every session needs

- **Shell:** the pre-commit hook (install once per clone: `node tools/install-hooks.mjs`) bumps
  `CACHE_VERSION` in `sw.js`; every new app file joins its `SHELL` list. Batch deploys: each
  one churns the shell on every phone.
- **After any push to `main`:** poll `gh api repos/JannikSin/mise/pages/builds/latest` until it
  shows your commit, then curl the live `sw.js` for the new `CACHE_VERSION`.
- **Versions:** people read `Mise vX.Y` from `app/lib/release.js`, never the shell number. `next`
  shows the live number plus "work in progress", its notes under the top entry `unreleased`.
  At ship time the session proposes a number sized to the change with a one-line reason, David
  confirms, the entry is renamed and dated the ship day, and `next` opens a fresh `unreleased`.
- **Colors:** every numbered release gets a new named palette: `palette` in `release.js`, the
  tokens atop `app/styles.css` with `/* palette: Name */`, `theme-color` in `index.html`, two
  colors in `manifest.webmanifest`. `tests/release.test.js` fails a reused set, a file left on
  the old one, or lost contrast. Console 1.0 to 1.96, Harbor 1.97, Plum 1.98, Rust 1.99.
- **Worker:** `cd worker && npx wrangler deploy --config wrangler.toml` only on David's word (never bare:
  wrangler then picks the repo root's `wrangler.jsonc` and publishes the app shell as a stray Worker named
  `mise`, `docs/incidents.md` 2026-09-14 and 2026-11-30; the output must name `mise-worker`), then probe per
  `worker/README.md`.

## The release (`tools/release.ps1`, from the laptop; each step fails loud and stops)

1. **Consent bound to a commit:** an annotated tag `ship/YYYY-MM-DD` on the exact `next`
   commit David saw, recording his words. No tag, no release. It refuses if `origin/next`
   moved past the tag. `.release-hold` on `next` is a kill switch.
2. **Provenance:** every commit in `main..next` carries David's git identity (a typo
   guard; step 1 is the control).
3. **Gates** on the tagged commit in a throwaway worktree: `npm ci`, lint, typecheck, tests.
4. **Shell gate:** if a shell file changed, `CACHE_VERSION` on `next` must be higher than
   on `main`; every `SHELL` entry must exist (a missing one strands every phone).
   **4b, version gate:** the top `release.js` entry is named, above live, dated today.
5. **Fast-forward `main` to the tag.** No merge or bump commit on `main`, ever.
6. **Tag** `release/YYYY-MM-DD` with the shipped `CACHE_VERSION`.
7. **Pages build, then live verify:** fetch the live `sw.js` and require the new version.
8. **Re-seed** `sandbox` from `main`, then tell David what shipped.

**Hotfix:** only for a live bug that blocks the week he bought for. Branch off `main`,
merge to `main`, then merge `main` into `next` (never cherry-pick, or `main` stops being
an ancestor of `next`). The expected conflict is `CACHE_VERSION`: take the higher number.
Smallest diff with its own test; it adds a line to the live version's notes and keeps its
number and colors.

**Rollback:** `tools/release.ps1 --rollback` names the tag it returns to, refuses if a
hotfix would be lost, resets `main` with `--force-with-lease` (the one sanctioned
force-push), reverts the range on `next`, and bumps `CACHE_VERSION` past the highest ever
shipped, as a commit on `next`.

## People

The roommate was told once that the shared kitchen data, his allergy flag included, has a
second working copy for testing, readable only by the same token holders. Cloudflare logs
request metadata like any CDN; Web Analytics stays off. This file names no one but David.
