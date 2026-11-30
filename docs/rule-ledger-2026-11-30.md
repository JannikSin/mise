# purpl rule ledger: Mise instructions, 10x (2026-11-30)

Sources. O = CLAUDE.md before 11/30 (184 lines). S = `.claude/skills/mise-conventions` (72). M = `docs/OPERATORS_MANUAL.md` (128). T = tweener's merged CLAUDE.md (100). A = `.claude/agents/*`, the greger skill, the hookify messages.
Verdicts. KEPT = stays in the new CLAUDE.md (N). MERGED = lives in one other home, named. DROPPED = gone, with the reason.
Size. O + S + M was 384 lines, 5,959 words; the new CLAUDE.md is 41 lines, 610 words: 9.4x fewer lines, 9.8x fewer words. 20 lines moved into RELEASE_TRAIN and 10 into worker/README, so each rule has one home. Agents + greger skill: 246 lines, 2,546 words to 120 lines, 1,449 words.

## Reading set and status
1. DOCTRINE outranks CLAUDE.md; Core Purpose is the authority on promises (O, T): KEPT N header.
2. Twelve promise names P1 to P12 (O, T): MERGED, Core Purpose (the authority); N names the file and the test that checks it.
3. Promise numbering changed twice on 08-18, decoder in Mise-Fix-List (O): DROPPED, history; current names are in Core Purpose.
4. Check Crystal `Mise-Decisions` before asking David (T): KEPT N header.
5. as-of line, 14-day doctor ticket (O, T): KEPT N, refreshed to today (live main 9fa34e3, v405).
6. Dated live-state notes 09-05 and 09-21, ledger scores, test counts (O, M section 8): DROPPED, stale snapshots; git log and the promise test print the live numbers.
7. July planning set is gitignored history, never open it (O, M): DROPPED, the files are gitignored and nothing points at them any more.
8. OPERATORS_MANUAL sections 3 and 8 are current, others orientation (O): DROPPED, the manual is gone (T).

## Part 1: before you build
9. Never build until David says go (O Part 4, M 2.6, M 4.1, T): KEPT N P1.
10. Architecture decisions get a council first (O, T): KEPT N P1.
11. Every change names its promise; no promise, park in Mise-Later; saying is not commissioning (O, T): KEPT N P1.
12. Karpathy 1, think before coding: state assumptions, surface interpretations, ask when unclear (O): MERGED into N P1 "go" rule and Part 4 "one question at a time"; the general habit is in David's global boil-the-ocean skill.
13. Karpathy 2, simplicity: no unasked features, no one-use abstractions, 200 could be 50 (O, M 4.7, T): KEPT N P1 "smallest change"; the checklist form lives in `code-reviewer` item 3.
14. Karpathy 3, surgical: touch only what you must, clean only your mess, mention dead code (O, M 4.7): KEPT N P1.
15. "Match existing style" (O): MERGED, the edit hook runs Prettier and ESLint.
16. "No error handling for impossible scenarios" (O): MERGED into `code-reviewer` "unasked-for options" and "edge cases that really occur".
17. Karpathy 4, goal-driven, plan as step to verify (O): MERGED into N P3 (done means).

## Part 2: architecture (numbers kept so code comments stay valid)
18. Two repos, public code / private data (O, T): KEPT N 2.1.
19. Startup privacy check with red banner (O, T): MERGED, DOCTRINE invariant 1 names it and its test.
20. Never commit real user data, use fixtures (O, S, M): KEPT N 2.1.
21. Data path store.js to github.js, SHA, 409 re-fetch/merge/retry, no Pages/raw URLs, views never fetch (O, S, M, T): KEPT N 2.2.
22. Reads render cache first then revalidate (S): MERGED into N 2.3.
23. Offline-first, writes queue (O, T): KEPT N 2.3. "Works in a store with no signal" (O): DROPPED as an example of the same rule.
24. Small per-domain JSON, SCHEMAS same commit (O, T): KEPT N 2.4.
25. Schema change = read-time heal, never rename (T, RELEASE_TRAIN): KEPT N 2.4.
26. No new dependencies without David's yes, runtime or dev (O, S, M, T): KEPT N 2.5.
27. Zero-build, no bundler/JSX ever (S, M): KEPT N 2.5.
28. Vendored Preact+htm, bare specifiers, never edit vendor (S, T): KEPT N 2.5.
29. JSDoc + tsc --checkJs (S, T): KEPT N 2.5.
30. "Every exported function gets typed JSDoc; shapes in app/types.js" (S): DROPPED, `app/types.js` was deleted (imported by nothing); tsc enforces types.
31. No trackers/analytics/third-party/CDN, strict CSP (O, S, T): KEPT N 2.5.
32. Import-map change means recompute CSP sha256 (M 3.4, T): KEPT N 2.5.
33. Mobile-first, big touch targets (O, T): KEPT N 2.6, made concrete (390 px, 44 px, from `ui-reviewer`).
34. Secrets only in localStorage and Worker env, never in files (O, S, M, T): KEPT N 2.7.
35. Never extract wrangler's OAuth token to call the CF API (M 3.2): KEPT N 2.7.
36. Hooks block secret paths (O, T): MERGED, the hooks themselves say so when they fire.
37. One home per fact: dates, slugs, slots, budget (M 4.9, T): KEPT N 2.8. "Schemas in SCHEMAS.md" MERGED into 2.4.
38. Mirrored targets, write both or neither, writeTargetsOf (S, T): KEPT N 2.9. Incident story (scorch 08-29): DROPPED, it is in `docs/incidents.md`; the test name is in the test suite.
39. Old rule 8 "user-facing philosophy": purpose tags, cheap/high-protein/fast, Sunday batch + 15-min weeknights (O): MERGED, DOCTRINE tenets 2 to 4 (amended 10-12) supersede it; the tag vocabulary is in SCHEMAS.
40. Layout: views/components/lib, lib never imports views, kebab files, PascalCase, onVerb, one styles.css with tokens (S, T): KEPT N layout line.
41. "Booleans read as predicates (isOffline)", "hooks-based, no classes" (S): DROPPED, style the existing code already shows; nothing broke without it.
42. Console design direction, dark green, mockups/2-console.html (S, M 6): DROPPED, superseded by per-release palettes (Plum now).
43. Worker: pure pieces in lib.js, thin index.js, contract in README (T, M 6): MERGED, `worker/README.md` (N lists it in the lookup set).

## Product rules
44. No feature ships dark: gate with date and owner (O, T): MERGED, DOCTRINE invariant 3 (with its test).
45. "An engine never run on real data is untested", synth.js story (O, T): KEPT N P3.4 as one line; story DROPPED (in incidents.md).
46. Promise ledger: three states, proof exercises behaviour, gap = todo with owner, status changes in the same commit (O, T): MERGED, DOCTRINE invariants 3 and 4 plus `tests/promises.test.js`, whose failure message names the legal states; "a test that reads source is a spelling check" KEPT N P3.4.
47. The week is not locked; shopping locks ingredients (O, T): MERGED, decision 0003 (accepted).
48. Pickup carts: produce as pieces vs bundles; ripe produce small and often (O, T): MERGED, decision 0010 (accepted).
49. Protein target is sacred; a miss must scream (M 5): MERGED, DOCTRINE tenet 1 ("when a constraint cannot be met, the plan says so") and the greger agent.

## Part 3: done means
50. Bug fix starts with a failing test (O 4, M 4.3, T): KEPT N P3.1.
51. Chase errors to root cause (M 4.5, T): KEPT N P3.1.
52. Lint + typecheck + `node --test "tests/*.test.js"`, glob required (M 3.1, T): KEPT N P3.2.
53. Hook races on batched edits, trust only the direct run (M 3.2): KEPT N P3.2.
54. eslint --fix can const-ify a let mid-batch (M 3.2): DROPPED, a symptom of rule 53.
55. Reviewer panel; full panel near tokens or data (O, S, M, T): KEPT N P3.3, now one line that says which agent fires when (S had the clearest version).
56. Conflict resolved: O said all three reviewers always; M said one reviewer for small diffs; S said code-reviewer always plus the others by area. Kept S.
57. Verify by acting: press it, reload, read the saved file (O, M, T): KEPT N P3.4.
58. Screenshot proves paint, not function (O, T): KEPT N P3.4.
59. Conflict resolved: S said "Playwright: screenshot it" as the check; O said a screenshot proves nothing. Kept O.
60. Every full-screen overlay has an escape (O, T): MERGED, DOCTRINE invariant 5 and `tests/overlays.test.js`.
61. "Renders, scrolls, nothing responds" = overlay or throw, not cache (O, T): KEPT N P3.4.
62. Source-scan test is a spelling check (O, T): KEPT N P3.4.
63. Run at 390 px on real-shaped data (T): KEPT N P3.4.
64. Report faithfully, failures verbatim, skipped steps named (M 4.10): KEPT N P3.5.
65. Proportional paranoia, live security probes on deployed endpoints (M 4.4): KEPT via P3.3 and the Worker probe line in `worker/README.md`.
66. "Grit is the last 10%" checklist (M 4.6): MERGED, every item is now a rule in N P3 or in RELEASE_TRAIN mechanics.
67. "Trim the fat, keep the muscle" efficiency notes (M 4.8): DROPPED, a working-style essay with no rule in it beyond 64.
68. Image fixtures must be real images (M 3.2): DROPPED, one past incident, no current test uses a hand-typed image.

## Shipping
69. `main` is live, only Sunday release or hotfix; `next` is sandbox (O, T): KEPT N Shipping, detail MERGED into RELEASE_TRAIN (already there).
70. Old Part 3.6 "PUSH, then verify the LIVE host; not pushed is unfinished" (O): DROPPED, conflict with the release train: weekday work pushes `next`, never `main`. The live-verify step stays (71).
71. After pushing main, poll Pages build, curl live files (O, M 3.4, T): MERGED, RELEASE_TRAIN "Mechanics every session needs" (new section).
72. Nudge a build with `gh api .../pages/builds -X POST` (M 3.4): DROPPED, release.ps1 does it; polling alone suffices.
73. Pre-commit hook bumps CACHE_VERSION; new files join SHELL (T, M 3.4): MERGED, RELEASE_TRAIN mechanics, with the hook install command added.
74. Conflict resolved: M said bump CACHE_VERSION by hand when vendor/icons change; T said the hook bumps it. The hook exists (`tools/install-hooks.mjs`); kept T.
75. Batch deploys, each churns the phone (O, T): MERGED, RELEASE_TRAIN mechanics.
76. Never `wrangler pages deploy .` (O, T): MERGED, RELEASE_TRAIN (already there).
77. Hotfix: branch off main, smallest diff, own test, merge main into next, never cherry-pick, note line, same number and colors (O, T): MERGED, RELEASE_TRAIN hotfix paragraph (note/number/colors line added there).
78. Versions vX.Y from release.js, unreleased entry, number chosen at ship time, gate 4b (O, T): MERGED, RELEASE_TRAIN mechanics.
79. Release colors, palette files, test, Console/Harbor/Plum (O, T): MERGED, RELEASE_TRAIN mechanics.
80. Never force-push except rollback (O, S, T): KEPT N Shipping.
81. Worker deploy needs David's word, then probe 401/403 (O, M 3.5, T): MERGED, RELEASE_TRAIN mechanics plus `worker/README.md` (full probe list 401/403/204/404 added there).
82. Wrangler is non-interactive; use the dashboard for interactive steps (M 3.2): MERGED, `worker/README.md`.
83. Worker env vars, models via SCAN_MODEL/REMEDY_MODEL (M 3.5): DROPPED from instructions, they are in the code's env type and README.
84. Local model routing LOCAL_BASE_URL, LOCAL_PHOTOS, LOCAL_VOICE, timeout fallback (M 8): MERGED, `worker/README.md` (new section; it was nowhere else).
85. Outstanding David-side items: MISE_INVITE_TOKEN, Kroger redirect URI (M 8): DROPPED from repo instructions, they are Crystal tasks (handed to rankine to confirm).

## Part 4: David
86. Outcomes not jargon; one question at a time; A or B gets a direct call (O, M 5, T): KEPT N P4.
87. "He says boil the ocean when he wants completeness" (M 5): DROPPED, his global CLAUDE.md and skill own it.
88. Crystal Changelog + Accomplishments when real work ships (O, T): KEPT N P4.

## Environment (laptop)
89. PowerShell 5.1: no && chaining, here-string commit messages, cwd persists after a failed cd (M 3.2): DROPPED, the laptop's own global rules and the harness cover shell use; nothing Mise-specific.
90. E2E harness via Playwright MCP, ASCII only, port 8378, stop the server (M 3.3): MERGED, `tests/e2e/README.md` already holds it (N lists it in the lookup set via P3.4's run).
91. Weekly scheduled task retired; foundry writes only recipes-staging (M 3.6): DROPPED, a retirement note; the foundry lives in crystal-assistant.

## History and roadmap
92. M sections 1, 6, 7 (July architecture, extension points, phases 2 to 5): DROPPED, the manual itself called them orientation only, and DOCTRINE non-goals now exclude training, closet and calendar (decision 0012).
93. Produce-picking tips tagged for later (M 7): MERGED, a Mise-Later line in Crystal (in purpl-crystal-pending.md).

## Agents, skill and hook messages (A)
94. code-reviewer 15 to 14 lines: KEPT all four checks; "check Part 2 rules" now says "every rule, by number" instead of a partial list.
95. security-reviewer 18 to 15: KEPT all five checks; adds `eval` to the XSS check (from the unsafe-DOM hook).
96. ui-reviewer 16 to 15: KEPT all five checks.
97. test-writer 10 to 10: conflict resolved: it said "write tests after review" while N says bug fixes start red. It now fills gaps after the fact; red-first stays the rule.
98. schema-guard 9 to 9: DROPPED its "not a git repo yet, PASS" branch (obsolete); adds: a rename or removal fails by itself (from rule 25).
99. recipe-formatter 12 to 12: conflict resolved: it said save to `seed-data` (gitignored, stale); recipes live in private `mise-data`. Conflict resolved: `staple: true` is a display hint only per SCHEMAS (it said "David always has it"). Write tool removed (it outputs JSON only).
100. greger agent 114 to 30: KEPT voice, evidence rules, no invented citations, red flags once, A-vs-B shape, protein floor 190 / ceiling 215 read live, retired numbers (210, 185 from the agent plus 175, 155 from the skill, now one list), plant-forward order, the three books, 11 Daily Dozen categories, conversions, scoring steps, tag honesty, vault gate, nothing vault-derived in the repo. DROPPED long examples and repeated "never" list (each "never" is stated once).
101. greger skill 43 to 15: KEPT the four context items and vault-gate check. DROPPED the cached target numbers (kcal 3,700/3,500), now read live only; a cached copy is how stale targets got used before.
102. Four hookify messages 18 to about 14 each: KEPT trigger patterns untouched; bodies cut to one line, rule numbers unchanged.

## Not touched
- DOCTRINE.md: changes only by amendment with David's named yes. Noted for him: its line "old tenets 4 and 5 are in CLAUDE.md" was already stale before today (tenet 5, "a stranger could do it from the screen", was not in any CLAUDE.md version found).
- SCHEMAS.md, decisions, incidents: reference, not instructions.

## Loss-check (isolated Sonnet reviewer, given only old and new text; full report below)
No WRONG claims found against the code. Restored to CLAUDE.md after it: the startup privacy banner (rule 2.1, ledger 19), no `./vendor/` import paths, no bundler or JSX, typed JSDoc on every export, eslint globals list (2.5, ledger 27 to 30), purpose tags extend SCHEMAS first (2.4, ledger 39), the Worker layout line (ledger 43), "`node --test tests/` fails" (P3.2), reviewers run in parallel and their findings are fixed before commit (P3.3; ledger 56 keeps the by-area panel over "all three always", since a ui review of a Worker-only diff checks nothing), protein miss is loud (P1, ledger 49), and in the greger skill "never run the vault check on the agent's behalf". Left as dropped on purpose: the Pages POST nudge (72), stop the local server and real image fixtures (68, 90), the foundry note (91), the Karpathy wording (12 to 17).

## Loss-check report, verbatim

# Mise instruction rewrite: loss check

## LOST (live rule, nowhere in new set)
- Startup privacy check: old CLAUDE.md Part 2.1 "Verify data-repo privacy at app startup; red banner if public." New rule 1 drops it. Only DOCTRINE.md invariants table states it (and app/lib/github.js:160 does it), so recoverable, but CLAUDE.md no longer says it.
- Import ban: old mise-conventions SKILL "Never import ./vendor/... paths directly". New rule 5 keeps "bare specifier; never edit vendor/" only. Grep of eslint.config.mjs and tests/ found no enforcer.
- Typed exports: old mise-conventions "Every exported function gets typed JSDoc"; "no JSX / no bundler" (new only has "Zero-build"). No test enforces.
- ESLint globals: old OPERATORS_MANUAL 3.1 "hand-listed browser globals in eslint.config.mjs, add new globals there". Only a comment inside eslint.config.mjs (line 3) says so.
- Worker layout: old tweener "Worker: pure pieces in worker/src/lib.js, thin handler in index.js, contract in worker/README.md" and manual 6 "new endpoint: pure builder + validator in lib.js with node:test coverage". Not in new CLAUDE.md or worker/README.md.
- Purpose-tag vocabulary: old CLAUDE Part 2.8 and manual 6 "Extend the vocabulary in SCHEMAS.md before using a new tag". Only the list survives (recipe-formatter, SCHEMAS.md:487).
- Pages nudge: old manual 3.4 "nudge with gh api repos/JannikSin/mise/pages/builds -X POST". RELEASE_TRAIN has the poll, not the POST.
- E2E: old manual 3.3 "Stop [the local server] when done"; "Test fixtures that are images must be real images (not hand-typed base64)". tests/e2e/README.md has neither.
- Foundry boundary: old manual 3.6 "mise_foundry.py writes only to mise-data/recipes-staging/, where no engine reads". Nowhere in repo.
- Protein flag: old manual 5 "any generated week that misses protein must scream (red flag), never whisper". DOCTRINE states the job; only tests/stress.test.js asserts the shortfall is reported.
- Reviewer findings: old manual 4 "Review findings are work items, fix before commit"; old SKILL "findings addressed". New says only "code-reviewer before commit".
- "Never verify the vault lock on the agent's behalf": old greger SKILL, dropped.

## WEAKENED
- Reviewer panel: old CLAUDE Part 3 ran code, security and ui reviewers in parallel on every non-trivial change; new runs code-reviewer always and adds the others by change type. This is the middle of old CLAUDE (all three) and tweener (one). Less safe than old CLAUDE; the "in parallel" is gone.
- Old Part 1 Karpathy items: "state assumptions, present multiple interpretations, push back", "no error handling for impossible scenarios", "match existing style", "state a plan with verify per step" are reduced to three bullets.
- Test command: "the glob is required; `node --test tests/` fails" is now just a quoted glob, with no warning.
- Old Part 3.6 "PUSH, then verify the LIVE host; 'not pushed yet' is unfinished work" is now split: Shipping says commit to `next`, and the live-host check is in RELEASE_TRAIN. Consistent with the train, but the "unfinished until pushed" wording is gone.
- Pickup-produce rule (pieces vs bundles, ripe bananas) left CLAUDE.md. It survives in decisions/0010 only.
- Gate rules ("gate gets date and owner", "status line changes in same commit") left CLAUDE.md. They live in DOCTRINE invariants, decision 0005 and tests/promises.test.js, which enforce them.

## WRONG
None found. Checked against the code:
- `writeTargetsOf` is used in app/main.js.
- `dataBranch()` and `contentsUrl()` are in app/lib/github.js.
- `tools/install-hooks.mjs` exists and installs the pre-commit hook.
- `tests/targets-divergence.test.js`, `tests/release.test.js`, `tests/overlays.test.js` and `tests/promises.test.js` exist.
- `tests/privacy.test.js` exists. It is not the privacy-probe test, but the new text does not cite it.
- sw.js is at shell v405, and main is 9fa34e3 and on origin/main. release.js has Plum 1.98, Harbor 1.97 and Console 1.96.
- The LOCAL_* env vars exist in worker/src. `npm test` uses the quoted glob.
- Rule numbers cited in code (Part 2 rules 1 and 2) still match.
- The code cites "Part 2, rule 1" for the privacy check, and new rule 1 no longer states it (see LOST).
- Greger retired-number list (210, 185, 175, 155) matches the old skill. The old agent listed only 210 and 185.
- docs/OPERATORS_MANUAL.md and the mise-conventions skill were already deleted at HEAD, so nothing points at them.

## OK
About 60 rules checked across CLAUDE.md, the manual, the conventions skill, the 7 agents, the greger skill, 4 hookify files, RELEASE_TRAIN and the worker README. About 45 are preserved in the new set, the decisions, DOCTRINE, SCHEMAS or an enforcing test.
