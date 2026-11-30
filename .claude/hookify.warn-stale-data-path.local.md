---
name: warn-stale-data-path
enabled: true
event: file
conditions:
  - field: file_path
    operator: regex_match
    pattern: \.(js|mjs)$
  - field: content
    operator: regex_match
    pattern: raw\.githubusercontent\.com|\.github\.io/.*\.json
---

WARNING: data read through a Pages or raw.githubusercontent URL. CLAUDE.md Part 2, rule 2: data moves only through the Contents API via store.js and github.js; static URLs serve stale copies and skip the conflict merge.
