# Security leftovers bugfix report (2026-12-13)

Fixes for the open items from the 2026-12-12 security audit that the
[P0 bugfix report](2026-12-13-p0-bugfix-report.md) left open (P1, P2 and P3), plus two
stale e2e tests. The work is on branch `fix/security-leftovers-2026-12` on top of main
0.3.68 (`d6584625`). **Nothing is committed.** The three engine packages are changed in
their submodule working trees and are not pushed.

## Summary

- Most audit items are fixed with unit tests and live API probes. The workflow SQL checks,
  workflow credential ownership and the Viewer read-only session are covered by unit tests
  only, not by e2e or live runs.
- The npm audit high (dompurify via monaco-editor) is **not fixed**. An override could not be
  applied to monaco's pinned dependency.
- Verification: typecheck, 692 unit files / 8,831 unit tests, lint, lint:security, test-ids,
  and the e2e groups on a fresh install all pass; 24/24 live probes pass.

## Completed changes

Files, by package. Engine packages are changed in their submodule working trees.

| Package | Files (modified unless marked new) |
|---|---|
| `packages/sql` | `src/modules/sql-text/sql-splitter.ts`, `src/modules/sql-text/implicit-commit.ts`, `src/modules/sql-text/sql-splitter.test.ts`, `src/providers/DIALECTS.md`; new `src/modules/sql-text/side-effects.ts`, `src/modules/sql-text/sql-splitter.side-effects.test.ts` |
| `packages/db` | `src/index.ts` (credential-redaction export), `src/cores/pool-error-guard.ts`, `src/providers/mysql/mysql.provider.ts`, `src/providers/postgres/postgres.provider.ts`; new `src/cores/credential-redaction.ts`, `src/cores/credential-redaction.test.ts` |
| `packages/db-db2` | `src/db2.provider.ts`; new `src/db2.provider.test.ts` |
| `packages/features` | `src/modules/utilities/sql-trace.ts`, `src/modules/utilities/session-locks.ts`, `src/modules/utilities/dba-utilities.ts` (and their `.test.ts` files) |
| `packages/workflow-engine` | `src/pipes/db/sql.ts`, `src/pipes/db/sql.test.ts`, `src/pipes/db/mysql.ts`, `src/pipes/db/postgres.ts`, `src/pipes/db/mysql-source.ts`, `src/pipes/db/postgres-source.ts`, `src/pipes/db/index.ts`, `src/index.ts` |
| `packages/server` | Workflow: `src/features/workflow/engine-routes.ts` (+ `engine-routes.test.ts`, new), `workflow-connection-grants.service.ts` (+ test), `workflow-credential-owners.service.ts` (new, + test), `runtime/register-engine.ts`, `runtime/sandbox-policy.ts` (+ test), `runtime/sandbox-client.ts` (+ test), `runtime/engine-host.ts`, `workflow.routes.test.ts`. SQL editor: `read-only-session.service.ts` (new, + `sql-execute-read-only.test.ts` new), `sql-execute.service.ts`, `editor.routes.ts`, `code-cell-query.service.ts` (+ test). Connections: `connections.routes.ts`, `inline-connections.routes.test.ts` (new), `src/platform/authorization/connection-access.ts` (new), `src/platform/connections/connection-store.service.ts` (+ test), `src/platform/connections/resolve.ts`. Routes returning 403: `migration.routes.ts`, `history.routes.ts` (+ `history.routes.test.ts` new), `data-migrate.routes.ts`, `platform/http/respond.ts` (`sendConnectionRefError`). Auth and setup: `platform/identity/setup-code.ts`, `platform/identity/auth.guard.ts`, `features/auth/sso.routes.ts`, `features/admin/gcp-oauth.service.ts` (+ test), `features/auth/setup.routes.test.ts`. Invites: `features/workspaces/workspaces.routes.ts`. Logging: `platform/logger/logger.ts` (+ `logger.test.ts`). Schema: `src/database/schema.ts` (migration 33 `workflow_credential_owners`). |
| `packages/shared` | `src/permissions.ts` |
| `apps/web` | `features/connections/components/ConnectionModal.tsx` (+ test), `features/connections/components/CredentialManager.tsx` (+ test), `features/workflow/lib/workflowSamples.ts`, `shared/api/authApi.ts` |
| `apps/e2e` | `src/tests/workflow-smoke.test.ts` (engine badge text), `src/tests/workspaces.test.ts` (invite role: guest is now an editor account) |
| docs | `docs/guides/workflow.md` (credential ownership, `FOXFLOW_AMBIENT_POSTGRES`), `docs/guides/user-guide.md`, `docs/guides/DEPLOYMENT.md`, `docs/security/checklist.md` |

Not for the commit: the working tree also has untracked stray files at the repo root
(`.playwright-mcp/`, `walk-pg-*.png`, `walk-pg-*.txt`, `walk-pg-*.yml`). They are from
manual walks and should not be committed.

## Per-item table

"A/B test" lists the test file(s) added or changed for the item. Each fixer ran them
fail-before / pass-after: the fix was reverted from a saved copy, the tests failed, and they
passed once the fix was restored. The second-pass classifier cases were written test-first
(26 of 33 new cases failed before the fix). The two stale e2e tests are test fixes, so they
have no A/B run.

| Item | Root cause | Fix | Where | A/B test |
|---|---|---|---|---|
| P1 workflow SQL steps had no per-statement check | Engine ran SQL without the caller's SQL categories | Every statement in `withSession` goes through `assertSqlAllowed` with the lender's `sqlCategories`. Own-client pipes check up front. A stored overlay cannot override a linked connection. Save and start routes (import, PUT, duplicate, extract-pipeline, run, resume, inputs) refuse SQL the caller's role cannot run, including sink `upsertCondition` and source `where` (checked again at run time) | `packages/workflow-engine/src/pipes/db/sql.ts`; `packages/server/src/features/workflow/engine-routes.ts`; `runtime/register-engine.ts` | `sql.test.ts`; `engine-routes.test.ts`; `workflow.routes.test.ts` |
| P1 role-blind connection grants | A viewer's grant could lend writes | Covered by the item above: a viewer's grant lends reads only | `packages/server/src/features/workflow/workflow-connection-grants.service.ts` | `workflow-connection-grants.service.test.ts` |
| P1 install-global workflow credentials | Credentials had no owner; any workspace could list, overwrite or delete them | Migration 33 `workflow_credential_owners`. List filtered to the caller's workspaces. Overwrite or delete of another workspace's credential refused. Linked (`foxschema-`) ids cannot be created or deleted through the engine route. Install admins see all. Pre-existing credentials have no owner and are admin-only | `packages/server/src/features/workflow/workflow-credential-owners.service.ts` (new); `src/database/schema.ts`; `engine-routes.ts`; `docs/guides/workflow.md` | `workflow-credential-owners.service.test.ts`; `engine-routes.test.ts` |
| P1 reads not read-only; side-effect functions pass as reads | The classifier did not know side-effect functions and statements (e.g. `pg_terminate_backend`, `dblink_exec`, `OPENQUERY`, `UTL_HTTP`, ClickHouse `url()`) | New side-effects classifier, ddl for side-effect calls per dialect (see the review section for the list). Viewer and Demo reads, and code cells, run in a read-only session on PostgreSQL, CockroachDB, YugabyteDB, MySQL, MariaDB and Oracle. The session is re-applied before each statement and reset after (MySQL `= DEFAULT`). The connection is discarded if the reset fails | `packages/sql/src/modules/sql-text/side-effects.ts` (new); `sql-splitter.ts`; `packages/server/src/features/sql-editor/read-only-session.service.ts` (new); `sql-execute.service.ts`; `code-cell-query.service.ts` | `sql-splitter.side-effects.test.ts`; `sql-execute-read-only.test.ts`; `code-cell-query.service.test.ts` |
| P1 npm audit high (dompurify ≤3.4.18 via monaco-editor 0.58) | monaco 0.58 pins dompurify 3.4.17 | **Not fixed.** An npm override would not apply to monaco's pinned dependency. One attempt removed dompurify entirely and was reverted. The release gate runs `--audit-level=critical`, so this does not block. Likely needs a monaco upgrade | — | — |
| P2 DNS rebinding before setup | Setup code was skipped for any Host, so a rebound name could claim admin | Setup code skipped only with a loopback Host (and `X-Forwarded-Host`, if present) | `packages/server/src/platform/identity/setup-code.ts` (`isDirectLocalRequest`); `features/auth/auth.routes.ts` | `setup.routes.test.ts` |
| P2 SSRF via inline connection details | Any role could send connection details inline and make the server connect anywhere | Refused with 403 unless the caller may save connections in that workspace. 403 kept on sql/execute, migration, history and data-migrate routes | `packages/server/src/platform/authorization/connection-access.ts` (new); `platform/http/respond.ts` (`sendConnectionRefError`); the four routes above | `inline-connections.routes.test.ts`; `history.routes.test.ts`; `migration.routes.test.ts`; `data-migrate.routes.test.ts` |
| P2 `COPY … PROGRAM`, `COPY … TO/FROM file`, `LOAD …`, `UNLOAD` classified only as dml | Classifier had no ddl entry for file and program forms | Classified as ddl. `COPY FROM STDIN` and `COPY TO STDOUT` stay dml | `packages/sql/src/modules/sql-text/side-effects.ts` | `sql-splitter.side-effects.test.ts` |
| P3 TLS fields missing from re-target guard and edit form | `ssl` and TLS fields not checked on re-target and not returned to the form | TLS fields in the guard and returned to the edit form. Client cert and key kept across edits | `apps/web/.../connections/components/ConnectionModal.tsx`; `connection-store.service.ts` | `ConnectionModal.test.tsx`; `connection-store.service.test.ts` |
| P3 invite route not rate-limited | No limiter on invites | 20 invites per 15 minutes per inviter | `packages/server/src/features/workspaces/workspaces.routes.ts` | `workspaces.routes.test.ts` |
| P3 session, SSO and GCP OAuth cookies not `Secure` over HTTPS | `Secure` only in production | `Secure` in production, or when the request is HTTPS (directly or through a trusted proxy, `FOX_TRUST_PROXY`) | `platform/identity/auth.guard.ts`; `features/auth/sso.routes.ts`; `features/admin/gcp-oauth.service.ts` | `setup.routes.test.ts` ("marks the session cookie Secure when the request came over HTTPS"); `gcp-oauth.service.test.ts` |
| P3 Sessions and Locks SQL text not redacted | Probe text returned raw | Redacted | `packages/features/src/modules/utilities/sql-trace.ts`; `session-locks.ts`; `dba-utilities.ts` | `sql-trace.test.ts`; `session-locks.test.ts`; `dba-utilities.test.ts` |
| P3 `redactSqlText` misses connection-string passwords | Only some forms were handled | Handles `Pwd=`, `{…}`, quoted values and truncated strings | `packages/features/src/modules/utilities/sql-trace.ts` | `sql-trace.test.ts` |
| P3 credentials in error logs | Connection strings and passwords could appear in logged errors | Server logger serializer redacts; `credential-redaction.ts` used by the providers and `pool-error-guard`, the db2 provider, and data-migrate rollback logs | `packages/server/src/platform/logger/logger.ts`; `packages/db/src/cores/credential-redaction.ts` (new); `pool-error-guard.ts`; `packages/db-db2/src/db2.provider.ts` | `logger.test.ts`; `credential-redaction.test.ts`; `db2.provider.test.ts` |
| P3 ambient `POSTGRES_*` login available to the workflow sandbox | Sandbox could use the server's Postgres login | Only with `FOXFLOW_AMBIENT_POSTGRES=1` | `packages/server/src/features/workflow/runtime/sandbox-policy.ts`; `docs/guides/workflow.md` | `sandbox-policy.test.ts` |
| Suspected: EXPLAIN ("analyze") and DESC ANALYZE | — | Already handled. No change | — | — |
| Suspected: webhook triggers without HMAC | — | Webhooks already require auth; the HMAC signature mode exists. No change | — | — |
| Stale e2e: workflow-smoke engine badge text | Test expected old text | Test updated | `apps/e2e/src/tests/workflow-smoke.test.ts` | the test itself |
| Stale e2e: workspaces invite role | Invite role in the test was out of date (guest) | Test now uses an editor account | `apps/e2e/src/tests/workspaces.test.ts` | the test itself |

## Second pass (code review and verification)

The reviewer found two blocking classifier bypasses on PostgreSQL. The orchestrator
reproduced both before and after the fix:

- B1 `U&"\0070g_read_file"`: the Unicode-escaped name was not matched to `pg_read_file`.
- B2 `ts_stat` and `ts_rewrite` run a SQL string they are given, so the inner statement was
  not classified.

Should-fix items, all fixed and A/B tested:

- DuckDB `query()` and replacement scans (`read_*`) classified as side effects.
- `INSERT INTO … OPENQUERY(…)` classified as a side effect.
- `HTTPURITYPE` with a schema qualifier classified.
- Code cells ran without the read-only session. They now use it.
- MySQL reset `= DEFAULT` overrode a global `transaction_read_only = ON`. The reset no longer
  overrides a global read-only setting (fix as reported; detail in the diff), and a connection whose reset fails is discarded, not returned to the pool.
- Linked credential delete: refused as stated above.
- `upsertCondition` and source `where` were not classified. They now are, at save and run time.
- Refusals returned 400 instead of 403. Now 403.
- Docs drift in `workflow.md`, `user-guide.md`, `DEPLOYMENT.md`, `checklist.md` and `DIALECTS.md`.

## Verification

| Check | Result |
|---|---|
| Typecheck (`npm run typecheck`) | Pass |
| Unit tests (`npx vitest run`) | 692 files, 8,831 tests pass |
| Lint and lint:security | Clean |
| test-ids | Clean |
| e2e fresh install on :3211 / :5199: smoke | 11/11 |
| e2e auth-recovery | 4/4 |
| e2e dialects/postgres | 11/11 |
| e2e dialects/mysql | 11/11 |
| e2e execute-gate | 3/3 |
| e2e SQL editor group | 86 pass, 33 skipped (no Redis or MongoDB containers) |
| e2e utilities postgres and mysql | 18/18 |
| e2e database-access postgres | 10/10 |
| e2e access-assistant postgres | 5/5 |
| e2e demo-role | 3/3 |
| e2e workflow-smoke and designer | 6/6 |
| e2e workspaces | 9/9 (one `goto` flaked; passes alone) |
| e2e SQLite history | 6/6 |
| e2e revert | 4/4 |
| e2e revert-edges | 10/10 |
| e2e force-migrate | 4/4 (one 429 when run right after the others) |
| Live probes | 24/24 |

Live probes covered: Viewer inline details give 403; Viewer read-only session on PostgreSQL
(`on`) and MySQL (`1`); `U&`, `ts_stat`, `pg_terminate_backend`, `set_config`, `nextval`,
`COPY TO file`, `LOAD_FILE` and `CREATE` refused with 403; `SELECT 1` gives 200; pooled
connections back to read-write for the admin each round; 0 password hits in a 64k-line API log.
Logs: `/private/tmp/claude-501/s/205918529546/scratchpad/verify4` and `verify5`.

Not live-verified:

- Read-only sessions on CockroachDB, YugabyteDB, MariaDB and Oracle.
- MySQL with global `transaction_read_only = ON`.
- Secure cookie over real HTTPS.
- Workflow per-statement checks and credential ownership (unit tests only).
- The 403 mapping on migration, history and data-migrate routes (Viewers are stopped earlier
  by permissions; unit tests cover the mapping).

## Open items

- **npm audit high:** dompurify via monaco-editor. Needs a monaco upgrade.
- **Side-effect functions:** user-defined functions with side effects are caught by neither
  the classifier nor the read-only session.
- **PgBouncer transaction pooling** defeats the session setting.
- **Oracle:** autonomous-transaction functions write under `READ ONLY`.
- **MySQL:** `SELECT … FOR UPDATE` takes locks and is treated as a read.
- **Safe mode** does not prompt for an editor's side-effect read.
- **ClickHouse:** second-CTE `file (x) AS` is a false positive.
- **Grants:** any member who can resolve a saved connection can re-grant it, becoming the
  lender. This can only shrink what workflows may run.
- **Upgrade impact:** pre-existing workflow credentials become admin-only after upgrade.
  This needs a release note.
- **Docs:** `IMPLEMENTATION_STATE.md` not updated.
- **Carried over** from the [2026-12-07 results page](2026-12-07-feature-and-dialect-test-results.md):
  feature P1s such as sequence RESTART, Db2 indexes, TiDB Top-SQL 500, Db2 Session Locks 500,
  MongoDB with no schema provider, DML rowCount 0, the compare definition-text gap, and the
  YugabyteDB and Redshift walks.

## Next steps

1. Land the engine packages first: `packages/sql` (side-effects classifier) and `packages/db`
   (credential-redaction export) in their repos. Then `packages/db-db2`, which imports the new
   `@foxschema/db` export, so db goes first.
2. Open the Fox PR with the pointer bumps for the three submodules.
3. Add the release note for pre-existing workflow credentials.
4. Plan the monaco upgrade for the dompurify item.
5. Keep the stray root files (`.playwright-mcp/`, `walk-pg-*`) out of the commit.
