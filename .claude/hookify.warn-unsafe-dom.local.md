---
name: warn-unsafe-dom
enabled: true
event: file
conditions:
  - field: file_path
    operator: regex_match
    pattern: \.(js|mjs|html)$
  - field: content
    operator: regex_match
    pattern: innerHTML\s*=|\beval\s*\(
---

WARNING: innerHTML assignment or eval. Recipe and pantry text is untrusted, and eval breaks the strict CSP. Use htm templates (auto-escaped) or textContent. If this use is truly needed, say why in the session and get sign-off first.
