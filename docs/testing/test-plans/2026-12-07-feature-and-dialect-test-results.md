# Test and fix pass: results (2026-12-05 to 2026-12-07)

The test-and-fix round of the [test and fix plan](2026-10-25-feature-and-dialect-test-plan.md),
run one engine family at a time (at most five engines up). It covers every feature
that has an automated suite, and a manual walk on 13 of the 14 engines. This page
is the snapshot at the end of the round.

**Short version:** the automated suites pass on every engine that ran, apart from one Fox bug
(the SQL Server generated-DDL live test), one Fox defect on a default DuckDB install
(backup), and failures caused by stale tests, a rate limit and the environment. The manual walks
found 15 P0 defects, and 12 of the 13 walked engines logged at least one P0 (Redis
logged none). The P0s fall into four groups. Transactions and sessions: "1-Tx
(atomic)" is not atomic once DDL is in the batch (CockroachDB, MySQL, MariaDB, TiDB,
Oracle, ClickHouse), and editor transactions are handed back to the shared pool or
hop between sessions. Migration DDL that loses or misdirects data: generated views
read the source schema on MySQL-family engines, commented-out routine bodies are
dropped silently on SQL Server, TiDB unique indexes become plain indexes, and "Skip
failures" runs DROP TABLE on SQLite and DuckDB. False success or rollback messages:
Oracle writes report success and never persist, Db2 says "rolled back" after
committed changes, and Oracle and ClickHouse reverts or mutations fail without a
visible error. Safety-gate bypasses and secrets: role passwords stay in run history,
ClickHouse runs writes after warning they will be rejected, and MongoDB
`$`-prefixed filters match every document. Oracle and MongoDB are unblocked
compared with October. Azure SQL is still blocked, and YugabyteDB and Redshift were
not walked.

## Code tested

- Main at `711da870` (v0.3.63). Worktree branch `claude/genmini-testing-seeding-dbb6ce`.
- The round ran 2026-12-05 11:40 to 2026-12-07 about 08:00 CST. Usage limits paused
  the agents five times.
- **Starting point.** A Gemini (Antigravity) session on 2026-12-05 had shipped the
  Utilities DBA waves (#672 to #675), the workflow pipes (#667 to #669) and the
  security hardening (#665, #666). Its live UI QA pass left 9 fixes on the pushed but
  unmerged branch `fix/live-qa-edge-cases` (commit `dcce05bd`). That session then
  started all 13 engine containers at once. SQL Server was OOM-killed and CockroachDB
  stopped itself on a disk stall. It stopped before seeding. This round started
  again from fresh containers and reseeded every engine.
- The fixes on `fix/live-qa-edge-cases` are not in `main`, so none of them are
  covered by this page.

## Environment

- Containers: PostgreSQL, CockroachDB, YugabyteDB, Redshift (PostgreSQL 16 stand-in),
  MySQL 8.4, MariaDB 11.8, TiDB v8.5, SQL Server 2022 Developer, Oracle 23ai Free,
  Db2 12.1, ClickHouse 24.8, Redis and MongoDB. SQLite and DuckDB are file-based.
- Each engine was reseeded after its walk. Test leftovers were removed (SQL Server
  `fxbk_*` databases and an orphan login, ClickHouse walk CSV and backup zips, the
  MongoDB walk collection).
- Containers still up at the end: postgres, mysql, redis, mongodb, n8n.
- Node 24. Fox ran as a fresh install with a scratch `APP_DB_PATH` on API `:3210`
  and the web UI on `:5199`. Walks signed in as `walk-admin@example.test`. Walk
  database accounts were dropped at the end of each walk.
- Walk reports, logs and generated scripts are in the session scratchpad
  (`/private/tmp/claude-501/s/205918529546/scratchpad/`). They are not committed.
- The walks were run by a tester persona who knows databases well and is new to Fox
  Schema. No beginner (Mai) session ran in any wave.

## Engines

"Dialect e2e" is the `dialects/<engine>` suite (11 tests, unless the note says
otherwise). Shared suites are in the next table.

| Engine | Dialect e2e | Other automated runs | Manual walk | Result |
|---|---|---|---|---|
| PostgreSQL 16.16 | 11/11 | compare-flow 11/11; execute-gate 3/3; schema-history 6/6 | Done | Automated pass. Walk: 2 pass, 7 partial, 1 noted. P0: plaintext password in run history |
| CockroachDB v26.4.1 | 11/11 | Shared suites (below) | Done | Automated pass. Walk: 3 pass, 6 partial, 1 fail. P0: DDL inside a transaction |
| YugabyteDB | 11/11 | Shared suites (below) | Not done (cut off by a usage limit at the start) | Automated pass. Walk: none |
| Redshift (PostgreSQL 16 stand-in) | 6 passed, 5 skipped (migrate steps skipped by design) | Shared suites (below) | Not done | Stand-in only. Real Redshift DDL and password behaviour not tested |
| MySQL 8.4.13 | 11/11 | Access 13/13, database access 28/28, utilities 14/14 (MariaDB, MySQL and TiDB files) | Done | Automated pass. Walk: 2 pass, 5 partial, 3 fail. P0: generated views read source schema; DDL-in-transaction |
| MariaDB 11.8.10 | 11/11 | As MySQL | Done | Automated pass. Walk: 3 pass, 4 partial, 3 fail. P0: orphaned transaction, generated views, DDL-in-transaction |
| TiDB v8.5 | 11/11 | As MySQL | Done | Automated pass. Walk: 9 partial, 1 fail. P0: unique indexes read as non-unique, generated views, shared-pool transactions |
| SQL Server 2022 | 11/11 | Access 6/6, database access 10/10, utilities 6/6, backup UI 4/4; live generated DDL 7 passed, 1 failed (Fox bug), 56 skipped; live backup 1 passed, 1 failed (test cleanup hook) | Done | Automated: one Fox bug. Walk: 5 partial, 5 fail. P0: commented routines, editor writes to a second database, unqualified names (risk) |
| Azure SQL | Blocked | None | Not done | Blocked: no account and no settings. The local stand-in refuses its self-signed certificate (TLS verification is on by default): 6 passed, 5 failed at connect. The stand-in is not Azure SQL, so this counts for nothing |
| Oracle 23ai Free | 11/11 | Access 9/9; database access 19/19 and 10/10 (Oracle and Db2 files); utilities 10/10 (Oracle and Db2 files); live DDL (D4 run) 16 passed, 48 skipped | Done | Automated pass. Walk: 1 pass, 4 partial, 5 fail. P0: DML never persists; revert fails mid-way with no error |
| Db2 12.1 | 11/11 | Access, database access and utilities (see Oracle row) | Done | Automated pass. Walk: 2 pass, 7 partial, 1 fail. P0: "rolled back" after committed changes; sessions hop between connections |
| SQLite | 6 passed, 5 skipped (migrate skipped by design) | Access 6/6; schema-history 6/6; revert 4/4; revert-edges 10/10; browse 4/5 (one stale test); force-migrate 3/4 then 4/4 on rerun (one rate-limit failure) | Done | Automated pass apart from the stale test. Walk: 4 pass, 4 partial, 2 fail. P0: "Skip failures" applies destructive steps |
| DuckDB | 6 passed, 5 skipped (migrate skipped by design) | Database access and access suites (SQLite, DuckDB, ClickHouse files); live backup 1 failed on a default install, 1 passed with the allow-list set | Done | Automated pass apart from the backup default. Walk: 5 pass, 3 partial, 2 fail. P0: "Skip failures" applies destructive steps; transactions |
| ClickHouse | 6 passed, 5 skipped (migrate skipped by design) | As DuckDB | Done | Automated pass. Walk: 5 partial, 5 fail. P0: writes run after a "rejected" warning; stuck mutation on Nullable change |
| Redis | redis-editor 21/21 | Live tests (Redis and MongoDB files) | Done | Automated pass. Walk: 1 pass, 8 partial, 1 noted. No P0; several P1 |
| MongoDB | mongodb-sql 12/12 | Live: 34 passed, 1 failed (the MongoDB half of `nosql-settings.it`, which needs a server with auth off: environment) | Done | Automated pass apart from the environment case. Walk: 1 pass, 6 partial, 2 fail, 1 noted. P0: `$`-prefixed filters delete everything |

Live tests were run only where a connection URL was set. Counts are taken from the
logs as they stand.

### Shared suites

| Suite | Engines | Result |
|---|---|---|
| Access assistant (`access-assistant-dialects`) | CockroachDB, PostgreSQL, Redshift, YugabyteDB | 17/17 |
| Database access (`database-access-dialects`) | CockroachDB, PostgreSQL, Redshift, YugabyteDB | 37/37 |
| SQL editor utilities (`sql-editor-utilities-dialects`) | CockroachDB, PostgreSQL, Redshift, YugabyteDB | 18/18 across the utilities suites |
| Access assistant, database access, utilities | MariaDB, MySQL, TiDB | 13/13, 28/28, 14/14 |
| Access assistant, database access, utilities | SQL Server | 6/6, 10/10, 6/6 |
| Access assistant, database access, utilities | Oracle, Db2 | 9/9, 19/19 and 10/10, 10/10 |
| Access assistant, database access, utilities | SQLite, DuckDB, ClickHouse | 10/13 (3 skipped), 28/28, 14/14 (4 per engine plus two more in the same run) |
| Compare flow, execute gate, schema history, revert, revert edges | PostgreSQL and SQLite as listed above | 11/11, 3/3, 6/6, 4/4, 10/10 |
| SQL editor (D5 run) | SQLite, DuckDB, ClickHouse, and others | 83 passed, 36 skipped across 21 files (18 files passed, 3 skipped) |
| Unit (`packages/server` and `packages/db` providers) | Several waves | Passing; one expected failure per run; no failures attributed to Fox in the unit runs |

Unit counts as logged: 1,868 passed (D2), 2,761 passed with one expected failure
(D3 and D4), 889 passed (D5 web and server), 1,088 passed (D6 consumers).

## Features

"Walk" is the manual walk. Only the features that have a walk or a suite in the logs
are listed. Features with no data this round are listed at the end.

| Feature | Automated this round | Manual walk | Result |
|---|---|---|---|
| `editor.run` | Dialect e2e on every engine that ran | SELECT and paging pass. Several write statements are not gated (INSERT, UPSERT, `SET STATEMENT`, `KILL`, `DENY`, `CANCEL SESSION`) | Partial |
| `editor.results`, `editor.peek` | `peek-row-form` 2/2 (PostgreSQL group) | Row edit persists on most engines. Oracle grid and Data Peek saves do not persist. SQL Server row edit fails (unqualified names). DATE fields are not editable on MySQL and MariaDB | Fail on Oracle and SQL Server |
| `editor.datacompare` | No separate result in the logs | Pre-ticked Delete, reversed default direction, explicit ids (PostgreSQL), DATE failures (MySQL, MariaDB, Oracle), no cross-schema compare (SQL Server) | Fail |
| `schema.compare` | `compare-flow` 11/11 (PostgreSQL); compare-flow on each engine as listed | Generated DDL is wrong on every walked SQL engine. Column rename becomes ADD plus DROP. Migrations are not idempotent on the sequence and index points | Fail (DDL) |
| `schema.snapshots` | Schema history 6/6, revert 4/4, revert edges 10/10 (SQLite specs) | Revert fails on Oracle (ORA-02449) and reports nothing on SQL Server (409). Revert SQL uses the wrong body or schema on CockroachDB and PostgreSQL | Partial |
| `schema.applies` | No data | No data | No data |
| `schema.git` | `git-migrations` 5/5 (5 skipped) in the D1 and D2 runs | Not walked | Pass (automated only) |
| `access.builder` | Access assistant pass on every engine that ran | Grid GRANT and REVOKE worked on PostgreSQL, MySQL, MariaDB, SQL Server, Oracle and Db2. SQL Server DENY is not shown in the grid | Partial |
| `access.accounts` | Database access pass on every engine that ran | Account SQL is wrong on CockroachDB (rename, mandatory password in insecure mode). Users "Open in SQL Editor" stores the password in run history (PostgreSQL) | Partial |
| `utilities.backup` | Backup commands pass on the engines that have a case; backup UI 4/4 (SQL Server); live backup for DuckDB | Backup builders produce valid commands on PostgreSQL, CockroachDB, MySQL, MariaDB, SQL Server, Oracle, Db2, SQLite and ClickHouse. DuckDB fails on a default install (`./backups` missing) | Partial |
| `utilities.clone`, `.indexes`, `.insights`, `.dbaccess` | Utilities specs pass on each engine that ran | Defragment runs REINDEX or REBUILD with no confirm on PostgreSQL, MySQL, SQL Server and Oracle. TiDB Top-SQL returns 500. Health Scorecard shows 100/100 from skipped checks (CockroachDB, Db2, Redis) | Partial |
| `utilities.trace` | SQL tracer 2/2 (D1 run) | Not walked | Pass (automated only) |
| `workflow.designer`, `.engine`, `.pipes`, `.runs` | Workflow e2e 5 passed, 1 failed (stale label test); live workflow 4/4 (MySQL group) | Not walked. No e2e for the pipes (#667 to #669) | Partial |
| `editor.code`, `editor.library`, `editor.files`, `editor.explorer` | No data | No data | No data |
| Redis and MongoDB editor | Redis 21/21; MongoDB SQL 12/12 | Redis: SQL subset works but no schema and no compare. MongoDB: P0 filter bypass, no schema provider | Fail (MongoDB); Partial (Redis) |

Features with no data this round: `platform.auth`, `platform.workspaces`,
`platform.connections`, `platform.admin`, `platform.secrets`, `platform.system`,
`access.inspector`, `access.report`, and `cli`.

## Manual walk results

Each walk followed a 10-item checklist: connect, compare and migrate, snapshots,
editor, row editing and Data Peek, data compare and migrate, access, transactions,
utilities, and console errors. Counts are the verdicts in each walk's task table.
Item 10 (console) is counted as "noted" where it has no verdict.

| Engine | Walk | Pass | Partial | Fail | Headline |
|---|---|---|---|---|---|
| PostgreSQL | walk-d1 | 2 | 7 | 0 | Plaintext password in run history (P0). Sequence RESTART never converges. Script order and missing search_path. Explicit ids and sequence not advanced |
| CockroachDB | walk-d1 | 3 | 6 | 1 | DDL inside a transaction commits earlier writes (P0). Leaked session in aborted transaction. Utilities pick adds destinations |
| YugabyteDB | not done | | | | Cut off by a usage limit at the start |
| Redshift | not done | | | | No walk |
| MySQL | walk-d2 | 2 | 5 | 3 | Generated views read source schema (P0). FK index dropped before replacement (error 1553). DDL in a transaction. Edit Credential test sends empty password |
| MariaDB | walk-d2 | 3 | 4 | 3 | Orphaned transaction handed back to the pool (P0). Safe mode bypass via `SET STATEMENT`. System-versioned and CHECK constraints ignored |
| TiDB | walk-d2 | 0 | 9 | 1 | Unique indexes become plain indexes (P0). Generated views read source. DATE migrate works, unlike MySQL and MariaDB |
| SQL Server | walk-d3 | 0 | 5 | 5 | Commented routines dropped (P0). Editor writes reach a second database (P0). Unqualified names (P0 risk). No GO, no runnable script. DDL in a transaction rolls back correctly |
| Oracle | walk-d4 | 1 | 4 | 5 | DML never persists (P0). Revert fails with ORA-02449 (P0). Packages missing from compare. Byte and character length changes |
| Db2 | walk-d4 | 2 | 7 | 1 | "Rolled back" message after committed changes (P0). Sessions hop (P0). New indexes never emitted. Delete re-ticked after Apply |
| SQLite | walk-d5 | 4 | 4 | 2 | Skip failures applies DROP TABLE (P0). Views on missing columns break snapshot (500). Revert SQL invalid |
| DuckDB | walk-d5 | 5 | 3 | 2 | Skip failures applies destructive steps (P0). Transactions: ROLLBACK silently does nothing after a BEGIN and save |
| ClickHouse | walk-d5 | 0 | 5 | 5 | Writes run after a "rejected" warning (P0). Stuck mutation on Nullable change (P0). DEFAULTs dropped. Revert fails silently |
| Redis | walk-d6 | 1 | 8 | 0 | No P0. Cross-engine migrate blocked by a false message. Scripts past about 55 statements partly run with no retry (429) |
| MongoDB | walk-d6 | 1 | 6 | 2 | `$comment` delete wiped 230 documents (P0, confirmed in the UI). No schema provider: Browse, Peek and compare fail |

The walks also checked the following items on every engine. These are confirmations
of the defects listed below, not new findings:

- Edit Credential "Test Connection" sends an empty password and returns HTTP 500 (MySQL, MariaDB, TiDB, SQL Server, Db2).
- Safe mode does not gate INSERT or UPSERT on the engines walked.
- Data compare pre-ticks Delete and reverses the default direction (the first destination is the source).

## Defects by priority

Status key: **verified** means checked in code, a catalog, or a generated script
(the orchestrator's consolidated list). **reported** means seen by the tester or in
an automated run only.

### P0: data loss or security

| # | Theme | Defect | Engines | Status |
|---|---|---|---|---|
| P0-1 | False success | Editor and grid DML (INSERT, UPDATE, MERGE, grid Save, Data Peek Save, even `; COMMIT;`) report success but never persist. `oracle.adapter.ts` `query()` runs without autocommit and the connection is closed (rollback) | Oracle | verified (`packages/db/src/providers/oracle/oracle.adapter.ts:84-88`) |
| P0-2 | Migration DDL | Generated target views read the source schema (`CREATE OR REPLACE VIEW demo_b.v … FROM \`demo_a\`.…`). Compare then calls them unchanged | MySQL, MariaDB, TiDB (not SQL Server, Oracle or Db2) | verified (generated script lines 92-101; `information_schema.views` after a fresh seed) |
| P0-3 | Migration DDL | Routine and trigger definitions that start with a `--` comment are emitted fully commented out. The step reports success and the objects are silently missing (a trigger dropped and not recreated, a function never created, a "Safe" revert dropped another) | SQL Server (likely any engine with comment-led bodies) | verified (generated script lines 76-84 and 231-235) |
| P0-4 | Migration DDL | UNIQUE indexes read as non-unique, so migration creates plain `CREATE INDEX`. Index Advisor marks unique indexes "EXACT DUPLICATE" or "UNUSED" with "safe" drop SQL | TiDB | verified (migration script; `information_schema.statistics` `non_unique` 0 vs 1) |
| P0-5 | Transactions | "1-Tx (atomic)" is not atomic once DDL is in the batch. DDL inside BEGIN commits earlier writes. ROLLBACK is a silent no-op. Status bar still shows "Autocommit" or "1-Tx (atomic)". The app gives no warning | CockroachDB, MySQL, MariaDB, TiDB, Oracle, ClickHouse | verified for CockroachDB engine behaviour (`cockroach sql` repro); reported for the others |
| P0-6 | False rollback message | A failed Db2 migration says "All changes were rolled back, the target is unchanged" while tables were dropped, created and altered. An in-batch `CALL SYSPROC.ADMIN_CMD('REORG TABLE …')` commits | Db2 | verified (message chosen from the `migrationRolledBack` flag, `MigrationProgressPanel.tsx:146`; REORG emitted by `postColumnChangeStatements`; catalog-checked in the walk) |
| P0-7 | Secrets | Access, Users, "Open in SQL Editor" puts the password-substituted SQL in the editor. Running it stores `CREATE ROLE … PASSWORD '…'` in run history (localStorage), against the on-screen promise that the password is never kept | All engines with user management | verified (`UserManagement.tsx:1538`; recent-query SQL persisted in `useSqlEditorStore.ts`). Walk on PostgreSQL |
| P0-8 | Transactions and sessions | Editor writes reached a second database. Ticking a connection in a new tab made an existing tab show "SHARED · 2 destinations". BEGIN, UPDATE and ALTER ran on both while the sidebar showed one | SQL Server walk (store logic is engine-independent) | reported |
| P0-9 | Transactions and sessions | An open editor transaction is handed back to the shared pool, or the session hops. The orphaned transaction keeps its locks, and the user's ROLLBACK runs elsewhere. Utilities ran on the editor's transaction session | MariaDB, SQL Server, TiDB, Db2 (alternating connections), CockroachDB (aborted pinned session survives a reload) | reported (several engines) |
| P0-10 | False success | Oracle snapshot revert drops a parent table before its FK child. It fails with ORA-02449 after 10 statements have committed. The UI shows no error | Oracle | reported |
| P0-11 | Migration DDL | With "Skip failures" on, destructive steps (DROP TABLE on a table with rows) apply while the ALTERs fail. Views then created on missing columns break snapshot, compare and browse (500) | SQLite, DuckDB | reported. Code check partial: `sqlLite.provider.ts:168` (PRAGMA table_info on views has no error handling) |
| P0-12 | Safety gate | ClickHouse write confirm says "Read-only adapters will reject these writes … only SELECT runs", then runs DDL and DML. The server accepts INSERT and DELETE | ClickHouse | reported in the walk; server acceptance confirmed by the automated run |
| P0-13 | False success | ClickHouse Nullable to non-Nullable migration on a column with NULLs leaves a stuck mutation. The table is unreadable. The app says "skipped", and a re-compare shows UNCHANGED | ClickHouse | reported |
| P0-14 | Safety gate (risk) | SQL Server row edit, Data Peek and data migrate use unqualified table names. They fail today with "Invalid object name"; with a `dbo` table of the same name they would write to it | SQL Server (Oracle also unqualified) | reported |
| P0-15 | Safety gate | MongoDB SQL subset bypass. `$`-prefixed column names (`WHERE $expr = TRUE`, `$comment = 'x'`, `$where = '<js>'`) and object bind parameters (`[{"$ne":null}]`, `{"$gt":""}`) become deleteMany or updateMany filters that match every document. `$where` runs server-side JavaScript. The walk confirmed it: the `$comment` delete wiped 230 documents, and the Safe-mode dialog showed no count | MongoDB | verified (`query-subset.ts:196` allows `$`; `query-subset.ts:445` passes object parameters; `mongodb.adapter.ts:95` puts both in the filter). Walk confirmed in the UI |

Grouped: transactions and sessions (P0-5, P0-8, P0-9); migration DDL that loses or
misdirects data (P0-2, P0-3, P0-4, P0-11); false success or rollback messages
(P0-1, P0-6, P0-10, P0-13); safety-gate bypasses and secrets (P0-7, P0-12, P0-14,
P0-15).

### P1: feature broken or unsafe default

Migration DDL that does not converge or changes meaning:

| Defect | Engines | Status |
|---|---|---|
| `ALTER SEQUENCE … RESTART WITH` for a START difference. It resets live sequences and never converges | PostgreSQL, MariaDB; Oracle (START WITH 100 to 1) | reported |
| Identity BY DEFAULT becomes ALWAYS. CHAR length becomes BYTE length. NVARCHAR2 length doubles | Oracle | reported |
| FK-backing index dropped before its replacement is created (error 1553). The run is half-applied | MySQL, MariaDB | reported |
| An unticked table's index changes still run | MySQL | reported |
| New indexes on modified tables are never emitted (PostgreSQL needs the per-table "Deploy all indexes") | Db2, PostgreSQL | reported |
| Exported script orders views before the ALTERs they need. No search_path | PostgreSQL | reported |
| No DELIMITER. Duplicated routines | MySQL | reported |
| No GO. `DECLARE @df` appears twice | SQL Server | reported |
| No `/`. `END;;` | Oracle | reported |
| Quoted lowercase and mixed-case names lose their case | Oracle, Db2 | verified (`sql-generator.module.ts:238-242`) |
| Column type change drops DEFAULT. Fails with 5074 on the default constraint | TiDB; SQL Server | reported |
| Computed and generated columns migrate as plain columns | SQL Server, Db2 | reported |
| CHECK constraints ignored. System-versioned tables invisible | MariaDB | reported |
| AUTO_RANDOM and NONCLUSTERED dropped | TiDB | reported |
| Packages absent from compare and DDL | Oracle | reported |
| Invalid MQT DDL | Db2 | reported |
| Column rename becomes ADD plus DROP. The dropped column's data is lost | MySQL, SQL Server | reported |
| Every column DEFAULT dropped | ClickHouse | verified (`sql-generator.module.ts:402-405`) |
| `sqlite_autoindex_*` emitted as CREATE UNIQUE INDEX. Function DEFAULT not parenthesised. No table rebuild | SQLite | verified (`sqlLite.provider.ts:141`) |
| `CREATE INDEX … ON t ()` with no columns. ADD COLUMN NOT NULL and ADD CONSTRAINT FK refused | DuckDB | reported |
| PL/SQL split wrongly (`/`, DECLARE, CREATE PACKAGE). Invalid objects reported as success | Oracle | reported |

Data compare and migrate:

| Defect | Engines | Status |
|---|---|---|
| Add, Edit and Delete pre-ticked. Default direction reversed. Delete re-ticked after Apply | Db2 (re-tick); the pre-tick and direction defaults also on PostgreSQL, MySQL, MariaDB, SQLite and Redis | reported |
| Explicit ids inserted and sequences not advanced. The next plain INSERT fails with a duplicate key | PostgreSQL | reported |
| DATE and DATETIME shifted by the app-server time zone. DATE rows not editable. Migrate fails on DATE | MySQL, MariaDB; Oracle (+7 h). TiDB DATE migrate works | reported |
| "Skip trigger cols" overwrites DEFAULT columns | TiDB | reported |
| Data compare and migrate cannot run | SQL Server, ClickHouse | reported |

Safe-mode gaps:

| Defect | Engines | Status |
|---|---|---|
| INSERT and UPSERT are not gated | All engines (seen on every walk) | reported |
| `SET STATEMENT … FOR UPDATE` bypasses the gate | MariaDB | reported |
| `KILL`, `DENY`, `CANCEL SESSION` not gated | SQL Server (DENY, KILL), CockroachDB (CANCEL SESSION), others | reported |
| Leading `/*!50000 …*/` and `/*M! …*/` silently stripped | MySQL, MariaDB | reported |
| Index Defragment runs REINDEX or REBUILD with no confirm | PostgreSQL, MySQL, SQL Server, Oracle | reported |

Utilities, editor and other:

| Defect | Engines | Status |
|---|---|---|
| Utilities add the chosen connection to the SQL editor's destinations | All engines | verified (TopSql, DatabaseAccess, Backup and TypeDrop call `ensureConnectionSelected`) |
| No-row statements fail in ConnectionFactory. KILL and Analyze or Optimize report 500 though they ran | SQL Server | verified (`sqlserver.adapter.ts:66`, `connection-factory.ts:101`) |
| Paging breaks on TOP, on an existing OFFSET, and on `ORDER BY … -- comment`. GO unsupported | SQL Server | reported |
| Top-SQL 500 (`SUM_AFFECTED_ROWS` is not in STATEMENTS_SUMMARY) | TiDB | verified |
| Db2 Session Locks always 500 (REQ_USERID) | Db2 | reported (automated run) |
| Lock tree shows no locks during a real block (`pg_blocking_pids` empty) | YugabyteDB | reported (automated run) |
| Revert: no confirm, wrong drop order, view revert uses the current body, invalid SQL (lowercased types), silent 409s | PostgreSQL, CockroachDB, SQLite, ClickHouse, SQL Server | reported |
| Editor: a pinned session survives a reload in an aborted transaction holding locks. No Cancel button | CockroachDB, Db2 | reported |
| Account SQL that CockroachDB rejects (RENAME, mandatory PASSWORD). Drop user mentions a missing "drop owned" checkbox. Open in SQL Editor drops statements | CockroachDB, PostgreSQL | reported |
| DuckDB backup fails on a default install (`./backups` missing) | DuckDB | reported |
| MongoDB has no schema provider. Test Connection, Load Schema, Browse, Peek, row editing and several Utilities fail with "No provider registered for dialect: mongodb", while the form says "Driver ready" | MongoDB | reported |
| Long editor scripts partly run. One request per statement against a 60-per-minute `/sql/execute` limit. Statements past about 55 get 429 with no retry, and the successful results are replaced by one "Too many requests" message | All engines (seen on Redis and MongoDB) | reported |
| Cross-engine data migrate into Redis is blocked by a false "column(s) not in the destination table" message shown after the Apply confirm. Delete is pre-ticked | MongoDB to Redis | reported |

### P2: normal

Reported in the walks or the consolidated list. None of these has a code check.

- Edit Credential "Test Connection" sends an empty password and returns HTTP 500. Several walks (the SQL Server walk rated it P1).
- Server Config false non-defaults (CockroachDB unit formats such as `0ms` vs `0s`; MySQL defaults shown as "—").
- Environment Drift noise. MySQL-family pool and system figures mislabelled. TiDB pool and system figures empty.
- MariaDB Top-SQL gives no hint when performance_schema is off. "Idle in transaction 0" wrong on SQL Server and MariaDB.
- Index fragmentation on an unknown table returns all indexes (SQL Server) or ok with an empty list (others).
- Db2 unanalysed index shows 100%.
- Health Scorecard 100/100 from skipped checks (Db2, Redis, CockroachDB).
- Wrong-engine wording (PostgreSQL terms on Db2, SQL Server, and others).
- Uppercased identifiers in generated SQL (SQL Server, Db2).
- Raw floats in the snapshot chart.
- React duplicate keys in the data-compare source picker.
- Monaco "TextModel got disposed" errors.
- BEGIN TRAN and ROLLBACK on SQL Server show a "Transaction count … mismatching number of BEGIN and COMMIT" message.
- The Migration Failed panel stays docked and covers blueprint checkboxes (SQL Server).
- Multi-row INSERT refused with a misleading "column and value counts differ" message (Redis, MongoDB).
- Single Tx explanation on Redis and MongoDB is correct, but the status bar label is wrong on SQL engines.
- Dotted field names stored one way and read another (MongoDB).
- Redis: Clone Table shows fake DDL and an active "Apply clone". Browse treats a hash as a compared table. Data Peek offers an ORDER BY the engine refuses.
- Redis form: "Database Name" holds the db index. A pre-filled schema field is shown.
- MongoDB form: no Auth source field. The `authSource` from a pasted URL is kept but not shown.
- Permissions grid is PostgreSQL-flavoured on CockroachDB and SQL Server (no DENY column).
- Generated view DDL hard-codes the database name (CockroachDB).
- Quick fill from a URL switches CockroachDB back to PostgreSQL.
- Sessions, pool and health views read `pg_stat_activity`, which is empty on CockroachDB.
- `crdb_internal` listed as a schema on CockroachDB.
- File picker lists server folders (by design). Other installs' metadata databases are not protected, because the guard is by name or configured path.

### P3: cosmetic

- Labels "Table Dead-Tuple Ratio / Bloat", "Autovacuum", "8 blks" and pool "(3/32767)" on SQL Server (PostgreSQL wording).
- Snapshot chart labels with long unrounded numbers (SQL Server).
- DML shows "0 rows / page of 200" instead of "1 row affected". Genuine SQL errors are prefixed "Paging failed:".
- `datetimeoffset` shown in UTC (offset lost) and `time` shown as a 1970 date.
- Grant-matrix checkboxes have no label. The row editor and migrate preview are not dialogs. The credential group headings read "SQL Server2".
- Drop preview lists a DENY as a recorded privilege. `guest` shown with "Login: Yes".
- Keyboard-shortcut help is the only "?" hint about the supported SQL subset (Redis, MongoDB).
- Wording of refusals for BEGIN and ROLLBACK on Redis and MongoDB does not mention transactions.

### Environment problems (not Fox bugs)

- Gemini's 2026-12-05 run started all 13 engines at once. SQL Server was OOM-killed. CockroachDB stopped itself on a disk stall.
- Preview servers stop at the end of each orchestrator turn. Walks lost their servers twice. They were fixed by running the servers as background tasks. The YugabyteDB walk was cut short. TiDB was restarted.
- Usage limits paused the agents five times.
- A macOS indexing burst raised load to 95 once. No test ran during it.
- The `mssql` driver resolves only under `apps/web/node_modules`. `packages/db/src/cores/driver-loader.ts` resolves from `packages/db`, so `NODE_PATH` is needed.
- The `redis` and `mongodb` drivers were installed with `npm install … --no-save`. Package files are unchanged.
- The e2e Oracle login lacks CREATE USER and CREATE ROLE, so the account tests cannot run there.
- Redis container has no `requirepass`. Redis credential checks prove nothing.
- PostgreSQL trusts loopback logins. A wrong password is never tested.
- Redshift is a PostgreSQL 16 stand-in.
- Azure SQL: no account and no settings. The local stand-in refuses the self-signed certificate.
- MongoDB: the `nosql-settings.it` MongoDB half needs a server with auth off.
- DuckDB backup: the live test needs `FOX_DUCKDB_BACKUP_DIR` set. The top-level run hit a closed ClickHouse port (ECONNREFUSED 8123).
- The SQL Server `live-backup` test failed in its cleanup hook (HookTimeoutError after 10 s).

### Test-suite problems (not Fox bugs)

- Stale: `schema-browse.test.ts:88` expects "Nothing loaded" (the empty state now reads "Ready to browse a database").
- Stale: `workflow-smoke.test.ts:55` expects an old engine label.
- Stale: DuckDB case in `backup-live` needs `FOX_DUCKDB_BACKUP_DIR`.
- Rate limit: `schema-force-migrate.test.ts` got 429 on one run and passed on rerun, alone.
- Coverage: `generated-ddl-live` has no TiDB, SQLite, DuckDB or ClickHouse target. `backup-commands` has no MySQL, Oracle or Db2 case. No e2e for the new workflow pipes (#667 to #669). No live Top-SQL test.
- Slow: swallowed 30 s waits at `sql-editor-utilities-dialects.test.ts:212`, `:264`, `:305` and `database-access-dialects.test.ts:604`.

## Passes that prove less than they look

- PostgreSQL trusts loopback logins. Wrong passwords are never tested.
- The Redis credential checks mean nothing: the container has no password.
- Redshift is a PostgreSQL 16 stand-in. Its DDL path and the "rename clears the password" risk were not tested.
- The Azure SQL stand-in is not Azure SQL. Its 6 passes are not an Azure result.
- The `dialects/sqlite`, `duckdb`, `clickhouse` and `redshift` specs skip the migrate step by design. Migration on those engines is covered only by walks.
- The database-access roles test returns early without `rolesFixture` on CockroachDB, YugabyteDB, Redshift, TiDB, SQL Server and Oracle. It passes in about 1 ms and checks nothing.
- CockroachDB insecure mode skips the password accounts.
- The e2e Oracle login lacks CREATE USER, so Oracle account tests check less than they report.
- Server Insights e2e checks only text length.
- Several Utilities tests pass after a swallowed 30 s wait.
- Data compare and migrate cannot run on SQL Server or ClickHouse, so those "passes" say nothing about data compare there.
- The MongoDB and Redis live tests are skipped unless their URLs are set. Passing counts for them are partial.
- Live suites skip most cases (for example 49 of 64 in the D2 `generated-ddl-live` run, and 48 of 64 in the D4 `live-ddl` run). Their passes cover only the engines that ran.
- Walks run as a tester who knows databases well but is new to Fox. No beginner session ran.

## Still blocked / not run

- **YugabyteDB:** manual walk not done (cut off by a usage limit at the start).
- **Redshift:** no manual walk. The real Redshift DDL path and the rename-clears-password risk need a real account or a stand-in that models it.
- **Azure SQL:** blocked. No account and no settings. TLS verification is on by default and the local stand-in is refused.
- **Beginner session (Mai):** not run in any wave.
- **Features with no data:** `platform.*`, `cli`, `editor.code`, `editor.library`, `editor.files`, `editor.explorer`, and `schema.applies`. Listed in the Features section.
- **Fixes:** the 9 fixes on `fix/live-qa-edge-cases` (commit `dcce05bd`) are not merged. They were not retested in this round.
- **Oracle:** unblocked compared with October. The sources do not record the reason.
- **MongoDB:** unblocked compared with October. The optional driver was installed with `--no-save`.
