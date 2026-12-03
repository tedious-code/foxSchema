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
dev/test/build commands.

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
`npm test` / `npx vitest run`, `cd apps/web && npx tsc --noEmit`, `npm run lint`,
`npm run build`). Notes below are only the non-obvious cloud caveats.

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
  port/user/pass are ignored). `POST /api/compare` also accepts inline SQLite options.

### Lint
- `npm run lint` and `npm run lint:security` are clean (2026-10-10); a new error or
  warning is yours.
