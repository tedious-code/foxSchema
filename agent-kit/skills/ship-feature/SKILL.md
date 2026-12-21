---
name: ship-feature
description: Run the FoxSchema agent team on one feature — plan, build, UI pass, tests, security and code review, test-first fixes, report. Use when the user runs /ship-feature or asks to ship a feature end to end.
---

# Ship a feature with the agent team

Feature request: $ARGUMENTS

1. Plan (here, in the main conversation)
   - Map it to a feature ID in docs/architecture/FEATURE_MAP.md (or a new one), list
     affected packages and engines, write acceptance criteria.
   - If it needs a change inside a submodule (packages/sql, packages/db,
     packages/db-db2), say so now — that part goes to its own repo first.
   - Ambiguous request → ask the user before any code is written.
2. Build: delegate to feature-builder. If the UI changes, then a pass by ui-designer.
3. Verify, in parallel as separate subagents:
   - test-runner: `npm run verify`, plus the e2e specs for this feature and the engines
     it touches (it runs them one at a time).
   - security-auditor: on the changed files (static checks only, no test suites).
   - code-reviewer: on the current diff.
4. Fix loop: failing tests and P0/P1 findings go to bug-fixer, then re-run test-runner
   and code-reviewer on the fix. At most 2 rounds; then stop and report what remains.
5. Optional: if the feature is user-facing and Playwright tools are available, offer
   a /play-test of the new flow.
6. Report: delegate to reporter. Tell the user the 3-line summary, the report path and
   what needs their decision. Do not commit or push — /create-pr does that when asked.
