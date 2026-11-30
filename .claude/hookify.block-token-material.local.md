---
name: block-token-material
enabled: true
event: file
action: block
conditions:
  - field: content
    operator: regex_match
    pattern: github_pat_[A-Za-z0-9_]{10,}|ghp_[A-Za-z0-9]{20,}|sk-ant-[A-Za-z0-9-]{10,}
---

BLOCKED: this looks like a real GitHub PAT or Anthropic key (CLAUDE.md Part 2, rule 7: secrets never touch disk). Use a placeholder like YOUR_PAT_HERE. If a real token was pasted into the conversation, tell David to rotate it.
