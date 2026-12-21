---
name: fox-loop
description: The FoxSchema loop engine — one command that runs the whole agent team in a loop over a shared backlog: pick the top item, build or fix it, verify, review, retry or block, commit on a local branch, discover new work, repeat until a stop condition. Use when the user runs /fox-loop or asks to run the agents as one loop.
---

# Fox loop engine

Arguments (all optional): $ARGUMENTS
- `max=N` — items to finish or block before stopping (default 3)
- `goal="…"` — add this as a new todo item first (the user asked, so no approval needed)
- `only=bug|security|test-gap|ux|feature|chore` — limit which item types are picked
- `discover` — run discovery before picking; `discover=ux` adds a play-test,
  `discover=product` adds a product review (slow)
- `nocommit` — do not commit; then stop after 1 item so its diff stays reviewable

Files (create from the templates if missing, never overwrite):
- Backlog: .claude/agent-runs/loop/backlog.md (format is in the file)
- Log: .claude/agent-runs/loop/log.md — one entry per iteration

## 0. Start
1. Read .claude/AGENT-TEAM.md, the backlog and the last 20 lines of the log.
   Any item left in `doing` by an interrupted run → back to `todo` (keep attempts).
2. Git: note the branch and run `git status --short`.
   - Uncommitted changes that are not from a previous loop → ask the user before
     starting (they may be parallel work). Never stash or discard them yourself.
   - Unless `nocommit`: work on branch `agent-loop/<YYYY-MM-DD>` (create it from the
     current HEAD, or reuse it if it exists). Never commit to main, never push.
3. If `goal` is given, add it as the next id with status `todo`.

## 1. Pick
Highest first among status `todo` (and `only`, if given):
P0 (any type) → P1 → test-gap → ux → feature → P2 → P3; ties by lowest id.
Skip `blocked`, `done` and `needs-approval`.
Nothing to pick → run Discover (section 3) once this run; still nothing → stop.

## 2. Iterate on the item
a. Mark it `doing`, attempts +1. Note the HEAD commit as the item's start.
b. Act — route by type:
   - bug / security → bug-fixer (test-first)
   - test-gap → test-runner (add the missing test, then run it)
   - ux → ui-designer
   - feature / chore → feature-builder, then ui-designer if the UI changed
   If the agent says it needs a submodule change, a product decision, or an action
   on a non-disposable database → status `needs-approval` with the question in notes,
   restore the item's changes (step e) and go back to Pick.
c. Verify — in parallel as separate subagents:
   - test-runner: `npm run verify -- --only=typecheck,unit`, plus the e2e specs of the
     touched feature and engines (one at a time, reseeded; if Docker is down, record
     "e2e not run" — that is not a pass).
   - code-reviewer: the diff since the item's start.
   - security-auditor: only if the type is security or the diff touches auth, sessions,
     connections, secrets, access/grants, the execute gate, code cells, or the
     workflow engine.
d. Decide
   - Tests green and no P0/P1 review/security finding about this change → `done`.
     Unless `nocommit`: commit only the files this item changed, message
     `<type>(<id>): <title>` plus `Co-Authored-By: Claude <noreply@anthropic.com>`.
   - Otherwise, if attempts < 3 → send the failing output and findings back to the
     agent from step b (failures of a feature go to bug-fixer) and repeat c–d.
   - Attempts = 3 → step e, status `blocked` with the reason.
e. Restore for a blocked / needs-approval item: save `git diff` of its files to
   .claude/agent-runs/loop/<id>.patch, then restore those files to the item's start
   (only files this item changed — never anything else).
f. Findings from c that are not about this item → new backlog rows (skip duplicates:
   same title or same file:line). Security P0 found → stop the loop after this item and
   tell the user.
g. Append to the log: time, id, type, result, attempts, commit hash or patch path,
   tests run and what was not run.
h. Stop check (section 4); otherwise back to Pick.

## 3. Discover — refill the backlog, cheapest first
1. test-runner: `npm run verify` → each failure is a bug item.
2. In parallel: security-auditor (static checks + highest-risk areas) and
   code-reviewer on `git diff origin/main...HEAD` → bug / security items.
3. `discover=ux` and Playwright tools present → the /play-test flow (SQLite) →
   ux items, Chặn = P1, Nghiêm trọng = P2, Nhỏ = P3.
4. `discover=product` → product-analyst → feature ideas as `needs-approval`.
Priorities: P0 data loss or security, P1 feature broken, P2 normal, P3 cosmetic.

## 4. Stop when any is true
- `max` items reached `done` or `blocked` this run
- two items in a row ended `blocked`
- a P0 security finding (ask the user before going further)
- nothing left to pick after Discover
- the user interrupts

## 5. Finish
1. `npm run verify -- --only=typecheck,unit` on the final state.
2. reporter (topic: loop): items done (commits), blocked (patches, reasons),
   needs-approval (questions), backlog left, what was not tested.
3. Tell the user in 5–8 lines: what was done, the branch name, what needs their
   decision, and the next command to run. Offer /create-pr for the branch.
   Never push and never merge.
