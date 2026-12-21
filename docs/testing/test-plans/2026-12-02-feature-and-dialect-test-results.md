# Test and fix pass: wave D1 results (2026-12-02)

Wave D1 of the [test and fix plan](2026-10-25-feature-and-dialect-test-plan.md).
Run on 2026-12-02, 13:14 to 13:32 CST (about 18 minutes). Scope: PostgreSQL,
CockroachDB, YugabyteDB and Redshift, automated suites only. Waves D2 to D6 were
not run this round.

**Short version:** the automated suites pass on PostgreSQL, CockroachDB and
YugabyteDB, with one stale test failing on PostgreSQL. Redshift (a Postgres 16
stand-in) passes 6 of 11 dialect specs and skips the 5 migrate specs on purpose.
No manual walk and no beginner session ran, because the Playwright browser tools
were not loaded in the session.

**Code tested:** main at 129ad2d2 (before #656 and #657). The 7 newer commits on
origin/main touch only version numbers, workflow-engine code and one line in
`VersionTimeline.tsx`. None touch `packages/sql`, `packages/db` or the e2e specs,
so the dialect results stand for current main. The one live workflow test ran on
the pre-#657 workflow code.

## Environment

- CockroachDB, YugabyteDB and the Redshift stand-in started on fresh, empty
  volumes (the October volumes no longer existed) and were seeded from scratch.
  Each has `demo_a` with 10 tables and `demo_b` with 7. Reseeded before every group.
- PostgreSQL was the long-running dev container.
- Fox ran as a fresh install (scratch `APP_DB_PATH`) on API :3210 and web :5199.
  Ports :5173 and :3000 were held by another project, and the main checkout's
  metadata DB rejected the e2e account (401).
- Playwright 1.65.1 headless Chromium was missing and was installed with
  `npx playwright install chromium-headless-shell` before the runs.
- Load was 4.3 to 8.8, with 53 to 57 GB free disk and no sleep.

## Engines

| Engine | Suites and results | Result |
|---|---|---|
| PostgreSQL | dialects 11/11; compare-flow 11/11; execute-gate 3/3; schema-browse 4/5; schema-history 6/6; schema-revert 4/4; schema-version-revert-edges 10/10; sql-editor-compare-multi-target 1/1; access-assistant-dialects 5/5; database-access-dialects 10/10; access-assistant-sqlite 6/6. Unit: 744 passed, 1 expected `it.fails`, across 31 files. Live `live-database.it.test.ts` 4/4 (run with `FOXFLOW_IT_REQUIRE=1` and `FOXFLOW_IT_POSTGRES_URL` / `FOXFLOW_IT_MYSQL_URL`, against the running MySQL container) | Pass, 1 failure (P3, see Defects) |
| CockroachDB | dialects 11/11; utilities 4/4; database-access 10/10; access-assistant 5/5; backup-commands CockroachDB case 1/1; unit 216/216 across 9 files. No live it-test exists | Pass |
| YugabyteDB | dialects 11/11; utilities 4/4; database-access 10/10; access-assistant 5/5; unit 46/46 across 5 files. No live it-test exists | Pass |
| Redshift (Postgres 16 stand-in) | dialects 6 passed, 5 skipped of 11 (migrate steps skipped in the spec with `skipMigration: true`, same shape as October); utilities 4/4; unit 321/321 across 8 files. No live it-test exists | Partial (stand-in only) |

Unit run over `packages/sql/src/providers` and `packages/db/src/providers`: 18
files and 227 tests passed. 3 files and 35 tests were skipped (Redis, MongoDB and
nosql-settings live tests, none of them D1).

## Features

Only the Postgres-family suites ran this round. The feature cards on the board
are not updated by this page.

| Feature | Covered this round | Not covered |
|---|---|---|
| `editor.run`, `editor.results`, `editor.explorer` | dialect specs on PG, CRDB, YB, Redshift | Manual walk |
| `schema.compare`, `editor.datacompare` | compare-flow (PG); multi-target compare (PG) | Manual walk, Redshift DDL |
| `schema.snapshots`, `schema.applies` | schema-history (PG) | Browse and revert are SQLite-only specs, not run on PG |
| `access.builder`, `access.accounts` | database-access-dialects and access-assistant (PG, CRDB, YB); database access not run on Redshift | Manual walk |
| `utilities.clone`, `.indexes`, `.insights`, `.dbaccess` | utilities 4/4 (CRDB, YB, Redshift) | Slow timing, see Defects |
| `utilities.backup` | backup-commands CockroachDB case 1/1 | No YugabyteDB or Redshift case |
| `workflow.engine`, `.pipes` | live-database.it.test 4/4 (PG) | Pre-#657 code only |

## Manual walk

Not run. The Playwright browser tools were not loaded in the session, so the
walk and the beginner session were skipped.

## Defects by priority

**P0:** none found.

**P1:** none found.

**P2:** none found.

**P3:**

1. **Stale test (fails every run).** `schema-browse.test.ts` "says what it wants
   before anything is loaded" expects `/Nothing loaded/i`. Commit 55e19ad8
   (2026-11-27, UI friendliness pass) changed the empty state in
   `apps/web/src/frontend/features/compare/components/SchemaTreePanel.tsx:146` to
   "Ready to browse a database". Fix is to update the regex in
   `apps/e2e/src/tests/schema-browse.test.ts:88`.
2. **Coverage gap (false pass).** `database-access-dialects` "lists roles as
   roles, with their members…" passes in 1 ms on CockroachDB and YugabyteDB.
   `rolesFixture()` covers only mysql/tidb, mariadb, postgres and clickhouse, so
   the test returns early and checks nothing.
3. **Slow utilities tests (to investigate, unconfirmed).** On CockroachDB,
   YugabyteDB and Redshift, the Database Access, Clone Table and Server Insights
   tests each take about 30 s (Index Management about 1 s). The same happens on
   all three engines, which points at a helper swallowing Playwright's 30 s
   default timeout. One candidate is `closeBtn.click().catch(...)` in
   `apps/e2e/src/pages/SqlEditorPage.ts:628`, where a Close button may not be
   clickable.

**Passes that prove less than they look:**

- PostgreSQL trusts loopback logins, so a wrong password is never tested.
- Redshift is a Postgres stand-in. Redshift DDL was not tested, and the D1 risk
  "Redshift clears a password on rename" was not tested.
- The five SQLite-only specs (browse, history, revert, revert-edges and
  compare-multi-target) do not exercise Postgres, even though they ran in this
  round's PostgreSQL group.

## Still blocked / not run

- **Not run this round:** waves D2 to D6; the manual walk; the beginner session.
- **Redshift:** the real Redshift DDL path and the rename-clears-password risk need
  a real Redshift account or a stand-in that models it.
- **Database access and access assistant on Redshift:** not run.
- **Live it-tests:** none for CockroachDB, YugabyteDB or Redshift.
- **Environment problems (not Fox bugs):**
  - Playwright headless Chromium was missing (installed for this round).
  - Ports 5173 and 3000 were held by another project.
  - The main checkout's metadata DB rejects the e2e account (401).
  - For later waves: the `mssql` driver is not installed, and the `ibm_db`
    clidriver is missing in the main checkout. D3 and D4 will need both.
- **Still open from October, not re-checked this round:** Oracle and MongoDB
  (blocked), every manual walk, and the earlier P3 list.
