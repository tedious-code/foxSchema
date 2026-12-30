# Where things live

A map of the repository, and where a change belongs.

## Packages

```
packages/sql                Dialect knowledge: SQL generation, schema compare,
                            statement splitting, type mapping. No dependencies,
                            no Node built-ins — it runs in a browser too.

packages/features           Product features built on sql: access and users, DBA
                            utilities, backup, Lokee Weave, SQL editor helpers,
                            command mode, the capability table. Pure like sql,
                            and depends only on it.

packages/ui-shared          The part of sql the web app may use: each name the
                            frontend needs, re-exported by reference. The
                            frontend imports this, never sql directly.

packages/db                 Database drivers and the connection runtime: connection
                            factory, pooling, circuit breaker. Depends on sql.
                            Redis keys-as-tables live in `providers/redis/redis.keyspace.ts`
                            (prefix tables vs collection tables; bounded scans).
                            MongoDB (`providers/mongodb/mongodb.adapter.ts`) shows
                            `_id` as text, matches an ObjectId hex a SELECT showed,
                            and projects only named columns (Mongo would otherwise
                            add `_id` to every find). `mongodb.provider.ts` lists
                            collections with the fields of a 100-document sample,
                            for browsing and the connection test only.

packages/db-db2             IBM Db2 as an add-on to db: the ibm_db adapter, schema
                            provider and clidriver set-up. Registers itself through
                            db's `registerDialectPlugin` (`plugins/dialect-plugin.ts`);
                            the app and CLI call `registerDb2()` at startup, and
                            `openDatabase('db2')` loads it on demand. db never
                            imports it. Db2 *SQL* stays in sql.

packages/shared             Contracts the frontend, server and CLI must agree on:
                            permission names, error codes, wire message shapes,
                            the COMMUNITY_NAV registry (`nav.ts`), the
                            shared data-migrate cap (`DATA_MIGRATE_MAX_OPS`),
                            GET `/api/system/services` (`service-status.ts`),
                            GET `/api/system/drivers` (`driver-inventory.ts`),
                            and the connection-name rule (`connection-name.ts`:
                            120 characters, no control characters).
                            The workflow engine's control-plane contract lives here
                            too (`workflow-types.ts`, `workflow-constants.ts`):
                            config, health, sinks, overlap policy, the service
                            token and internal route names, connection grants and
                            COMMUNITY_WORKSPACE_ID. Browser-safe.

packages/workflow-engine    The workflow engine: definitions, compiler, runtime,
                            SQLite stores, credentials and the built-in pipes
                            (`src/pipes/*`: SQL on every FoxSchema dialect, files,
                            HTTP, email/SMS/chat, control flow, FoxSchema compare
                            / snapshot). Node only. Depends on
                            sql, shared and db — db loaded on first use.
                            `src/definitions.ts` is the browser-safe subset.

packages/ai                 The AIs Fox can ask. One folder per API in `providers/`
                            and one entry each in `providers/registry.ts`, which
                            also lists the services known by name; `router/` picks
                            the model for a mode or Auto; `usage/` counts cost.
                            Depends on nothing. Keys, limits and permission are
                            the server's.

packages/vault              How stored secrets are protected: the encryption, the
                            key file, and `MasterKey`, the rules for finding,
                            making and moving the key of a personal install.
                            Depends on nothing; the CLI hands in the system
                            keychain as a `CredentialVault`. The server only
                            reads its key from the environment.

packages/server             The backend: HTTP layer, feature modules, metadata store.

apps/web                    The frontend, plus the entry point that serves it.
apps/cli                    The `foxschema` command line tool.
apps/e2e                    Browser tests that drive the running application.

The in-process workflow engine is `packages/server/src/features/workflow/runtime`
(runbook: docs/guides/workflow.md).
```

Imports may only run in one direction:

```
sql  ←  features
sql  ←  db  ←  db-db2
sql, features, db, db-db2  ←  server  ←  web (serving entry only), cli
sql, features  ←  ui-shared  ←  web (frontend)
sql, features  ←  shared     ←  server, web, cli, workflow-engine
sql, shared, db  ←  workflow-engine  ←  server
ai     ←  server
vault  ←  server, web (serving entry only), cli, workflow-engine
```

`packages/sql/src/purity.test.ts`, `packages/features/src/purity.test.ts`,
`packages/shared/src/purity.test.ts`, `packages/ai/src/purity.test.ts`,
`packages/vault/src/purity.test.ts`,
`packages/ui-shared/src/ui-shared.test.ts` and
`apps/web/src/frontend/architecture.test.ts` enforce this. The frontend must
never import `@foxschema/db` or `@foxschema/server`, and takes dialect code
from `@foxschema/ui-shared`, never `@foxschema/sql` or `@foxschema/features`
directly.

### Nav registry — `packages/shared/src/nav.ts`

`COMMUNITY_NAV` is the single source for activity-rail ids and RBAC gating.
`filterNav(items, can, flags)` hides items by permission and optional feature
flags (`workflow`, `enterprise.channels`).

## Dialect knowledge — `packages/sql/src`

```
interfaces/  The shared vocabulary: TableSchema, TableDiff, MigrationStep.
providers/   One folder per dialect — settings (`*.settings.ts`), SqlDialect
             (`*.sql-dialect.ts`) and connection helpers. Feature SQL per
             dialect lives in packages/features/src/providers.
             `dialectFamily()` in `provider-settings.ts` maps wire-compatible
             relatives onto mysql / postgres / sqlserver.
cores/       Connection strings, and shaping catalog rows into TableSchema.
modules/     One folder per domain, named to match the frontend feature
             that consumes it.
```

| Folder | What it covers |
|---|---|
| `dialect` | The `SqlDialect` contract, the registry, type mapping, capability flags |
| `sql-text` | Shared tokenizer (`sql-tokens.ts`), per-dialect readings (`sql-readings.ts`), statement splitting, and SQL templating. Classifiers (`sqlStatementCategories`, …) take the destination dialect and ask every way it can lex the text. T-SQL batches with no `;` are split in `tsql-batch.ts` (fail-closed: a second statement's verb is never a hidden read). `EXPLAIN ANALYSE` / MySQL `EXPLAIN ANALYZE` of a write is a write (`sql-splitter.ts`). `side-effects.ts` prices functions and statements that act outside the rows they read (`pg_terminate_backend`, `LOAD_FILE`, `OPENQUERY`, `COPY … PROGRAM`, DuckDB `read_*`, …) as `ddl`. `implicit-commit.ts` names statements that make an open transaction permanent (DDL on MySQL / MariaDB / TiDB / Oracle / CockroachDB, Db2 `ADMIN_CMD`, `COMMIT` / `SET autocommit`). Code fences (`-- @js` / `-- @node` / `-- @py`) that reach the database are `--` comments. CREATE / ALTER FUNCTION, PROCEDURE and TRIGGER bodies stay one statement (inner `;` do not split). |
| `schema-diff` | Comparing two schemas, and browsing one. `normalizeDefinitionText` is shared with Lokee |
| `migrations` | Generating DDL, ordering drops (cross-phase: dependents before parents; Oracle `DROP … CASCADE CONSTRAINTS`), validating a plan |
| `query-subset` | The fail-closed SQL subset Redis and MongoDB run (`query-subset.ts`). MongoDB refuses `$`-prefixed field names and object/array filter values; Redis refuses non-scalars. |

`dialect` and `sql-text` are the foundations: the other folders build on
them, never the reverse.

Everything here is the **core**: what a schema-diff-and-migrate tool needs on
its own. `src/core-boundary.test.ts` fails if a file that is not core (a
feature domain, or a provider concern other than sql-dialect / settings /
connection) appears in this package, or if a core file imports one.

## Product features — `packages/features/src`

```
providers/   Feature SQL per dialect: Access SQL (`*.user-sql.ts`, `*.access-sql.ts`,
             `*.os-account.ts`), backup/restore commands (`*.backup.ts`, registered in
             `modules/utilities/backup.registry.ts`), safe column change
             (`*.column-change.ts`, registered in `modules/utilities/column-change.registry.ts`),
             Drop Type (`*.type-drop.ts`, in `modules/utilities/type-drop.registry.ts`),
             DBA utilities, index fragmentation, table insight and command mode (`*.cli.ts`).
modules/     One folder per feature domain.
```

| Folder | What it covers |
|---|---|
| `lokee-weave` | Content-addressed schema versioning and revert |
| `sql-editor` | FoxScript parsing, code cells, SELECT aliasing, column origins |
| `access` | Permission intent, effective access, GRANT/REVOKE and account DDL (facades; emitters live in `providers/<dialect>`) |
| `utilities` | DBA queries: server insights, index fragmentation (`isSafeIndexFragmentationCustomSql`: one read-only SELECT; Db2 defrag is `providers/db2/db2.index-fragmentation.ts`), backup/restore command builders, SQL Tracer, safe column change (`planColumnChange` in `column-change.ts`; per-engine SQL in `providers/<d>/*.column-change.ts`, registered in `column-change.registry.ts` — all 14 SQL engines; omit one to answer "not yet"). A type change is `alterTypeSteps` in place by default; large-table mode is `rebuildSteps` + `progressSql` (`columnChangeLargeTable`). Safe Index Advisor, Health Scorecard, Server Config drift, and Top-SQL Profiler live in the web feature (`apps/web/.../utilities/lib` and `access/top-sql.service.ts` / `server-config.service.ts` on the server). |
| `migration-lint` | What a migration script would break, read from its text (`foxschema lint`, the MCP server) |
| `command-mode` | Per-engine CLI command builders |
| `capabilities` | Which feature each engine supports, and the reason when not |

Features import core code only through the `@foxschema/sql` barrel, never by
path (`src/purity.test.ts`); domains may depend on each other but not in a
cycle (`src/modules/architecture.test.ts`).

Code outside this package imports the `@foxschema/sql` barrel; the frontend
imports the same names from `@foxschema/ui-shared`. Module paths
are internal — `exports` in `package.json` maps only `.`, so a deep import
does not resolve.

## Backend — `packages/server/src`

```
api/         The HTTP server itself: Fastify setup, security headers, static
             assets. Declares no routes.

app/         The feature registry (`feature-registry.ts`): every feature's
             module, composed into the route tree with its guards. Adding a
             feature is one line here.

platform/    Capabilities every feature needs. Never imports a feature.
  identity/      accounts, sessions, the session guard (`auth.guard.ts`),
                 SSO, sign-in for the desktop app (`app-sign-in`), sign-in mail,
                 first-run setup code (an account made without it is limited:
                 `serverUnconfirmed`), sign-in settings.
                 `auth.guard` refuses an account without `app.write` unless
                 the route is GET or declares `reads`.
  authorization/ RBAC role permissions, the permission guard, one admin or several,
                 read-only (`read-only.ts`: `requestAllowed`, `READ_ONLY_ACCOUNT`);
                 who may send inline connection details
                 (`connection-access.ts`: `mayUseInlineConnections` — 403 on
                 compare / execute / migrate / history unless the caller may
                 save connections in that workspace)
  settings/      install-wide key/value settings (`app_settings`)
  connections/   saved connections (encrypted) and resolving a connection ref
  workspaces/    which workspace a request acts in (`resolveWorkspace`,
                 `ensurePersonalWorkspace`, `backfillWorkspaces`);
                 `cappedRole` / `workspaceRoleCeiling` so a personal workspace
                 lends no more than its account holds;
                 `WorkspaceScope` is the argument services take instead of a
                 bare user id
  runtime/       deployment posture: listen host, local install
  contracts/     ActorContext and ServiceError
  guards/        origin policy (`FOX_ALLOWED_ORIGINS`, literal LAN IPs in dev),
                 rate limit, idempotency, target locks
  http/          request/response types, router (`reads` marker for a POST that
                 only reads), Fastify binding, responses
  db/            database error shaping
  crypto/        secret encryption
  logger/        Pino config + redaction; opt-in Sentry (`sentry.ts`)

features/    One folder per business domain (see below).

internal/    Callable in-process but deliberately not exposed as API:
             driver install, update checks, cloud secrets.

database/    The metadata store and its migrations.
```

### Backend features

| Folder | What it covers |
|---|---|
| `access` | Database permission inspection and DBA utilities. Index-fragmentation custom SQL is gated read-only in `index-fragmentation.service.ts` (same tokenizer as `/sql/execute`). Top-SQL Profiler is `top-sql.service.ts` (`POST /schema/top-sql`, `utility.trace`). Server Config Inspector is `server-config.service.ts` (`POST /schema/server-config`, `utility.access`; secrets redacted). |
| `system` | Health and version, updates, app info, the metadata-database probe, activity, Home Services (`GET /api/system/services` → `readServiceStatus`: API always `running`; engine `running` / `not_configured` / `unreachable` from the workflow `/health` probe). Status only — start/stop is later. Home Drivers (`GET /api/system/drivers`, `POST .../install|update|remove` → `drivers.service`: one row per npm package; `admin.drivers` to change; only `better-sqlite3` cannot be removed). |
| `admin` | Users and roles, secrets, cloud credentials, policy |
| `backup` | Per-user backup defaults (`GET`/`PUT /api/backup-settings`). Commands themselves are built in `@foxschema/features` (`modules/utilities/backup.ts` + `providers/<d>/*.backup.ts`); the panel runs only a server-side SQL backup, after confirmation, and lists the backups the server recorded (`backupHistoryQuery`); restores are never run. |
| `auth` | Sign-in, setup, password and SSO routes (the services are `platform/identity`) |
| `compare` | Schema comparison |
| `connections` | Routes for saved database connections, driver check/install and connection tests; the store is `platform/connections` (`authMethod` / `domain` on encrypted `ConnectionOptions`; `none` for Redis/MongoDB with no auth; NTLM is adapter-side). Create and update share `checkConnectionName` (`packages/shared`): free text, 120 characters, no control characters — a narrower form-only rule used to rewrite saved names on edit. |
| `data-migrate` | Moving data between databases. The route and the editor share `DATA_MIGRATE_MAX_OPS` (2,000) from `@foxschema/shared`. After commit, `sequence-resync.ts` advances PostgreSQL / YugabyteDB / CockroachDB sequences past explicit ids (never backwards). ClickHouse plans are add-only. |
| `drift` | Scheduled drift alerts. `drift-reader` reads both sides and refuses a read it cannot trust, `drift-changes` turns a comparison into named, hashed changes, `drift.service` decides what is news (`known_changes`) and what failed, `drift-scheduler` polls for due monitors once the server listens and claims each one in the metadata database. Snapshot baselines are Lokee versions (`tablesAtVersion`, `comparableWithVersion`). Its own feature, not a workflow: workflows are install-wide and keep nothing between runs. |
| `feedback` | Reports from the toolbar's bug button (`POST /api/feedback`), checked and handed to the Fox mail service, which emails them to the team. The recipient is set at the service (`packaging/wordpress/foxschema-mail.php`), never in a request |
| `assistant` | The AI chat, and the question a workflow's Ask AI step asks (`assistantFor(ctx).service.askForWorkflow`: one instance per server, so both share the limits). `workflow-draft` turns a workflow the AI drafted into a checked document, from an allow-list of steps. The AIs themselves are in `packages/ai`; `assistant-guards` turns its errors into the API's. `assistant-usage` adds up tokens and cost by day, person and model. `assistant-guards` holds the daily limits, the limits on work at once and the breaker per AI. `assistant.service` runs the chat: the AI may look up structure (`assistant-schema`, an allow-list of names, types and keys) and ask to run a query, which only the person's answer runs. `safe-select` is the allow-list such a query must pass. `assistant-chats` keeps chats in memory, `assistant-activity.store` the record of who allowed what, `assistant-settings.service` the keys, AIs, modes, limits and allowed connections |
| `files` | File uploads, querying an uploaded file, the import machinery (parsers, column detection, the parse worker pool) and the database-file picker (`file-browse.ts` refuses another install's metadata / workflow SQLite by table content, immutable read-only, fail-closed) |
| `git` | Git repositories migrations are committed to: bare local copies through isomorphic-git, branches, fetch / pull / push, and the guarded HTTP client that refuses private addresses. Plan: [plans/2026-10-02-migrations-in-git.md](../plans/2026-10-02-migrations-in-git.md) |
| `history` | Schema history and revert (Lokee Weave) |
| `migration` | Applying DDL migrations, and their run history. Skip-failures keeps plan order and holds later destructive steps once anything failed (`PARTIAL_SUCCESS`). `committedSteps` is listed when a statement committed on its own (MySQL-family / Oracle / CockroachDB DDL, Db2 `ADMIN_CMD`) instead of claiming a full rollback. |
| `schema` | Reading a schema |
| `sql-editor` | SQL editor, code cells, sandboxed execution. Node cells spawn `node --permission` (`code-cell-sandbox.service.ts`); `fetch` SSRF is `code-cell-fetch-guard.service.ts`. Browser `-- @py` / `-- @python` cells are `apps/web/.../pythonCellRunner.ts` (Pyodide WASM; no server Python, no `sql` bridge). `sql-execute.service.ts` (`runStatements`) applies the saved schema (`adapter.setCurrentSchema`) then optionally `BEGIN`s one transaction for the batch (`MAX_STATEMENTS` 25; 120 SQL requests a minute). **Stop** aborts the request; `statement-cancel.service.ts` asks PostgreSQL-family, MySQL-family and Oracle to cancel (`canCancelStatement` in `@foxschema/shared`). `POST /sql/explain` is SQL Server / Azure SQL SHOWPLAN_XML only; other engines wrap `EXPLAIN` in the browser (`explainPlan.ts`). Paging wrap is `sql-page-wrap.service.ts` (`wrapSqlForOrderedPage` for a compare window: outer ORDER BY, `limit + 1`; T-SQL multi-statement input is not pageable). Editor sessions (`editor-session.service.ts`): one dedicated connection per user, tab and destination while a transaction or session setting is open (`POST /sql/execute` `session` field; `POST /sql/session/release` rolls it back). Cap `FOX_EDITOR_MAX_SESSIONS_PER_DATABASE` (default 20). Viewer / Demo (and their code cells) run in a read-only session on PostgreSQL, CockroachDB, YugabyteDB, MySQL, MariaDB and Oracle (`read-only-session.service.ts`); a connection whose reset fails is discarded, not returned to the pool. One-transaction batches that would commit mid-batch, or that carry their own BEGIN / COMMIT / ROLLBACK, are refused (`oneTransactionRefusal` in `editor.routes.ts`, same rules as `implicit-commit.ts`; T-SQL `IF` / `WHILE` … `BEGIN` … `END` allowed). |
| `sql-trace` | SQL Tracer sessions: start / events / stop. Live reads the engine's session list; Fox activity is statements this install ran on a saved connection (`platform/sql-activity`). Redacted; 15 min / 10,000 statements. |
| `users` | Profile, preferences, first-run wizard |
| `workspaces` | Shared workspaces: create, switch, members, invites, public or private (`/api/workspaces`). Which workspace a request acts in is `platform/workspaces`. A personal workspace's invites and memberships are capped at the account's role (`workspace-role-ceiling.test.ts`). Admins list every workspace (`GET /all`) and open one only by joining. |
| `workflow` | Workflow engine settings and health; the engine proxy (an allowlist of engine routes, each behind a `workflow.*` permission); saved-connection grants; credential ownership (`workflow-credential-owners.service.ts`, migration 33); and the token-guarded internal routes the engine calls to resolve a granted connection and read its settings. Save, run, and steering (cancel / resume / answer a paused run) refuse a connection the caller cannot use in this workspace (`WorkflowConnectionGrants.notUsableBy`) and refuse SQL the caller's role cannot run (`assertSqlAllowed` / `sqlUseIn`). FoxSchema-native pipes (`source.foxschema.compare`, `sink.foxschema.snapshot`) go through `foxschema-bridge.service.ts` (granted connections, same workspace). Runbook: [workflow.md](../guides/workflow.md). |

Every feature folder has an `index.ts` exporting its `ServerFeatureModule`
and its public API; other features import only that
(`packages/server/src/architecture.test.ts`). Inside a feature:

```
index.ts         the module (id, mounts, access) and what other features may use
*.routes.ts      paths, methods and which guards run
*.guard.ts       admits or refuses a request
*.handler.ts     one endpoint: read the request, call a controller
*.controller.ts  orchestrates services for one feature
*.service.ts     business logic, no HTTP types
*.worker.ts      worker entrypoints — these are loaded by file path,
*-thread.ts      so renaming one needs a matching update at the call site
```

A feature uses the layers it needs; it does not create empty ones.

## Frontend — `apps/web/src/frontend`

```
app/         The application shell and settings screens. Home's Services card
             is `app/shell/ServiceStatusCard.tsx` (`GET /api/system/services`
             via `shared/api/servicesApi.ts`); it does not start or stop anything.
             Drivers sit under it: `app/shell/DriverInventoryCard.tsx`
             (`GET /api/system/drivers`). Keyboard shortcuts: `?` or the toolbar
             help button opens `app/shell/KeyboardShortcutsModal.tsx`.
  features/    The view registry: `featureRegistry.ts` (each view's rail
               button, who may see it, where
               someone goes who may not, what it adds to the top toolbar,
               and its lazy entry). `NAV_FLAGS.workflow` is `true`: Workflow is
               on the activity rail and the command palette. App.tsx, the toolbar,
               the activity rail and prefetch all read it.
features/    One folder per business domain. The files at its root are its
             public API; its folders (components/, state/, lib/, api/) are
             internal.
  index.ts     light enough for the first screen: state, helpers, and
               `load…` functions for lazy components
  view.ts      the workspace, loaded on demand by the registry
  toolbar.ts   what the view adds to the top toolbar
  ui.ts        heavier components other features compose (schema-diff,
               sql-editor); import it only from code loaded on demand
  state.ts     the SQL editor store, kept off the first screen
platform/    App-wide state every feature reads: `authStore` (who is signed in,
             what they may do), `toastStore`, `uiStore` (appearance, the
             active view) and `viewIds.ts` (every workspace view).
shared/      Reusable anywhere: api clients, ui components, lib, utils.
```

Adding a workspace view: its id in `platform/viewIds.ts`, its entry in
`app/features/featureRegistry.ts`, and the feature's `view.ts`. No shell file
changes. `app/features/featureRegistry.test.ts` pins rail order, labels,
test IDs and every redirect.

Imports run downward only: `app → features → platform → shared`. From
outside a feature, only its root files may be imported (`vi.mock` in a test is
exempt), and no static import cycle may cross a feature boundary.
`architecture.test.ts` enforces all three.

### The SQL editor store, and how it is being reduced

`features/sql-editor/state/useSqlEditorStore.ts` is the largest file in the repository and the
most-changed one. It is being shrunk a slice at a time rather than rewritten,
because a file with that much churn is the worst possible candidate for a
big-bang refactor.

The rule, when you touch it: **take one slice of logic that does not need the
store, move it to its own module beside the store, and test it there.** The
store keeps the async orchestration — `get()`, `set()`, API calls — and imports
the pure part. Re-export the moved symbols from the store so existing callers
do not churn.

Done so far:

| Module | Covers |
|---|---|
| `state/sqlEditorTabLogic.ts` | Which statements a run executes, from the caret offset |
| `state/sqlEditorDataPeek.ts` | Peek panel shape, the drill tree, limit clamping, run generations |
| `lib/oneTransaction.ts` | Whether a batch can be One transaction (same rules as the server) |
| `lib/editorSession.ts` | Per-page session ids, destination transaction flags, `POST /sql/session/release` |

Next candidates, roughly in order of how tangled they are: results paging and
the page-epoch guard, bookmarks and recents, SQL variables.

### Frontend features

| Folder | What it covers |
|---|---|
| `access` | Permission builder, inspector and report |
| `admin` | User and role administration |
| `auth` | Sign-in, SSO buttons (`ClerkSignIn` opens Clerk's page when it is the sign-in page; `SsoButtons` lists the install's own apps and retries after a network error), onboarding |
| `compare` | The Compare workspace: its store (connection pair, compare result, deploy selections), toolbar, schema tree, object detail panel, browse bar, deploy dialogs and migration progress. `lib/executeGate.ts` decides whether Execute may run and what a click opens (missing-FK / narrowing review vs confirm). |
| `connections` | Connection modal (login method: password / Windows / LDAP), credential manager with cloud provider credentials, database settings |
| `drift` | Drift monitors and their alerts. `index.ts` is only the email link (`useDriftLink`), which the first screen loads |
| `assistant` | The AI chat and the admin AI tab (providers, usage and cost, permissions, activity), both loaded on demand. The SQL Editor mounts the chat with its own SQL; `app/shell/AssistantDrawer` mounts it beside every other screen. `index.ts` holds the store and `AskAiButton`, which any screen can put beside its SQL or report |
| `lokee-weave` | Schema history graph and version compare (Snapshots workspace) |
| `migrations` | Migration run history (Applies on the rail): search, status filter, open script in the SQL Editor, bulk delete |
| `schema-diff` | Diff rendering shared by compare and history |
| `sql-editor` | SQL editor, its store (`oneTransaction`, `selectOnlyConnection` so the schema browser's connection is the one Run hits; opening a sample bookmark keeps checked Destinations; Destinations are per-tab unless **Shared**; `cancelRun` / `stoppedMessage`), results grid (`DataGrid` Find, Record view, staged inline edits), data peek, Explain (`lib/explainPlan.ts`), Python cells (`pythonCellRunner.ts`), the shared Monaco setup (`monaco.ts`) (Index/Clone/Query files live in `utilities`). The run rail's **In [n]** selects only that statement. Session badge / End session: `TabSessionBadge`. |
| `utilities` | Own workspace: clone table, Rename Column (`ColumnChangePanel` → `planColumnChange` in the browser; Run / Execute all use `/sql/execute`), Drop Type (`TypeDropPanel` → `planTypeDrop`), Drop Column (`ColumnDropPanel` → `/schema/column-dependencies` → `planColumnDrop` in the browser), index management, backup & restore commands, server insights, SQL Tracer, query files, DB users & grants |
| `workflow` | Workflow designer (canvas, inspector, triggers, SQL and script editors; `workflowUiStore.designerDraft` keeps the graph across rail switches), **Add samples** (`lib/workflowSamples.ts`, 25 workflows), runs (`RunsPanel` cancel / answer a paused human gate, per-workflow log), variables, credentials and engine settings — through the engine proxy, plus linking saved connections to workflows |
| `workspaces` | The rail's workspace button (`WorkspaceRailButton`) and the menu it opens: switch, invite, join public, members, settings. Admin → Workspaces lists every workspace; opening one is joining. Editor localStorage is keyed by workspace (`shared/lib/editorWorkspaceStorage.ts`). |

## Where does my change go?

| Change | Where |
|---|---|
| New API endpoint | `packages/server/src/features/<domain>/`, mounted in that feature's `index.ts` |
| A new feature | `npm run feature:new -- <id>`: scaffolds the server module and the web feature and registers both ([FEATURE-MODULE-GUIDE.md](FEATURE-MODULE-GUIDE.md)) |
| A new server feature by hand | its folder + `index.ts`, then one line in `packages/server/src/app/feature-registry.ts` |
| Dialect-specific SQL | `packages/sql/src/providers/<dialect>/` |
| A new driver | `packages/db/src/providers/<dialect>/` (a driver too heavy for every install becomes an add-on package, like `packages/db-db2`) |
| Something the frontend and backend both need | `packages/shared/src/` |
| The browser needs a function or type from `@foxschema/sql` | Add it to `packages/ui-shared/src/index.ts`, then import it from `@foxschema/ui-shared` |
| New screen or panel | `apps/web/src/frontend/features/<domain>/` |
| Reusable UI or helper | `apps/web/src/frontend/shared/` |
| Calling an API endpoint | use `api` from `@/shared/api/client` — never `fetch` directly |
| SQL for permissions or accounts | `packages/features/src/modules/access/` (facade) + `packages/features/src/providers/<dialect>/*.user-sql.ts` / `*.access-sql.ts`. Db2 OS-user docker steps: `buildDb2OsUserInstructions`. |
| Backup / restore commands for an engine | `packages/features/src/providers/<dialect>/*.backup.ts` registered in `modules/utilities/backup.registry.ts`. Saved folder/format defaults: `packages/server/src/features/backup/`. |
| Safe column-change SQL for an engine | `packages/features/src/providers/<dialect>/*.column-change.ts` registered in `modules/utilities/column-change.registry.ts`. The facade (`planColumnChange`) finds impact, blockers, and lossy type-conversion warnings; omit the engine to answer "not yet" rather than guessed SQL. Implement `alterTypeSteps` (in-place default) and optionally `rebuildSteps` + `progressSql` (large-table mode). A change the engine cannot make is `refuse`. The panel is `apps/web/.../ColumnChangePanel.tsx`; Run / Execute all go through `POST /api/sql/execute`. |
| Drop Column scan or SQL for an engine | `packages/features/src/providers/<dialect>/*.column-drop.ts` registered in `modules/utilities/column-drop.registry.ts`. The dialect gives read-only catalog `queries` and a pure `read` of their rows; `planColumnDrop` decides drop / rebuild / block / review for every engine. Names inside stored SQL are found by `column-drop-text.ts` (the shared lexer, never a regex). A query that fails becomes a gap on screen, never an empty answer. Omit the engine to answer "not yet". Prove it in `packages/server/src/features/access/column-drop-live.test.ts`. |
| Drop Type SQL for an engine | `packages/features/src/providers/<dialect>/*.type-drop.ts` registered in `modules/utilities/type-drop.registry.ts`. The facade (`planTypeDrop`) finds the columns, types and dependents; the dialect gives `kindOf`, `suggestReplacement`, `convertColumnSteps` (throw to refuse a column) and `dropStep` (never CASCADE). Omit the engine to answer "no user-defined types". The panel is `apps/web/.../TypeDropPanel.tsx`. |
| Home Services / engine reachability | `packages/server/src/features/system/service-status.ts` (`GET /api/system/services`). Types in `packages/shared/src/service-status.ts`. The card is `apps/web/.../app/shell/ServiceStatusCard.tsx`. |
| Home Drivers inventory | `packages/server/src/features/system/drivers.service.ts` (`GET /api/system/drivers`, install/update/remove). Types in `packages/shared/src/driver-inventory.ts`. The card is `apps/web/.../app/shell/DriverInventoryCard.tsx`. |
| Where the encryption key is kept, or how it is found | `packages/vault/src/master-key.ts`; the keychain itself is `apps/cli/src/runtime/keyring.ts` |
| Another AI service that speaks a known API | One entry in `SERVICES`, `packages/ai/src/providers/registry.ts` |
| Another AI API | A folder in `packages/ai/src/providers/` with an `AiAdapter`, and one entry in `ADAPTERS` in `registry.ts` |
| A dialect capability the app must branch on | `packages/features/src/modules/capabilities/` (`dialect-features.ts`) and `packages/sql/src/modules/dialect/` |
| Guard or cross-cutting HTTP concern | `packages/server/src/platform/` |
| How a dialect lexes SQL (permission gates, splitter) | `packages/sql/src/modules/sql-text/sql-readings.ts` + `sql-tokens.ts`. T-SQL batches: `tsql-batch.ts`. Implicit commit / One transaction: `implicit-commit.ts`. Side-effect reads (`pg_terminate_backend`, `COPY … PROGRAM`, …): `side-effects.ts`. Do not add a second scanner. |
| Editor sessions (BEGIN then later ROLLBACK) | `packages/server/src/features/sql-editor/editor-session.service.ts`; web `lib/editorSession.ts`. Env: `FOX_EDITOR_MAX_SESSIONS_PER_DATABASE`, `FOX_EDITOR_SESSION_IDLE_MS`, `FOX_EDITOR_TRANSACTION_IDLE_MS`. |
| Stop a running statement | `packages/server/src/features/sql-editor/statement-cancel.service.ts`; `canCancelStatement` in `packages/shared/src/statement-cancel.ts`; web `cancelRun` |
| 1-click EXPLAIN | web `lib/explainPlan.ts` (wraps read-only SQL; refuses writes and pasted ANALYZE). SQL Server / Azure SQL: `POST /api/sql/explain` |
| Browser Python cells (`-- @py`) | `apps/web/.../pythonCellRunner.ts` + `pythonCell.worker.ts`. Production CSP: `FOX_PYODIDE_CDN=1` |
| Production error reporting | `packages/server/src/platform/logger/sentry.ts` (`SENTRY_DSN`, `SENTRY_FRONTEND_DSN`). Scrubs SQL, credentials and rows. |
| Viewer / Demo read-only session | `packages/server/src/features/sql-editor/read-only-session.service.ts` (shared by `runStatements` and code cells). |
| Inline connection details (SSRF) | `packages/server/src/platform/authorization/connection-access.ts` (`mayUseInlineConnections`). 403 on sql/execute, migration, history, data-migrate, compare/schema load. |
| Data-migrate sequence resync | `packages/server/src/features/data-migrate/sequence-resync.ts` (PostgreSQL family after commit). |
| Workflow engine credential ownership | `packages/server/src/features/workflow/workflow-credential-owners.service.ts` (`workflow_credential_owners`). |
| Workspace membership, invites, public / private | `packages/server/src/features/workspaces/`; request scope is `platform/workspaces`. Services take `WorkspaceScope` (`scopeOf(req)`). |
| Workflow pipe, runtime, or store | `packages/workflow-engine/` — in-process Fastify plugins in `packages/server/src/features/workflow/runtime/` ([workflow.md](../guides/workflow.md)). HTTP SSRF: `pipes/http/http-target.ts` (`FOXFLOW_ALLOW_PRIVATE_HTTP`). FoxSchema compare / snapshot / Ask AI: `packages/server/src/features/workflow/foxschema-bridge.service.ts`. SQLite / DuckDB shared-handle serialization: `pipes/db/shared-handle-gate.ts`. |
| Node code-cell `fetch` SSRF | `packages/server/src/features/sql-editor/code-cell-fetch-guard.service.ts` (`FOX_CODE_CELL_ALLOW_PRIVATE_FETCH`) |
| Top-SQL Profiler / Server Config | `packages/server/src/features/access/top-sql.service.ts`, `server-config.service.ts`; web `TopSqlProfilerModal`, `ServerConfigModal` |
| Safe Index Advisor / Health Scorecard | web `features/utilities/lib/indexAdvisor.ts`, `dbaHealthScorecard.ts`, `earlyWarningChecks.ts` (its early warnings: per-engine catalog SQL in features `providers/<d>/*.early-warning.ts`, run by server `access/early-warning.service.ts`) (read-only; DDL runs through Index Management / execute) |

## Checks to run

```bash
npm run verify                      # all of the below and CI's security checks, as CI runs them
npm run typecheck                   # web, e2e and cli projects; apps/web alone misses some errors
npx vitest run                      # all tests, from the repository root
npx eslint .
npm run build -w @foxschema/web     # the bundler catches what tsc cannot
npm run bundle:first-load           # first-visit download vs its budget (after the build)
```

A new static import of something heavy on the first page shows up in
`bundle:first-load`. Load it on demand instead; docs/architecture/ARCHITECTURE.md
("Frontend loading and delivery") lists the helpers for each case.

Run `npx vitest run` from the repository root. Running it from `apps/web`
selects a different project configuration and reports failures that are not
real.

## Calling the API from the frontend

Every request goes through one client, so the base URL, the session cookie, the
JSON headers and error handling are applied in a single place:

```ts
import { api } from '@/shared/api/client';

const info = await api.get<UpdateInfo>('/updates/check');
const runs = await api.get<Runs>('/migrations', { query: { limit: 20 } });
const { secret } = await api.post<{ secret: Secret }>('/app-secrets', input);
await api.put(`/connections/${id}`, changes);
await api.delete(`/connections/${id}`);
```

Paths are relative to the API base, so write `/schema/load`, not
`/api/schema/load`.

Options: `query`, `signal`, `headers`, `allowEmpty`, `noStore`.

A failed request throws `ApiError`, carrying `status` and the server's `code`:

```ts
try {
  await api.post('/compare', ref);
} catch (e) {
  if (e instanceof ApiError && e.code === 'unauthenticated') redirectToLogin();
}
```

For responses that are not JSON — a streamed NDJSON migration, a file download
— use `api.raw`, which returns the `Response` untouched.
