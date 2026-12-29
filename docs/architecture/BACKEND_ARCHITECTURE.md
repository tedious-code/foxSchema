# Backend architecture — state, decisions, and what to do next

Written for whoever picks this up next, human or agent. It records what the
backend *is*, why it is that way, and which of the plan's ideas were tried and
rejected — so the same ground is not re-covered.

Companion to `docs/architecture/ARCHITECTURE.md` (repo layout, dialect system) and
`docs/architecture/CODE_MAP.md` (where code lives).

---

## 1. The package split, and what it maps to

The reference plan proposes `api / core / database / shared`. This repo already
has an equivalent split under different names, enforced by
`packages/sql/src/purity.test.ts`:

| Plan | This repo | Contains |
|---|---|---|
| `core` | `@foxschema/sql` | Dialect knowledge, compare, SQL generation. **Zero deps, no Node built-ins.** |
| `core` (product features) | `@foxschema/features` | Access model, DBA utilities, backup commands, Lokee Weave, SQL editor helpers. Pure; depends only on `sql`. |
| `database` | `@foxschema/db` (+ `@foxschema/db-db2` for IBM Db2) | Drivers, pools, connection factory, circuit breaker. Depends on `sql`. |
| `api` | `packages/server` | HTTP, auth, routes. |
| `shared` | `@foxschema/shared` | Wire contracts the frontend, server and CLI agree on: permissions, error codes, workflow types. |

**The dependency rule is one-way and tested**: `sql` never imports `db` or
`features`; the frontend reaches `sql` and `features` only through
`@foxschema/ui-shared`, and importing `db` from the frontend fails the Vite
build deliberately. None of these packages imports Fastify.

Do not "fix" this by renaming packages to match the plan. The names differ; the
architecture does not.

---

## 2. HTTP: Fastify only

**Express is gone.** `packages/server/src/api/fastify-server.ts` is the only HTTP
edge; `app/feature-registry.ts` composes the route tree from every feature's
module and `bindRoutes` registers each
route with Fastify, using that route's guards as its `preHandler` chain. There
is no second server, no bridge, and no `express` dependency in any workspace.

This section is kept because the *reasons* still matter — they are why the
routing layer looks the way it does, and they are the measurements not to redo.

### Why Express came out

Measured, 50 concurrent keep-alive connections, load generator in its **own
process**:

```
fastify, no express bridge     53474 req/s   p50 0.82ms   p99 2.50ms
express                        15209 req/s   p50 2.80ms   p99 9.15ms
fastify + express bridge        6786 req/s   p50 5.42ms   p99 11.10ms
```

Fastify is ~3.5x Express. The **bridge** was what cost: `app.use()` ran
Express's entire middleware chain on every request, native routes included —
which is why running both at once was slower than either alone, and why the
migration had to finish rather than settle into a permanent hybrid.

After the fallback was wired correctly, and before the last routes were ported:

```
fastify native route          43984 req/s   p50 1.06ms   p99 2.25ms
fastify -> express fallback   26171 req/s   p50 1.78ms   p99 4.29ms
express standalone            15209 req/s   p50 2.80ms   p99 9.15ms
```

That is the shape that made the port incremental and safe: an un-ported route
was *still* faster than Express standalone, because Fastify's HTTP layer handled
it before handing off. Both numbers are now historical — every route is native.

### Two traps already paid for — do not re-learn these

1. **Benchmarking in-process.** An earlier run put the load generator in the
   server process and reported Fastify as *slower with a better tail*. Both
   halves were artifacts of sharing one event loop. Always measure from a
   separate process.

2. **`setNotFoundHandler` delegation without handing over the body.** Reaching
   the fallback only when Fastify has no route is the right shape, but Fastify
   parses the body first, so the downstream parser saw an empty stream and
   **every POST returned 500** while GETs kept working. A pass-through
   content-type parser does not fix it — the parsed body has to be handed over
   and marked parsed.

   The bridge this applied to no longer exists. It is recorded because the same
   failure will appear the moment anything is mounted *behind* Fastify again
   (a proxied engine route, an embedded third-party handler).

## 3. Resilience layers, and what each actually protects

| Layer | Where | Protects against |
|---|---|---|
| Circuit breaker | `packages/db/src/cores/circuit-breaker.ts` | A dead or hanging database tying up request slots. Opens after 3 consecutive *availability* failures; a hanging target went 4s → 0ms. |
| Pool error guard | `packages/db/src/cores/pool-error-guard.ts` | An idle-connection `'error'` event killing the process. This was a **real crash**, observed. |
| Batched reads | `packages/db/src/cores/row-batches.ts`, `ConnectionFactory.readBatches` | One large result filling memory. SQLite, DuckDB, PostgreSQL and MySQL read a batch at a time; other drivers still read whole. A workflow SQL step finishes its read before the next step writes, so rows past the first thousand wait in a scratch file (`pipes/batch-spool.ts`), never behind an open cursor. |
| Result size limit | `packages/db/src/cores/read-budget.ts`, `resultBudget` in `sql-execute.service.ts` | One editor run filling memory. All statements of a run share 64 MB: rows past it are dropped as they are read, the result says `sizeLimitMb`, and it offers no next page, which would skip them. A code cell's query is refused instead, because the cell expects every row. Binary cells count only the 32 bytes the grid shows. A single row is still read whole before it is measured. |
| Idle handles and clients | `packages/db/src/cores/shared-file-handles.ts`, `pool-cache.ts` | Forgotten SQLite and DuckDB files staying open (closed after 10 idle minutes, or when the file is gone), and one Redis, MongoDB or ClickHouse client per connection ever used (at most 16, never closing one in use). |
| Target lock | `packages/server/src/platform/guards/target-lock.ts` | Two people migrating the same schema at once. |
| Rate limit | `packages/server/src/platform/guards/rate-limit.ts` | Endpoint floods. |
| Idempotency | `writeIdempotency` middleware | A retried write applying twice. |
| AI guards | `packages/server/src/features/assistant/assistant-guards.ts` | One person, a loop or a dead AI service using up the bill, the databases or the request slots. Daily messages and tokens (counted in `assistant_activity`, so they survive a restart), work at once per person, install and database, and a breaker per AI. |

**Important distinction the circuit breaker makes**: a syntax error or
permission denial is a *healthy* server saying no. Counting those would trip the
breaker on a user's typo and lock them out of a working database. Only
connect/timeout-class failures count — see `isAvailabilityFailure`.

**Scope, stated honestly**: the breakers, the lock and the limiter are all
per-process and in-memory. They protect one deployment from itself, which is the
case that actually happens. Coordinating two deployments against one database
needs a lock the database holds; do not imply otherwise in UI copy.

---

## 4. Logging

Pino, configured in `packages/server/src/platform/logger/logger.ts`.

- **Fastify owns the logger** (`Fastify({ logger: loggerConfig() })`), which is
  what gives every line a request id without a correlation mechanism of our own.
- `/api/health` is `logLevel: 'silent'` — the CLI launcher and the offline
  banner poll it constantly.
- Destinations: pretty in dev, JSON stdout in production, JSON file when
  `FOX_LOG_FILE` is set. The file option exists because Fox Schema also ships as
  a CLI, where there is no platform collector. **In containers
  prefer stdout.**
- Redaction covers `password`, `option.password`, `connectionString`, `token`,
  `secret`, `apiKey`, and auth/cookie headers. The error serializer also
  rewrites credentials **inside strings** (a driver DSN quoted in
  `error.message`, `Password=…`, URL userinfo) via `redactCredentials` —
  `REDACT_PATHS` cannot reach a password in a sentence. Verified by test.

### The database package does not depend on Pino

`packages/db/src/cores/logger.ts` defines a **structural** `AppLogger` — no pino
import, no Fastify import. Pino satisfies it; so does a test double. The driver
runtime stays usable from the CLI, a worker, or a test with no logging stack.
Install it with `ConnectionFactory.useLogger(...)`; it is silent otherwise.

### What database logging does and does not record

Every query emits one structured line: `component`, `operation`, `engine`,
`target`, `durationMs`, `rowCount`. Slower than `SLOW_DB_QUERY_MS` (default
500ms) is `warn`, otherwise `debug`.

**Never logged**: SQL text, parameters, or rows. SQL can embed literals and rows
are the user's data. `target` is `host:port/database` — never the connection
string, which carries the password.

### Sentry (opt-in)

`packages/server/src/platform/logger/sentry.ts` is off unless `SENTRY_DSN` is set
and (`NODE_ENV=production` or `SENTRY_ENABLED=1`). It never runs under Vitest,
and `SENTRY_ENABLED=0` turns it off. `beforeSend` / breadcrumbs / logs / spans
run through `scrubSentryValue`: credentials, raw SQL, bind parameters and row
data leave as `[Filtered]`. `SENTRY_FRONTEND_DSN` is a separate browser DSN
exposed on `GET /api/config` and added to CSP `connect-src`; the server DSN is
never sent to the browser. Traces default to sample rate `0`. See
[DEPLOYMENT.md](../guides/DEPLOYMENT.md).

**Driver-load errors shown in the UI do not include install paths.**
`packages/db/src/cores/driver-loader.ts` (`driverLoadReason`,
`redactInstallPaths`) strips Node's Require stack and absolute
`node_modules` paths from a missing-driver or ENOENT / dlopen message. The
browser sees the package-relative file (`@clickhouse/client/dist/index.js`)
or the filename, never `/Users/…/foxSchema/node_modules/…`. Action responses
for install / update / remove also omit `cwd` and raw npm output.

**Failures are logged at `debug`, not `error`** — the Fastify error boundary
logs the failure once. Logging at each layer turns one failure into four lines.

### Known limitation

`ConnectionFactory.useLogger` installs one **process-level** logger, so database
lines carry no request id. The plan's §63 recommends threading the request's
child logger down instead. That is a large refactor across many call sites and
has not been done. Database lines correlate by time, not by `reqId`.

---

## 5. Module structure — one folder per business feature

Layers, top to bottom; each imports only the ones below it
(`packages/server/src/architecture.test.ts` enforces it, and
[architecture/FEATURE-DEPENDENCY-RULES.md](FEATURE-DEPENDENCY-RULES.md)
explains it):

```
backend/
  api/            Fastify bootstrap, security headers, static assets — no routes
  app/            feature-registry.ts: FEATURES and composeFeatures, the one
                  place features are mounted; feature-module.ts: the contract
  features/       one folder per product domain, each with index.ts
    system          health, version, updates, app info, activity
    auth            sign-in, setup, password and SSO routes, sign-in settings
    users           profile, preferences, first-run wizard
    admin           users and roles, secrets, cloud credentials, policy
    workspaces      shared workspaces, members, invites, visibility
    connections     saved-connection routes, driver check/install, connection test
    files           uploads, file-query, the import engine (parsers, column
                    detection, capacity limits, worker pool, worker entrypoint),
                    the database-file picker
    compare         schema comparison
    schema          schema read
    history         schema history (Lokee), live capture, revert
    migration       DDL migration + run history
    data-migrate    data movement + run history
    sql-editor      SQL editor, code cells, sandboxed execution,
                    editor sessions (one connection per tab while needed),
                    Viewer/Demo read-only session
    access          permissions inspector, DBA utilities, index maintenance
    git             migration repositories
    backup          backup defaults
    workflow        engine settings, proxy, grants, credential owners,
                    internal routes
  platform/       capabilities every feature uses; never imports a feature
                    identity/       auth service, sessions, auth.guard, SSO, mail
                    authorization/  RBAC, requirePermissions, admin policy,
                                    inline connection details
                                    (connection-access.ts)
                    settings/       install-wide settings
                    connections/    saved-connection store, ref resolver
                    workspaces/     the workspace a request acts in
                    runtime/        deployment posture
                    statements/     single-statement checks
                    contracts/      ActorContext
                    guards/         origin-policy · rate-limit · idempotency
                                    target-lock · security-headers
                    http/           types · router · fastify-bind · respond · redact
                    logger/         pino config + redaction
                    db/             db-errors
                    crypto/         secret encryption
  internal/       callable in-process, deliberately not exposed as API
  database/       metadata store and migrations
```

A feature's `index.ts` exports its `ServerFeatureModule` (id, mounts with
`access` = `public` | `internal` | `user` | `registered`, and `rateLimited`)
plus whatever other features may call. Mounting is
[architecture/FEATURE-MODULE-GUIDE.md](FEATURE-MODULE-GUIDE.md).

### The layers inside a module

`route → guard → handler → controller → service`, top to bottom. A module uses
the layers it needs; it does not grow empty ones for symmetry.

`compare/` is the only module built out in all five. Its controller is currently
a **pass-through** — the service does its own permission check, so the
controller only forwards. That is recorded in the file rather than dressed up:
the layer earns its place when resource-level authorization and the scope-aware
cache attach there. If those land elsewhere, delete it.

The service layer is the valuable one and is what to copy: transport-independent,
takes an `ActorContext`, returns a value, testable with no HTTP server.

### Naming

| Suffix | Role |
|---|---|
| `*.routes.ts` | Route declarations: paths, methods, and which guards run |
| `*.guard.ts` | Middleware that admits or refuses a request |
| `*.handler.ts` | One endpoint: parse the request, call a controller |
| `*.controller.ts` | One feature: orchestrate services, own the cache seam |
| `*.service.ts` | Business logic, no HTTP types |
| `*.worker.ts` / `*-thread.ts` | Worker entrypoints — **spawned by file path** |

### Two traps this layout has already sprung

**Package exports are duplicated.** `apps/web/package.json` `exports` and the
alias list in the repo-root `vitest.config.ts` are two hand-maintained copies of
the same map. Moving a file named in one and not the other typechecks clean and
fails only in the CLI tests. Change both.

**Worker entrypoints are referenced as strings.** `files.routes.ts` spawns
`./parse-file.worker.ts` via `new URL(...)`, and
`sql-editor/code-cell-sandbox.service.ts` names `code-cell-sandbox.worker.ts`
the same way, as the entry it bundles with esbuild (and `apps/cli/build.mjs`
names it again for the packaged bundle). `tsc` cannot see these paths. After any
move, grep `new Worker(` and `new URL('` and check the resolved path on disk —
then actually run the upload, since only a request over 512KB takes the worker
branch at all, and run a `-- @node` cell.

**Typecheck and tests are not enough.** A route that passed both hung forever in
this codebase: `idempotency` is a *factory*, was passed to `router.post` as if it
were middleware, and never called `next()`. Every extraction ends with a live
curl of the moved endpoints.

---

## 6. Index Management — a resolved bug worth understanding

Reported as "I ran defragment, refreshed, and the percentage did not change."

The maintenance **had** run. On the demo data the indexes were `relpages = 1` on
a 0-row table, so Postgres `pgstatindex` returns `NaN`, which the query converts
to null. There was nothing to reclaim and nothing to measure.

The real defect was that the UI gave no way to tell that apart from a broken
button. `describeFragmentationChange` now states the outcome: a real reduction,
an already-compact index, an unmeasurable one, or a figure that will not move
until the engine's statistics are refreshed.

**General lesson**: verifying that a statement *executed* is not the same as
verifying it had an *effect*. The defrag matrix checked execution across 11
engines and still missed this.

---

## Code-cell sandbox

`-- @node` / `-- @nodets` cells are code a user typed, run on the server, by
anyone holding `editor.advanced` (in the default EDITOR role). Through 0.3.50
they ran in a worker thread behind a JavaScript-only sandbox, and lodash's
`_.template` — handed to every cell — compiled its source with the realm's own
`Function`, so a template holding a dynamic `import()` read any file the server
could (the metadata DB, the encryption key) and ran processes. A thread cannot
be fenced tighter than its process: Node grants a worker its parent's
filesystem. The boundary is now a process, and the JavaScript layers are
defence in depth on top of it.

| Layer | What it does | Where |
|---|---|---|
| Process per run | `node --permission` with **no** `--allow-*` flag but `--allow-net` (only on a Node whose permission model covers the network, 25+, so `fetch` keeps working; checked on 26.13: without it `fetch` and `node:net` are denied and the IPC channel still works, with it both work): no filesystem (not even the entry script — its source arrives on stdin), no child processes, no workers, no addons, no WASI, no inspector. `--no-experimental-sqlite`, because `node:sqlite` opens files from C++ outside the permission checks; on a Node where it is on and cannot be turned off, cells refuse to start. Of the server's own flags only `--use-system-ca` / `--use-openssl-ca` / `--use-bundled-ca` are carried over. | `code-cell-sandbox.service.ts` (`codeCellSandboxExecArgv`, `spawnCodeCellSandbox`) |
| No string compiler | `--disallow-code-generation-from-strings`: `eval`, `Function` and every constructor chain throw `EvalError` at the V8 level. The cell itself is compiled with `vm.compileFunction`, which that flag does not cover. | same; `compileCodeCellInSandbox` in `code-cell-node-exec.service.ts` |
| Environment | `TZ`, `LANG`, `LC_*`, Windows' `SystemRoot` and `NODE_EXTRA_CA_CERTS` only (`codeCellSandboxEnv`). Node reads the CA file in C++ at startup, so it needs no fs grant; `process.env` is emptied before the cell runs. No secret. | same |
| Lifetime | The parent SIGKILLs the process on the cell's deadline (the clock pauses while an accepted bridged query runs — a refused one does not pause it), on a hard ceiling that never pauses (`codeCellHardCeilingMs`: 20 × the budget, at least 5 min), when the HTTP request closes early (tab closed, **Stop**, proxy timeout), and after every run. Every live sandbox is also on a list killed on the server's `exit`, on SIGTERM / SIGINT / SIGHUP (chained and prepended: a server with its own handler, `once()` included, keeps it; otherwise the signal is re-raised so the default still applies) and in the sql-editor feature's Fastify `preClose` hook. SIGQUIT, SIGUSR2 and other default-fatal signals sent to the server alone are not hooked. On POSIX the sandbox also starts under a kernel CPU-time limit (`/bin/sh -c 'ulimit -t N; exec node …'`, N = 2 × the ceiling in seconds), the backstop when the server is SIGKILLed and no handler runs; not on Windows. A 15 s start deadline is separate. | `code-cell-execute.service.ts` (`runInSandbox`), `code-cell-sandbox.service.ts` (`killCodeCellSandboxes`), `sql-editor/index.ts` |
| Memory | `--max-old-space-size=128`: the **V8 heap only**. ArrayBuffers and other off-heap memory are not bounded by it, so what crosses IPC is size-checked on both sides: `sql` params ≤ 4 MB, the result ≤ 8 MB. The parent checks after Node has deserialized the message, so one oversized message is still read into the API process before it is refused and the sandbox killed. | `code-cell-bridge.service.ts` (limits), worker and `runInSandbox` |
| Credentials | None in the child. `sql`…`` renders to `{ text, params }` there and is sent over the IPC channel; the parent runs it on its own connection, applying the write policy, the caller's permissions and the Server Beam cap. The per-run token on each query lives in the untrusted child, so it authenticates nothing there; enforcement is the parent's. Per run: 4 queries in flight (the rest queue), 1000 in total, text ≤ 100,000 characters, `params` must be an array. | `code-cell-sandbox.worker.ts`, `code-cell-bridge.service.ts`, `runInSandbox` |
| Network | `fetch` is replaced by an SSRF guard: public addresses only, resolved **once per connection inside the connector** (undici's plain `Agent` with a `connect.lookup` that refuses blocked addresses), so DNS rebinding between a check and the connect is not possible; literal addresses are checked before connecting (they never reach a lookup); re-checked on every redirect. Node's own unguarded Agent at `globalThis[Symbol.for('undici.globalDispatcher.1')]` is replaced, before the cell runs, by a frozen dispatcher that refuses everything (not writable, not configurable). `WebSocket` / `EventSource` / `XMLHttpRequest` are removed. | `code-cell-fetch-guard.service.ts` |
| JavaScript lockdown | Static gate (`import(`, `eval`, `Function`, `.constructor`, `Reflect`, `Proxy`, …), then at runtime `Function.prototype.constructor`, the Async/Generator constructors, `globalThis.Function` and `eval` are sealed, and `process` is deleted. Cells get lodash **without** `template` / `templateSettings`. | `@foxschema/features` `code-cell-exec.ts` |

A cell's `console.log` goes nowhere: the sandbox's stdout is not connected, so
unlike the old worker thread it no longer reaches the server's stdout.

**Where the sandbox source comes from.** One self-contained ES module (the
worker entry with `@foxschema/*`, lodash-es, date-fns and faker inlined, only
`node:` imports left), because the child can resolve nothing from disk:
`FOX_CODE_CELL_SANDBOX_BUNDLE` if set (the npm CLI ships
`dist/code-cell-sandbox.mjs` and points at it — it carries no esbuild); with
`NODE_ENV=production`, the server package's `dist/code-cell-sandbox.mjs` (built in
the Docker image by `scripts/workflow/build-sandbox-worker.mjs`); otherwise an
in-memory esbuild, once per server process.

**What it does not cover.** The sandbox is a process of the server's own OS
user, in the server's network namespace; the permission model is not an OS
boundary. Concretely:

- **Network.** Outbound HTTP to public addresses is allowed by design, so a
  cell can send what it can read (its `vars`, `last` and `sql` results)
  anywhere. The SSRF guard is a JavaScript-level control: code that defeated
  every JavaScript layer would get raw sockets (`node:net`, `node:dgram`) and
  reach loopback, the LAN and cloud metadata — Node 24's permission model has
  no network switch, and on Node 25+ `--allow-net` is granted so `fetch` works.
  Isolate the network with the container / host if that matters.
- **Signals.** `process.kill` is not covered: escaped code can signal any
  process of the same user, the API server itself included.
- **Memory.** 128 MB is the V8 heap only. Off-heap allocations (ArrayBuffers)
  are bounded by the machine, not the sandbox; only what crosses IPC is capped,
  and the parent's check happens after deserialization. OS-level limits
  (cgroups) are out of scope.
- **Code generation in `vm` contexts.** `--disallow-code-generation-from-strings`
  covers the main context only: a new `vm` context allows `eval` / `Function`
  by default even under the flag (checked on Node 24), and
  `vm.compileFunction` is how cells are compiled at all. Cells cannot import
  `node:vm` through the gate; code that escaped could, though by then it can
  run code anyway — the process permissions are what bound it.
- **A SIGKILLed server.** Every way the server can exit that runs JavaScript
  kills its sandboxes; SIGKILL of the server (the OOM killer, `kill -9`) runs
  none, and a sandbox stuck in a busy loop never reads its IPC channel to
  notice. On POSIX its own CPU-time limit ends it — after up to 2 × the hard
  ceiling of CPU time (20 min at the 30 s budget), not at once. On Windows
  there is no such limit: it lingers until killed.
- **Crash text.** A crashed sandbox's stderr reaches the browser as one line;
  lines naming a `file://` URL (which holds the server's working directory)
  are left out.

Treat `editor.advanced` as "may make requests from the server's network".

Pinned by `sql-editor/code-cell-sandbox.test.ts`, which attacks it end to end
through `runCodeCellOnServer`, runs unrestricted code in the spawned process to
prove the runtime boundary alone (files, processes, workers, `node:sqlite`),
stands in a hostile sandbox that speaks the IPC protocol directly to prove the
parent's own checks, kills a stand-in server every way it can exit to prove no
sandbox outlives it, and runs the JavaScript lockdown in a plain `node` to
prove that layer alone. `code-cell-fetch-guard.service.test.ts` pins the
rebinding-proof `fetch`; `apps/e2e/src/tests/sql-editor-node-cell.test.ts` runs
a cell and the `_.template` refusal through the real app.

---

## 7. Ground rules that keep biting

- **Seed exit codes lie.** `seed-all.sh` reports "NOT seeded" for Db2 (benign
  `SQL0605W`) and sometimes CockroachDB/YugabyteDB. Verify end state directly
  before believing it — three of four such reports were false.
- **This machine cannot run all 11 engines.** CockroachDB self-terminates with
  `FATAL: disk stall`, SQL Server gets OOM-killed (exit 137). Stop the engines
  already verified before a full dialect run. Any connect-timeout failure should
  be retested in isolation before being treated as a bug.
- **Monaco virtualises.** Reading editor text from `.view-lines` silently drops
  anything below the fold.
- **Placeholders are per-driver.** `$1` Postgres, `:1` Oracle, `@pN` SQL Server,
  `$N` ClickHouse (its adapter substitutes them), `?` for the rest. Two shipped
  bugs came from assuming instead of checking the adapter.

---

## 8. Where to look

| Concern | File |
|---|---|
| Fastify edge | `packages/server/src/api/fastify-server.ts` |
| Route tree | `packages/server/src/app/feature-registry.ts` |
| Feature contract | `packages/server/src/platform/feature-module.ts` |
| Layering test | `packages/server/src/architecture.test.ts` |
| Route binding | `packages/server/src/platform/http/router.ts` |
| Service pattern | `packages/server/src/features/compare/compare.service.ts` |
| Module map | section 5 of this doc |
| Logging | `packages/server/src/platform/logger/logger.ts` |
| Target locks | `packages/server/src/platform/guards/target-lock.ts` |
| Circuit breaker | `packages/db/src/cores/circuit-breaker.ts` |
| Pool guard | `packages/db/src/cores/pool-error-guard.ts` |
| Logger interface | `packages/db/src/cores/logger.ts` |

Gates: `npm run verify` — what CI runs on a pull request (typecheck of all three projects, tests, lint, build, audit, scans).
