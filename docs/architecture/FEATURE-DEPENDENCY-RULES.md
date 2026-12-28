# Feature dependency rules

Which code may import which, and the test that enforces each rule. Layout and
registration are in [FEATURE-MODULE-GUIDE.md](FEATURE-MODULE-GUIDE.md).

## Packages (unchanged)

```text
sql  ←  db         ←  server  ←  web (serving entry only), cli
sql  ←  ui-shared  ←  web (frontend)
sql  ←  shared     ←  server, web, cli, workflow-engine
sql, shared, db  ←  workflow-engine  ←  server
ai     ←  server
vault  ←  server, web (serving entry only), cli, workflow-engine
```

Enforced by `packages/sql/src/purity.test.ts`, `packages/shared/src/purity.test.ts`,
`packages/ai/src/purity.test.ts`, `packages/vault/src/purity.test.ts`,
`packages/ui-shared/src/ui-shared.test.ts`.

## Server (`packages/server/src`)

```text
api/        Fastify bootstrap, security headers, static assets — no business routes
  ↓
app/        the feature registry: the one place features are composed
  ↓
features/   product features; each exposes index.ts
  ↓
platform/   identity, authorization, settings, connections, workspaces,
            http, guards, contracts, crypto, logger
  ↓
database/   metadata store and migrations
```

1. `platform/` never imports `features/` or `app/`.
2. A feature imports another feature **only through `features/<x>/index.ts`**,
   never a deep path such as `features/git/git-repo.service`.
3. No cycles between features, even through `index.ts`.
4. A feature never imports `app/` or `api/`. What a feature declares
   (`ServerFeatureModule`) is in `platform/feature-module.ts` for that reason.
5. `api/` declares no business route and imports no feature; it mounts what
   the registry returns, runs `onBoot`, and calls `registerFastify` through it.
6. A feature does not reimplement drivers (`@foxschema/db`), dialect SQL
   (`@foxschema/sql`) or feature SQL (`@foxschema/features`); dialect
   definitions go in `packages/sql/src/providers/`, per-dialect feature SQL
   (access, backup, utilities, …) in `packages/features/src/providers/`.
7. Workspace-owned data is reached through `platform/connections` and the
   services that take a `WorkspaceScope`, never by raw SQL from another feature.

Enforced by `packages/server/src/architecture.test.ts`.

## Web app (`apps/web/src/frontend`)

```text
App.tsx, app/     shell, settings screens, the view registry
  ↓
features/         product features; the files at a feature's root are public
  ↓
platform/         app-wide state: auth and permissions, toasts, appearance,
                  navigation (authStore, toastStore, uiStore, viewIds)
  ↓
shared/           api client, ui components, lib — product-neutral
```

1. Each layer imports only the layers below it. A feature never imports
   `app/`; `platform/` never imports a feature; `shared/` imports neither.
2. Outside a feature, code imports it only through the files at its root
   (`index.ts`, `view.ts`, `toolbar.ts`, `ui.ts`, ...), never a path inside its
   folders. This holds for the app shell and for other features alike, and for
   relative paths as well as `@/` ones. `vi.mock` in a test is exempt: a mock
   has to name the module that defines the export.
3. No static import cycle crosses a feature boundary. Root entries re-export,
   so two features importing each other's entries form a cycle in which one
   module runs before the other has finished. A dynamic `import()` breaks it.
   This is why `features/compare/index.ts` holds only the store: nearly every
   feature imports it, and the toolbar and workspace, which import other
   features, are separate entries.
4. Nothing imports `@foxschema/db` or `@foxschema/server`; dialect code comes
   from `@foxschema/ui-shared`.

Enforced by `apps/web/src/frontend/architecture.test.ts`.

## When a rule gets in the way

Do not add an exception first. Ask which side the code belongs to:

- Two features need it → move it to `platform/` (server) or `shared/` (web).
- One feature needs another's behaviour → export it from that feature's
  `index.ts`.
- A cycle → one of the two is really platform, or a composition-time hook
  (the registry passes a callback) replaces the import.
