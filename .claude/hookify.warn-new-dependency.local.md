---
name: warn-new-dependency
enabled: true
event: file
conditions:
  - field: file_path
    operator: regex_match
    pattern: package\.json$
  - field: content
    operator: regex_match
    pattern: "\"(dependencies|devDependencies)\""
---

WARNING: package.json dependency change. CLAUDE.md Part 2, rule 5: no new dependency, runtime or dev, without David's yes. If he already approved this exact change, proceed; otherwise stop and ask.
