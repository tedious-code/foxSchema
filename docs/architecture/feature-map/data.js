// Reference data: the inventory of what Fox Schema ships, measured from the
// codebase on main 846c5a62 (2026-12-21, 0.3.78). Mirrors docs/architecture/FEATURE_MAP.md.
// Work items are not here: they live in the page's shared store.
const AREAS = [
  { id: 'platform', name: 'Platform' },
  { id: 'schema', name: 'Schema' },
  { id: 'editor', name: 'SQL editor & data' },
  { id: 'utilities', name: 'Utilities' },
  { id: 'access', name: 'Access' },
  { id: 'workflow', name: 'Workflow' },
  { id: 'tools', name: 'CLI & engines' },
];

const FEATURES = [
  { id: 'platform.auth', area: 'platform', name: 'Sign-in & accounts',
    subs: ['Password sign-in', 'Register', 'First-run setup code', 'Launch session', 'Email verification', 'Forgot / reset password', 'Clerk sign-in page: Google, GitHub, Microsoft, email', 'Own SSO apps (Enterprise)', 'Sign out other sessions', 'Onboarding wizard'],
    ui: 'Sign-in page, account banners', api: '/api/auth (20), /api/signup (3)',
    code: 'server auth, users, platform/identity · web auth', perms: 'public routes',
    tables: 'users, sessions, auth_codes, user_preferences, email_signups', tests: 'server 9 · web 3 · e2e auth-recovery, smoke' },
  { id: 'platform.admin', area: 'platform', name: 'Administration',
    subs: ['Users: create, invite, role, activate, set password, issue code', 'Hand over admin', 'Role → permission matrix', 'One admin or several', 'Sign-in settings: Clerk page, automatic accounts, own SSO apps, mail, public URL', 'Every workspace, restore archived', 'Demo role and demo mode: banner, sign-in hint'],
    ui: 'Profile → App users & roles', api: '/api/admin (25)',
    code: 'server admin · web admin', perms: 'admin.users, admin.roles',
    tables: 'users, role_permissions, app_settings', tests: 'server 4 · web 5 · e2e admin-policy, demo-role' },
  { id: 'platform.workspaces', area: 'platform', name: 'Workspaces',
    subs: ['Rail button and menu', 'Create, switch, archive, restore', 'Settings', 'Members and workspace roles', 'Personal workspace lends no more than its account holds', 'Invites: accept, decline, 14 days, 20 per 15 minutes', 'Public discover and join', 'Shared workspace scripts'],
    ui: 'Rail button under the Fox mark', api: '/api/workspaces (21)',
    code: 'server workspaces, platform/workspaces · web workspaces', perms: 'workspace.members, workspace.settings, workspace.create',
    tables: 'workspaces, workspace_members, workspace_invites, workspace_scripts', tests: 'server 5 · web 3 · e2e workspaces, workspaces-sharing-limits' },
  { id: 'platform.connections', area: 'platform', name: 'Connections & drivers',
    subs: ['Credential manager', 'Connection form: password, Windows, LDAP, No password (Redis / MongoDB), Redis database number, MongoDB auth source', 'SSL and pool', 'SQLite / DuckDB file picker (metadata DB refused by content)', 'Schema list', 'Connection test (stored password for same target)', 'Inline details 403 unless mayUseInlineConnections', 'Driver check and Install driver', 'Home Drivers inventory: list, version check, update, remove', 'Cloud provider credentials'],
    ui: 'Creds (rail), connection modal, Home', api: '/api/connections (4), /api/connection/test, /api/db/test, /api/driver (2), /api/system/drivers (4)',
    code: 'server connections, system (drivers.service), platform/connections, internal/driver-install · web connections, app/shell/DriverInventoryCard', perms: 'workspace role; admin.drivers to install, update, or remove',
    tables: 'connections, cloud_provider_credentials', tests: 'server 1 · web 1' },
  { id: 'platform.secrets', area: 'platform', name: 'App secrets',
    subs: ['Vault entries', 'Cloud secret providers', 'Resolve a secret'],
    ui: 'Creds → secrets, editor Secrets panel', api: '/api/app-secrets (15)',
    code: 'server admin (app-secrets mount)', perms: 'secrets.view, create, edit, delete',
    tables: 'app_secrets, cloud_provider_credentials', tests: 'none dedicated' },
  { id: 'platform.system', area: 'platform', name: 'Shell, health & updates',
    subs: ['Activity rail and top toolbar', 'Keyboard shortcuts (?)', 'Command palette', 'Home', 'Services card: API, Web UI source, Workflow engine status (no start/stop yet)', 'Drivers card: installed packages, version check, install / update / remove', 'Workflow is on the rail (NAV_FLAGS.workflow)', 'Backend-offline banner', 'Activity', 'App info and config', 'Signed UI bundles', 'Update check and apply', 'Email and update settings', 'Send feedback'],
    ui: 'App shell, Prefs, Home', api: '/api/health, /api/config, /api/app-info, /api/activity, /api/updates (2), /api/system/services, /api/system/drivers (4)',
    code: 'server system (service-status, drivers.service) · web app/shell (ServiceStatusCard, DriverInventoryCard), app/features/featureRegistry, app/settings, feedback', perms: 'admin.drivers to change drivers',
    tables: 'app_settings', tests: 'server 2 · web 3 · e2e smoke, lazy-loading, send-feedback, auto-error-catch' },

  { id: 'schema.compare', area: 'schema', name: 'Compare & deploy',
    subs: ['Connection pair', 'Browse bar', 'Schema tree', 'Object detail: DDL diff, blueprint, tabs', 'Diff briefing', 'Cross-dialect readiness', 'Dependency and validation warnings', 'Execute gate: missing FK, narrowing', 'Deploy confirm', 'Streamed migration progress', 'Skip failures: plan order, hold destructive steps, PARTIAL_SUCCESS', 'Honest outcomes: committedSteps when DDL auto-committed'],
    ui: 'Compare (rail)', api: '/api/compare, /api/schema/load, /api/schema/list, /api/migration/execute',
    code: 'server compare, schema, migration · web compare, schema-diff · sql schema-diff, migrations, dialect', perms: 'schema.browse, schema.compare, schema.migrate',
    tables: 'migration_runs', tests: 'sql 12 · web 14 · e2e compare-flow, execute-gate, schema-browse, 14 dialect suites' },
  { id: 'schema.applies', area: 'schema', name: 'Migration history',
    subs: ['Runs list', 'Search and status filter', 'Script and results', 'Open in SQL Editor', 'Bulk delete'],
    ui: 'Applies (rail)', api: '/api/migrations (5)',
    code: 'server migration · web migrations', perms: 'schema.migrate',
    tables: 'migration_runs', tests: 'server 3 · web 1' },
  { id: 'schema.git', area: 'schema', name: 'Migrations in Git',
    subs: ['Repositories (bare local copies)', 'Branches', 'Fetch, pull, push', 'Commit a migration', 'Preview', 'Applied tracking', 'Activity'],
    ui: 'Compare → Git, Admin', api: '/api/git (15)',
    code: 'server git · web git', perms: 'git.view, git.manage',
    tables: 'git_repos, git_applied, git_activity, migration_runs.git_*', tests: 'server 4 · web 1 · e2e git-migrations' },
  { id: 'schema.snapshots', area: 'schema', name: 'Snapshots (Lokee)',
    subs: ['Capture', 'Databases', 'Version timeline', 'Graph', 'Version compare', 'Change chart', 'Object inspector', 'Revert: plan → run', 'Force-migrate: plan → run', 'Rename a version'],
    ui: 'Snapshots (rail)', api: '/api/lokee (11)',
    code: 'server history · web lokee-weave · sql lokee-weave', perms: 'compare.history, schema.migrate.force',
    tables: 'lokee_databases, lokee_versions, lokee_version_objects, lokee_objects, lokee_latest_objects, lokee_shapes', tests: 'sql 15 · server 3 · web 14 · e2e schema-history, schema-revert, schema-version-revert-edges, schema-force-migrate' },

  { id: 'editor.run', area: 'editor', name: 'Editor & run',
    subs: ['Tabs, stored per workspace', 'Destinations: per-tab by default, Shared chip', 'Run rail: In [n], ▶, include, Safe-mode marks, copy with values', 'Selection and caret run', 'Safe mode confirm (every write, INSERT included)', 'One transaction (refused when a statement would commit mid-batch, or own BEGIN/COMMIT)', 'Batches of ≤25 statements, 120 SQL requests/min', 'Viewer/Demo read-only session on PostgreSQL family, MySQL, MariaDB, Oracle', 'Editor sessions: one connection per tab and destination while needed', 'Per-dialect write classification (T-SQL batches, EXPLAIN ANALYZE of a write, side-effects)', 'Format SQL+JS', 'Clause-aware completions', 'Column picker', 'Shortcuts'],
    ui: 'Editor (rail)', api: '/api/sql/execute, /api/sql/session/release',
    code: 'server sql-editor (sql-execute, sql-page-wrap, editor-session, read-only-session) · web sql-editor (editorSession, oneTransaction) · sql sql-text (implicit-commit, tsql-batch, side-effects)', perms: 'editor.access, editor.run, editor.dml, editor.ddl, editor.grant',
    tables: '—', tests: 'server 14 · web 91 (feature) · sql 16 · e2e sql-editor-smoke, -sqlite, -join-typing, -running-state' },
  { id: 'editor.code', area: 'editor', name: 'FoxScript code cells',
    subs: ['JS, TS, Node, Node-TS cells', 'Transpile', 'sql bridge: bound params, sql.list, sql.raw', '-- @set', 'Server Beam: sql.on(source / target)', 'faker, lodash, date-fns', 'Built-in samples', 'Node --permission child process (not a worker thread)', 'Node fetch SSRF guard (FOX_CODE_CELL_ALLOW_PRIVATE_FETCH)', 'Viewer/Demo sql queries use the editor read-only session'],
    ui: 'Editor', api: '/api/sql/code-cell, /api/sql/code-cell/transpile',
    code: 'server sql-editor (code-cell-sandbox, code-cell-fetch-guard) · web sql-editor/lib', perms: 'editor.advanced (install-wide)',
    tables: '—', tests: 'e2e sql-editor-code-cell-faker, sql-editor-node-cell' },
  { id: 'editor.results', area: 'editor', name: 'Results grid',
    subs: ['By credential / side by side', 'Paging: rows per page, Next, Prev, seek', 'Cell and row edit', 'Copy and CSV export', 'Chart', 'Maximize', 'Runs drawer', 'Warnings'],
    ui: 'Editor', api: 'with /api/sql/execute',
    code: 'web ResultsPanel, DataGrid', perms: 'editor.datagrid.insert, update, delete',
    tables: '—', tests: 'e2e sql-editor-result-edit, -copy-export' },
  { id: 'editor.datacompare', area: 'editor', name: 'Data compare & migrate',
    subs: ['Compare toggle and Source', 'Compare 2,000 rows in key order', 'In-memory filters and pages', 'Diff cells', 'Key columns', 'Add, edit, delete (Delete off by default)', 'ClickHouse add-only', 'Sequence resync after commit (PostgreSQL family)', 'Sync column', 'Apply up to 2,000 ops (one shared cap)', 'Transaction where it can roll back, stop or continue, backup snapshot', 'History', 'Preview SQL', 'Multi-target'],
    ui: 'Editor, side by side', api: '/api/data-migrate/execute, /api/data-migrations (5)',
    code: 'server data-migrate (sequence-resync) · web DataMigrateBar, useCompareWindow, compareView.ts', perms: 'editor.dml',
    tables: 'data_migrate_runs', tests: 'server 5 · e2e sql-editor-compare-multi-target, sql-editor-compare-window' },
  { id: 'editor.peek', area: 'editor', name: 'Data peek',
    subs: ['Cmd/Ctrl-click to open', 'Stacked panels', 'WHERE (one row per AND), ORDER BY, limit (not Redis/MongoDB)', 'Paging', 'Row editor: add, edit, clone, delete, generators; Safe mode confirms Add/Edit/Clone', 'Schema-qualified peek and DML', 'Insight tab', 'FK drill and referenced-by', 'Date picker'],
    ui: 'Editor', api: 'with /api/sql/execute',
    code: 'web DataPeekPanel, PeekRowEditor, usePeekGridCrud', perms: 'editor.datagrid.*',
    tables: '—', tests: 'e2e sql-editor-data-peek-grid, -peek-row-form, -peek-stacking' },
  { id: 'editor.explorer', area: 'editor', name: 'Schema explorer & blueprint',
    subs: ['Connection picker', 'Object tree', 'Insert names', 'Object source script', 'Table blueprint: create, edit', 'New table (engines with DDL)', 'Redis and MongoDB keys as tables, with type badges', 'Install driver banner'],
    ui: 'Editor sidebar', api: '/api/schema/load',
    code: 'web SqlSchemaExplorer, TableBlueprintModal, MissingDriverBanner', perms: 'editor.sidebar.schema, schema.browse',
    tables: '—', tests: 'e2e sql-editor-blueprint, -column-picker' },
  { id: 'editor.library', area: 'editor', name: 'Bookmarks, variables & scripts',
    subs: ['Bookmarks', 'Samples', 'Recent', 'Variables', 'Secrets', 'Shared workspace scripts'],
    ui: 'Editor sidebar', api: '/api/workspaces/scripts (3)',
    code: 'web SqlBookmarksPanel, SqlVariablesPanel, SqlSecretsPanel', perms: 'editor.variables.*, editor.sidebar.*',
    tables: 'workspace_scripts', tests: 'counted with editor.run' },
  { id: 'editor.files', area: 'editor', name: 'File import & query',
    subs: ['Chunked upload sessions', 'Column detection', 'Import into a table', 'Query an uploaded CSV, JSON or NDJSON file', 'Capacity', 'Database-file picker (other installs\' metadata DB refused by content)'],
    ui: 'Editor → Files, Utils → Query files', api: '/api/files (11)',
    code: 'server files (parse worker pool)', perms: 'editor.run',
    tables: '—', tests: 'server 9' },

  { id: 'utilities.indexes', area: 'utilities', name: 'Index management',
    subs: ['Fragmentation', 'Custom probe: one read-only SELECT', 'Batch', 'Rebuild, reorg, optimize SQL', 'Db2: every index on the table', 'Drop', 'Safe Index Advisor: unused, duplicate / prefix, unindexed FKs (not Redshift / ClickHouse)'],
    ui: 'Utils (rail)', api: '/api/schema/index-fragmentation, -batch',
    code: 'server access (index-fragmentation) · sql utilities · web indexAdvisor', perms: 'utility.access, utility.index.drop; create-index also editor.ddl',
    tables: '—', tests: 'sql 7 · web indexAdvisor · e2e sql-editor-utilities, -utilities-dialects' },
  { id: 'utilities.clone', area: 'utilities', name: 'Clone table',
    subs: ['Clone a table definition and rows'],
    ui: 'Utils', api: 'through /api/sql/execute', code: 'web CloneTableModal', perms: 'utility.access, editor.ddl',
    tables: '—', tests: 'utilities e2e' },
  { id: 'utilities.columns', area: 'utilities', name: 'Rename column',
    subs: ['Rename in place', 'Change type in place', 'Large table mode', 'Table size warning', 'All 14 SQL engines', 'Add nullable column', 'Copy loop with progress', 'Constraints, triggers, functions, procedures', 'What it touches', 'Lossy conversions', 'Copy SQL, Run, or Execute all'],
    ui: 'Utils', api: 'through /api/sql/execute', code: 'sql utilities/column-change, providers/*/*.column-change · web ColumnChangePanel', perms: 'utility.access, editor.dml',
    tables: '—', tests: 'sql 147 · web 25 · live: PostgreSQL, MySQL, MariaDB, SQL Server, CockroachDB, TiDB, YugabyteDB, Oracle, Db2, SQLite, DuckDB, ClickHouse' },
  { id: 'utilities.types', area: 'utilities', name: 'Drop type',
    subs: ['What uses the type', 'Move columns to a built-in type', 'Optional enum check constraint', 'Never CASCADE', 'Copy, open in editor, or execute all'],
    ui: 'Utils', api: 'through /api/sql/execute', code: 'sql utilities/type-drop, providers/*/*.type-drop · web TypeDropPanel', perms: 'utility.access, editor.ddl',
    tables: '—', tests: 'sql 43 · web 10 · live: PostgreSQL, SQL Server, DuckDB' },
  { id: 'utilities.insights', area: 'utilities', name: 'Server insights',
    subs: ['Pool, sessions, system, sizes', 'Lock blocking tree and live auto-refresh', 'Table health: analyze / vacuum / optimize', 'Health Scorecard (0–100, secret-free export)', 'Server Config & Drift (redacted; not DuckDB / Redshift / Redis / MongoDB)', 'Table insight', 'Query files'],
    ui: 'Utils', api: '/api/schema/dba-utility, /api/schema/table-insight, /api/schema/session-locks, /api/schema/session-control, /api/schema/table-health, /api/schema/table-maintenance, /api/schema/server-config',
    code: 'server access (dba-utilities, server-config) · web LockBlockingTree, dbaHealthScorecard, serverConfigDiff', perms: 'utility.access; cancel / kill and maintenance also utility.dba.control', tables: '—', tests: 'sql 2 · web scorecard / config / lock-tree · utilities e2e' },
  { id: 'utilities.backup', area: 'utilities', name: 'Backup & Restore',
    subs: ['Per-engine command builders', 'Server-side SQL backup after confirmation', 'Recorded backups', 'Saved defaults'],
    ui: 'Utils', api: '/api/backup-settings (2)',
    code: 'server backup · sql providers/*/*.backup.ts', perms: 'utility.access',
    tables: 'backup_settings', tests: 'server 2 · e2e backup-restore-ui, backup-commands-dialects' },
  { id: 'utilities.dbaccess', area: 'utilities', name: 'DB users & grants',
    subs: ['Database Access modal'],
    ui: 'Utils', api: '/api/schema/db-access', code: 'server access (db-access)', perms: 'utility.access, editor.grant',
    tables: '—', tests: 'e2e database-access-dialects' },
  { id: 'utilities.trace', area: 'utilities', name: 'SQL Tracer',
    subs: ['Live: the engine\'s own sessions, about once a second', 'Fox activity: statements run from Fox on a saved connection', 'Secrets masked on the server', 'Stops at 15 min or 10,000 statements, on Stop, or on leaving', 'Open a statement in the editor', 'Top-SQL Profiler: historical digests (not SQLite / DuckDB / CockroachDB / Redshift)'],
    ui: 'Utils → SQL Tracer / Top-SQL Profiler', api: '/api/sql-trace (3), /api/schema/top-sql',
    code: 'server sql-trace, access/top-sql.service, platform/sql-activity · sql utilities/sql-trace · web SqlTracerPanel, TopSqlProfilerModal', perms: 'utility.trace',
    tables: '—', tests: 'sql 1 · server top-sql · web profiler · e2e utilities-sql-tracer' },

  { id: 'access.accounts', area: 'access', name: 'Database accounts',
    subs: ['Create', 'Rename', 'Drop', 'Passwords (per-engine DDL)'],
    ui: 'Access (rail)', api: '/api/schema/db-access',
    code: 'web access (UserManagement) · sql access, providers/*/*.user-sql.ts', perms: 'access.access, access.users',
    tables: '—', tests: 'sql 13 · web 12' },
  { id: 'access.builder', area: 'access', name: 'Permission builder',
    subs: ['Intent → GRANT / REVOKE', 'Grants stage', 'Object picker', 'Executes, stops at the first failure'],
    ui: 'Access', api: '/api/schema/db-access',
    code: 'web AccessPermissionPanel, AccessGrantsStage · sql providers/*/*.access-sql.ts', perms: 'access.builder, editor.grant',
    tables: '—', tests: 'e2e access-assistant-sqlite, access-assistant-dialects' },
  { id: 'access.inspector', area: 'access', name: 'Inspector & Insight',
    subs: ['Who holds what', 'Insight: privilege compare', 'Permission matrix'],
    ui: 'Access', api: '/api/schema/db-access',
    code: 'web PermissionInspector, PermissionDiff, PermissionMatrix', perms: 'access.inspector, access.diff',
    tables: '—', tests: 'access tests' },
  { id: 'access.report', area: 'access', name: 'Access report',
    subs: ['Report of grants and accounts'],
    ui: 'Access', api: '/api/schema/db-access', code: 'web AccessReport', perms: 'access.report',
    tables: '—', tests: 'access tests' },

  { id: 'workflow.designer', area: 'workflow', name: 'Designer',
    subs: ['Workflows list with category chips', 'Canvas: pipes and edges (kept across rail switches)', 'Palette', 'Inspector', 'Triggers', 'SQL, script, HTTP and delimited editors', 'Dependencies', 'Add samples: 25 workflows (starters, DBA, ELT, cross-dialect, file sources)'],
    ui: 'Workflow (rail)', api: 'engine proxy under /api/workflow',
    code: 'web workflow (workflowUiStore.designerDraft) · workflow-engine definitions', perms: 'workflow.access, workflow.design',
    tables: "engine's own store", tests: 'web 14 · e2e workflow-designer-roundtrip' },
  { id: 'workflow.pipes', area: 'workflow', name: 'Pipes',
    subs: ['db: SQL on every dialect, Postgres and MySQL sources, DB watermark poll, SQL lookup (assertSqlAllowed per statement)', 'http: request, multi-http, transform, sink, cookies (SSRF guard)', 'notify: email, SMS, SMTP, Send chat alert', 'control: loop, split, merge, goto, Switch router, human gate, sub-workflow', 'utility: CSV, delimited, JSON / Write JSON file, script, text, transforms, dedupe, aggregate, redact, Sort & Top-N, verify, files', 'foxschema: Schema compare, Capture snapshot (host bridge)', 'trigger'],
    ui: 'Designer palette', api: 'engine',
    code: 'packages/workflow-engine/src/pipes/* · server foxschema-bridge.service', perms: 'workflow.design',
    tables: '—', tests: 'workflow-engine 101' },
  { id: 'workflow.runs', area: 'workflow', name: 'Runs',
    subs: ['Execution panel', 'Per-workflow log', 'Cancel a live run', 'Answer a human gate', 'Variables', 'Credentials'],
    ui: 'Workflow', api: 'engine proxy',
    code: 'web RunsPanel, ExecutionPanel, VariablesPanel, CredentialsPanel', perms: 'workflow.run',
    tables: "engine's own store", tests: 'workflow tests' },
  { id: 'workflow.engine', area: 'workflow', name: 'Engine control plane',
    subs: ['Settings and health', 'Enable persists immediately; Drain / Disable confirm then persist', 'Saved-connection grants (viewer grant lends reads only)', 'Credential ownership (workflow_credential_owners)', 'Save/start refuses SQL the caller cannot run', 'Sandboxed child process (Node --permission)'],
    ui: 'Workflow → Engine', api: '/api/workflow (6) plus /api/hooks and /api/triggers',
    code: 'server workflow (workflow-credential-owners, engine-routes) · packages/workflow-engine · shared (workflow types)', perms: 'workflow.admin',
    tables: 'workflow_settings, workflow_connection_grants, workflow_credential_owners', tests: 'server + runtime tests · e2e workflow-smoke' },

  { id: 'cli', area: 'tools', name: 'foxschema CLI & TUI',
    subs: ['setup', 'open', 'compare', 'migrate', 'snapshot', 'history', 'connections', 'drivers (install db2)', 'doctor', 'search', 'shortcut', 'reset-password', 'TUI screens'],
    ui: 'Terminal', api: 'packages + local server', code: 'apps/cli', perms: '—',
    tables: 'metadata store', tests: 'cli 27' },
  { id: 'engines.dialects', area: 'tools', name: '16 database engines',
    subs: ['SQL generation', 'Schema compare', 'Statement splitting', 'Type mapping', 'Drivers and pooling', 'Capability flags'],
    ui: '—', api: '—', code: 'packages/sql/src/providers · packages/db/src/providers', perms: '—',
    tables: '—', tests: 'sql 53 · features 58 · db 38 · db-db2 6 · 14 dialect e2e suites' },
];

const ENGINES = {
  cols: ['Schema compare', 'DB access', 'User mgmt', 'Command mode', 'Row editing', 'Transactions'],
  rows: [
    ['PostgreSQL', 1, 1, 1, 1, 1, 1], ['CockroachDB', 1, 1, 1, 1, 1, 1], ['YugabyteDB', 1, 1, 1, 1, 1, 1],
    ['MySQL', 1, 1, 1, 1, 1, 1], ['MariaDB', 1, 1, 1, 1, 1, 1], ['TiDB', 1, 1, 1, 1, 1, 1],
    ['Db2', 1, 1, 1, 1, 1, 1], ['SQL Server', 1, 1, 1, 1, 1, 1], ['Azure SQL', 1, 1, 1, 1, 1, 1],
    ['Oracle', 1, 1, 1, 1, 1, 1], ['Redshift', 1, 1, 1, 1, 1, 1], ['SQLite', 1, 0, 0, 1, 1, 1],
    ['DuckDB', 1, 0, 0, 1, 1, 1], ['ClickHouse', 1, 0, 1, 1, 0, 0], ['Redis', 0, 0, 0, 0, 1, 0],
    ['MongoDB', 0, 0, 0, 0, 1, 0],
  ],
};

// Routes per feature: 179 pinned in http-contract.test.ts (remeasured 2026-12-21).
const ROUTES = [
  ['platform.admin', 23], ['platform.auth', 21], ['platform.workspaces', 21], ['platform.secrets', 15],
  ['schema.git', 15], ['platform.system', 13], ['schema.snapshots', 11], ['editor.files', 11],
  ['utilities + access', 10], ['platform.connections', 8], ['workflow.engine', 6], ['editor.datacompare', 6],
  ['schema.applies', 5], ['schema.compare', 4], ['editor.run + code', 4], ['utilities.trace', 4], ['utilities.backup', 2],
];

// Unit-test files per package.
const TESTS = [
  ['apps/web', 269], ['packages/server', 158], ['packages/workflow-engine', 101], ['packages/features', 58],
  ['packages/sql', 53], ['packages/db', 38], ['apps/cli', 27], ['packages/shared', 15],
  ['packages/ui-shared', 1], ['packages/db-db2', 6],
];

const E2E_GROUPS = ['PostgreSQL', 'MySQL', 'MariaDB', 'SQL Server', 'Oracle', 'DB2', 'SQLite', 'Azure SQL', 'ClickHouse', 'Redshift', 'CockroachDB', 'YugabyteDB', 'TiDB', 'DuckDB', 'Smoke', 'Sign-in', 'One admin or several', 'Workspaces', 'Demo role', 'SQL Editor (including node-cell sandbox)', 'Send feedback', 'Browse', 'History', 'Revert', 'Revert edges', 'Force-migrate', 'Access SQLite', 'Workflow', 'Utilities', 'DB Access', 'Access all', 'Migrations in Git', 'Execute gate', 'Backup & Restore', 'Backup commands'];

// Metadata table → owning feature, column count (schema.ts, 33 migrations).
const TABLES = [
  ['users', 'platform.auth', 11], ['sessions', 'platform.auth', 6], ['auth_codes', 'platform.auth', 6], ['user_preferences', 'platform.auth', 7], ['email_signups', 'platform.auth', 10],
  ['role_permissions', 'platform.admin', 2], ['app_settings', 'platform.system', 3],
  ['workspaces', 'platform.workspaces', 8], ['workspace_members', 'platform.workspaces', 5], ['workspace_invites', 'platform.workspaces', 10], ['workspace_scripts', 'editor.library', 8],
  ['connections', 'platform.connections', 7], ['cloud_provider_credentials', 'platform.secrets', 7], ['app_secrets', 'platform.secrets', 8],
  ['migration_runs', 'schema.applies', 18], ['git_repos', 'schema.git', 12], ['git_applied', 'schema.git', 9], ['git_activity', 'schema.git', 6],
  ['lokee_databases', 'schema.snapshots', 10], ['lokee_versions', 'schema.snapshots', 19], ['lokee_version_objects', 'schema.snapshots', 6], ['lokee_objects', 'schema.snapshots', 9], ['lokee_latest_objects', 'schema.snapshots', 4], ['lokee_shapes', 'schema.snapshots', 3],
  ['data_migrate_runs', 'editor.datacompare', 19], ['backup_settings', 'utilities.backup', 4],
  ['workflow_settings', 'workflow.engine', 3], ['workflow_connection_grants', 'workflow.engine', 3], ['workflow_credential_owners', 'workflow.engine', 4], ['schema_migrations', 'platform.system', 3],
];

// Dialects: one plannable entry per engine, its checklist drawn from what the
// engine supports (ENGINES above) plus the gotchas DIALECTS.md records.
AREAS.push({ id: 'dialects', name: 'Dialects' });
const DIALECTS = [
  ['postgres', 'PostgreSQL', 'postgres', 'dialects/postgres', 'Run applies search_path. Renaming a role on md5 clears its password. The dev container trusts every login, so a passing password test proves nothing there.'],
  ['cockroachdb', 'CockroachDB', 'cockroachDb', 'dialects/cockroachdb', 'DDL auto-commits (autocommit_before_ddl), so a failed migration leaves earlier DDL applied.'],
  ['yugabytedb', 'YugabyteDB', 'yugabyteDb', 'dialects/yugabytedb', 'The dev container can stick on a stale master list; recreate its volume.'],
  ['mysql', 'MySQL', 'mysql', 'dialects/mysql', 'DDL auto-commits. Executable comments (/*! … */) can carry writes. Table names are case-sensitive on Linux.'],
  ['mariadb', 'MariaDB', 'mariaDb', 'dialects/mariadb', 'DDL auto-commits. Shares the mysql2 driver with MySQL.'],
  ['tidb', 'TiDB', 'tiDb', 'dialects/tidb', 'DDL auto-commits.'],
  ['db2', 'Db2', 'db2', 'dialects/db2', 'Fold the schema to uppercase, keep the table as SYSCAT stores it. REORG goes through SYSPROC.ADMIN_CMD. ibm_db needs a native build and has none for linux/arm64.'],
  ['sqlserver', 'SQL Server', 'sqlServer', 'dialects/mssql', 'Dropping a database user leaves the server login.'],
  ['azuresql', 'Azure SQL', 'azureSql', 'dialects/azuresql', 'TLS with certificate verification is on by default.'],
  ['oracle', 'Oracle', 'oracle', 'dialects/oracle', 'DDL auto-commits. In the editor each statement commits unless you start with SET TRANSACTION. Quoted names keep their case. The seed grants SELECT_CATALOG_ROLE to demo_a / demo_b so seeded roles are listed; reseed if FOX_READER is missing.'],
  ['redshift', 'Redshift', 'redshift', 'dialects/redshift', 'Renaming a user always clears its password.'],
  ['sqlite', 'SQLite', 'sqlLite', 'dialects/sqlite', 'A file, not a server. No grants. ALTER TABLE is limited, so some migrations rebuild the table.'],
  ['duckdb', 'DuckDB', 'duckDb', 'dialects/duckdb', 'A file, not a server. No grants.'],
  ['clickhouse', 'ClickHouse', 'clickHouse', 'dialects/clickhouse', 'No row editing and no transactions. GRANT exists, but Fox has no permission builder for it yet.'],
  ['redis', 'Redis', 'redis', 'redis-editor', 'Runs the SQL subset. Keys read as tables: prefixes, lists, sets, sorted sets, streams and JSON (#552). Needs a password only when the connection names a user; a requirepass-only Redis keeps its password on the connection. The dev container falls back to no AUTH.'],
  ['mongodb', 'MongoDB', 'mongodb', 'mongodb-sql', 'Runs the SQL subset. SELECT returns only named columns; _id is text and a write with that hex matches the ObjectId. Field names starting with $ and object/array filter values are refused. Auth is off in the dev container unless the live tests set it.'],
];
for (const [id, name, dir, e2e, watch] of DIALECTS) {
  const row = ENGINES.rows.find((r) => r[0] === name) || [name, 0, 0, 0, 0, 0, 0];
  const [, compare, dbAccess, users, , rowEditing, tx] = row;
  const subset = id === 'redis' || id === 'mongodb';
  const subs = ['Connect, test and browse the schema', 'Driver check and Install driver'];
  if (compare) subs.push('Compare two schemas', 'Generate and run migration DDL', 'Snapshots: capture, compare, revert');
  subs.push(subset ? 'Run the SQL subset (SELECT / INSERT / UPDATE / DELETE)' : 'Run SQL; writes classified for this dialect', 'Results paging');
  if (rowEditing) subs.push('Row editing and data peek');
  subs.push('Data compare and migrate between two databases');
  if (dbAccess) subs.push('Access: inspect, GRANT / REVOKE');
  if (users) subs.push('Database accounts: create, rename, drop');
  subs.push(tx ? 'One transaction rolls back' : 'One transaction refused with its reason');
  subs.push('Backup command builder');
  if (!subset) subs.push('Index fragmentation and maintenance SQL');
  FEATURES.push({
    id: 'dialect.' + id, area: 'dialects', name,
    subs, ui: 'Every screen with a connection picker', api: 'all connection-backed routes',
    code: 'packages/sql/src/providers/' + dir + ' · packages/db/src/providers/' + dir, perms: '—', tables: '—',
    tests: 'e2e ' + e2e + ' · provider unit tests in packages/sql and packages/db', watch,
  });
}
