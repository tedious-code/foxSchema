# Workflow engine

FoxSchema designs and administers workflows in the web UI. The engine runs in
an **isolated sandbox child process** (`packages/server/src/features/workflow/runtime`)
that **only FoxSchema can reach** over a private OS IPC channel.

User walkthrough: [user-guide.md](user-guide.md#workflow). Deploy env vars:
[DEPLOYMENT.md](DEPLOYMENT.md#workflow-engine). Folder map: [CODE_MAP.md](../architecture/CODE_MAP.md).

## Architecture

```
Browser  ── /api/workflow/* (session + RBAC) ──►  FoxSchema API  (:3210)
                                                    │ Private OS IPC only (no TCP/Unix listener)
                                                    ▼
                                       Sandboxed Engine Child Process
                                  (Node --permission, stripped env, heap cap)
                    ┌───────────────────────────────┼──────────────────────────┐
                    │                               │                          │
              scheduler + cron                SQLite FOXFLOW_DB_PATH     /api/hooks/*
              (inside sandbox)                (exact file allowlist)     (proxied via FoxSchema)
```

| Piece | Role |
|-------|------|
| `apps/web/src/frontend/features/workflow` | Designer, runs, credentials, Engine control plane |
| `packages/server/src/features/workflow` | Settings, connection grants, `ENGINE_ROUTES` RBAC & workspace-connection proxy |
| `packages/server/src/features/workflow/runtime` | Sandbox supervisor (`sandbox-client.ts`, `sandbox-policy.ts`, `sandbox.worker.ts`), route plugins, SQL probe |
| `packages/workflow-engine` | Definitions, compiler, runtime, SQLite stores, built-in pipes |
| `packages/shared` (`workflow-types.ts`, `workflow-constants.ts`) | Browser-safe workflow types and constants |

The designer talks to `/api/workflow/engine/*` with a FoxSchema session, which
FoxSchema authorizes and forwards over private IPC to the sandbox child.
Webhook ingress (`/api/hooks/*` by path, `/api/triggers/:workflowId/:triggerId` by id)
is also proxied through FoxSchema with exact raw request bytes preserved for HMAC
verification (`runtime/routes/triggers.ts`), so the engine child never opens a
listening network socket of its own.

Saving a workflow runs the same checks the executor will: every pipe must be
usable, and every edge `fromPort` must be a port the source pipe declares
(`assertKnownFromPorts` in `packages/workflow-engine/src/runtime/ports.ts`,
called from `packages/server/src/features/workflow/runtime/routes/workflows.ts`). An unknown port is
refused at save (`pipeline p: edge split → out: unknown fromPort "eu"`), not
discovered when a scheduled run fails. Pipes without static metadata skip the
check (Goto).

Saved FoxSchema connections resolve over reverse-IPC RPC through
`WorkflowConnectionGrants.resolveForEngine` in the FoxSchema parent process.
The sandboxed engine child never receives `APP_ENCRYPTION_KEY`, `SESSION_SECRET`,
or filesystem access to `foxschema.db`.

## Local development

`npm run dev` starts the API with a local `FOXFLOW_ENCRYPTION_KEY` (`dev:api`)
and the in-process engine. New installs default to **enabled**, so Test run
works after sign-in.

| Process | Default |
|---------|---------|
| FoxSchema API + engine | http://127.0.0.1:3210 |
| Vite UI | http://localhost:5173 |

Then in the UI: **Workflow → Engine**. The Workflow rail item is on
(`NAV_FLAGS.workflow` in `apps/web/src/frontend/app/features/featureRegistry.ts`).
**Add samples** on the designer (or the Workflows list) installs every built-in
sample (`WORKFLOW_SAMPLES` in
`apps/web/src/frontend/features/workflow/lib/workflowSamples.ts` — 25 as of
0.3.45). Re-clicking updates those same ids in place. Filter the list with
**All**, **DBA & SQL**, **Samples**, **Scheduled / Webhook**. Health:
`GET /api/workflow/engine/health` with a session.

The designer canvas is kept in memory when you leave Workflow for Compare,
Utils, or another rail item and come back (`designerDraft` in
`apps/web/src/frontend/features/workflow/store/workflowUiStore.ts`): the loaded
graph and unsaved edits survive. Reloading the page still starts empty unless
you saved.

What a Test run needs:

| Group | Samples | Needs |
|-------|---------|-------|
| Starters | Hello records, Orders branch, Regions join, SQL Insert → Update → Select | Nothing |
| DBA | Schema health / index / PK audit; staged archive & retention; data-quality verify & quarantine; PII redact, dedupe & aggregate | Nothing (SQLite in-memory) |
| ELT / files / cross-dialect | Raw staging load & in-DB SQL warehouse transform; cross-dialect data migration (legacy types, composite upsert, audit); multi-delimiter CSV/text ingest with schema rules & rejects | Nothing (SQLite in-memory) |
| API / multi-DB | City & country API → PostgreSQL; API enrich + verify → Postgres & SQLite; multi-pipeline API → CSV → DB; parallel / linear / merge multi-URL; cross-DB ETL Postgres ⇄ SQLite; multi-DB warehouse; CDC watermark sync; webhook ingest & aggregate; mapped composite upsert | Internet (Open-Meteo) and/or PostgreSQL. SQL steps with no credential use the `docker compose` database in development (`connectionFor` in `packages/workflow-engine/src/pipes/db/sql.ts`). Anywhere else, pick a saved connection, or let them use the server's `POSTGRES_*` login with `FOXFLOW_AMBIENT_POSTGRES=1` (see below). |
| Edge cases | Partial API failure & dead-letter; nulls / duplicates / Unicode quarantine; empty branch merge | Mix of the above |

A SQLite step with no credential uses one in-memory database per run, so a table
one step writes is there for the next.

A **PostgreSQL step with no credential** never borrows the server's `POSTGRES_*`
login unless the operator lends it: set `FOXFLOW_AMBIENT_POSTGRES=1` (or
`true`) on the server. Without it a set `POSTGRES_HOST` / `USER` / `PASSWORD`
/ `PORT` / `DB` makes such a step fail, in any environment, and the
sandboxed engine is not even given those variables (`buildSandboxEnv`). With
nothing set, development (`NODE_ENV` not `production`) still connects to the
`docker compose` database (`127.0.0.1:5432`, `foxuser` / `foxdb`); production
needs the opt-in plus host, user and password. Every designer can write a step
with no credential, which is why the login is the operator's to lend
(`credentiallessPostgresOption`). `packages/workflow-engine/src/workflow-samples.test.ts`
runs every sample; internet / PostgreSQL ones only with `FOXFLOW_IT_SAMPLES=1`.

On first boot, if `FOXFLOW_ENCRYPTION_KEY` is not set separately, FoxSchema
shares the install's `APP_ENCRYPTION_KEY` (32 bytes, hex or base64) with the
workflow engine so initial installs work with a single key. Set
`FOXFLOW_ENCRYPTION_KEY` explicitly if you want a separate key for the workflow
credential store.

All engine stores share one SQLite file, `workflow-engine.sqlite`. An installed
Fox keeps it in Fox's data folder (`foxschema doctor` prints it), so an update
does not remove it; run from source, it is at the **repo root**, not
`process.cwd()`. Set `FOXFLOW_DB_PATH` to override. Versions up to 0.3.89 kept it
inside the installed package: see [install.md](install.md#update).

`GET /api/workflow/background` counts the workflows that start by themselves and
the runs under way. It answers only the program that started this server (the
desktop app), which uses it to decide whether to keep Fox running on quit.

A later optional extract can split scheduler/worker processes; they are not a
second API.

## Permissions

Same four names on the activity rail, workspace tabs, and engine allowlist
(`packages/shared/src/permissions.ts`, `packages/shared/src/nav.ts`):

| Permission | Who (defaults) | What |
|------------|----------------|------|
| `workflow.access` | viewer+ | Open Workflow; list workflows/runs; read pipe catalog |
| `workflow.design` | editor+ | Designer, variables, credentials list (this workspace's); grant a saved connection |
| `workflow.run` | editor+ | Start, cancel, and resume runs (a start is refused unless engine state is `enabled`). The Runs panel answers a human gate |
| `workflow.admin` | owner+ (not editor) | Engine control plane; create/delete engine credentials (in this workspace) |

A viewer who can open Workflow does not see Designer / Variables / Engine chrome
that would only 403 (`WorkflowView.tsx`).

## Built-in pipes

Registry: `createDefaultPipeRegistry()` in
`packages/workflow-engine/src/pipes/utility/index.ts`. Names below are the
palette labels (`metadata().name`).

Palette groups follow the order a pipeline reads — **Trigger, Source,
Transform, Logic, Output** — and every label is unique
(`packages/workflow-engine/src/pipes/catalog.test.ts` enforces both).

| Group | Pipes |
|-------|--------|
| Trigger | Manual, Schedule (run the workflow, call an HTTP endpoint, or **SQL execute**), Webhook, Parent Workflow; Trigger payload |
| Source | SQL query (any FoxSchema dialect); **DB watermark poll** (`source.trigger.db-poll`); HTTP API, HTTP Multi; CSV file, JSON file, Text file; **Schema compare** (`source.foxschema.compare`) |
| Transform | Map fields, Merge, Split, Script, **Deduplicate** (`transform.dedupe`), **Aggregate** (`transform.aggregate`), **Redact PII** (`transform.redact`), **Sort & Top-N** (`transform.sort`); **Ask AI** (`transform.foxschema.ai`); HTTP lookup; **SQL lookup** (`transform.db.lookup`); Verify |
| Logic | Condition, **Switch router** (`logic.switch`), Loop, Sub-workflow; Ask a person |
| Output | SQL write (any dialect); Send HTTP request, Workflow response; Write CSV file, **Write JSON file** (`sink.file.json`); Send email, Send SMS, **Send chat alert** (`sink.notify.chat`); **Capture snapshot** (`sink.foxschema.snapshot`) |
| *Advanced* (palette toggle) | PostgreSQL / MySQL: stream table (resumable keyset paging) and load table (exactly-once batch claims) |

Condition takes either spelling for its comparison — `operator: 'greaterThan'`
or the `op: 'gt'` that Verify rules and trigger conditions use.

**Aggregate** and **Deduplicate** answer over the whole input, not each
batch. A source reads in batches (SQL query: 1,000 rows), and each of these
pipes used to answer per batch, so 2,500 rows came out of Aggregate as three
partial rows per group. They now opt in to a `session` (`TransformSession` in
`packages/workflow-engine/src/registry/pipes.ts`): the executor pushes every
batch of the pipeline execution through one session and calls `end` after the
sources finish, in pipeline order. Aggregate keeps running totals only, so its
memory grows with the number of groups. Deduplicate `keep: first` hands records
on as it goes; `keep: last` holds one record per key until the end. Sums are
exact while every value is a plain decimal (a database `numeric` arrives as
text), and min/max compare numbers numerically in whatever form they arrive
(`pipes/utility/exact-number.ts`). **Redact PII** takes dot paths
(`contact.email`); a key that itself contains a dot wins over the path.

SQL interpolations are **bind parameters**, never text (`{{path}}` in templates;
table/column names are quoted). Each `await`/pipe call uses the drivers the rest
of FoxSchema uses.

**SQL lookup** (`transform.db.lookup`) enriches each record with one read-only
`SELECT` / `WITH` / `VALUES` / `TABLE` statement. Tokens (`:name` or
`{{record.field}}`) become dialect placeholders — never concatenated SQL.
`single` merges the first row (or writes it to `targetField`); `multi` attaches
an array capped by `maxMatches` (default 100, at most 10,000). `onMiss`:
`pass` (default), `drop`, or `reject` (the `rejects` port). Cache is on per run
unless you turn it off.

**DB watermark poll** (`source.trigger.db-poll`) is a source, not a trigger:
one read-only query using `:cursor` / `{{cursor}}`, emit up to `maxRows`
(default 1,000, at most 100,000), then advance the checkpoint from
`watermarkColumn` only when rows came back. Timeout default 30 s (100 ms–5 min).
It is the only source that continues from the previous run: every other source
reads from the start in a new run, and from its checkpoint only when the same run
is retried or resumed.

**Sort & Top-N** (`transform.sort`) sorts the **whole** input (same `session`
as Aggregate), then applies optional `offset` / `limit`. Default memory ceiling
50,000 records (at most 200,000); at most 10 keys. Numbers and `bigint` compare
numerically.

**Switch router** (`logic.switch`) evaluates ordered cases top-to-bottom onto
ports `case1`…`case4` plus `default`. `firstMatchOnly` (default) sends each
record to the first matching port; off, it fans out to every matching port.
At most 50 cases. Comparison operators accept the same spellings as Condition.

**Write JSON file** (`sink.file.json`) writes NDJSON or a JSON array under
`FOXFLOW_FILES_DIR`. `append` is NDJSON only (an array cannot append). Default
cap 50 MB (at most 200 MB), checked before the write. Concurrent batches to the
same path in one run are serialized so two sinks cannot clobber each other.
`bigint` becomes a decimal string (JSON has no BigInt).

**Send chat alert** (`sink.notify.chat`) posts Slack, Discord, Teams, or a
generic JSON webhook. `summary` (default) is one message per batch;
`per-record` caps at `maxMessages` (default 20, at most 100). Only
`webhookUrl` may interpolate `{{secrets.*}}`. The same HTTP SSRF guard as
other HTTP pipes applies (`assertHttpTargetAllowed`).

**Schema compare** (`source.foxschema.compare`) and **Capture snapshot**
(`sink.foxschema.snapshot`) call FoxSchema through a sandboxed host bridge
(`packages/server/src/features/workflow/foxschema-bridge.service.ts`) — they
do not run in a standalone engine process. Both connections must already be
**granted** and in **this workspace** (cross-workspace compare is refused).
Compare emits a drift summary (default: nothing when schemas match) or one
record per change; optional generated SQL. Snapshot captures Lokee Weave at
most once per workflow run; `label` / `note` may use `{{vars.*}}` /
`{{workflow.*}}` / `{{run.id}}`, never `{{secrets.*}}`.

<a id="ask-ai"></a>
**Ask AI** (`transform.foxschema.ai`) asks the [AI assistant](user-guide.md#ask-ai)
one question about the whole input and hands on one record: `answer`, `model`,
`recordsSent` and `recordsTotal`. Put it before **Send chat alert** to explain a drift
or a report in plain words. It uses the same bridge, and Fox refuses it unless an
admin turned the assistant on, allowed this connection for it, and turned on **Let
workflows send records to the AI**. It sends the first records only (20 by default,
at most 50, about 20,000 characters in all, 300 a value), counts against the daily
limits of whoever lent the connection, and is listed in the AI's activity. The
records can come from any step, so the connection it names does not limit what is
sent. No records: no question. A dry run skips it. Do not let the answer decide what
is written: it can be wrong, and text in your data can steer it.

The assistant can also [draft a workflow](user-guide.md#ask-ai). The steps it may use
are an allow-list in `packages/server/src/features/assistant/workflow-draft.ts`.

Picking a saved connection in a SQL pipe **grants** it: FoxSchema records
`workflow_connection_grants` and the engine credential id `foxschema-{connectionId}`.
The engine resolves that connection **as the owner** through
`WorkflowConnectionGrants.resolveForEngine`. Revoke stops the next run.
The pipe never stores a password.

The engine itself is install-wide (one SQLite file, every designer sees every
workflow). A saved connection is not: it belongs to one workspace. Save, run,
duplicate, read a run, and steering (cancel / resume / answer) all call
`WorkflowConnectionGrants.notUsableBy` on the connections named in the body,
the stored workflow, or the run snapshot (`ENGINE_ROUTES[].connections`). A
connection the caller is not a member of is **403** before the handler runs.
A grant is also ignored once the granter leaves that workspace
(`resolveForEngine`).

**What a workflow may run through a saved connection** is what the SQL editor
would let run, checked twice with the editor's classifier
(`sqlStatementCategories` + `CATEGORY_PERMISSION`: `read` needs `editor.run`,
`dml` `editor.dml`, `ddl` `editor.ddl`, `grant` `editor.grant`):

- **The lender, on every statement at run time.** `resolveForEngine` hands the
  engine `sqlCategories` — the kinds the granter may run in the connection's
  workspace, from their permissions there today (a demoted or deactivated
  granter lends less, or nothing). The SQL pipes refuse any other kind before
  it reaches the database (`withSession` → `assertSqlAllowed` in
  `pipes/db/sql.ts`; the Postgres / MySQL table sinks and sources check it up
  front, `assertSecretAllows`). A viewer's grant lends reads only.
- **Whoever saves or starts it.** Save, import, duplicate, extract pipeline,
  run, resume and answering a human gate (`ENGINE_ROUTES[].savesOrStarts`)
  classify the SQL the workflow sends through each saved connection
  (`sqlUseIn`: SQL steps, lookups, polls, a SQL schedule's script; an insert
  sink counts as `dml`, plus `ddl` on SQLite / PostgreSQL where it creates its
  table; an upsert's `upsertCondition` and a PostgreSQL / MySQL table source's
  `where` are raw SQL, so each is also read on its own as
  `SELECT 1 WHERE (<condition>)` — `sqlConditionProbe` — here and by the engine
  at run time) and refuse with **403** when the caller's own role in that
  connection's workspace lacks a kind (`WorkflowConnectionGrants.sqlNotAllowedFor`).
  A viewer member can still open the workflow and its runs, and save or run one
  that only reads; they cannot make it write through an owner's grant.

A scheduled or webhook run has nobody signed in, so only the lender's check
applies to it — the save that put the SQL there was checked.

**Engine credentials belong to a workspace too.** Workflows stay install-wide,
but an API key, webhook secret or SMTP login stored in the engine is recorded
in the workspace it was created in, with its creator
(`workflow_credential_owners`, `WorkflowCredentialOwners`):

- `GET /credentials` lists only the credentials of workspaces the caller is a
  member of (and saved-connection links the caller may use).
- Storing one under an existing id, or deleting one, is refused unless the
  caller is a member of its workspace. Saved connections cannot be stored,
  replaced or deleted through this route: `source: 'foxschema'` or any
  `foxschema-…` id, whatever the source, is **403** (checked before the body is
  validated). They are lent and taken back in Workflows → Connections, where
  only the granter revokes.
- Save / run / the other `savesOrStarts` routes refuse a workflow naming a
  credential (`credentialIdsIn`: any `credentialId` or connection field, as
  the engine's `credentialIdsFor` reads them) from another workspace.
- **Install admins** (account role `admin`) list, use and delete every
  credential, as they manage the whole engine.
- **Credentials stored before this change** have no workspace (their author
  is unknown). Only an install admin may list, use or delete them; until an
  admin re-creates one in a workspace (or stores it again under the same id,
  which moves it into the admin's current workspace), a non-admin cannot save
  or run a workflow that names it. Scheduled runs of such workflows keep
  running. An id no credential has is not refused.

### Schedule: SQL execute

A Schedule trigger's **Execution type** can be **SQL execute**. On each fire the
engine runs the script against a saved connection (picked the way SQL pipes pick
one, so the trigger holds a credential id, never a password) and starts the
workflow with the rows the last statement returns — one record per row, into
whatever pipes follow the trigger.

- **Start only when rows are returned** (on by default): an empty result
  creates no run. Off, every fire starts a run; with no rows the pipes get one
  record carrying `scheduledAt` and `rowCount: 0`.
- **Max rows per run** (default 1,000, at most 10,000) caps the payload; the
  run's trigger payload records `rowCount` and `truncated`. It does not limit
  the query: the driver still reads every row the last statement returns, so
  give that statement its own `LIMIT`.
- **Run the script in a transaction**: the run is enqueued before the
  transaction commits, so a run that cannot start (engine disabled, overlap
  refused) rolls the script back instead of losing the rows it moved. Without
  a transaction the script's changes stand and the refusal is reported.
- **Retries** (the schedule's retry policy) cover connecting only. Once a
  statement has been sent, a failure is reported, never retried: running the
  script again could repeat writes that already happened.
- The script may change data only as far as the connection's lender may in
  the SQL editor, and only if whoever saves the workflow may too (see above);
  past that, the connection's database account is the boundary.
- It runs detached from the scheduler tick, and a fire that comes due while the
  previous one is still running is skipped and reported. With **catch-up: all**
  the occurrences one tick picks up run one after another.

The API Endpoint and API Polling triggers were removed. Use a **Webhook**
trigger (with `?wait=1` for a synchronous answer) for inbound calls. A saved
workflow that still has one loads in the designer without it, with a warning;
remove its trigger pipe and save.

## Steering a run

`workflow.run` starts a job and also steers one that is already going. The
Runs panel (`RunsPanel.tsx`):

| State | Control | Engine route |
|-------|---------|--------------|
| `queued` / `running` | **Cancel run** | `POST /runs/:id/cancel` |
| `paused` (Ask a person) | load the question, **Send answer** | `GET` then `POST /runs/:id/inputs` |
| `paused` | **Resume** without new values | `POST /runs/:id/resume` |

Each of those first reads the run snapshot so the workspace check applies to
what the run actually used, not the live workflow (which may have been edited
since). A start is still refused unless engine state is `enabled`; cancel and
answer are not starts.

**If Fox stops during a run**, the run starts again from its last checkpoint when Fox is
back. After five such stops it is marked as failed instead, and its failure workflow runs:
the run itself may be what stops Fox, for example by reading a whole large table at once.

## Engine settings

Saved in FoxSchema (`workflow.engine_config`). The in-process engine applies
them on save and re-reads them every **30 seconds**.

| Setting | Default | Meaning |
|---------|---------|---------|
| State | `enabled` | `enabled` admits new runs; `draining` finishes in-flight work (sub-workflows only); `disabled` admits nothing new. **Enable** persists immediately; Drain / Disable confirm once, then persist immediately (no separate Save for state) |
| Max parallel | `4` | Cap on runs executing at once in this process |
| onOverlap | `skip` | `skip` / `queue` / `parallel` when a trigger fires while a run is already active |
| Sinks | all off | Event store (DB), JSON files, text files — file targets are names under `WORKFLOW_LOG_DIR`, never paths |

## Constraints and pitfalls

- **Shared or separate encryption key.** `APP_ENCRYPTION_KEY` protects FoxSchema
  saved connections. When `FOXFLOW_ENCRYPTION_KEY` is not set separately, the
  workflow engine shares `APP_ENCRYPTION_KEY` on first boot; you can set
  `FOXFLOW_ENCRYPTION_KEY` (32 bytes, hex or base64) to isolate the engine's
  credential store. There is no plaintext fallback (`keyFromEnv()`).
- **A connection stays in its workspace.** Linking one in workspace A used to
  let every designer on the install save and run with A's password. The API
  now refuses that. Move the workflow (or re-pick a connection that belongs
  here) instead of copying a `foxschema-…` credential id across workspaces.
- **The rail item is on.** `NAV_FLAGS.workflow === true` puts Workflow on the
  activity rail and the command palette. Accounts without `workflow.access` are
  sent Home (`redirectFor`).
- **Home → Services is status, not control.** `GET /api/system/services` reports
  the API (always `running` if the page loaded) and the in-process engine:
  `running` when `FOXFLOW_ENCRYPTION_KEY` is set and the engine started,
  `not_configured` when the key is missing, or `unreachable` if boot failed.
  An engine that is up but Disabled or Draining in Workflow settings reports
  `running` with that `engineState`, and the card shows “Disabled” or
  “Draining”. There is no Start / Stop
  from the card yet ([plan](../plans/2026-11-01-service-status.md)).
- **Docker.** Set `FOXFLOW_ENCRYPTION_KEY` on the FoxSchema process. The image
  defaults `FOXFLOW_DB_PATH` to `/data/workflow-engine.sqlite`. See
  [DEPLOYMENT.md](DEPLOYMENT.md#workflow-engine).
- **Sandbox isolation.** The engine runs in its own child process spawned with
  Node `--permission`, no `--allow-child-process`, no `--allow-worker`, no
  `--allow-addons` by default, a stripped environment (`APP_ENCRYPTION_KEY`,
  `FOXFLOW_ENCRYPTION_KEY`, `SESSION_SECRET`, and `APP_DB_PATH` are excluded from
  `process.env`), a bounded V8 heap (`FOXFLOW_SANDBOX_MEMORY_MB`, default `512`),
  and narrow filesystem access covering only the exact workflow SQLite files
  (`workflow-engine.sqlite*`) and configured `FOXFLOW_FILES_DIR` / `WORKFLOW_LOG_DIR`
  subdirectories — never `/data` root or `foxschema.db`. Only FoxSchema holds
  the private OS IPC channel; standalone execution of the worker is refused.
  `transform.script` still runs in a dedicated zero-FS child sandbox via
  parent reverse-RPC, pure-JS database drivers (Postgres, MySQL, MariaDB, SQL Server,
  Oracle thin, ClickHouse, Redshift, CockroachDB, Yugabyte) run inside the sandbox,
  and native-addon dialects (file-based SQLite, DuckDB, IBM Db2) delegate safely
  over private reverse-RPC to FoxSchema. Every SQLite and DuckDB connection (in
  workflows and across FoxSchema) rejects `foxschema.db`, `workflow-engine.sqlite`,
  and `.app_encryption_key` — including `file:` URIs, `-wal`/`-shm`/`-journal`
  companions, symlinks, and hard links — while DuckDB sessions lock
  `enable_external_access = false` with `lock_configuration = true` (blocking
  `read_text`, `read_csv`, `ATTACH`, and `COPY ... TO/FROM` everywhere except the
  backups folder, `FOX_DUCKDB_BACKUP_DIR`, which the Backup panel exports to) and SQLite sessions
  refuse `ATTACH`, `DETACH`, `VACUUM INTO`, `load_extension()`, and schema-safety
  `PRAGMA` overrides. A SQLite step with no credential (or a `:memory:` one) runs
  on built-in `node:sqlite` inside the sandbox, on one in-memory database per
  workflow run: every step and pipeline of the run sees the same tables, and the
  database is closed when the run ends. Plugins require a `@sha256:` digest pin, and an
  unexpected sandbox crash triggers automatic respawn with backoff without taking
  down FoxSchema. Production Docker images pre-build `packages/server/dist/workflow-sandbox.worker.mjs`
  so `node_modules` can stay read-only. The npm CLI ships its own pre-built
  `dist/workflow-sandbox.worker.mjs` beside `ui-server.js` and points
  `FOXFLOW_SANDBOX_WORKER_BUNDLE` at it unless that is already set; the package
  carries no esbuild, so it could not build one at startup. Optional operator knobs:
  `FOXFLOW_SANDBOX_MEMORY_MB`, `FOXFLOW_SANDBOX_ENV_ALLOWLIST`,
  `FOXFLOW_SANDBOX_EXTRA_READ_DIRS`, `FOXFLOW_SANDBOX_EXTRA_WRITE_DIRS`,
  `FOXFLOW_SANDBOX_ALLOW_ADDONS=true`, `FOXFLOW_SANDBOX_WORKER_BUNDLE`, and
  `FOXFLOW_SANDBOX_MODE=in-process` (debug fallback).
- **SQLite and DuckDB sessions share one handle per file.** The adapters cache
  one handle per path and ignore `pooled: false`, so a "dedicated" workflow
  session is not dedicated. `SharedHandleGate`
  (`packages/workflow-engine/src/pipes/db/shared-handle-gate.ts`) makes the other
  sessions on that handle wait while one holds a transaction. Without it, two
  batches reaching one SQLite write pipe at once (a Merge of two sources) failed
  with `cannot start a transaction within a transaction`.
- **Values keep their precision between databases.** The SQL query and SQL
  write pipes read with per-query driver options (`faithfulQuery` in
  `pipes/db/sql.ts`), never by changing a driver's global parsers. Dates and
  timestamps from PostgreSQL and MySQL are `SqlTemporal` values
  (`pipes/db/temporal-values.ts`): still a `Date` to every other driver and to
  templates and scripts, and carrying the exact text the database sent.
  Written to PostgreSQL that text is used as is; written to MySQL an instant
  goes in UTC and a date or zoneless timestamp as its wall-clock text — never
  the engine host's local time. MySQL `BIGINT` past 2^53 is read as a string.
  Before this, a PostgreSQL → MySQL → PostgreSQL copy cut microseconds to
  milliseconds, rounded `9007199254740995` to `…996`, and stored `03:04 UTC`
  as `20:04` on a host seven hours behind. Writing to any other database
  still gets millisecond precision.
- **Oracle and SQL Server dates arrive as text.** Those steps read through the
  `@foxschema/db` adapters, which return zoneless dates and times as the
  database's wall-clock text: Oracle `DATE` / `TIMESTAMP` as
  `2024-01-15 10:20:30[.123]` (milliseconds only — thin mode drops the rest),
  SQL Server `date` as `2024-03-05`, `datetime` / `datetime2` /
  `smalldatetime` as `2024-03-05 10:11:12[.1234567]`, `time` as
  `10:11:12.5000000`. Zoned types (Oracle `WITH TIME ZONE`, SQL Server
  `datetimeoffset`) are still a `Date`. Db2 already returned text; PostgreSQL
  and the MySQL family keep the `SqlTemporal` values above. A script or
  transform that calls `Date` methods on such a value must parse it first
  (`new Date(value.replace(' ', 'T'))` reads it in the engine host's zone; add
  `Z` to read it as UTC).
- **Sink batch claims are per run.** Postgres/MySQL write pipes scope the
  idempotency claim to `[workflowRunId, batch.id]` so a retry inside one run
  dedupes, but the next scheduled run is not suppressed.
- **HTTP pipes cannot reach this host or cloud metadata.** `assertHttpTargetAllowed`
  (`packages/workflow-engine/src/pipes/http/http-target.ts`) refuses `http:` /
  `https:` to loopback, link-local, cloud metadata (`169.254.169.254`,
  `metadata.google.internal`, AWS EC2 IPv6 IMDS), and RFC1918 / CGNAT / ULA
  addresses — including after DNS lookup and on redirects. **Send chat alert**
  uses the same guard on `webhookUrl`. A public webhook that used a granted
  connection used to be able to fetch `localhost:3210` from inside the API.
  Set `FOXFLOW_ALLOW_PRIVATE_HTTP=true` to allow private LAN (RFC1918) for
  lab-to-lab calls; loopback and metadata stay blocked.
- **File pipes are confined.** CSV / JSON / text sources, Write CSV file,
  Write JSON file, and the designer's file preview only touch paths under
  `FOXFLOW_FILES_DIR` (default `workflow-files/` beside the engine database).
  Designing a workflow is an editor permission; without the root an editor
  could read or write any file the engine process can (`pipes/utility/file-root.ts`).
  Write JSON file also serializes concurrent writes to one path in a run and
  refuses `append` with array format.
- **Plugin loading** needs both `FOXFLOW_PLUGINS_DIR` and
  `FOXFLOW_PLUGINS_ALLOWLIST` as `name@sha256:<hex>`. Name-only entries are
  ignored. Unapproved plugins are skipped, not fatal.
- **Do not commit** `foxflow.sqlite*` / `workflow-engine.sqlite` / `workflow-files/`.

## Tests

```bash
npx vitest run packages/workflow-engine packages/server/src/features/workflow
npm run test:e2e:workflow    # Playwright smoke (dev servers must be up)
```
