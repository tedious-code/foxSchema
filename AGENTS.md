# AGENTS.md

Fox Schema (`foxschema`) is a database schema diff & migration tool: an npm-workspaces
monorepo delivered as a web app (`apps/web` = React/Vite UI + `packages/server`
Fastify API), a CLI (`apps/cli`), the dialect engine (`packages/sql` +
`packages/db`, with Db2 as the `packages/db-db2` add-on), and the product
features built on it (`packages/features`, an ordinary folder here). The three
engine packages are **git submodules** (public repos
`tedious-code/foxschema-{sql,db,db-db2}`): run `git submodule update --init`
after cloning or creating a worktree, and change them in their own repo first
(CONTRIBUTING.md, "Engine packages"). The workflow engine runs in-process in `packages/server` ([docs/guides/workflow.md](docs/guides/workflow.md)).
See `README.md` and `CONTRIBUTING.md` for the product overview and the canonical
dev/test/build commands. There is **no desktop app in this repository**: it lives in
`tedious-code/foxschema-desktop` and runs `foxschema serve`. Keep its code, plans and tests there.

## Read first

- **`docs/architecture/CODE_MAP.md`** — where everything lives and where a change belongs.
  Start here if you are unsure which package or feature owns something.
- **`docs/architecture/ARCHITECTURE.md`** — commands, layout, migration pipeline, workspaces,
  the dialect system and the "adding a dialect" checklist.
- **`docs/architecture/FEATURE-MODULE-GUIDE.md`** and **`docs/architecture/FEATURE-DEPENDENCY-RULES.md`** —
  read before adding a feature or moving code between features.
- **`packages/sql/src/providers/DIALECTS.md`** — read before touching any `*.sql-dialect.ts`
  or `sql-generator.module.ts`. Documents every optional hook, its fallback, and per-dialect gotchas.
- **`docs/architecture/BACKEND_ARCHITECTURE.md`** — read before touching `packages/server`
  or `packages/db/src/cores`: the HTTP layer, resilience layers, and what is never logged.
- **`docs/conventions/CONVENTIONS.md`** — TypeScript naming rules (files, symbols, per-dialect
  layout). Enforced by `packages/shared/src/naming.test.ts`.
- **`docs/testing/RUNNING_E2E.md`** — read before running or trusting a live-database test.

## Correctness gates (run these)

- **`npm run verify`** — the pull-request checks, run here: typecheck of all three projects,
  tests, lint, the frontend build and its budget, npm audit, the dependency scan and
  gitleaks. Run it before saying work is done. A step it cannot run is reported SKIPPED:
  that step has not been checked, so say so.
- While iterating: `npm run verify -- --only=typecheck,unit`. Not `cd apps/web && npx tsc
  --noEmit` alone — it misses errors only the cli project sees, and one reached main that way.
- If the `install` step fails, local results can differ from CI's: run `npm ci`.
- **It does not catch a lockfile CI will reject.** CI installs with the newest npm 11, and an
  older local npm can write a lockfile that passes here and fails every CI job. After any
  dependency change: `npx -y npm@11 install --package-lock-only --ignore-scripts`, then
  `npx -y npm@11 ci --dry-run --ignore-scripts`.

## Must-follow conventions

### Data and SQL

- **The compare key is not an identifier.** `obj.tableName` is the uppercased match key from
  `compare.module.ts` — **never** a real SQL identifier. Use `source?.name` / `targetTable?.name`
  for actual DDL (native casing, case-sensitive on MySQL).
- **Use `dialectFamily()`**, not a handwritten `d === 'mysql' || d === 'mariadb'` chain
  (`packages/sql/src/providers/provider-settings.ts`). Handwritten lists miss the relatives.
- **Metadata DB migrations are append-only** — `packages/server/src/database/schema.ts`.
  Never edit a shipped migration; add a new one with ALTER.
- **Saved rows belong to a workspace.** Read and write them through `scopeOf(req)` /
  `WorkspaceScope`, never a bare `user_id` filter, which leaks or hides other members' rows.

### Security

- **Never store DB passwords client-side or in history** — saved connections are encrypted
  server-side; only host/database/schema/port/username return to the browser.
- **No Clerk secret or API key (`sk_…`) in the repo or the published package.** The built-in
  sign-in uses a public client ID with PKCE and needs no secret. Never bring back the
  foxschema.com sign-in relay it replaced.
- **A gitleaks false alarm gets the narrowest exception possible**, with a comment saying why
  it is safe. A real secret is revoked, never allowlisted.

### Packages and features

- **`packages/sql`, `packages/db` and `packages/db-db2` are git submodules.** Run
  `git submodule update --init` in every new clone or worktree. Change one in its own repo
  first, then commit the new pointer here (`CONTRIBUTING.md`, "Engine packages").
- **Dependencies run one way.** `@foxschema/sql` is pure dialect knowledge: no dependencies, no
  Node built-ins. `@foxschema/features` builds on it. `@foxschema/db` is the driver runtime and
  depends on `sql`, never the reverse. Enforced by `packages/sql/src/purity.test.ts`.
- **The web app takes dialect code only from `@foxschema/ui-shared`**, never directly from
  `@foxschema/sql` or `@foxschema/features`. If something is missing, export it from
  `packages/ui-shared/src/index.ts`; do not copy it. It must never import `@foxschema/db` or
  `@foxschema/server`. Enforced by `apps/web/src/frontend/architecture.test.ts`.
- **One folder per feature on each side**, started with `npm run feature:new -- <id>`. Outside
  code uses a feature only through its public entry files. Both sides have an
  `architecture.test.ts` that fails otherwise.

### Frontend

- **Keep all React hooks above any early `return`** — a rules-of-hooks crash has happened here.
- **Tailwind v4 theming** — the UI is themed by overriding `--color-*` CSS vars in
  `apps/web/src/frontend/platform/uiStore.ts`. Never use circular `var()` references (silently
  blanks colors); `captureOriginals()` reads the palette once as literals for that reason.
  Text on the accent color uses `.on-accent-fg`, not `text-slate-950`, which changes with the theme.
- **Browser tests find controls with `byTestId()`.** After adding or renaming a control's test
  ID, run `npm run test-ids` (`docs/testing/WRITING_E2E.md`).

### Working here

- **macOS shell**: `sed -i ''` (not `-i` alone), no `timeout`, quote `--include` in grep.
- **Do not commit, push or merge unless asked.** Branch off `main`, and stage only your own files:
  other people or agents may be working in the same checkout.
- **Never edit version numbers by hand**; a workflow bumps them after each merge.

## Naming conventions

`docs/conventions/CONVENTIONS.md` records the TypeScript naming rules — kebab-case in
`packages/*`, camelCase in the `apps/web` frontend, PascalCase components, the
`<subject>.<role>.ts` server suffixes, and the `<dialect>.<concern>.ts` provider
layout. They are enforced by `packages/shared/src/naming.test.ts`, so a file
that breaks one fails `npx vitest run`. Read it before adding files.

## Feature modules

Product code is one folder per feature on each side, composed in one static registry
per side (`packages/server/src/app/feature-registry.ts`,
`apps/web/src/frontend/app/features/featureRegistry.ts`). Add a feature with
`npm run feature:new -- <id>`; read `docs/architecture/FEATURE-MODULE-GUIDE.md` and
`docs/architecture/FEATURE-DEPENDENCY-RULES.md` before moving code between features.
Both `architecture.test.ts` files enforce the import rules.

## Cursor Cloud specific instructions

Standard commands live in `CONTRIBUTING.md` and `package.json` scripts (`npm run dev`,
`npm test` / `npx vitest run`, `npm run typecheck`, `npm run lint`, `npm run build`). Notes below are only the non-obvious cloud caveats.

### Node version (important)
- This project needs **Node 24** (matches the maintainers' runtime; `package.json`
  engines is `>=22.5`). The environment is already configured so `node` resolves to
  **v24** in every shell (a symlink in `/usr/local/cargo/bin`, which is first on `PATH`,
  points at the nvm-installed Node 24; nvm `default` is also 24).
- Do **not** switch to the base image's `/exec-daemon/node` (v22.14): worker threads
  that load a `.ts` entry through tsx (the file-import pool,
  `packages/server/src/features/files/worker-pool.ts`) fail there with
  `Unknown file extension ".ts"`. (SQL-editor code cells used to hit this too; they
  now run in a separate `node --permission` process, not a worker thread.) On
  Node 24 the full suite is green.
- `better-sqlite3` ships N-API prebuilds (ABI-stable), so its native addon works across
  Node 22/24 without reinstalling — a Node switch alone does not require `npm install`.

### Running the app
- `npm run dev` runs the Fastify API (`:3210`) and Vite UI (`:5173`) together; open the
  UI at http://localhost:5173. API liveness: `GET http://localhost:3210/api/health`
  → `{"ok":true}`. Every install requires sign-in; first open runs admin setup.
  The workflow engine starts in the API process (`FOXFLOW_ENCRYPTION_KEY` —
  [docs/guides/workflow.md](docs/guides/workflow.md)).
- Vite is configured with `server.host: true`, `server.strictPort: true`, and
  `server.allowedHosts: true` so `http://127.0.0.1:5173` works (not only IPv6
  localhost), the port does not silently hop to 5174+, and Cursor/cloud
  port-forward Host headers are not rejected with 403 (which looks like a blank page).
- `apps/web/index.html` paints a dark `#020617` shell inline before JS/CSS so a
  hung module graph never shows a white page. If the embedded preview is still
  pure white while Playwright/`curl` see the UI, hard-refresh the preview panel.
- Vite prints a "Failed to run dependency scan … monaco-editor/esm/…" warning on startup.
  It is **non-fatal** — Monaco is installed and the SQL editor works; ignore it.

### Databases / Docker
- **Docker is not installed** in this environment. Everything in `docker-compose.yml`
  (Postgres/MySQL/MariaDB/SQL Server/Oracle/Db2/CockroachDB/Yugabyte test DBs) and the
  Dockerized dialect E2E suites (`npm run test:e2e:*`) therefore require installing
  Docker first.
- You do **not** need Docker to exercise the core compare/migrate engine: SQLite is
  file-based. Seed the demo DBs with `bash scripts/seed/seed-all.sh sqlite` (creates
  `/tmp/foxschema-sqlite/demo_a.db` and `demo_b.db`), then compare those two file paths
  as two SQLite connections (Dialect = SQLite, Database Name = the `.db` path; host/
  port/user/pass are ignored). `POST /api/compare` also accepts inline SQLite options:
  `{ "source": { "dialect": "sqlite", "option": { "database": "<path>" }, "schema": "main" }, "target": … }`,
  from a signed-in user who may save connections in the workspace.

### Lint
- `npm run lint` and `npm run lint:security` are clean (2026-10-10); a new error or
  warning is yours.
