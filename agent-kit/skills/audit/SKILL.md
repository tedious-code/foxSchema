---
name: audit
description: Health check of the FoxSchema repo before a release — security audit, review of recent changes and npm run verify, ending in a report. No code changes. Use when the user runs /audit or asks for a project check.
---

# Project audit

Scope (optional): $ARGUMENTS

1. In parallel, as separate subagents:
   - security-auditor: whole repository.
   - code-reviewer: changes since the last git tag (or the last 20 commits).
   - test-runner: `npm run verify` only (no e2e — that is /test-all).
2. Change no code.
3. Delegate to reporter (topic: audit) with all three results.
4. Add the findings to the loop backlog (.claude/agent-runs/loop/backlog.md, format in the file): bugs and security issues as `todo` with their priority; skip duplicates.
5. Tell the user: 3-line summary, report path, the top 3 issues by priority.
   Offer /fix-bug for them.
