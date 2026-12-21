---
name: fix-bug
description: Fix a FoxSchema bug test-first with the agent team — A/B test and fix, then verify and review, then a short report. Use when the user runs /fix-bug or reports a bug to fix.
---

# Fix a bug with the agent team

Bug: $ARGUMENTS

1. Delegate to bug-fixer with the description and any error output. If it is an
   environment problem or cannot be reproduced, stop and tell the user what was found.
2. In parallel, as separate subagents:
   - test-runner: `npm run verify -- --only=typecheck,unit`, plus the e2e suite of the
     engine(s) involved and their family (reseeded first).
   - code-reviewer: on the fix diff.
3. A real problem from step 2 goes back to bug-fixer once; still failing → stop and report.
4. Delegate a short report to reporter (topic: bugfix).
5. Tell the user: root cause, fix, the A/B test, report path. Do not commit or push.
