# Mise: rules for every session

Read first: `DOCTRINE.md` (job, invariants; outranks this file) and Crystal `Lanes/Mise-Core-Purpose.md`
(promises P1 to P12, their `**Status:**` lines checked by `tests/promises.test.js`). Look up:
`docs/SCHEMAS.md`, `docs/RELEASE_TRAIN.md`, `docs/decisions/`, `worker/README.md`. Before asking
David a Mise question, check Crystal `Lanes/Mise-Decisions.md`.

> as-of: 2026-11-30 (carver). Live v1.98 "Plum" (shell v405); next holds v1.99 "Rust", staged to ship. The Crystal doctor
> files a ticket when this line is 14 days old.

## Part 1: before you build
- Build only after David says go; architecture changes (phase, schema redesign, dependency) get a council first.
- A week that misses protein says so loudly, never quietly (DOCTRINE tenet 1).
- Name the promise served. None: park it in Crystal `Lanes/Mise-Later.md`. An idea he says aloud is not an order.
- Smallest change that works. Touch only the task; remove what you orphaned; mention other dead code, never delete it.

## Part 2: architecture (code cites these numbers)
1. `mise` (public, Pages) is code only; all data lives in private `mise-data`, and startup shows a red banner if that repo is public. Tests use `fixtures/`.
2. Data moves only view → `store.js` → `github.js` (Contents API, SHA on every write, 409 = re-fetch, field-wise merge, retry). Never Pages or raw URLs; views never fetch.
3. Offline-first: render from cache, queue writes, flush on reconnect.
4. Small per-domain JSON. A schema change (a new purpose tag included) updates `docs/SCHEMAS.md` in the same commit, as a new optional field plus a tolerant reader, never a rename.
5. Zero-build: no bundler, no JSX. No new dependency without David's yes. Preact + htm by bare specifier only, never a `./vendor/` path; never edit `vendor/`. Typed JSDoc on every export, checked by `tsc --checkJs`; new browser globals go in `eslint.config.mjs`. No third-party script, tracker or CDN (an import-map change means a new sha256 in `index.html`).
6. Mobile-first: iPhone at 390 px, touch targets 44 px or more.
7. Secrets only in localStorage (PAT) and Worker env. Never in a file, test, log or commit; never extract wrangler's OAuth token.
8. One home per fact: dates `dates.js`, slugs `shopping.js`, slots `plan.js`, budget `budget.js`.
9. `profile/targets.json` is canonical, `fitness/targets.json` its mirror for Anvil: edit both identically; the app uses `writeTargetsOf`.

Layout: `app/views/` routes, `app/components/` shared, `app/lib/` logic (never imports views). Kebab-case files, PascalCase components, `onVerb` props, colors only from the tokens atop `app/styles.css`. Worker: pure tested pieces in `worker/src/lib.js`, thin handler in `index.js`, contract in `worker/README.md`.

## Part 3: done means
1. A bug fix starts with a failing test; fix the root cause.
2. `npx eslint <files>`, `npx tsc -p jsconfig.json --noEmit`, `node --test "tests/*.test.js"` pass (`node --test tests/` fails; use the quoted glob). Trust these direct runs over the edit hook.
3. Before commit, in parallel: `code-reviewer` always, plus `security-reviewer` (tokens, data, Worker, user data), `ui-reviewer` (views, styles), `schema-guard` (data shapes). Fix their findings before committing.
4. Act it out at 390 px on real data (read-only) or fixtures: tap, reload, read the saved file. An engine never run on real data is untested. A screenshot proves paint only; a test that reads source is a spelling check. "Nothing responds" means an overlay or a throw, not the cache.
5. Report failures verbatim and name skipped steps.

## Shipping
Commit to `next` (the sandbox). `main` is live and changes only through `tools/release.ps1` on David's tagged yes, or a hotfix. Never force-push. Every step, versions and colors included: `docs/RELEASE_TRAIN.md`.

## Part 4: talking to David
Outcomes, not jargon. One question at a time. "A or B?" gets the call and a one-line reason first. Shipped real work gets a Crystal Changelog line and Accomplishments entry (through the fleet scribe when one runs).
