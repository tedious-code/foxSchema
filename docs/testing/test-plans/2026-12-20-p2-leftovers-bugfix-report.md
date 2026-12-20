# P2 leftovers bugfix report (2026-12-20)

Fixes for the P2 items on the [2026-12-07 results page](2026-12-07-feature-and-dialect-test-results.md),
plus the user's decisions of 2026-12-20. The work is on branch `fix/p2-leftovers-2026-12` on main 0.3.76
(`1f58021a`). **Nothing is committed.** The `packages/sql` and `packages/db` changes are in their
submodule working trees and are not pushed.

## Summary

- Most P2 items in the batch are fixed, each with a fail-before/pass-after A/B run by its fixer. Several
  user decisions are implemented (Safe mode, Data Peek confirm, editor batching, Oracle sequence start,
  ALTER SEQUENCE). FileQueryModal was left as is, by decision.
- Second pass (code review and verification) found 8 problems in the first pass; all are fixed, including
  one blocking Oracle `IF NOT EXISTS` error that would fail on Oracle 19c and 21c.
- Verification: typecheck, 723 unit files / 9,238 unit tests, lint and lint:security clean, test-ids
  unchanged, e2e groups and live probes pass. Open decisions and gaps are listed below.

## Completed changes

Files, by package. `packages/sql` and `packages/db` are changed in their submodule working trees
(`packages/sql` HEAD `914aab4`, `packages/db` HEAD `cfc0cb7`). `packages/db-db2` has no change.

| Package | Files (modified unless marked new) |
|---|---|
| `packages/sql` (9 modified, 3 new) | `src/modules/migrations/sql-generator.module.ts` (+ `.test.ts`); new `sql-generator.native-names.test.ts`, `sql-generator.sequence-alter.test.ts`; `src/modules/query-subset/query-subset.ts` (+ `.test.ts`); `src/modules/schema-diff/compare.module.ts` (+ `.test.ts`); `src/providers/DIALECTS.md`; `src/providers/mongodb/mongodb.settings.ts`; new `src/providers/mongodb/mongodb.settings.test.ts`; `src/providers/oracle/oracle.sql-dialect.ts` |
| `packages/db` (8 modified, 1 new) | `src/providers/cockroachDb/cockroachdb.provider.ts`; new `cockroachdb.provider.test.ts`; `src/providers/mongodb/mongodb.adapter.ts` (+ `.test.ts`); `src/providers/oracle/oracle.provider.ts` (+ `.test.ts`); `src/providers/redis/redis.adapter.ts` (+ `.test.ts`); `src/providers/redis/redis.client-double.ts` |
| `packages/features` | `src/modules/access/object-grid.ts`; new `src/modules/access/object-grid.cockroachdb.test.ts`; `src/modules/utilities/dba-utilities.test.ts`; `src/modules/utilities/index-fragmentation.ts` (+ `.test.ts`, `.types.ts`); `src/providers/cockroachDb/cockroachdb.dba-utilities.ts`; `src/providers/db2/db2.index-fragmentation.ts`; `src/providers/mariaDb/mariadb.dba-utilities.ts`; `src/providers/mysql/mysql.dba-utilities.ts`; `src/providers/postgres/postgres.access-sql.ts`; new `src/providers/postgres/postgres.access-sql.test.ts`; `src/providers/postgres/postgres.dba-utilities.ts`; `src/providers/sqlServer/sqlserver.dba-utilities.ts`; `src/providers/sqlServer/sqlserver.index-fragmentation.ts`; `src/providers/tiDb/tidb.dba-utilities.ts` |
| `packages/server` | Access: `src/features/access/index-fragmentation.service.ts` (+ `.test.ts`), `server-config.service.ts` (+ `.test.ts`), `top-sql.service.ts` (+ `.test.ts`). Connections: `src/features/connections/connection-tools.routes.ts` (+ `.test.ts`); `src/platform/connections/connection-store.service.ts` (+ `.test.ts`), `resolve.ts`; new `src/platform/connections/resolve.test.ts`. Files: `src/features/files/file-browse.ts` (+ `.test.ts`). Schema: `src/features/schema/schema.routes.ts`; new `schema-list.routes.test.ts`. SQL editor: `src/features/sql-editor/editor.routes.ts`; new `sql-execute-limit.test.ts`, `sql-execute-own-transaction.test.ts` |
| `packages/shared` | No change in this batch |
| `apps/web` | Access: `components/DbAccessPermissionSections.tsx`, `UserManagement.tsx`; new `lib/engineWording.ts` (+ `.test.ts`). Compare: `components/MigrationProgressPanel.tsx` (+ `.test.tsx`), `ObjectDetailPanel.tsx`; new `ObjectDetailPanel.browseStore.test.tsx`. Connections: `components/ConnectionModal.tsx` (+ `.test.tsx`), `CredentialManager.tsx`. Lokee: `components/VersionChangeChart.tsx` (+ `.test.tsx`). SQL editor: `components/DataPeekPanel.tsx` (+ `.test.tsx`), `PeekInsight.tsx`, `PeekRowEditor.tsx`, `ResultsPanel.tsx` (+ `.compareDirection.test.tsx`), `SqlEditor.tsx`; new `SqlEditor.dispose.test.tsx`, `usePeekGridCrud.safeMode.test.tsx`; `SqlEditorView.tsx`, `TransactionModeLabel.tsx` (+ `.test.tsx`), `usePeekGridCrud.tsx`; `lib/tableBlueprintSql.ts` (+ `.test.ts`), `lib/sql-subset-covers-migrate.test.ts`; `state/useSqlEditorStore.ts` (+ `.rateLimit.test.ts`, `.session.test.ts`, `.transaction.test.ts`); new `state/useSqlEditorStore.batching.test.ts`, `useSqlEditorStore.schemaHint.test.ts`. Utilities: `api/serverConfigApi.ts`; `components/DbaHealthScorecardModal.tsx` (+ `.test.tsx`), `IndexManagementModal.tsx`, `ServerConfigModal.tsx`, `ServerInsightsModal.tsx` (+ `.test.tsx`), `TopSqlProfilerModal.tsx` (+ `.test.tsx`); `lib/dbaHealthScorecard.ts` (+ `.test.ts`), `lib/serverConfigDiff.ts` (+ `.test.ts`). Shared: `api/authApi.ts`, `api/schemaApi.ts`, `lib/tablePreview.ts`; new `lib/tablePreview.schemaQualified.test.ts` |
| `apps/cli` | No change in this batch |
| `apps/e2e` | `src/generated/test-ids.ts`, `src/tests/workspaces.test.ts` |
| docs | `docs/guides/user-guide.md`, `docs/testing/RUNNING_E2E.md`, `docs/testing/TEST_IDS.md` |

Not for the commit: untracked stray files at the repo root (`.playwright-mcp/`,
`walk-pg-01-test-conn.png`, `walk-pg-network-tab0.txt`, `walk-pg-results.yml`,
`walk-pg-revert-dialog.yml`). They are from manual walks.

## Per-item table

"A/B test" lists the test file(s) for the item, taken from the diff. Each fixer ran them
fail-before / pass-after (fix reverted, tests fail, fix restored, tests pass). Cells left as "—"
have no test file in the diff that maps to the item by name. File names in the "Where" column are matched from the diff by name, not from the fixers' notes, so check them against the commit before landing.

| Item | Fix | Where | A/B test |
|---|---|---|---|
| Server Config false non-defaults (CockroachDB units) | Unit-aware compare | `serverConfigDiff.ts`, `cockroachdb.dba-utilities.ts` | `serverConfigDiff.test.ts` |
| Server Config false non-defaults (MySQL, MariaDB, TiDB) | Defaults read from `performance_schema.variables_info` / `SYSTEM_VARIABLES` / `variables_info`; MySQL 8.4 built-in defaults table, so a runtime SET to the built-in value is not flagged. MySQL false flags fixed in second pass | `mysql.dba-utilities.ts`, `mariadb.dba-utilities.ts`, `tidb.dba-utilities.ts`, `server-config.service.ts`, `ServerConfigModal.tsx` | `server-config.service.test.ts`; `serverConfigDiff.test.ts` |
| Environment Drift noise | Unit-aware compare; "Connection-specific" rows for `search_path`, session ids and similar | `serverConfigDiff.ts`, `ServerConfigModal.tsx` | `serverConfigDiff.test.ts` |
| MySQL-family / PostgreSQL pool and system figures mislabelled; TiDB empty | Labels fixed; TiDB reads PROCESSLIST | `mysql.dba-utilities.ts`, `postgres.dba-utilities.ts`, `tidb.dba-utilities.ts`, `ServerInsightsModal.tsx` | `ServerInsightsModal.test.tsx` |
| MariaDB Top-SQL hint when performance_schema is off | Hint shown | `TopSqlProfilerModal.tsx`, `top-sql.service.ts` | `TopSqlProfilerModal.test.tsx`; `top-sql.service.test.ts` |
| Idle-in-transaction on MySQL, MariaDB, TiDB, SQL Server | Reads INNODB_TRX (MySQL/MariaDB), TIDB_TRX (TiDB), open_transaction_count (SQL Server) | `mysql.dba-utilities.ts`, `mariadb.dba-utilities.ts`, `tidb.dba-utilities.ts`, `sqlserver.dba-utilities.ts` | — |
| Index fragmentation on unknown table returned 500 | Returns 404; SQL Server pins object_id | `index-fragmentation.service.ts`, `sqlserver.index-fragmentation.ts`, `index-fragmentation.ts` | `index-fragmentation.service.test.ts`; `index-fragmentation.test.ts` |
| Db2 unanalysed index shown as a value | "Not analysed (run RUNSTATS)" | `db2.index-fragmentation.ts`, `IndexManagementModal.tsx` | — |
| Health Scorecard scored checks that did not run | Scored over checks that ran; "not scored" when none ran | `dbaHealthScorecard.ts`, `DbaHealthScorecardModal.tsx` | `dbaHealthScorecard.test.ts`; `DbaHealthScorecardModal.test.tsx` |
| CockroachDB sessions and pool | Read from `crdb_internal.cluster_sessions` | `cockroachdb.dba-utilities.ts` | — |
| Wrong-engine wording in Utilities and Access | Engine-aware wording | `engineWording.ts` (new), `DbAccessPermissionSections.tsx`, `UserManagement.tsx` | `engineWording.test.ts` |
| Edit Credential Test Connection sent an empty password | Server fills a blank password from the saved connection (same workspace, same target per `isSameConnectionTarget`, after the inline-details permission check) | `connection-tools.routes.ts`, `connection-store.service.ts`, `resolve.ts`, `ConnectionModal.tsx`, `CredentialManager.tsx` | `connection-tools.routes.test.ts`; `resolve.test.ts`; `connection-store.service.test.ts`; `ConnectionModal.test.tsx` |
| Driver failures on `/connection/test` and `/schema/list` returned 500 | Returns 400 | `connection-tools.routes.ts`, `schema.routes.ts` | `schema-list.routes.test.ts` |
| Redis "Database number" field | Field added | `ConnectionModal.tsx` | `ConnectionModal.test.tsx` |
| MongoDB Auth source field | Field added; used in the connection string | `ConnectionModal.tsx`, `resolve.ts` | `ConnectionModal.test.tsx` |
| Quick fill dropped CockroachDB, YugabyteDB, Redshift, MariaDB, TiDB, Azure SQL | Kept | `ConnectionModal.tsx` | `ConnectionModal.test.tsx` |
| Other installs' metadata DBs opened in the file picker | Detected by content (app_secrets / encrypted_config / workflow credentials tables). Opened immutable read-only; fails closed on an unreadable schema. Picker lists them, opening is refused. -wal/-shm no longer created and no fail-open (second pass) | `file-browse.ts` | `file-browse.test.ts` |
| Redis and MongoDB multi-row INSERT | MongoDB: ordered `insertMany`, reports "k-1 of n rows inserted" on failure. Redis: checks all keys first, refuses duplicate keys and wrong types, writes in one MULTI/EXEC. Partial multi-row writes fixed in second pass | `mongodb.adapter.ts`, `redis.adapter.ts`, `redis.client-double.ts`, `useSqlEditorStore.ts` | `mongodb.adapter.test.ts`; `redis.adapter.test.ts` |
| MongoDB dotted names | Treated as nested paths everywhere | `mongodb.adapter.ts`, `mongodb.settings.ts` | `mongodb.settings.test.ts`; `mongodb.adapter.test.ts` |
| Redis / MongoDB Clone Table not refused | Refused with a reason | `tableBlueprintSql.ts`, `ObjectDetailPanel.tsx` | `tableBlueprintSql.test.ts` |
| Browse showed Redis store types as a compared table | Shows store types, not a compared table | `ObjectDetailPanel.tsx` | `ObjectDetailPanel.browseStore.test.tsx` |
| Data Peek ORDER BY on Redis / MongoDB | Not offered | `DataPeekPanel.tsx` | `DataPeekPanel.test.tsx` |
| Status-bar transaction label per engine | Label per engine | `TransactionModeLabel.tsx` | `TransactionModeLabel.test.tsx` |
| SQL Server BEGIN TRAN mismatch message | Already fixed (verified live). No change in this batch | — | — |
| FK names lost case on SQL Server / Db2 | Case kept | `sql-generator.module.ts` | `sql-generator.native-names.test.ts` |
| CockroachDB view DDL named the source database | Source database not named | `cockroachdb.provider.ts` | `cockroachdb.provider.test.ts` |
| crdb_internal and system schemas shown | Hidden | `object-grid.ts` | `object-grid.cockroachdb.test.ts` |
| CockroachDB permissions grid | Own privilege set and CockroachDB reasons | `DbAccessPermissionSections.tsx`, `postgres.access-sql.ts` | `postgres.access-sql.test.ts`; `object-grid.cockroachdb.test.ts` |
| PostgreSQL-family ownership note | Per engine, without repeating DROP | `DbAccessPermissionSections.tsx`, `UserManagement.tsx` | — |
| Monaco "TextModel got disposed" | Fixed | `SqlEditor.tsx` | `SqlEditor.dispose.test.tsx` |
| Migration progress panel | Collapses | `MigrationProgressPanel.tsx` | `MigrationProgressPanel.test.tsx` |
| Snapshot chart | Whole-pixel segments and titles | `VersionChangeChart.tsx` | `VersionChangeChart.test.tsx` |
| Data-compare picker listed connections twice | Each connection listed once | — | — |
| User decision 1: Safe mode confirms every write | Every write confirms (INSERT already did) | `useSqlEditorStore.ts`, `editor.routes.ts` | `useSqlEditorStore.safeMode.test.ts` |
| User decision 2: Data Peek Add / Edit / Clone row | Confirm inline in the row editor's preview | `PeekRowEditor.tsx`, `usePeekGridCrud.tsx` | `usePeekGridCrud.safeMode.test.tsx`; `PeekRowEditor.oracleDates.test.tsx` |
| User decision 3: FileQueryModal replaces destinations | No change (by decision) | — | — |
| User decision 4: SQL Server Fox-generated queries qualified with the connection's schema | Peek, lookup, drill and orphan queries qualified. Freeform SQL gets a non-blocking hint, no rewrite. Live-checked with demo_a / demo_b in one database | `tablePreview.ts`, `useSqlEditorStore.ts`, `useSqlEditorStore.schemaHint.test.ts` | `tablePreview.schemaQualified.test.ts`; `useSqlEditorStore.schemaHint.test.ts` |
| User decision 5: diff-minimal ALTER SEQUENCE on every dialect | Diff-minimal ALTER SEQUENCE. MariaDB cache jump accepted | `sql-generator.module.ts`, `oracle.sql-dialect.ts` | `sql-generator.sequence-alter.test.ts` |
| User decision 6: Oracle sequence start | Provider no longer reports MIN_VALUE as the start. Compare ignores an unknown start and data type. CREATE SEQUENCE keeps a known start and omits an unknown one. NOCACHE / AS fixed. Wrapped in a PL/SQL block that ignores ORA-00955, so it runs on 19c and 21c. First version used `IF NOT EXISTS` (23ai only); caught in review and fixed. START WITH kept for known starts (second pass) | `oracle.provider.ts`, `oracle.sql-dialect.ts`, `compare.module.ts` | `oracle.provider.test.ts`; `compare.module.test.ts`; `sql-generator.sequence-alter.test.ts` |
| User decision 7: editor batching | Up to 25 statements per request. Batches split at code cells, `@set`, and unresolved variables. Limit raised from 60 to 120 per minute. `@set` values usable later in the same run (pre-existing bug fixed) | `useSqlEditorStore.ts`, `editor.routes.ts` | `useSqlEditorStore.batching.test.ts`; `useSqlEditorStore.rateLimit.test.ts`; `sql-execute-limit.test.ts` |
| User decision 7: One transaction refused when the batch has its own BEGIN / COMMIT / ROLLBACK | Refused. T-SQL `IF` / `WHILE` … `BEGIN` … `END` allowed (second pass) | `editor.routes.ts`, `useSqlEditorStore.ts` | `sql-execute-own-transaction.test.ts`; `useSqlEditorStore.transaction.test.ts` |
| Lost-session statements | Shown as "Not run" | `useSqlEditorStore.ts` | `useSqlEditorStore.session.test.ts` |
| Workspaces e2e test waited for a reload the app does not do | Test fixed | `workspaces.test.ts` | `workspaces.test.ts` (e2e) |

## Second pass (code review and verification)

The reviewer and the live probes found these problems in the first pass. Each was fixed and A/B tested:

- **Oracle `IF NOT EXISTS` in sequence DDL** (blocking). Oracle 23ai only. Replaced with the PL/SQL block that ignores ORA-00955.
- **One transaction refused T-SQL `IF … BEGIN … END`.** Fixed: allowed.
- **MongoDB and Redis partial multi-row writes.** Fixed.
- **Metadata-DB check created -wal / -shm files and failed open.** Fixed: immutable read-only, fails closed.
- **Oracle START WITH dropped for known starts.** Fixed.
- **MySQL Server Config false flags.** Fixed.
- **Lost-session statements did not show as "Not run".** Fixed.
- **Workspaces e2e test waited for a reload the app does not do.** Fixed.

## Verification

| Check | Result |
|---|---|
| Typecheck (`npm run typecheck`) | Pass |
| Unit tests (`npx vitest run`) | 723 files, 9,238 tests pass |
| Lint and lint:security | Clean |
| test-ids | No change |
| e2e smoke | 11/11 |
| e2e auth-recovery | 4/4 |
| e2e dialects: postgres, mysql, mariadb, tidb, cockroachdb, sqlserver, oracle, db2 | 11/11 each |
| e2e dialects: sqlite | 6 passed, 5 deliberate skips |
| e2e execute-gate | 3/3 |
| e2e compare-flow | 11/11 |
| e2e SQL editor group | 86 passed, 33 skipped (no Redis or MongoDB containers); no 429s |
| e2e utilities on 10 engines | Pass |
| e2e database-access postgres + cockroachdb | 19/19 |
| e2e access-assistant | 5/5 |
| e2e demo-role | 3/3 |
| e2e workflow-smoke | 3/3 |
| e2e SQLite history | 6/6 |
| e2e revert | 4/4 |
| e2e revert-edges | 10/10 |
| e2e force-migrate | 4/4 |
| e2e workspaces pair | 11/11 twice; alone 9/9 twice. The third back-to-back run of each hit the app's per-user rate limit on ordinary endpoints (429 on `/api/workspaces/invites` etc.). The fixed fallback test passed in all 6 runs |
| Live: Test Connection with stored password | 200 |
| Live: Test Connection with wrong host | 400 |
| Live: `/schema/list` with bad password | 400 |
| Live: 60-statement run | 3 requests, no 429 |
| Live: SQL Server peek per schema | Pass |
| Live: One transaction refusal; T-SQL `IF` allowed | Pass |
| Live: PostgreSQL to Oracle sequence START 100000 | Created twice without error |
| Live: WAL-mode file | No -wal / -shm created |
| Live: metadata-DB copy | Refused |
| Live: MySQL Server Config | Non-defaults only for config-set values |
| Live: Scorecard on SQLite | "Not scored" |
| Live: unknown-table fragmentation | 404 |

Logs: `/private/tmp/claude-501/s/205918529546/scratchpad/verify10` and `verify11`.

## Decisions taken / needed

Decisions taken (2026-12-20):

- Safe mode confirms every write.
- Data Peek Add / Edit / Clone row confirms inline in the row editor's preview.
- FileQueryModal keeps replacing destinations (no change).
- SQL Server: Fox-generated queries are schema-qualified; freeform SQL gets a hint, no rewrite.
- Diff-minimal ALTER SEQUENCE on every dialect; MariaDB cache jump accepted.
- Oracle sequence start: provider no longer reports MIN_VALUE; compare ignores unknown start.
- Editor batches up to 25 statements per request; limit 60 to 120 per minute.
- One transaction refused when the batch has its own BEGIN / COMMIT / ROLLBACK.

Decisions needed / open:

- **SQL Server DENY** column in the permissions grid (design change).
- **MongoDB SELECT with named columns** returns only those columns (no `_id`). Documented rule: keep or change.
- **`tablePreview.ts`** still has a local comment/string masker for the hint. It needs a new `@foxschema/sql` export that keeps quoted names.
- **Per-user rate limit** is close to busy-session traffic (background polling of drivers, activity, updates). Consider exempting polling endpoints.
- **MySQL built-in default table** is fixed to 8.4.
- **Redshift ALTER / DROP grants** unverified.

## Open items

- **Editor has no Cancel for a run.**
- **Oracle `SELECT seq.NEXTVAL` fails in the editor** because of the paging wrapper (ORA-02287). Pre-existing.
- **TiDB uptime** has no SELECT source.
- **Db2 rowCount** still not reported.
- **Remaining P1 list** not done in the P1 batch: column renames, exported script formatting, MongoDB schema provider, etc. (see the 2026-12-19 report).
- **Build Gate is red on main** (CI only). The user said not to act on it now.

## Security

- **Fixed in the second pass:** the metadata-DB check failed open and created -wal / -shm files. Now opened immutable read-only and fails closed. Severity is not recorded in the sources.
- **Fixed in this batch:** Test Connection fills a blank password from the saved connection only after the inline-details permission check and only for the same target (`isSameConnectionTarget`).
- No other findings recorded.

## Open bugs

No priority (P0 to P3) is recorded in the sources for these. Listed as open:

- Editor has no Cancel for a run.
- Oracle `SELECT seq.NEXTVAL` fails in the editor (ORA-02287), pre-existing.
- SQL Server DENY column missing from the permissions grid (design decision).
- MongoDB named-column SELECT drops `_id` (documented rule; decision).
- Db2 rowCount not reported.
- TiDB uptime has no SELECT source.
- Per-user rate limit trips on busy-session polling.
- Build Gate red on main (CI only).

## Next steps

1. Land the engine packages first: `packages/sql` and `packages/db` PRs in their repos. Then open the Fox PR with the pointer bumps for both submodules.
2. Decide the items under "Decisions needed / open", starting with the SQL Server DENY column and the MongoDB named-column SELECT rule.
3. Decide whether the per-user rate limit should exempt polling endpoints.
4. Keep the stray root files (`.playwright-mcp/`, `walk-pg-*`) out of the commit.
5. Work the remaining P1 list in a later batch.
