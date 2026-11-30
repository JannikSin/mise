# CLAUDE.md: Mise

The reading set: this file, `DOCTRINE.md` (the job, prohibitions, tenets; it outranks this
file), `docs/RELEASE_TRAIN.md`, `docs/SCHEMAS.md`, and Crystal `Lanes/Mise-Core-Purpose.md`
(the twelve promises: P1 numbers, P2 decided, P3 knows-you, P4 store, P5 budget, P6 pantry,
P7 time, P8 plates, P9 good-cook, P10 eat-anywhere, P11 review, P12 bank). Before asking
David a Mise question, check Crystal `Lanes/Mise-Decisions`.

> as-of: 2026-11-30 (tweener). Live is v1.98 "Plum" (main 17f47d7); next holds an empty
> `unreleased` entry. The Crystal doctor files a ticket when this line is 14 days old.

## Product rules

- **Every change names the promise it serves.** No promise, no build: park the idea in
  Crystal `Lanes/Mise-Later.md`. David saying an idea is not commissioning it.
- **No feature ships dark.** Anything behind a gate gets a date and an owner in the same
  commit. An engine that has never run on real data has not been tested.
- **The promise ledger.** Each promise in the Core Purpose has a `**Status:**` line that
  `tests/promises.test.js` checks: `✅ PROVEN > "<test>"`, `🟡 PARTIAL > "<test>" · GAP >
  "<todo>"`, `🔴 NOT BUILT · GAP > "<todo>"`. A proof must exercise behaviour, not read
  source; every gap is a `todo` with a named owner; a status changes in the same commit as
  the code.
- **The week is not locked.** Shopping locks the ingredients and stores the plan as a
  fallback; the plan stays changeable while every bought perishable is used in time.
- **Pickup orders:** reconcile produce as pieces vs bundles before any cart push; bias ripe
  produce (bananas) to small quantities bought often.

## Architecture rules (Part 2, non-negotiable)

1. **Two repos.** `mise` (public, GitHub Pages) is code only. `mise-data` (private) holds
   all data. The app checks the data repo is private at startup (red banner if not).
2. **Data path:** UI → `app/lib/store.js` (IndexedDB cache + offline queue) →
   `app/lib/github.js` (Contents API, PAT from localStorage, SHA on every write; on 409
   re-fetch, field-wise merge via `merge.js`, retry). Never read data through Pages URLs or
   raw.githubusercontent. Views never call fetch.
3. **Offline-first.** Every view renders from cache; writes queue and flush on reconnect.
4. **Small per-domain JSON files.** Any schema change updates `docs/SCHEMAS.md` in the same
   commit. Schema changes are read-time heals: a new optional field plus a tolerant reader,
   never a rename in place.
5. **Zero-build, no new dependencies** without David's yes. Vendored Preact + htm via the
   import map (bare specifiers; never edit `vendor/`). JSDoc + `tsc --checkJs`. No
   trackers, analytics, third-party scripts or CDNs (strict CSP; if the import map
   changes, recompute its sha256 in `index.html`).
6. **Mobile-first.** The iPhone PWA is the surface; big touch targets.
7. **Secrets** live only in browser localStorage (PAT) and Worker env (API keys). Never in
   a file here, never in fixtures, tests or commit messages. Hooks block secret paths.
8. **One home per fact:** dates only in `dates.js`, slugs in `shopping.js`, slots in
   `plan.js`, schemas in `SCHEMAS.md`, the budget in `budget.js`.
9. **Mirrored targets:** `profile/targets.json` is canonical and `fitness/targets.json` its
   mirror (for Anvil). A hand edit touches both identically; the app writes through
   `writeTargetsOf`. `tests/targets-divergence.test.js` guards it.

Layout: `app/views/` route components, `app/components/` shared pieces, `app/lib/` non-UI
logic (lib never imports views). Kebab-case files, PascalCase components, `onVerb` props.
One `app/styles.css` with tokens at the top. Worker: pure pieces in `worker/src/lib.js`,
thin handler in `index.js`, contract in `worker/README.md`.

## Working method

- Simplest change that works; touch only what the task needs; no speculative flexibility.
  If 200 lines could be 50, rewrite before shipping.
- A bug fix starts with a test that fails. Chase errors to root cause.
- Verify by acting, not by looking: press the button, reload, read the saved file. A
  screenshot proves paint, not that a user can act. A full-screen overlay must always carry
  an escape (`tests/overlays.test.js`). "Renders, scrolls, nothing responds" means an
  overlay or a throw, not a cache. A test that reads source text is a spelling check.
- Every non-trivial change: lint + typecheck (`npx eslint`, `npx tsc -p jsconfig.json
  --noEmit`), `node --test "tests/*.test.js"` (the glob is required), one reviewer (the
  full panel in `.claude/agents/` for anything near tokens or user data), then a run at
  390 px on real-shaped data. Never commit real user data; use `fixtures/`.
- Explain to David in outcomes, not jargon. One question at a time. "A or B?" gets a direct
  call first.

## Shipping (the plan is `docs/RELEASE_TRAIN.md`)

- **`main` is live** (janniksin.github.io/mise), written only by the Sunday release
  (`tools/release.ps1`, against the `ship/YYYY-MM-DD` tag from David's yes) or a hotfix.
  **`next` is the sandbox** (mise-next.pages.dev, `tools/sandbox-deploy.ps1`, data branch
  `sandbox`; the branch comes from the origin in `github.js` `dataBranch()`). Never run
  `wrangler pages deploy .`.
- **Hotfix:** a live bug that blocks his week. Branch off `main`, smallest diff with its own
  test, push to `main`, then merge `main` INTO `next` (never cherry-pick). The fix adds a
  line to the live version's notes and keeps its number and colors.
- After pushing `main`, confirm the Pages build reached HEAD (`gh api
  repos/JannikSin/mise/pages/builds/latest`) and curl the live files. The pre-commit hook
  bumps `CACHE_VERSION` in `sw.js`; new app files go in its `SHELL` list. Batch deploys.
- **Versions:** people read `Mise vX.Y` from `app/lib/release.js`. The sandbox shows the
  live number plus "work in progress", notes collecting under `unreleased`. The number is
  chosen at ship time and sized to the change; then `next` opens a fresh `unreleased`.
- **Colors:** every numbered release gets a new color set (`palette` in `release.js`, the
  tokens at the top of `styles.css` with `/* palette: Name */`, `theme-color` in
  `index.html`, two colors in `manifest.webmanifest`). `tests/release.test.js` checks it.
  1.97 Harbor, 1.98 Plum; 1.0 to 1.96 Console.
- **Never force-push**, except `release.ps1 --rollback`. Worker deploys (`cd worker; npx
  wrangler deploy`) need David's word; then probe: no auth 401, wrong origin 403.
- **Never start building until David says go.** Architecture decisions (new phase, schema
  redesign, a dependency) get a council first.

If a session shipped real work, Crystal needs a Changelog line and an Accomplishments entry
(through the fleet scribe when one is running).
