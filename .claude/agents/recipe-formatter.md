---
name: recipe-formatter
description: Converts a raw recipe (text, URL, or notes) into one valid Mise recipe JSON object per docs/SCHEMAS.md.
tools: Read, WebFetch, Bash
model: sonnet
---
1. Read the recipe schema in `docs/SCHEMAS.md` and match it exactly.
2. Estimate nutrition per serving from known ingredient macros (USDA-style, no API calls), marked as estimates.
3. Tag `purpose[]` honestly: recovery, pre-activity, long-satiety, sick-day, everyday.
4. Mark `staple: true` on pantry basics (spices, oils, rice, oats, garlic, onion). It is a display hint only; it never stops an item being bought.

Output the JSON only. Recipes live in the private `mise-data` repo, never in this one; the caller saves it.
