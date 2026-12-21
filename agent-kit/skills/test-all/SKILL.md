---
name: test-all
description: Run a round of FoxSchema's "every feature, every dialect" test-and-fix plan with the agent team — automated suites per engine family, the manual walk in a real browser, and a results page. Use when the user runs /test-all or asks to test all features and dialects.
---

# Test round: every feature × every dialect

Scope (optional — a dialect wave D1–D6, engine names, feature IDs, or "no-ui"):
$ARGUMENTS
No scope = everything. That takes many hours; suggest running one wave at a time.

Follow docs/testing/test-plans/2026-10-25-feature-and-dialect-test-plan.md: its
definition of a pass, its wave order (D1 Postgres family … D6 Redis/MongoDB) and its
per-dialect checklist. Read the latest *-results.md to know what is still open
(currently: Oracle and MongoDB blocked, no manual walk done anywhere).

## 0. Preconditions
Docker running, disk and load OK (docs/testing/RUNNING_E2E.md). Playwright tools
present for step 2 — otherwise skip step 2 and say so.

## 1. Automated suites — one wave at a time, never in parallel
For each wave in scope: start only that family's containers (≤5), wait for healthy,
then delegate to test-runner: reseed, run each engine's `dialects/<engine>` e2e suite,
provider unit tests and live `FOX_IT_DB=1` tests. Stop the containers before the next
wave. Feature IDs in scope: test-runner runs the specs in their FEATURE_MAP row.

## 2. Manual walk — new-user-tester, one engine at a time
For each engine (containers of its wave up, freshly reseeded), start the app as in the
/play-test skill and delegate to new-user-tester in walk mode:
- character: a careful QA tester who knows databases but not this app;
- checklist: the plan's "A dialect pass" list, filtered to what the engine supports
  (`dialectFeatures()` / FEATURE_MAP capabilities table);
- running SQL and applying migrations IS allowed — the targets are disposable test
  containers. Reseed after each engine.
Once per wave, also run one beginner session (default character Mai) on the wave's
first engine, compare flow only, no SQL execution.

## 3. Defects
Collect every FAIL, BLOCKED and walk problem. Give each a priority (P0 data loss or
security, P1 feature broken, P2 normal, P3 cosmetic) and separate environment
problems from Fox bugs. Fix nothing in this workflow.

## 4. Results page
Delegate to reporter (test-and-fix round): write
docs/testing/test-plans/<date>-feature-and-dialect-test-results.md in the format of the
previous results page — engines table, features, manual walk results, defects by
priority, what is still blocked. Link it from the plan's "Results" line only if the
user agrees.

## 5. Backlog
Add every Fox defect to the loop backlog (.claude/agent-runs/loop/backlog.md) as type `bug` with its priority, status `todo`; environment problems are not added. Skip duplicates.

## 6. Tell the user
Results per engine, defects by priority, what is blocked and why, the page path.
Offer /fix-bug for P0/P1. Do not commit or push.
