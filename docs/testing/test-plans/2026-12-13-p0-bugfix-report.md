# P0 bugfix report (2026-12-13)

Fixes for the 17 P0 defects logged in the test-and-fix round of
[2026-12-07 results](2026-12-07-feature-and-dialect-test-results.md). Fifteen came from
the manual walks (P0-1 to P0-15). Two came from the 2026-12-12 security audit (P0-16,
P0-17). The fixes are in the working tree of branch `claude/genmini-testing-seeding-dbb6ce`
on top of main `711da870`. **Nothing is committed.** The engine-package changes are not
pushed to their repos either.

## Summary

- All 17 P0s have a fix and an A/B test (fails on the old code, passes with the fix).
  A second pass fixed the blockers and should-fix items from code review and verification.
- Final verification: typecheck and 8,612 unit tests pass; lint and lint:security are clean;
  test-ids check is clean; e2e passes on PostgreSQL, MySQL, SQL Server (11/11 incl. migration),
  CockroachDB and Oracle; live API checks pass for the transaction, safety-gate and
  Skip-failures paths.
- Blocking before merge: the engine changes must land in `tedious-code/foxschema-{sql,db,db-db2}`
  first, then the submodule pointers are bumped here. The branch is also not rebased on
  current main (0.3.67), so expect conflicts in the sql-editor and utilities web files.

## Completed changes

Files, by package. Engine packages are changed in their submodule working trees.

| Package | Files (modified unless marked new) |
|---|---|
| `packages/sql` | `src/modules/migrations/sql-generator.module.ts`, `src/modules/sql-text/sql-splitter.ts`, `src/modules/query-subset/query-subset.ts`, `src/providers/clickHouse/clickhouse.sql-dialect.ts`, `src/providers/oracle/oracle.sql-dialect.ts`, `src/interfaces/migration.types.ts`, `src/index.ts`, `api/exports.txt`, `src/providers/DIALECTS.md`; new `src/modules/sql-text/implicit-commit.ts`, `src/modules/sql-text/tsql-batch.ts` |
| `packages/db` | `src/cores/connection-factory.ts`, `src/modules/migration.module.ts`, `src/modules/dialect-transaction-support.ts`, `src/providers/mysql/mysql.adapter.ts`, `src/providers/mysql/mysql.provider.ts`, `src/providers/oracle/oracle.adapter.ts`, `src/providers/postgres/postgres.adapter.ts`, `src/providers/redshift/redshift.adapter.ts`, `src/providers/sqlServer/sqlserver.adapter.ts`, `src/providers/sqlLite/sqlLite.adapter.ts`, `src/providers/sqlLite/sqlLite.provider.ts`, `src/providers/duckDb/duckdb.adapter.ts`, `src/providers/mongodb/mongodb.adapter.ts`; new `src/providers/mysql/mysql.adapter.test.ts`, `src/providers/oracle/oracle.adapter.test.ts`, `src/providers/sqlLite/sqlLite.provider.test.ts`, `src/providers/tiDb/tidb.provider.test.ts` (and related `*.test.ts`) |
| `packages/db-db2` | `src/db2.adapter.ts`; new `src/db2.adapter.test.ts` |
| `packages/features` | `src/modules/capabilities/dialect-features.ts`, `src/modules/utilities/sql-trace.ts`, `src/providers/cockroachDb/cockroachdb.column-change.ts`, `src/providers/postgres/postgres.column-change.ts` |
| `packages/server` | `src/features/sql-editor/editor.routes.ts`, `src/features/sql-editor/sql-execute.service.ts`, `src/features/sql-editor/sql-page-wrap.service.ts`, `src/features/sql-editor/code-cell-query.service.ts`, `src/features/migration/migration.routes.ts`, `src/features/history/history.routes.ts`, `src/features/data-migrate/data-migrate.routes.ts`, `src/features/data-migrate/identity-session.ts`, `src/features/workflow/runtime/sandbox-client.ts`; new `src/features/sql-editor/editor-session.service.ts` |
| `packages/workflow-engine` | `src/pipes/db/sql.ts`, `src/pipes/db/shared-handle-gate.ts` (new) |
| `apps/web` | sql-editor (`state/useSqlEditorStore.ts`, `state/recentQueries.ts`, `lib/rowDml.ts`, `lib/statementBadges.ts`, `lib/dataMigratePlans.ts`, `components/WriteConfirmDialog.tsx`, `components/DataGrid.tsx`, `components/usePeekGridCrud.tsx`, `components/TransactionModeLabel.tsx` (new), `components/TabSessionBadge.tsx` (new), `lib/editorSession.ts` (new), `lib/oneTransaction.ts` (new)); compare (`components/MigrationProgressPanel.tsx`, `state/useSyncStore.ts`); access (`components/UserManagement.tsx`, `components/AccessPermissionPanel.tsx`); utilities (`lib/stepTransaction.ts`, `components/ColumnChangePanel.tsx`, `components/TopSqlProfilerModal.tsx`, and other utilities panels); `shared/lib/tablePreview.ts`; `shared/api/sqlApi.ts` |
| `apps/cli` | `src/commands/migrate.ts`, `src/tui/data/useMigrate.ts` |
| docs and e2e | `apps/e2e/src/pages/SqlEditorPage.ts`, `apps/e2e/src/generated/test-ids.ts`, `docs/testing/TEST_IDS.md`, `docs/guides/user-guide.md`, `docker/init/db2/01_seed.sql` |

## Per-P0 fixes

Each row: root cause, fix, where, and the A/B test. The A/B file is the test added or
changed for that P0.

| P0 | Root cause | Fix | Where | A/B test |
|---|---|---|---|---|
| P0-1 | Oracle `query()` ran without autoCommit and the connection was closed, so writes rolled back | Autocommit outside adapter transactions | `packages/db/src/providers/oracle/oracle.adapter.ts` | `oracle.adapter.test.ts` |
| P0-2 | MySQL-family view bodies kept the source schema, including backticked names | View bodies requalified to the target; literals untouched. Compare still hides it (see open items) | `packages/sql/src/modules/migrations/sql-generator.module.ts` | `sql-generator.module.test.ts` |
| P0-3 | `keepCommentCommented` backstop commented out catalog definitions with leading `--` | `definitionStatement` exemption | `packages/sql/src/modules/migrations/sql-generator.module.ts`, `packages/sql/src/modules/sql-text/sql-splitter.ts` | `sql-generator.module.test.ts` |
| P0-4 | TiDB `NON_UNIQUE` is returned as VARCHAR, so `0` was read as true | `Number()` on the value | `packages/db/src/providers/tiDb/` (tidb provider) | `tidb.provider.test.ts` |
| P0-5 | One-transaction batches with implicitly committing statements ran and committed early | Refused before running. CockroachDB `autocommit_before_ddl` left on deliberately (pooled connections) | `packages/sql/src/modules/sql-text/implicit-commit.ts` (new); `packages/server/src/features/sql-editor/editor.routes.ts` (`oneTransactionRefusal`); `apps/web/.../components/TransactionModeLabel.tsx` (new) | `implicit-commit.test.ts`; `dialect-transaction-support.test.ts`; `sql-execute-gate.test.ts` |
| P0-6 | `rolledBack` was set even after statements committed (Db2 `REORG` via `ADMIN_CMD`) | `rolledBack` only when nothing committed; `committedSteps` listed; comment-only steps report "Nothing ran" | `packages/db/src/modules/migration.module.ts`; `apps/web/.../compare/components/MigrationProgressPanel.tsx` | `migration.module.test.ts`; `MigrationProgressPanel.test.tsx` (new) |
| P0-7 | "Open in SQL Editor" put the substituted password in SQL; recent queries stored it in localStorage | Password kept as `<password>` in the editor; recent queries redacted (`redactSqlText`) | `apps/web/.../access/components/UserManagement.tsx`; `apps/web/.../sql-editor/state/recentQueries.ts` | `UserManagement.openSql.test.tsx` (new); `recentQueries.test.ts` |
| P0-8 | Ticking a connection in a new tab added a destination to existing tabs; Utilities added destinations | Per-tab destinations by default (store v9 migration); Utilities no longer add destinations; `openSqlInNewTab` | `apps/web/.../sql-editor/state/useSqlEditorStore.ts` | `useSqlEditorStore.destinations.test.ts` (new) |
| P0-9 | Editor transactions were returned to the shared pool or hopped between sessions | Editor sessions: one dedicated connection per tab and destination while a transaction or session setting exists (lazy pin, cap 20 per database via `FOX_EDITOR_MAX_SESSIONS_PER_DATABASE`), lost-transaction detection. Adapters destroy or close connections released mid-transaction (pg, redshift, mysql, mssql, db2, sqlite, duckdb). Web sends per-page session ids, shows a badge, releases on close and unload | `packages/server/src/features/sql-editor/editor-session.service.ts` (new); adapters listed above; `apps/web/.../lib/editorSession.ts` (new) | `editor-session.test.ts` (new); `editorSession.test.ts` (new); `useSqlEditorStore.session.test.ts` (new) |
| P0-10 | Revert dropped parents before children and lost FK constraints on Oracle; errors were not shown | Cross-phase drop order; Oracle `DROP ... CASCADE CONSTRAINTS`; revert errors shown | `packages/sql/src/modules/migrations/sql-generator.module.ts`; `packages/features/src/modules/lokee-weave/` (revert SQL); `apps/web/.../lokee-weave/components/VersionCompareModal.tsx` | `sql-generator.drop-order.test.ts` (new); `revert-sql.drop-order.test.ts` (new); `VersionCompareModal.revertError.test.tsx` (new) |
| P0-11 | "Skip failures" ran destructive steps after failed ALTERs; SQLite views on missing columns broke snapshots | Plan order kept; destructive steps gated once anything failed; dependents skipped; partial outcome (`PARTIAL_SUCCESS`); SQLite broken view tolerated | `packages/db/src/modules/migration.module.ts`; `packages/db/src/providers/sqlLite/sqlLite.provider.ts` | `migration.module.test.ts`; `sqlLite.provider.test.ts` (new) |
| P0-12 | ClickHouse confirm text said writes would be rejected, then ran them | Confirm text corrected; row-editing reason corrected | `apps/web/.../sql-editor/components/WriteConfirmDialog.tsx` | `WriteConfirmDialog.clickhouse.test.tsx` (new) |
| P0-13 | ClickHouse Nullable to non-Nullable left a stuck mutation | Becomes a review note; Nullable kept on type changes | `packages/sql/src/providers/clickHouse/clickhouse.sql-dialect.ts` | `clickhouse.sql-dialect.test.ts` |
| P0-14 | Grid CRUD, Data Peek and data migrate SQL used unqualified table names | Schema-qualified SQL | `apps/web/.../sql-editor/components/usePeekGridCrud.tsx`; `apps/web/.../sql-editor/lib/rowDml.ts` | `usePeekGridCrud.schemaQualified.test.tsx` (new); `rowDml.schemaQualified.test.ts` (new) |
| P0-15 | MongoDB `$`-prefixed field names and object bind params became filters that match every document; Redis accepted non-scalars | `$` field names refused everywhere; object and array values refused in filters (allowed as stored documents unless they contain `$` keys); Redis refuses non-scalars | `packages/db/src/providers/mongodb/mongodb.adapter.ts`; `packages/sql/src/modules/query-subset/query-subset.ts` | `mongodb.adapter.test.ts`; `query-subset.test.ts`; `redis.adapter.test.ts` |
| P0-16 | T-SQL statements without `;` were classified as reads (`SELECT 1 DROP TABLE dbo.t`) | `tsql-batch.ts` classifies them; page wrap refuses multi-statement input | `packages/sql/src/modules/sql-text/tsql-batch.ts` (new); `packages/server/src/features/sql-editor/sql-page-wrap.service.ts` | `sql-splitter.hidden-writes.test.ts` (new); `sql-page-wrap.service.test.ts` |
| P0-17 | `EXPLAIN ANALYSE`, option-list and `DESC ANALYZE` variants were classified as reads and ran the inner write | Classified as executing | `packages/sql/src/modules/sql-text/sql-splitter.ts` | `sql-splitter.hidden-writes.test.ts` (new); `sql-page-wrap.service.test.ts` |

## Second pass (code review and verification)

Blocking items, all fixed:

- B1 MySQL dedicated connection had no `error` listener. An idle editor session killed by
  `KILL` or `wait_timeout` crashed the API. Fixed with a client error guard, plus a test.
- B2 Oracle `SET TRANSACTION` that failed left the adapter in non-autocommit while the
  tracker said no transaction. Adapter flag now flips only after success.
- B3 Skip-failures reordering broke plans (a DROP COLUMN moved after a view that needs the
  new column; DROP TABLE moved after a parent ALTER, MySQL error 3780). Plan order is kept;
  destructive steps are gated, not moved. Tests cover both shapes and the original SQLite
  and DuckDB shapes.
- B4 Utilities Column Change "Switch over" on CockroachDB was always refused (BEGIN/COMMIT
  sent as a transaction). Fixed with `oneTransactionVerdict`; test added.
- R1 SQL Server dedicated-session false "connection lost": the mssql test connection counted
  as a second connect. Fixed; the dialect migration and SQL Server editor sessions pass again.
- R2 SQL Server `BEGIN TRAN` through `sp_executesql` failed. Transaction control now uses
  `request.batch()`.

Should-fix items, all fixed: implicit-commit false refusals (Oracle `ALTER SESSION`,
`LOCK TABLE`, MySQL `CREATE TEMPORARY TABLE`); `isPageableStatement` now gets the dialect;
session sweep is single in-flight and not awaited; caps on pinned connections; PostgreSQL-family
schema case in table preview; duplicated tabs and windows no longer share a session id; Oracle
`COMMIT`/`ROLLBACK` with nothing open returns a notice; redaction false positives; Db2 seed
drop list; a `surfaces.guard` test that was red on main.

Nits from review were fixed, except as listed under open items.

## Verification

| Check | Result |
|---|---|
| Typecheck (`npm run typecheck`) | Pass |
| Unit tests (`npx vitest run`) | 8,612 pass |
| Lint and lint:security | Clean |
| test-ids | Clean |
| e2e dialects: PostgreSQL, MySQL, SQL Server (11/11 incl. migration), CockroachDB, Oracle | Pass |
| e2e compare-flow, execute-gate, sql-editor group | Pass (rate-limit 429s pass when run alone) |
| e2e sqlite history, revert, revert-edges, force-migrate | Pass |
| Live: SQL Server and PG/MySQL rollback across requests | Pass |
| Live: MySQL `KILL` keeps the API up | Pass |
| Live: Oracle autocommit restored, notice shown | Pass |
| Live: Skip failures gives `PARTIAL_SUCCESS` | Pass |
| Live: CockroachDB Column Change via API | Pass |
| Live: MongoDB bypass refused | Pass |
| Live: Viewer `SELECT 1 DROP TABLE` refused on SQL Server | Pass |
| Live: TiDB unique index kept | Pass |
| Live: Db2 `committedSteps` | Pass |
| Earlier round: db2, tidb dialects | Pass |

Logs are in the session scratchpad: `/private/tmp/claude-501/s/205918529546/scratchpad/verify2/`.

## Open items

Not fixed in this round:

- **Not done:** engine packages not pushed to their repos; submodule pointers not bumped;
  branch not rebased on main 0.3.67 (conflicts expected in sql-editor and utilities web files).
- **Security audit P1 (not fixed):** workflow SQL steps have no per-statement dml/ddl/grant
  check, and the connection grant checks workspace membership, not role; workflow
  credentials are install-global; reads do not run READ ONLY (side-effect functions such as
  `pg_terminate_backend`, `dblink_exec`, `OPENQUERY`, `UTL_HTTP`, ClickHouse `url()`/`file()`
  pass as reads); `npm audit --omit=dev` fails (dompurify via monaco-editor, minimatch).
- **Security audit P2 (not fixed):** DNS rebinding on a not-yet-set-up install can claim admin;
  inline connection details from any role allow SSRF and port scans; `COPY ... PROGRAM` and
  `LOAD DATA INFILE` classified only as dml.
- **Security audit P3 (not fixed):** `ssl` not in the re-target guard; Sessions and Locks
  probes not redacted; ambient `POSTGRES_*` login in the workflow sandbox; invite route not
  rate-limited; session cookie `Secure` only with `NODE_ENV=production`. Suspected, not
  confirmed: `EXPLAIN ("analyze")`, MySQL `DESC ANALYZE`, shared DuckDB backup folder,
  connection strings in error logs, `Password="..."` not redacted, webhook triggers without HMAC.
- **O2 (pre-existing):** `/sql/execute` reports rowCount 0 for UPDATE and INSERT that changed
  rows (PostgreSQL, Oracle, SQL Server).
- **Trade-offs (review noted):** Oracle `CASCADE CONSTRAINTS` also drops FKs of tables left out
  of a selective migration (a behaviour change; should be shown in the preview). Oracle now
  autocommits per statement, so `UPDATE` then `ROLLBACK` does nothing; the notice covers
  this, and the docs do not yet say that `SET TRANSACTION` groups statements. The pinned-connection
  cap of 20 per database can lock out a shared demo user with many tabs.
- **Compare gap:** `definition-text.ts` strips both schemas, so compare can hide view drift
  (see P0-2).
- **Not walked:** YugabyteDB and Redshift (not walked in the round); Azure SQL (blocked).
  No UI click-through of Column Change or paging.
- **P1/P2 from the 2026-12-07 results page** beyond the P0s: see that page. Examples still open
  include the sequence RESTART never converging, Db2 new indexes never emitted, TiDB Top-SQL 500,
  Db2 Session Locks 500, DuckDB backup on a default install, and MongoDB with no schema provider.
- **Test suite:** stale tests (`schema-browse.test.ts:88`, `workflow-smoke.test.ts:55`, DuckDB
  backup-live case); false passes (database-access roles test early-return); swallowed 30 s
  waits in e2e files. None fixed here.

## Next steps

1. Land the engine changes in `tedious-code/foxschema-sql`, `foxschema-db` and
   `foxschema-db-db2` first, then bump the submodule pointers in this repo.
2. Rebase on current main (0.3.67) and resolve conflicts in sql-editor and utilities web files;
   re-run typecheck, unit tests and the dialect e2e suites.
3. Commit selectively (no version bumps), then open the PR.
4. Schedule the security P1 items (workflow SQL checks, role-aware grants, READ ONLY reads,
   npm audit) as the next batch.
5. Decide on the Oracle CASCADE CONSTRAINTS preview and the compare definition-text gap.
