# P1 leftovers bugfix report (2026-12-19)

Fixes for the P1 items on the [2026-12-07 results page](2026-12-07-feature-and-dialect-test-results.md)
that were not in the P0 batch. The work is on branch `fix/p1-leftovers-2026-12` on main 0.3.75
(`4dc66bee`). **Nothing is committed.** The `packages/sql` and `packages/db` changes are in their
submodule working trees and are not pushed.

## Summary

- Most P1 items in the batch are fixed, each with a fail-before/pass-after A/B run by its fixer.
  Three items were not a bug or are a decision (TiDB trigger columns did not reproduce; SQL Server
  cross-schema data compare needs a decision; FileQueryModal needs a decision).
- Second pass (code review and live probes) found 9 regressions or gaps in the first pass; all are fixed.
- Verification: typecheck, 706 unit files / 9,060 unit tests, lint and lint:security clean, test-ids
  unchanged, e2e fresh-install groups pass, and live probes show 0 failures.

## Completed changes

Files, by package. `packages/sql` and `packages/db` are changed in their submodule working trees.
`packages/db-db2` has no change in this batch (its Db2 code is in `packages/sql`).

| Package | Files (modified unless marked new) |
|---|---|
| `packages/sql` | `src/modules/dialect/sql-dialect.interface.ts`, `src/modules/migrations/sql-generator.module.ts` (+ `.test.ts`, `cross-dialect-edge-cases.test.ts`), `src/modules/sql-text/sql-splitter.ts`, `src/modules/sql-text/implicit-commit.ts`, `src/providers/DIALECTS.md`, `src/providers/db2/db2.sql-dialect.ts`, `src/providers/mysql/mysql.sql-dialect.ts`, `src/providers/oracle/oracle.sql-dialect.ts`, `src/providers/sqlLite/sqlite.sql-dialect.ts`, `src/providers/sqlServer/sqlserver.sql-dialect.ts`; new `src/modules/migrations/sql-generator.convergence.test.ts`, `src/modules/sql-text/sql-splitter.safe-mode-gaps.test.ts` |
| `packages/db` | `src/cores/connection-factory.ts`; `src/providers/duckDb/duckdb.adapter.ts` (+ `.test.ts`), `src/providers/mysql/mysql.adapter.ts` (+ `.test.ts`), `src/providers/oracle/oracle.adapter.ts` (+ `.test.ts`), `src/providers/oracle/oracle.provider.ts`, `src/providers/postgres/postgres.adapter.ts` (+ `.test.ts`), `src/providers/redshift/redshift.adapter.ts`, `src/providers/sqlLite/sqlLite.adapter.ts`, `src/providers/sqlLite/sqlLite.provider.ts`, `src/providers/sqlServer/sqlserver.adapter.ts` (+ `.test.ts`); new `src/cores/affected-rows.ts` (+ `.test.ts`), `src/providers/oracle/oracle.provider.test.ts`, `src/providers/sqlLite/sqlLite.provider.round-trip.test.ts` |
| `packages/features` | `src/modules/lokee-weave/revert-sql.ts` (+ `.test.ts`), `src/modules/utilities/session-locks.ts` (+ `.test.ts`), `src/providers/duckDb/duckdb.backup.ts` |
| `packages/server` | Data migrate: `src/features/data-migrate/data-migrate-execute.ts` (+ `.test.ts`), `data-migrate.routes.ts` (+ `.test.ts`); new `src/features/data-migrate/sequence-resync.ts` (+ `sequence-resync.test.ts`). Migration: `src/features/migration/migration.routes.ts`. History: `src/features/history/lokee-weave.service.ts`. Utilities: `src/features/access/top-sql.service.ts` (+ `.test.ts`). Backup: `src/features/backup/backup-live.test.ts`. SQL editor: `src/features/sql-editor/sql-execute.service.ts` (+ `.test.ts`). Workflow: `src/features/workflow/foxschema-bridge.service.ts` (+ `.test.ts`) |
| `packages/shared` | `src/permissions.ts` |
| `apps/web` | Compare: `frontend/features/compare/state/syncHelpers.ts`, `useSyncStore.ts`; new `syncIndexSelection.test.ts`. SQL editor: `components/DataMigrateBar.tsx` (+ `.test.tsx`), `PeekRowEditor.tsx`, `ResultsPanel.tsx`, `SqlEditorView.tsx`, `WriteConfirmDialog.tsx`, `usePeekGridCrud.tsx`; `api/dataMigrateApi.ts`; `lib/dataMigratePlans.ts` (+ `.test.ts`), `lib/peekRowValidation.ts` (+ `.test.ts`), `lib/resultDataDiff.ts` (+ `.test.ts`), `lib/resultValueKey.ts` (+ `.test.ts`), `lib/rowDml.ts` (+ `.test.ts`), `state/sqlEditorTabLogic.ts`, `state/useSqlEditorStore.ts` (+ `.transaction.test.ts`); new `lib/dataComparePair.ts` (+ `.test.ts`), `components/PeekRowEditor.oracleDates.test.tsx`, `components/ResultsPanel.compareDirection.test.tsx`, `components/ResultsPanel.runError.test.tsx`, `state/useSqlEditorStore.rateLimit.test.ts`, `state/useSqlEditorStore.safeMode.test.ts`. Utilities: `components/IndexManagementModal.tsx`; new `components/IndexManagementModal.defragConfirm.test.tsx`. Shared: `frontend/shared/lib/sql-splitter.ts` |
| `apps/cli` | `src/commands/migrate.ts`, `src/commands/snapshot.ts`, `src/tui/data/useMigrate.ts`, `src/commands/__tests__/snapshot.test.ts` |
| `apps/e2e` | `src/generated/test-ids.ts`, `src/tests/redis-editor.test.ts`, `src/tests/sql-editor-sqlite.test.ts` |
| docs | `docs/guides/DEPLOYMENT.md`, `docs/guides/user-guide.md`, `docs/guides/workflow.md`, `docs/testing/TEST_IDS.md` |

Not for the commit: untracked stray files at the repo root (`.playwright-mcp/`,
`walk-pg-01-test-conn.png`, `walk-pg-network-tab0.txt`, `walk-pg-results.yml`,
`walk-pg-revert-dialog.yml`). They are from manual walks.

## Per-item table

"A/B test" lists the test file(s) for the item, taken from the diff. Each fixer ran them
fail-before / pass-after (fix reverted, tests fail, fix restored, tests pass).

| Item | Root cause | Fix | Where | A/B test |
|---|---|---|---|---|
| Sequence START difference emitted `RESTART WITH` | RESTART WITH reset live sequences; never converged | `START WITH` only when the starts differ. SQL Server, Db2 and Oracle get a review note | `packages/sql` `sql-generator.module.ts`, `oracle.sql-dialect.ts`, `sqlserver.sql-dialect.ts` | `sql-generator.convergence.test.ts`; `sql-generator.module.test.ts` |
| MySQL-family FK-backing index dropped first (error 1553) | The generator dropped an index before creating its replacement; on the MySQL family an FK must always have an index starting with its columns, so the DROP failed with 1553 and the run stopped half-applied | One `ALTER TABLE … DROP INDEX x, ADD INDEX x (…)` on MySQL/MariaDB; temporary index on TiDB; only-cover index kept with a review note. FKs are never touched | `packages/sql` `mysql.sql-dialect.ts`, `sql-generator.module.ts` | `sql-generator.convergence.test.ts`; `cross-dialect-edge-cases.test.ts` |
| Type change dropped DEFAULT (MySQL family) | Default not restated by `MODIFY` | `MODIFY` restates the default | `packages/sql` `mysql.sql-dialect.ts` | `sql-generator.module.test.ts` |
| SQL Server 5074 on type change with default | Error 5074 on `ALTER COLUMN` with a default constraint | Default constraint dropped before and restored after `ALTER COLUMN`; not restored when a new default follows; per-statement T-SQL variable names (no duplicate `DECLARE`) | `packages/sql` `sqlserver.sql-dialect.ts` | `sql-generator.convergence.test.ts`; `sql-generator.module.test.ts` |
| Oracle identity, CHAR semantics, NVARCHAR2 | Provider did not read identity BY DEFAULT, CHAR semantics or NVARCHAR2 | Provider reads `ALL_TAB_IDENTITY_COLS`; reads `CHAR_LENGTH` / `CHAR_USED` | `packages/db` `oracle.provider.ts` (+ new `oracle.provider.test.ts`); `packages/sql` `oracle.sql-dialect.ts` | `oracle.provider.test.ts`; `oracle.adapter.test.ts` |
| Oracle and Db2 quoted lowercase names lost case | Lowercase quoted names lost case | `ident()` quotes when the source is the same engine; unknown source folds. `generateObjectDdl` requires a dialect; the workflow bridge and Lokee revert pass dialects | `packages/sql` `sql-dialect.interface.ts`, `oracle.sql-dialect.ts`, `db2.sql-dialect.ts`; `packages/server` `foxschema-bridge.service.ts`; `packages/features` `revert-sql.ts` | `foxschema-bridge.service.test.ts`; `revert-sql.test.ts`; `sql-generator.module.test.ts` |
| ClickHouse dropped DEFAULTs | Defaults dropped for ClickHouse | Defaults kept. Cross-dialect, only literal defaults travel; anything else gets a review note | `packages/sql` `sql-generator.module.ts`; `cross-dialect-edge-cases.test.ts` | `cross-dialect-edge-cases.test.ts` |
| SQLite autoindex emitted as `CREATE UNIQUE INDEX` | SQLite autoindex emitted as `CREATE UNIQUE INDEX` | Inline `UNIQUE`. Other named unique constraints stay `CREATE UNIQUE INDEX`. Function defaults parenthesised | `packages/sql` `sqlite.sql-dialect.ts`; `packages/db` `sqlLite.provider.ts` | `sqlLite.provider.round-trip.test.ts` |
| Unticked table's index changes still ran | Unticked table's index changes still ran | Unticking clears its index opt-ins. Index-only deploy only for UNCHANGED (rename) tables. Decision taken by the orchestrator: unticked means nothing runs | `apps/web` `compare/state/syncHelpers.ts`, `useSyncStore.ts` | `syncIndexSelection.test.ts` |
| Safe mode: INSERT and UPSERT not confirmed | Documented rule: INSERT and UPSERT not confirmed | INSERT and UPSERT now confirm. **Reverses the old documented rule (decision)**; `docs/guides/user-guide.md` updated | `packages/sql` `sql-splitter.ts`; `apps/web` `sql-splitter.ts`, `WriteConfirmDialog.tsx` | `sql-splitter.safe-mode-gaps.test.ts`; `useSqlEditorStore.safeMode.test.ts` |
| Safe mode: MariaDB `SET STATEMENT … FOR` not priced | `SET STATEMENT … FOR` not priced | Priced and confirmed by the inner statement | `packages/sql` `sql-splitter.ts` | `sql-splitter.safe-mode-gaps.test.ts` |
| Safe mode: KILL, DENY, CANCEL and other session or server statements not confirmed | Not confirmed in Safe mode | These statements confirm | `packages/sql` `sql-splitter.ts`, `implicit-commit.ts` | `sql-splitter.safe-mode-gaps.test.ts` |
| Executable comments silently stripped | `/*!`, `/*M!` and `/*T!` were removed by the splitter | Kept as statements only where the destination runs them. The editor passes the tab's dialects | `packages/sql` `sql-splitter.ts`; `apps/web` `sql-splitter.ts`, `useSqlEditorStore.ts`, `sqlEditorTabLogic.ts` | `sql-splitter.safe-mode-gaps.test.ts` |
| Per-row Index Defragment not confirmed | No confirm on the per-row action | Confirms | `apps/web` `IndexManagementModal.tsx` | `IndexManagementModal.defragConfirm.test.tsx` |
| Side-effect SELECTs not confirmed | Side-effect SELECTs not confirmed | Confirms | `packages/sql` `sql-splitter.ts`; `apps/web` `useSqlEditorStore.ts` | `useSqlEditorStore.safeMode.test.ts` |
| HTTP 429 stopped the run and dropped results | A 429 stopped the run and results were lost | 429 stops the run and keeps results. The results panel shows each statement's grid, and the error only where a grid is missing | `apps/web` `useSqlEditorStore.ts`, `ResultsPanel.tsx`, `ResultsPanel.runError.test.tsx` | `useSqlEditorStore.rateLimit.test.ts`; `ResultsPanel.runError.test.tsx` |
| SQL Server no-recordset statements returned 500 | No-recordset statements returned 500 | Returns an empty result | `packages/db` `sqlserver.adapter.ts` | `sqlserver.adapter.test.ts` |
| TiDB Top-SQL 500 (no `SUM_AFFECTED_ROWS`) | Top-SQL 500 (no `SUM_AFFECTED_ROWS`) | Uses AVG × EXEC_COUNT | `packages/server` `top-sql.service.ts` | `top-sql.service.test.ts` |
| Db2 Session Locks 500 | Session Locks 500 | Uses `SYSIBMADM.MON_LOCKWAITS` | `packages/features` `session-locks.ts` | `session-locks.test.ts` |
| DuckDB backup failed on default install | Backup failed on default install | Creates the configured folder | `packages/features` `duckdb.backup.ts`; `packages/db` `duckdb.adapter.ts` | `backup-live.test.ts`; `duckdb.adapter.test.ts` |
| rowCount 0 for DML (O2) | rowCount 0 for DML (O2) | Real counts on PostgreSQL family, mysql2, SQL Server (the statement's own count, not triggers or `DECLARE`), Oracle and SQLite. Not Db2, DuckDB, ClickHouse, Redis or MongoDB | `packages/db` `affected-rows.ts` (new), `postgres.adapter.ts`, `mysql.adapter.ts`, `sqlserver.adapter.ts`, `oracle.adapter.ts`, `sqLite.adapter.ts` | `affected-rows.test.ts`; `postgres.adapter.test.ts`; `mysql.adapter.test.ts`; `sqlserver.adapter.test.ts`; `oracle.adapter.test.ts` |
| DATE and DATETIME shifted by server time zone | DATE and DATETIME shifted by server time zone | Zoneless temporals read as text on PostgreSQL family and Redshift, mysql2, SQL Server and Oracle. Oracle session NLS is **not** changed. Fox's writes use `TO_DATE` / `TO_TIMESTAMP` (grid Save, Data Peek, data migrate, Restore, preview). Row form accepts Oracle DATE with time | `packages/db` `postgres.adapter.ts`, `redshift.adapter.ts`, `mysql.adapter.ts`, `sqlserver.adapter.ts`, `oracle.adapter.ts`; `apps/web` `rowDml.ts`, `peekRowValidation.ts`, `PeekRowEditor.tsx` | `PeekRowEditor.oracleDates.test.tsx`; `rowDml.test.ts`; `peekRowValidation.test.ts`; `postgres.adapter.test.ts` |
| Delete pre-ticked or re-ticked after Apply; direction reversed | Delete pre-ticked or re-ticked after Apply; direction reversed | Delete off by default. The choice survives Apply. Direction follows Compare Schema's source and target | `apps/web` `DataMigrateBar.tsx`, `dataComparePair.ts` (new), `dataMigratePlans.ts`, `ResultsPanel.tsx` | `DataMigrateBar.test.tsx`; `dataComparePair.test.ts`; `ResultsPanel.compareDirection.test.tsx`; `dataMigratePlans.test.ts` |
| PostgreSQL and CockroachDB sequences not advanced after explicit ids | Sequences not advanced after explicit ids | `sequence-resync.ts` runs after commit and never moves a sequence back | `packages/server` `data-migrate-execute.ts`, `sequence-resync.ts` (new) | `sequence-resync.test.ts`; `data-migrate-execute.test.ts` |
| ClickHouse data migrate refused | ClickHouse data migrate refused | Add-only plan for ClickHouse | `apps/web` `dataMigratePlans.ts`; `packages/server` `data-migrate.routes.ts` | `dataMigratePlans.test.ts`; `data-migrate.routes.test.ts` |
| Redis destination: false column check, refusals after the confirm | Redis destination false column check; refusals after the confirm | Checks run before confirm. Redis and Mongo skip the column check | `packages/server` `data-migrate.routes.ts`, `data-migrate-execute.ts` | `data-migrate.routes.test.ts`; `data-migrate-execute.test.ts` |
| Temporals compared as text in data compare | Temporals not compared by value | Compared by value | `apps/web` `resultValueKey.ts`, `resultDataDiff.ts` | `resultValueKey.test.ts`; `resultDataDiff.test.ts` |
| TiDB "Skip trigger cols" overwrote DEFAULTs | Reported | **Did not reproduce.** No change | — | — |
| SQL Server data compare cannot run | Two connections to two schemas in one database run the same unqualified `SELECT`. SQL Server has no session schema. **Not a data-migrate bug** | No change. **Decision needed**: qualify unqualified names with the connection's schema on dialects without a session schema | — | — |
| Utilities adding editor destinations | Utilities added editor destinations | Already fixed in 0.3.69–0.3.75: TopSql, DatabaseAccess, Backup and TypeDrop no longer call `ensureConnectionSelected`. `FileQueryModal` still replaces the tab's destinations with the imported file (decision needed). No change | — | — |

## Second pass (code review and verification)

The reviewer and the live probes found these problems in the first pass. Each was fixed and A/B tested:

- **FK drop and re-add lost `ON DELETE` and the parent schema** (blocking). The first pass dropped
  and re-added FKs. The fix never touches FKs.
- **Dates as text broke cross-dialect data compare.** Fixed.
- **Oracle session NLS change broke user SQL literals.** The first pass changed the session NLS.
  The fix does not change it; Fox's writes use `TO_DATE` / `TO_TIMESTAMP`.
- **SQLite named UNIQUE constraint dropped.** Fixed.
- **Lowercase quoting when the source dialect was missing** (workflow bridge, snapshot DDL
  defaulting to db2). Fixed.
- **ClickHouse cross-dialect defaults (`nextval`).** Only literal defaults travel. Fixed.
- **SQL Server old-default restore and duplicate `DECLARE`.** Fixed.
- **Sequence resync moved a never-used sequence back.** The resync never moves a sequence back. Fixed.
- **Executable comments sent to engines that do not run them.** Fixed.
- **Lokee revert case.** Fixed.

## Verification

| Check | Result |
|---|---|
| Typecheck (`npm run typecheck`) | Pass |
| Unit tests (`npx vitest run`) | 706 files, 9,060 tests pass |
| Lint and lint:security | Clean |
| test-ids | No change |
| e2e fresh install: smoke | 11/11 |
| e2e dialects: postgres, mysql, mariadb, tidb, sqlserver, oracle, db2, cockroachdb | 11/11 each |
| e2e dialects: sqlite, clickhouse, duckdb | 6 passed, 5 deliberate skips |
| e2e execute-gate | 3/3 |
| e2e compare-flow | 11/11 |
| e2e SQL editor group | 86 passed, 33 skipped (no Redis or MongoDB containers) |
| e2e utilities sqlserver | 6/6 |
| e2e utilities oracle | 6/6 |
| e2e SQLite history | 6/6 |
| e2e revert | 4/4 |
| e2e revert-edges | 10/10 |
| e2e force-migrate | 4/4 |
| Password hits in logs | 0 |
| Live probes (verify9) | 0 failures |

Live probes covered: Oracle default NLS kept; `'01-JAN-24'` works; `TO_DATE` / `TO_TIMESTAMP`
grid updates match; SQL Server temporals read as text; SQL Server grid updates match; SQL Server
trigger UPDATE reports 2 rows, not 5; SQL Server `DECLARE` count 0; MySQL, MariaDB and TiDB keep
`ON DELETE CASCADE` after an index change, and re-compare shows UNCHANGED.

Earlier run (verify8) also passed utilities on 8 light engines, backup-commands, and probes for
rowCount, dates, TiDB Top-SQL 200 and DuckDB backup folder creation.

Logs: `/private/tmp/claude-501/s/205918529546/scratchpad/verify8` and `verify9`.

## Decisions taken / needed

Decisions taken:

- Unticked table means nothing runs (index-only deploy only for UNCHANGED rename tables).
- INSERT and UPSERT confirm in Safe mode (reverses the old documented rule). Kept as the defect list asked.

Decisions needed:

- **INSERT confirm:** keep as the defect list asked, or revert to the old rule.
- **Data Peek "Add row"** still skips Safe mode.
- **FileQueryModal** replaces editor destinations (already the behaviour; confirm it is wanted).
- **SQL Server data compare across schemas:** qualify unqualified names with the connection's schema on dialects without a session schema.
- **MariaDB default-cache sequence jumps** on any `ALTER SEQUENCE`.
- **Oracle sequence START** is read from `MIN_VALUE` (no start column in the catalog).
- **Request limit vs per-statement requests:** batch statements, or raise the 60/min limit.

## Open items

- Oracle TIMESTAMP microseconds floored to milliseconds by the thin driver (documented).
- SQL Server datetime text depends on DATEFORMAT `mdy`.
- Db2 rowCount is not fixed (not in the real-count list).
- One-time phantom diffs in Lokee history (SQLite parenthesised defaults, Oracle CHAR types) for
  versions stored before this change.
- Remaining P1s from the 2026-12-07 page, not in this batch: column rename as ADD+DROP; exported
  script DELIMITER, GO and `/`; computed columns; MariaDB CHECK and system-versioned tables; TiDB
  AUTO_RANDOM and NONCLUSTERED; Oracle packages; Db2 MQT; Oracle PL/SQL split; DuckDB index and
  ADD COLUMN; revert issues; CockroachDB account SQL; MongoDB schema provider; YugabyteDB lock tree;
  pinned session after reload; SQL Server paging (TOP / GO).
- Build Gate is red on main (CI only). The user said not to act on it now.

## Next steps

1. Land the engine packages first: `packages/sql` and `packages/db` PRs in their repos.
   Then open the Fox PR with the pointer bumps for both submodules.
2. Decide the items under "Decisions needed", starting with INSERT confirm and SQL Server
   cross-schema data compare.
3. Keep the stray root files (`.playwright-mcp/`, `walk-pg-*`) out of the commit.
4. Work the remaining P1 list in a later batch.
