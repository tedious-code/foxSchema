# Feature map

Every feature Fox Schema ships, what it is made of, and how the pieces connect —
so a bug fix, an improvement, a test or a new sub-feature starts from the right
files, the right permission, the right tables and the tests that already guard it.

[CODE_MAP.md](CODE_MAP.md) says where code lives; this page says **what each
feature is** and **what it touches**. Plan work against the feature IDs below
(`editor.run`, `schema.compare`, …) and the `dialect.<engine>` IDs: the planning
board uses the same IDs. [feature-map.html](feature-map.html) is the same map as
an interactive page (open it in a browser), and
[the test and fix plan](../testing/test-plans/2026-10-25-feature-and-dialect-test-plan.md) sets
the order every feature and dialect is tested in.

Measured on `main` at `540b0e9f` (2026-12-28, 0.3.120): 39 features, 21 server
feature modules, 211 HTTP routes pinned by
`packages/server/src/api/http-contract.test.ts` (designer and public trigger
routes are in `workflow.routes.test.ts`), 16 frontend features, 16 database
engines, 33 metadata tables (38 migrations), 59 e2e specs in 35 groups.
Unit-test files in this tree: web 309, server 178, workflow-engine 105, CLI 22,
shared 15, features 62, ai 3, vault 2. Engine packages last counted 2026-12-21
(sql 53, db 38, db-db2 6) — those git submodules were not re-counted this pass.
Re-measure with the commands in
[Keeping this page true](#keeping-this-page-true).

- [System](#system)
- [Feature tree](#feature-tree)
- [Feature catalog](#feature-catalog)
- [Workflows](#workflows)
- [Metadata schema](#metadata-schema)
- [Engines and capabilities](#engines-and-capabilities)
- [Tests and known gaps](#tests-and-known-gaps)
- [Planning work](#planning-work)

## System

```mermaid
flowchart LR
  subgraph clients[Clients]
    WEB["Web app<br/>apps/web (React)"]
    CLI["foxschema CLI + TUI<br/>apps/cli"]
  end
  subgraph server["Fox server — packages/server (Fastify)"]
    PLAT["platform<br/>identity · RBAC · workspaces<br/>connections · guards"]
    FEAT["21 feature modules<br/>211 pinned routes"]
  end
  WFS["Workflow engine<br/>in-process<br/>packages/workflow-engine"]
  META[("Metadata store<br/>SQLite · 30 tables")]
  ENG[("Target databases<br/>16 engines")]

  WEB -- "/api (session cookie)" --> PLAT
  CLI -- "serves the app, and runs compare /<br/>migrate / snapshot on the packages" --> FEAT
  PLAT --> FEAT
  FEAT --> META
  FEAT -- "packages/db drivers" --> ENG
  FEAT -- "in-process engine" --> WFS
  WFS --> ENG
```

Packages import one way only (`sql ← db ← server`, `sql ← ui-shared ← web`);
[CODE_MAP.md](CODE_MAP.md#packages) has the rule and the tests that enforce it.

Every request takes the same path before a feature sees it:

```mermaid
flowchart LR
  R[Request] --> O["Origin policy<br/>+ rate limit"] --> S["Session guard<br/>(auth.guard)"] --> RO["app.write or GET / reads"]
  RO --> W["Workspace scope<br/>(resolveWorkspace)"]
  W --> P["Permission guard<br/>requirePermissions()"] --> H["Feature route<br/>→ service"]
  H --> C["Connection resolver<br/>(decrypts the saved connection)"] --> D["Driver<br/>packages/db"]
  H --> M[("Metadata store")]
```

An account without `app.write` (the Demo role, or any role an admin stripped)
may call only GET, or a write whose route declares `reads` (`platform/http/router.ts`).
That check runs before workspace scope. Permissions are install-wide (from the
account role: code cells, Git, workflow, admin, Install drivers, creating
workspaces, `app.write`, `account.self`) or per workspace (from the member's
role there: everything about saved connections and schema). See
`packages/shared/src/permissions.ts` — `INSTALL_PERMISSIONS` and
`effectivePermissions()`.

## Feature tree

```mermaid
flowchart LR
  FOX((Fox Schema))
  FOX --> PLATF[Platform]
  FOX --> SCH[Schema]
  FOX --> DATA[SQL editor & data]
  FOX --> UTIL[Utilities]
  FOX --> ACC[Access]
  FOX --> WFL[Workflow]
  FOX --> TOOLS[CLI & engines]

  PLATF --> p1[platform.auth<br/>Sign-in & accounts]
  PLATF --> p2[platform.admin<br/>Administration]
  PLATF --> p3[platform.workspaces<br/>Workspaces]
  PLATF --> p4[platform.connections<br/>Connections & drivers]
  PLATF --> p5[platform.secrets<br/>App secrets]
  PLATF --> p6[platform.system<br/>Shell, health, services]
  PLATF --> p7[platform.assistant<br/>Ask AI]

  SCH --> s1[schema.compare<br/>Compare & deploy]
  SCH --> s2[schema.applies<br/>Migration history]
  SCH --> s3[schema.git<br/>Migrations in Git]
  SCH --> s4[schema.snapshots<br/>Snapshots / Lokee]
  SCH --> s5[schema.drift<br/>Drift alerts]

  DATA --> e1[editor.run<br/>Editor & run]
  DATA --> e2[editor.code<br/>FoxScript code cells]
  DATA --> e3[editor.results<br/>Results grid]
  DATA --> e4[editor.datacompare<br/>Data compare & migrate]
  DATA --> e5[editor.peek<br/>Data peek]
  DATA --> e6[editor.explorer<br/>Schema explorer & blueprint]
  DATA --> e7[editor.library<br/>Bookmarks, variables, scripts]
  DATA --> e8[editor.files<br/>File import & query]

  UTIL --> u1[utilities.indexes]
  UTIL --> u2[utilities.clone]
  UTIL --> u3[utilities.insights]
  UTIL --> u4[utilities.backup]
  UTIL --> u5[utilities.dbaccess]
  UTIL --> u6[utilities.trace]
  UTIL --> u7[utilities.columns]
  UTIL --> u8[utilities.types]
  UTIL --> u9[utilities.dropcolumn]

  ACC --> a1[access.accounts]
  ACC --> a2[access.builder]
  ACC --> a3[access.inspector]
  ACC --> a4[access.report]

  WFL --> w1[workflow.designer]
  WFL --> w2[workflow.pipes]
  WFL --> w3[workflow.runs]
  WFL --> w4[workflow.engine]

  TOOLS --> t1[cli]
  TOOLS --> t2[engines.dialects]
```

## Feature catalog

One row per feature. **UI** is where it is opened; **API** the route prefix and
count; **Code** the server feature / frontend feature / dialect module; **Perms**
the permissions it checks; **Tables** what it stores; **Tests** unit-test files
in its folders and its e2e specs (`apps/e2e/src/tests`).

### Platform

| ID | Feature and sub-features | UI | API | Code | Perms | Tables | Tests |
|---|---|---|---|---|---|---|---|
| `platform.auth` | Sign-in & accounts — password sign-in, register, first-run setup code (entered later in Preferences; the account is limited until then), launch session (use Fox before creating an account), email verification, forgot / reset password, Clerk's page as the sign-in page (Google, GitHub, Microsoft, email), SSO apps of one's own (Google, Microsoft, GitHub, Clerk; Enterprise), sign out other sessions, onboarding wizard | Sign-in page, account banners | `/api/auth` (23), `/api/signup` (3) | server `auth`, `users`, `platform/identity`; web `auth` | — (public routes) | `users`, `sessions`, `auth_codes`, `user_preferences`, `email_signups`, `user_identities` | server 9, web 3; e2e `auth-recovery`, `smoke` |
| `platform.admin` | Administration — users (create, invite, role, activate, set password, issue code, hand over admin), role → permission matrix, one admin or several, sign-in settings (Clerk sign-in page, automatic accounts, own SSO apps, mail, Google Cloud connect, public URL), signup archive (`GET /api/admin/signups`), every workspace (restore archived), Demo role and demo mode (banner, sign-in hint) | Profile → App users & roles | `/api/admin` (25) | server `admin`; web `admin` | `admin.users`, `admin.roles` | `users`, `role_permissions`, `app_settings`, `email_signups` | server 4, web 5; e2e `admin-policy`, `demo-role` |
| `platform.workspaces` | Workspaces — rail button and menu, create, switch, archive, restore, settings, members and workspace roles (a personal workspace lends no more than its account holds), invites (accept / decline, 14 days, 20 invites per 15 minutes per inviter), public discover / join, shared workspace scripts | Rail button under the Fox mark | `/api/workspaces` (21) | server `workspaces`, `platform/workspaces`; web `workspaces` | `workspace.members`, `workspace.settings`, `workspace.create` | `workspaces`, `workspace_members`, `workspace_invites`, `workspace_scripts` | server 5, web 3; e2e `workspaces`, `workspaces-sharing-limits` |
| `platform.connections` | Connections & drivers — credential manager, connection form (password / Windows / LDAP / No password on Redis and MongoDB, Redis **Database number**, MongoDB **Auth source**, SSL with **Check the server's certificate** on for new MySQL-family and Redshift connections, pool, SQLite / DuckDB file picker; another install's metadata DB is refused by content), schema list, connection test (blank password filled from the saved row for the same target after the inline-details check), driver check and Install driver, Home Drivers inventory (list / version check / update / remove), cloud provider credentials. Inline host/port details on compare / execute / migrate / history are **403** unless the caller may save connections (`mayUseInlineConnections`) | Creds (rail), connection modal, Home | `/api/connections` (4), `/api/connection/test`, `/api/db/test`, `/api/driver` (2), `/api/system/drivers` (4) | server `connections`, `system` (`drivers.service.ts`), `platform/connections`, `platform/authorization/connection-access.ts`, `internal/driver-install`; web `connections`, `app/shell/DriverInventoryCard` | per workspace role; `admin.drivers` to install, update, or remove | `connections`, `cloud_provider_credentials` | server 5, web 1 |
| `platform.secrets` | App secrets — vault entries, cloud secret providers (Connect Google Cloud OAuth, WIF), resolving a secret | Creds → secrets, editor Secrets panel | `/api/app-secrets` (15) | server `admin` (app-secrets mount) | `secrets.view/create/edit/delete` | `app_secrets`, `cloud_provider_credentials` | — |
| `platform.system` | Shell, health, updates — activity rail, top toolbar (**?** keyboard shortcuts), command palette, home, **Services** card (API / Web UI source / Workflow engine status; no start/stop yet), **Drivers** card (installed packages, version check, install / update / remove), backend-offline banner, activity, app info, config, update check / apply, signed UI bundles (`FOX_UI_*`), email and update settings, bug reports and feedback (toolbar bug button: emailed through the Fox mail service, or a GitHub issue). **Workflow** is on the rail (`NAV_FLAGS.workflow` in `featureRegistry.ts`) | App shell, Prefs, Home | `/api/health` (`apiContract`), `/api/config`, `/api/app-info`, `/api/activity`, `/api/updates` (2), `/api/feedback`, `/api/system/services`, `/api/system/drivers` (4), `/api/user/preferences` (2) | server `system` (`service-status.ts`, `drivers.service.ts`), `platform/ui-bundle`; web `app/shell` (`ServiceStatusCard`, `DriverInventoryCard`, `KeyboardShortcutsModal`), `app/features/featureRegistry.ts`, `app/settings`, `feedback` | `admin.drivers` to change drivers | `app_settings` | server 2, web 3; e2e `smoke`, `lazy-loading`, `send-feedback`, `auto-error-catch` |
| `platform.assistant` | Ask AI — chat beside every screen (SQL Editor mounts it with the buffer; `AssistantDrawer` beside the rest). Writes, explains and fixes SQL; drafts a workflow from an allow-list of steps (never runs it). Admin tab: providers (Claude + OpenAI-compatible), usage and cost, permissions, activity. Keys encrypted; Claude may go through `FOX_ANTHROPIC_URL`; other AIs take a saved base URL (https, or http on a private host; no metadata). `assistant-guards` daily/concurrency/breaker; `safe-select` for a row read the person allows; `assistant-safety` hides secrets and strips commands / `COPY … PROGRAM` from answers | Toolbar **AI**, App users & roles → **AI** | `/api/assistant` (11) | server `assistant`; `packages/ai`; web `assistant` | `editor.run` + `schema.browse` to ask (Demo refused); `admin.users` to manage; `workflow.design` to draft a workflow | `assistant_activity` | server 4, web 2 |

### Schema

| ID | Feature and sub-features | UI | API | Code | Perms | Tables | Tests |
|---|---|---|---|---|---|---|---|
| `schema.compare` | Compare & deploy — connection pair (with pinned compare-pair presets), browse bar, schema tree (with search clear and filtered/total count), object detail (DDL diff, blueprint with Browse `CREATE TABLE` DDL + Copy DDL, detail tabs, Up/Down Rollback SQL preview, Download `.sql`, Open in SQL Editor), diff briefing (with direct Copy/Download/Open in SQL Editor), cross-dialect readiness, dependency and validation warnings, execute gate (missing-FK / narrowing review), deploy confirm, streamed migration progress. **Skip failures** keeps plan order and holds later destructive steps once anything failed (`PARTIAL_SUCCESS` / Completed With Failures); a run that committed some steps (MySQL-family / Oracle / CockroachDB DDL, Db2 `ADMIN_CMD`) lists `committedSteps` instead of claiming a full rollback | Compare (rail) | `/api/compare`, `/api/schema/load`, `/api/schema/list`, `/api/migration/execute` | server `compare`, `schema`, `migration`; web `compare` (`MigrationProgressPanel`), `schema-diff`; sql `schema-diff`, `migrations`, `dialect`; db `migration.module` | `schema.browse`, `schema.compare`, `schema.migrate` | `migration_runs` | sql 12, web 15; e2e `compare-flow`, `execute-gate`, `schema-browse`, 14 dialect suites |
| `schema.applies` | Migration history — runs, search / status filter, script, results, open in SQL Editor, bulk delete | Applies (rail) | `/api/migrations` (5) | server `migration`; web `migrations` | `schema.migrate` | `migration_runs` | server 3, web 1 |
| `schema.git` | Migrations in Git — repositories (bare local copies), branches, fetch / pull / push, commit a migration, preview, applied tracking, activity | Compare → Git, Admin | `/api/git` (15) | server `git`; web `git` | `git.view`, `git.manage` | `git_repos`, `git_applied`, `git_activity`, `migration_runs.git_*` | server 4, web 1; e2e `git-migrations` |
| `schema.snapshots` | Snapshots (Lokee Weave) — capture, databases, version timeline, graph, version compare, change chart, object inspector, revert (plan → run; cross-phase drop order, Oracle `CASCADE CONSTRAINTS`, revert errors shown), force-migrate (plan → run), rename a version | Snapshots (rail) | `/api/lokee` (11) | server `history`; web `lokee-weave`; sql `lokee-weave` | `compare.history`, `schema.migrate.force` | `lokee_databases`, `lokee_versions`, `lokee_version_objects`, `lokee_objects`, `lokee_latest_objects`, `lokee_shapes` | sql 15, server 3, web 14; e2e `schema-history`, `schema-revert`, `schema-version-revert-edges`, `schema-force-migrate` |
| `schema.drift` | Drift alerts — monitors (saved connection against the schema now, a snapshot or another connection), schedule, one alert per change, failed checks shown apart, alert diff, accept as baseline, email with link | Drift (rail) | `/api/drift` (9) | server `drift`; web `drift` | `schema.compare`, `schema.monitor` | `drift_monitors`, `drift_alerts` | server 3, web 2 |

### SQL editor and data

| ID | Feature and sub-features | UI | API | Code | Perms | Tables | Tests |
|---|---|---|---|---|---|---|---|
| `editor.run` | Editor & run — tabs (stored per workspace), Destinations (per-tab by default; **Shared** chip), run rail (In [n], ▶, include checkbox, Safe-mode marks, copy with values), selection / caret run, **Stop** (`⌘.` / `Ctrl+.`; cancels on PostgreSQL family, MySQL family, Oracle; other engines stop waiting), **Explain** (read-only plan flowchart; SQL Server / Azure SQL via `POST /sql/explain` SHOWPLAN_XML; opt-in ANALYZE where `supportsExplainAnalyze`), Safe mode confirm (every write: INSERT / UPSERT, DDL, GRANT, session/server statements, side-effect SELECTs, no-WHERE acknowledgement, multi-table threshold), One transaction (refused before run when a statement would commit mid-batch, or when the batch has its own BEGIN / COMMIT / ROLLBACK; T-SQL `IF` / `WHILE` … `BEGIN` … `END` allowed), editor sessions (one dedicated connection per tab and destination while a transaction or session setting is open; cap `FOX_EDITOR_MAX_SESSIONS_PER_DATABASE`), batches of up to 25 statements per request (split at code cells, `-- @set`, unresolved variables; 120 SQL requests a minute), Viewer / Demo read-only session on PostgreSQL / CockroachDB / YugabyteDB / MySQL / MariaDB / Oracle, per-dialect write classification (T-SQL batches without `;`, `EXPLAIN ANALYSE` / MySQL `EXPLAIN ANALYZE` of a write, `side-effects.ts`), Format SQL+JS, clause-aware completions, column picker, shortcuts | Editor (rail) | `/api/sql/execute`, `/api/sql/explain`, `/api/sql/session/release` | server `sql-editor` (`sql-execute.service`, `sql-page-wrap.service`, `editor-session.service`, `read-only-session.service`, `statement-cancel.service`); web `sql-editor` (`lib/editorSession.ts`, `lib/oneTransaction.ts`, `lib/explainPlan.ts`, `cancelRun`) | `editor.access`, `editor.run`, `editor.dml`, `editor.ddl`, `editor.grant` | — | server 14, web 91 (feature), sql 16; e2e `sql-editor-smoke`, `-sqlite`, `-join-typing`, `-running-state` |
| `editor.code` | FoxScript code cells — JS / TS / Node / Node-TS / **Python** (`-- @py` / `-- @python`, browser Pyodide WASM; no `sql` bridge; secrets not forwarded; production CSP `FOX_PYODIDE_CDN=1`), transpile, `sql` bridge on Node (bound params, `sql.list`, `sql.raw`), `-- @set`, Server Beam (`sql.on('source' / 'target')`), faker / lodash / date-fns, built-in samples. Node cells run in a `node --permission` child process (not a worker thread). Node `fetch` refuses loopback / metadata / private LAN unless `FOX_CODE_CELL_ALLOW_PRIVATE_FETCH=true`. Viewer / Demo `sql` queries use the same read-only session as the editor | Editor | `/api/sql/code-cell`, `/api/sql/code-cell/transpile` | server `sql-editor` (`code-cell-sandbox.service.ts`, `code-cell-fetch-guard.service.ts`, `code-cell-query.service.ts`, `read-only-session.service.ts`); web `sql-editor/lib` (`pythonCellRunner.ts`) | `editor.advanced` (install-wide; Node cells); Python and browser JS/TS run in the tab | — | e2e `sql-editor-code-cell-faker`, `sql-editor-node-cell` |
| `editor.results` | Results — by credential / side by side, grid paging (rows / page, Next / Prev, seek; at most five cached pages per statement), **Find** (`⌘F`), **Grid \| Record** (`Alt+V`), staged inline cell edits (Safe mode; own connection, not the tab's transaction), cell and row edit, copy and CSV export, chart, maximize, runs drawer, warnings | Editor | (with `/api/sql/execute`) | web `ResultsPanel`, `DataGrid`, `grid/useInlineCellEdit.ts`, `grid/RecordView.tsx` | `editor.datagrid.insert/update/delete` | — | e2e `sql-editor-result-edit`, `-copy-export` |
| `editor.datacompare` | Data compare & migrate — compare toggle, Source, **Compare 2,000 rows** (key-ordered window, in-memory filters and pages), diff cells, key columns, add / edit / delete (Delete off by default), Sync column, apply up to 2,000 ops (one cap shared by the screen and the route), Transaction where the engine can roll back, stop / continue, backup snapshot, history, preview SQL, multi-target. ClickHouse destinations are add-only. After commit, `sequence-resync.ts` advances PostgreSQL / YugabyteDB / CockroachDB sequences past explicit ids (never backwards); Oracle / Db2 get a manual note | Editor, side by side | `/api/data-migrate/execute`, `/api/data-migrations` (5) | server `data-migrate` (`sequence-resync.ts`); web `DataMigrateBar`, `useCompareWindow`, `compareView.ts` | `editor.dml` | `data_migrate_runs` | server 5; e2e `sql-editor-compare-multi-target`, `sql-editor-compare-window` |
| `editor.peek` | Data peek — Cmd/Ctrl-click to open, stacked panels, WHERE (one row per AND) / ORDER BY / limit (not offered on Redis / MongoDB), paging, row editor (add / edit / clone / delete, value generators; Safe mode confirms Add / Edit / Clone in the preview), insight tab, FK drill and referenced-by, date picker. Fox-generated peek / lookup / DML names the credential's schema (SQL Server has no session schema) | Editor | (with `/api/sql/execute`) | web `DataPeekPanel`, `PeekRowEditor`, `usePeekGridCrud` | `editor.datagrid.*` | — | e2e `sql-editor-data-peek-grid`, `-peek-row-form`, `-peek-stacking` |
| `editor.explorer` | Schema explorer & blueprint — connection picker, object tree, insert names, object source script, table blueprint (create / edit), New table (engines with DDL), Redis and MongoDB keys as tables with type badges, Install driver banner | Editor sidebar | `/api/schema/load` | web `SqlSchemaExplorer`, `TableBlueprintModal`, `MissingDriverBanner` | `editor.sidebar.schema`, `schema.browse` | — | e2e `sql-editor-blueprint`, `-column-picker` |
| `editor.library` | Bookmarks, samples, recent, variables & secrets, shared workspace scripts | Editor sidebar | `/api/workspaces/scripts` (3) | web `SqlBookmarksPanel`, `SqlVariablesPanel`, `SqlSecretsPanel` | `editor.variables.*`, `editor.sidebar.*` | `workspace_scripts` | (in `editor.run` counts) |
| `editor.files` | File import & query — chunked upload sessions, column detection, import into a table, query an uploaded CSV / JSON / NDJSON file, capacity, database-file picker (another install's metadata / workflow DB is recognised by table content, opened immutable read-only, and refused) | Editor → Files, Utils → Query files | `/api/files` (11) | server `files` (parse worker pool, `file-browse.ts`) | `editor.run` | — | server 9 |

### Utilities and Access

| ID | Feature and sub-features | UI | API | Code | Perms | Tables | Tests |
|---|---|---|---|---|---|---|---|
| `utilities.indexes` | Index management — fragmentation (custom probe is one read-only SELECT), batch, rebuild / reorg / optimize SQL (Db2: every index on the table), drop; **Safe Index Advisor** (unused, exact-duplicate / left-prefix, unindexed FKs) with dialect DDL previews and lock-impact badges — never auto-executes; Redshift / ClickHouse unsupported | Utils (rail) | `/api/schema/index-fragmentation`, `-batch` | server `access` (`index-fragmentation.service`); sql `utilities`; web `indexAdvisor.ts`, `IndexAdvisorPanel` | `utility.access`, `utility.index.drop`; create-index also `editor.ddl` | — | sql 7; web `indexAdvisor.test.ts`; e2e `sql-editor-utilities`, `-utilities-dialects` |
| `utilities.clone` | Clone table | Utils | (editor execute) | web `CloneTableModal` | `utility.access`, `editor.ddl` | — | (utilities e2e) |
| `utilities.columns` | Rename column — rename, or change a type: what it touches (indexes, constraints, triggers, functions, procedures, views), then one in-place ALTER by default (with a size warning from 1M rows or 1 GB), or in large-table mode three parts (add nullable column, copy loop with progress, constraints / triggers / description), as preview SQL to copy, run, or execute all; lossy conversions (narrowing, text→number, text→boolean) warn and must be acknowledged | Utils | `/api/sql/execute` (optional Run / Execute all) | sql `utilities/column-change` + `providers/*/*.column-change.ts`; web `ColumnChangePanel` | `utility.access`, `editor.dml` | — | sql 147 (+ live PostgreSQL, MySQL, MariaDB, SQL Server, CockroachDB, TiDB, YugabyteDB, Oracle, Db2, SQLite, DuckDB, ClickHouse); web 25 |
| `utilities.dropcolumn` | Drop column — scan the catalog for what depends on a column (keys, unique / check / default constraints, foreign keys both ways, indexes, generated columns, views, triggers, routines), say what happens to each and whether it is certain or a text match, then an ordered all-or-nothing script and a structure-only rollback; multi-column indexes are rebuilt without the column; keys, shared rules, inbound foreign keys and views block; never CASCADE; copy, open in editor, or run | Utils | `/api/schema/column-dependencies`; `/api/sql/execute` (optional Run) | features `utilities/column-drop` + `providers/*/*.column-drop.ts`; server `access/column-drop-scan.service.ts`; web `ColumnDropPanel` | `utility.access`, `editor.ddl` | — | features 28; server 4 (+ live PostgreSQL, SQL Server, MySQL, MariaDB, SQLite); web 10 |
| `utilities.types` | Drop type — a user-defined type (enum, domain, alias): what uses it (columns incl. arrays, types built on it, views / routines / triggers that may name it, with lines), then steps that move each column to a built-in type (default re-set without the cast; optional enum check constraint) and drop it; never CASCADE; copy, open in editor, or execute all | Utils | `/api/sql/execute` (optional Execute all) | sql `utilities/type-drop` + `providers/*/*.type-drop.ts`; web `TypeDropPanel` | `utility.access`, `editor.ddl` | — | sql 43 (+ live PostgreSQL, SQL Server, DuckDB); web 10 |
| `utilities.insights` | Server insights (pool, sessions, system, sizes), table insight, query files; expandable lock blocking tree with live auto-refresh (5 / 15 / 30 s, pauses on Cancel / Kill confirm); table health with analyze / vacuum / optimize; **Health Scorecard** (0–100 over live checks and early warnings: IDs running out, transaction ID limit, backup age, unfinished indexes and constraints, missing primary keys; secret-free Markdown / JSON / HTML export); **Server Config & Drift** (read-only parameters, redacted secrets, side-by-side compare; not DuckDB / Redshift / Redis / MongoDB) | Utils | `/api/schema/dba-utility`, `/api/schema/table-insight`, `/api/schema/session-locks`, `/api/schema/session-control`, `/api/schema/table-health`, `/api/schema/early-warnings`, `/api/schema/table-maintenance`, `/api/schema/server-config` | server `access` (`dba-utilities.service`, `server-config.service`); sql `utilities/session-locks`, `utilities/table-maintenance`; web `LockBlockingTree`, `dbaHealthScorecard.ts`, `serverConfigDiff.ts` | `utility.access`; cancel / kill and maintenance also `utility.dba.control` | — | sql 2; web scorecard / config / lock-tree tests; (utilities e2e) |
| `utilities.trace` | SQL Tracer — Live (engine sessions, ~1 s) and Fox activity (statements run from Fox on a saved connection); redacted, 15 min / 10,000 statements. **Top-SQL Profiler** — historical digests (`POST /api/schema/top-sql`, limit 1–100, sort total / mean / calls / rows, redacted); PostgreSQL / YugabyteDB / MySQL / MariaDB / TiDB / SQL Server / Azure SQL / Oracle / Db2 / ClickHouse; not SQLite / DuckDB / CockroachDB / Redshift / Redis / MongoDB | Utils | `/api/sql-trace/start`, `/:id/events`, `/:id/stop`; `/api/schema/top-sql` | server `sql-trace` (+ `platform/sql-activity`), `access/top-sql.service`; sql `utilities/sql-trace`; web `TopSqlProfilerModal` | `utility.trace` | — | server 27 + `top-sql.service.test.ts`; web 7 + profiler tests; e2e `utilities-sql-tracer` |
| `utilities.backup` | Backup & Restore — per-engine command builders, server-side SQL backup after confirmation, recorded backups, saved defaults | Utils | `/api/backup-settings` (2) | server `backup`; sql `providers/*/*.backup.ts` | `utility.access` | `backup_settings` | server 2; e2e `backup-restore-ui`, `backup-commands-dialects` |
| `utilities.dbaccess` | DB users & grants (Database Access modal) | Utils | `/api/schema/db-access` | server `access` (`db-access.service`) | `utility.access`, `editor.grant` | — | e2e `database-access-dialects` |
| `access.accounts` | Database accounts — create, rename, drop, passwords (per-engine DDL) | Access (rail) | `/api/schema/db-access` | web `access` (`UserManagement`); sql `access`, `providers/*/*.user-sql.ts` | `access.access`, `access.users` | — | sql 13, web 12 |
| `access.builder` | Permission builder — intent → GRANT / REVOKE, grants stage, object picker; executes and stops at the first failure | Access | `/api/schema/db-access` | web `AccessPermissionPanel`, `AccessGrantsStage`; sql `providers/*/*.access-sql.ts` | `access.builder`, `editor.grant` | — | e2e `access-assistant-sqlite`, `access-assistant-dialects` |
| `access.inspector` | Inspector and Insight (privilege compare) | Access | `/api/schema/db-access` | web `PermissionInspector`, `PermissionDiff`, `PermissionMatrix` | `access.inspector`, `access.diff` | — | (access tests) |
| `access.report` | Access report | Access | `/api/schema/db-access` | web `AccessReport` | `access.report` | — | (access tests) |

### Workflow, CLI and engines

| ID | Feature and sub-features | UI | API | Code | Perms | Tables | Tests |
|---|---|---|---|---|---|---|---|
| `workflow.designer` | Designer — workflows list (with category filter chips and 1-click Run), canvas (pipes, cycle-guarded edges, unsaved badge; `designerDraft` keeps the graph and unsaved edits across rail switches), palette (tag search), inspector (live pipe rename, visual editors for dedupe/aggregate/redact, script snippets), triggers, SQL / script / HTTP / delimited editors, dependencies. **Add samples** installs 25 workflows (`WORKFLOW_SAMPLES`: starters, DBA audits, ELT warehouse, cross-dialect data migration, file-source ingest, API / multi-DB ETL) | Workflow (rail) | `/api/workflow/engine` | web `workflow` (`workflowSamples.ts`, `store/workflowUiStore.ts`); `packages/workflow-engine/src/definitions.ts` | `workflow.access`, `workflow.design` | engine's own store | web 14; e2e `workflow-designer-roundtrip` |
| `workflow.pipes` | Pipes — db (SQL on every dialect, Postgres / MySQL sources, **DB watermark poll**, **SQL lookup**; every statement goes through `assertSqlAllowed` with the lender's SQL categories), http (request, multi-http, transform, sink, cookies; SSRF: no loopback / metadata / private LAN unless `FOXFLOW_ALLOW_PRIVATE_HTTP=true`), notify (email, SMS, SMTP, **Send chat alert**), control (loop, split, merge, goto, **Switch router**, human gate, sub-workflow), utility (CSV, delimited, JSON / **Write JSON file**, script, text, transforms, dedupe, aggregate, redact, **Sort & Top-N**, verify, files), foxschema (**Schema compare**, **Capture snapshot** via sandboxed host bridge), trigger | Designer palette | (engine) | `packages/workflow-engine/src/pipes/*` (`pipes/db/sql.ts`); server `foxschema-bridge.service.ts` | `workflow.design` | — | workflow-engine 105 |
| `workflow.runs` | Runs — execution panel, per-workflow log (what failed / what to check), cancel a live run, answer a human gate, variables, credentials | Workflow | `/api/workflow/engine` | web `RunsPanel`, `ExecutionPanel`, `VariablesPanel`, `CredentialsPanel` | `workflow.run` | engine's own store | (workflow tests) |
| `workflow.engine` | Engine control plane — settings, health, saved-connection grants (a viewer's grant lends reads only); credential ownership (`workflow_credential_owners`: list/overwrite/delete filtered to the caller's workspaces; linked `foxschema-` ids cannot be created or deleted through the engine route; pre-existing unowned credentials are admin-only); save/start routes refuse SQL the caller's role cannot run; Enable persists immediately, Drain / Disable confirm then persist; in-process Fastify plugins | Workflow → Engine | `/api/workflow`, `/api/hooks`, `/api/triggers` | server `workflow` (`workflow-credential-owners.service.ts`, `engine-routes.ts`); `packages/workflow-engine`; `packages/shared` (workflow types) | `workflow.admin` | `workflow_settings`, `workflow_connection_grants`, `workflow_credential_owners` | server + runtime tests; e2e `workflow-smoke` |
| `cli` | `foxschema` — setup, open, `serve` (foreground server for an embedding app; never stops a server it did not start), compare, migrate, lint, mcp, snapshot, history, connections, drivers (e.g. `drivers install db2`), doctor, search, shortcut, reset-password; TUI screens | Terminal | (packages + local server) | `apps/cli` | — | metadata store | cli 22 |
| `engines.dialects` | 16 engines: SQL generation, compare, splitting, type mapping (`packages/sql/src/providers`) and drivers (`packages/db/src/providers`) | — | — | see [Engines and capabilities](#engines-and-capabilities) | — | — | sql 53, features 62, db 38, db-db2 6; 14 dialect e2e suites |

## Workflows

### Compare → deploy

```mermaid
sequenceDiagram
  actor U as User
  participant W as Web: Compare
  participant S as Server
  participant D as Target DB
  participant H as Snapshots (Lokee)
  U->>W: pick source and target connections
  W->>S: POST /api/schema/load (both sides)
  S->>D: read catalog (packages/db)
  W->>S: POST /api/compare
  S-->>W: diff tree + migration plan (packages/sql)
  U->>W: select objects, Execute
  W->>W: execute gate — missing FK or narrowing opens a review, else confirm
  W->>S: POST /api/migration/execute (NDJSON stream)
  S->>S: target lock, schema.migrate (+ force rules)
  S->>D: run DDL in plan order
  S->>S: record migration_runs (+ git_* when from Git)
  S->>H: capture a version (lokee_versions)
  S-->>W: progress events → Applies
```

### SQL editor — Run

```mermaid
flowchart TD
  A[Run / ⌘↵ / ▶ on a row] --> B{Selection?}
  B -- yes --> C[statements in the selection]
  B -- no --> D{Run checks ticked?}
  D -- yes --> E[ticked statements]
  D -- no --> F[statement at the caret]
  C & E & F --> G[split: SQL statements and code cells<br/>batches of ≤25, 120 req/min]
  G --> H[classify per destination dialect<br/>read / dml / ddl / grant / side-effects]
  H --> I{Safe mode and a write?}
  I -- yes --> J[confirm dialog<br/>INSERT included, no-WHERE acknowledgement]
  I -- no --> K
  J --> K{One transaction?}
  K -- "yes, engine rolls back" --> L[one batch per destination]
  K -- "engine cannot roll back / own BEGIN" --> X[refused with the reason]
  K -- no --> M[statement by statement]
  L & M --> N[POST /api/sql/execute<br/>permission per category]
  N --> O[schema applied; Viewer/Demo read-only session<br/>where the engine has one; page wrap]
  O --> P[results by credential / side by side<br/>→ data compare, peek, edit]
  G -. code cell .-> Q[POST /api/sql/code-cell<br/>sandbox process, sql bridge, Server Beam<br/>or browser -- @py Pyodide]
  Q --> P
  N -. Stop .-> Z[abort request; cancel on PG / MySQL / Oracle<br/>other engines: stop waiting]
```

### Data compare → data migrate

```mermaid
flowchart LR
  A[Same SELECT on ≥2 destinations] --> B[Side by side + Compare data]
  B --> W["Compare 2,000 rows<br/>both sides in key order"]
  B --> C[or align the pages already loaded]
  W --> D[add / edit / delete per target<br/>Sync column picks rows]
  C --> D
  D --> E[Preview SQL]
  E --> F{Safe mode}
  F -- confirm --> G[POST /api/data-migrations/start]
  G --> H[backup snapshot of affected rows]
  H --> I["POST /api/data-migrate/execute<br/>≤ 2,000 ops, one shared cap<br/>Transaction only where it can roll back"]
  I --> J[POST /api/data-migrations/:id/finish<br/>data_migrate_runs]
  J --> K[History: restore from snapshot]
```

### Snapshots — capture, compare, revert

```mermaid
flowchart LR
  A[Capture<br/>POST /api/lokee/capture] --> B[(objects by content hash<br/>lokee_objects / shapes)]
  B --> C[version N<br/>lokee_versions + version_objects]
  C --> D[timeline · graph · compare two versions]
  D --> E[inspect an object across versions]
  D --> F[revert: plan → run on the live DB]
  D --> G[force-migrate a version to another DB<br/>schema.migrate.force]
  F & G --> H[new version records where it came from]
```

### Workflow engine

```mermaid
sequenceDiagram
  actor U as User
  participant W as Web: Workflow
  participant S as Server (in-process engine)
  participant D as Database
  U->>W: design pipes, save
  W->>S: /api/workflow/engine/* (workflow.design)
  S->>S: refuse connections not usable here; classify SQL; credential owners
  U->>W: run
  S->>S: resolve granted connection (workflow_connection_grants)
  S->>D: SQL pipe (assertSqlAllowed per statement)
  S-->>W: run events, a human gate waits for an answer
```

### Access — inspect, build, apply

```mermaid
flowchart LR
  A[Pick connection] --> B[Inspector: who holds what]
  B --> C[Builder: intent → GRANT / REVOKE / account DDL<br/>providers/*/access-sql, user-sql]
  C --> D[Grants stage: review the SQL]
  D --> E[execute in order<br/>stops at the first failure]
  E --> F[Insight / Report: what changed]
```

## Metadata schema

The metadata store (`packages/server/src/database/schema.ts`) is SQLite by
default; migrations are append-only. Solid lines are foreign keys; dotted lines
are id columns the code joins on without a declared key (`workspace_id`,
`git_repo_id`, …).

### Identity and workspaces

```mermaid
erDiagram
  users ||--o| user_preferences : has
  users ||--o{ sessions : "signs in"
  users ||--o{ auth_codes : "codes for"
  users ||--o{ user_identities : "SSO subjects"
  users ||--o{ workspace_members : "member of"
  workspaces ||--o{ workspace_members : has
  workspaces ||--o{ workspace_invites : has
  workspaces ||--o{ workspace_scripts : shares
  users {
    text id PK
    text email
    text app_role
    int active
    int email_verified
  }
  sessions {
    text token PK
    text user_id FK
    text via
    ts expires_at
  }
  auth_codes {
    text code_hash
    text user_id FK
    text purpose
    ts expires_at
  }
  user_preferences {
    text user_id PK
    text last_workspace_id
    text theme
  }
  user_identities {
    text id PK
    text user_id FK
    text provider
    text subject
    text email
  }
  workspaces {
    text id PK
    text name
    text visibility
    text personal_owner_id
    ts archived_at
  }
  workspace_members {
    text workspace_id
    text user_id
    text role
  }
  workspace_invites {
    text id PK
    text workspace_id
    text email
    text role
    ts expires_at
  }
  workspace_scripts {
    text id PK
    text workspace_id
    text title
    big sql
  }
  role_permissions {
    text role
    text permission
  }
  app_settings {
    text key PK
    big value
  }
  email_signups {
    text id PK
    text email
    text kind
    text remote_status
  }
```

### Connections, secrets, data and workflow

```mermaid
erDiagram
  users ||--o{ connections : owns
  users ||--o{ app_secrets : owns
  users ||--o{ cloud_provider_credentials : owns
  users ||--o{ data_migrate_runs : runs
  users ||--o{ backup_settings : saves
  users ||--o{ assistant_activity : "asked AI"
  workspaces ||..o{ connections : "workspace_id"
  workspaces ||..o{ assistant_activity : "workspace_id"
  workspaces ||..o{ app_secrets : "workspace_id"
  workspaces ||..o{ cloud_provider_credentials : "workspace_id"
  workspaces ||..o{ data_migrate_runs : "workspace_id"
  workspaces ||..o| workflow_settings : "workspace_id"
  workspaces ||..o{ workflow_credential_owners : "owns engine credentials"
  connections ||..o{ workflow_connection_grants : "granted to workflows"
  connections {
    text id PK
    text user_id FK
    text workspace_id
    text dialect
    text encrypted_config
  }
  app_secrets {
    text id PK
    text name
    text source
    text encrypted_value
  }
  cloud_provider_credentials {
    text id PK
    text provider
    text encrypted_config
  }
  data_migrate_runs {
    text id PK
    text status
    text dialect
    text table_name
    text ops_json
    text snapshot_json
  }
  backup_settings {
    text user_id
    text dialect
    text settings
  }
  workflow_settings {
    text workspace_id PK
    text config_json
  }
  workflow_connection_grants {
    text connection_id
    text user_id
  }
  assistant_activity {
    text id PK
    text workspace_id
    text user_id
    text connection_id
    text action
    text model
    int input_tokens
    int output_tokens
    int cached_tokens
  }
  workflow_credential_owners {
    text credential_id PK
    text workspace_id
    text created_by
  }
```

### Migrations, Git and snapshots

```mermaid
erDiagram
  users ||--o{ migration_runs : runs
  git_repos ||..o{ migration_runs : "git_repo_id"
  git_repos ||..o{ git_applied : tracks
  git_repos ||..o{ git_activity : logs
  migration_runs ||..o{ git_applied : "run_id"
  users ||--o{ lokee_databases : captures
  lokee_databases ||--o{ lokee_versions : has
  lokee_versions ||--o{ lokee_version_objects : lists
  lokee_databases ||--o{ lokee_latest_objects : "current state"
  lokee_version_objects }o..|| lokee_objects : "object_hash"
  lokee_objects }o..o| lokee_shapes : "shape_hash"
  migration_runs ||..o{ lokee_versions : "migration_run_id"
  migration_runs {
    text id PK
    text status
    text dialect
    text script
    text git_repo_id
    text workspace_id
  }
  git_repos {
    text id PK
    text remote_url
    text default_branch
    text encrypted_token
  }
  git_applied {
    text id PK
    text repo_id
    text path
    text commit_oid
    text run_id
  }
  git_activity {
    text id PK
    text repo_id
    text action
  }
  lokee_databases {
    text id PK
    text fingerprint
    text dialect
    text workspace_id
  }
  lokee_versions {
    text id PK
    text database_id FK
    int version_number
    text root_hash
    text parent_version_id
    text migration_run_id
  }
  lokee_version_objects {
    text version_id FK
    text object_key
    text operation
    text object_hash
  }
  lokee_objects {
    text hash PK
    text object_key
    text object_type
    text shape_hash
  }
  lokee_latest_objects {
    text database_id FK
    text object_key
    text object_hash
  }
  lokee_shapes {
    text shape_hash PK
    text shape_json
  }
```

`schema_migrations` records which of the 38 migrations ran. `email_signups`
is the local archive of first-open wizard and “Email me Fox news” opt-ins
(migration 32). `workflow_credential_owners` (migration 33) records which
workspace an engine credential belongs to; a credential with no row predates
the table and is admin-only. `user_identities` (migration 34) ties a Clerk /
SSO subject to a Fox account. `drift_monitors` / `drift_alerts` (migration 35).
`assistant_activity` (migrations 36–38) records who asked the AI, which query
it wanted, who allowed it, and token counts — never the question text, a row
or a key.

## Engines and capabilities

From `dialectFeatures()` (`packages/features/src/modules/capabilities/dialect-features.ts`),
the one table every screen asks. "—" has a reason string the UI shows.

| Engine | Schema compare | DB access | User mgmt | Command mode | Row editing | Transactions | E2E suite |
|---|---|---|---|---|---|---|---|
| PostgreSQL | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `dialects/postgres` |
| CockroachDB | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ (DDL auto-commits) | `dialects/cockroachdb` |
| YugabyteDB | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `dialects/yugabytedb` |
| MySQL | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ (DDL auto-commits) | `dialects/mysql` |
| MariaDB | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ (DDL auto-commits) | `dialects/mariadb` |
| TiDB | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ (DDL auto-commits) | `dialects/tidb` |
| Db2 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `dialects/db2` |
| SQL Server | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `dialects/mssql` |
| Azure SQL | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `dialects/azuresql` |
| Oracle | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ (DDL auto-commits) | `dialects/oracle` |
| Redshift | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `dialects/redshift` |
| SQLite | ✓ | — | — | ✓ | ✓ | ✓ | `dialects/sqlite` |
| DuckDB | ✓ | — | — | ✓ | ✓ | ✓ | `dialects/duckdb` |
| ClickHouse | ✓ | — | ✓ | ✓ | — | — | `dialects/clickhouse` |
| Redis | — | — | — | — | ✓ (hash keys; lists, sets, sorted sets, streams and JSON read as tables) | — | `redis-editor` |
| MongoDB | — | — | — | — | ✓ | — | `mongodb-sql` |

Redis and MongoDB run a fail-closed SQL subset in the editor (single-table
SELECT / INSERT / UPDATE / DELETE with `column = value` predicates). A MongoDB
SELECT returns only the columns you name; `_id` is text, and a write that uses
that value matches the ObjectId a SELECT showed.

## Tests and known gaps

| Layer | Where | Count |
|---|---|---|
| Unit — dialect knowledge | `packages/sql` | 53 (sql-text, schema-diff, migrations, dialect; access / utilities / Lokee / editor helpers moved to features) |
| Unit — product features | `packages/features` | 62 (access, utilities, lokee-weave, sql-editor helpers, capabilities) |
| Unit — drivers | `packages/db` | 38 (live `*.it.test.ts` behind `FOX_IT_DB=1`); `packages/db-db2` 6 — last counted 2026-12-21 |
| Unit — server | `packages/server` | 178 |
| Unit — web | `apps/web` | 309 |
| Unit — AI / vault | `packages/ai`, `packages/vault` | 3 + 2 |
| Unit — workflow | `packages/workflow-engine`, `packages/server/src/features/workflow` | engine 105 + in-process runtime |
| Unit — CLI | `apps/cli` | 22 |
| E2E (Playwright) | `apps/e2e/src/tests` | 59 spec files (`npm run test:e2e:all`) |

Known gaps and open work (2026-12-28, 0.3.120) — each belongs on the planning board:

| Feature | Gap | Kind |
|---|---|---|
| `schema.snapshots` | Revert scope e2e ("reverts only the ticked object") recorded as failing — re-check | bug? |
| `editor.code` | `code-cell-execute.service.test.ts` timeout test flakes under load (4 s budget includes worker cold start) | test |
| `engines.dialects` | YugabyteDB container stuck on a stale master list (needs a fresh volume) | env |
| `platform.auth` | Manual walk: SSO with real providers, launch session, email verification with real mail (automated part green 2026-10-25) | manual |
| `platform.workspaces` | Workspace ceiling caps by rank; a custom role mapping is not intersected with the account's permissions | improvement |
| `platform.connections` | A requirepass-only Redis saved without its password is not prompted (the **No password** login method is shipped) | improvement |
| `platform.system` | Home → Services is status only; start/stop the Workflow engine (`admin.services`) is later | feature |
| `workflow.designer` | Engine must be enabled in Workflow settings before runs are accepted | feature |
| `utilities.columns` | SQLite type change needs a table rebuild; DuckDB tables with an index are refused (no index columns in the model); Redshift only lengthens a VARCHAR; primary-key / inbound-FK / identity columns refused; large-table mode only on the 8 engines that have it | feature |
| `utilities.dropcolumn` | Not yet on Oracle, Db2, CockroachDB, YugabyteDB, TiDB, Redshift, DuckDB, ClickHouse; Azure SQL shares SQL Server's code and is unit-tested only; SQLite refuses a drop that needs a table rebuild; partitioned and inherited tables refused | feature |
| `utilities.trace` | Top-SQL: CockroachDB and Redshift digests not supported; Postgres needs `pg_stat_statements` | feature |
| `utilities.insights` | Server Config: DuckDB and Redshift not supported | feature |
| `editor.run` | Pinned-connection cap is 20 per database (`FOX_EDITOR_MAX_SESSIONS_PER_DATABASE`); a shared demo user with many tabs can be locked out | feature |
| `editor.run` | **Stop** cannot cancel a statement on SQL Server, Azure SQL, SQLite, DuckDB, ClickHouse, Redis, MongoDB or Db2 (Fox stops waiting; the statement may still finish) | feature |
| `editor.code` | Production `-- @py` cells need `FOX_PYODIDE_CDN=1` so CSP allows the pinned Pyodide WASM | feature |
| `editor.run` | Oracle `SELECT seq.NEXTVAL` fails in the editor because of the paging wrapper (ORA-02287) | bug |
| `editor.results` | Db2 `rowCount` is not reported (other engines use `affected-rows.ts`) | feature |
| `platform.system` | Per-user API rate limit is close to busy-session polling (drivers, activity, updates) | improvement |
| `schema.compare` | `definition-text.ts` strips both schemas, so compare can hide view-body drift after a schema requalify | bug |
| `schema.snapshots` | Oracle `DROP … CASCADE CONSTRAINTS` also drops FKs of tables left out of a selective revert (shown in preview) | feature |
| `utilities.indexes` | Safe Index Advisor has no B-tree recommendations for Redshift (SORTKEY) or ClickHouse (MergeTree) | feature |

## Planning work

The planning board (a shared page) holds one row per work item. A work item is:

| Field | Values |
|---|---|
| Feature | an ID from this page (`editor.peek`, …), optionally a sub-feature |
| Kind | bug · improvement · test · new sub-feature · manual test |
| Title, detail | what and why; the failure for a bug |
| Status | backlog → scheduled → in progress → in review → done (or blocked) |
| Priority | P0 (data loss / security) · P1 · P2 · P3 |
| Owner, target | who, and the date or sprint |
| Links | PR, branch, issue, plan |
| Manual test | last run date, result (pass / fail / partial), notes |

Every feature and every engine (`dialect.postgres` … `dialect.mongodb`) has a
test-and-fix pass on the board, in the waves the
[test and fix plan](../testing/test-plans/2026-10-25-feature-and-dialect-test-plan.md) sets.

Before starting an item, read its row in the [Feature catalog](#feature-catalog):
the **Tests** column names the specs that must still pass, the **Perms** column
the guard a change must keep, the **Tables** column the migrations it may need
(append-only). A manual-test pass for a feature walks its sub-features in the
order listed.

## Keeping this page true

Re-measure after a feature lands or moves:

```bash
# routes per area (the contract test pins every route)
grep -oE "path: '/api/[a-z-]+" packages/server/src/api/http-contract.test.ts | sort | uniq -c
# server feature modules
ls packages/server/src/features
# frontend features
ls apps/web/src/frontend/features
# metadata tables
grep -oE "CREATE TABLE IF NOT EXISTS [a-z_]+" packages/server/src/database/schema.ts
# e2e specs
find apps/e2e/src/tests -name '*.test.ts' | wc -l
```

A new feature adds a catalog row, a tree node and, if it stores anything, its
tables in the schema diagram.

The interactive page, [feature-map.html](feature-map.html), is generated. Edit
its inventory in `docs/architecture/feature-map/data.js` (its layout in `template.html`, its
script in `app.js`; the diagrams come from this page), then rebuild it. Never
edit the page itself: `feature-map-build.test.ts` fails while it differs from
the build.

```bash
npm run docs:feature-map
```
