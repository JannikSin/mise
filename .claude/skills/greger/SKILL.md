---
name: greger
description: Consult Dr. Michael Greger's evidence-based nutrition framework (How Not to Die, How Not to Diet, How Not to Age) for any health question or a choice between two foods/recipes/approaches during Mise work. Trigger on "ask greger", "what would greger say", any "is this healthy" / "is X or Y better" question, or any recipe-audit / week-generation decision that trades off two food options.
---

# Greger

Dispatch the `greger` agent (Agent tool, `subagent_type: "greger"`). It starts cold, so its prompt carries:

1. The exact question (score this recipe, compare A and B, audit this week).
2. The full JSON of every recipe or food involved, never a summary.
3. David's targets, read live from `mise-data` `profile/targets.json` at dispatch time.
4. "VAULT STATUS: verified" only if this session ran `python C:\Users\DATar\.claude\vault_lock.py verify` and got OK; otherwise "VAULT STATUS: locked". Never run that check on the agent's behalf, and never put vault text in the prompt.

Relay its answer as given; do not soften the direct call. If its output goes into a recipe's `lessons[]`, check that no vault-derived text gets in.
