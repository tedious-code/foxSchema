# Deploying Fox Schema

**Day-to-day on a laptop:** install the CLI, open the UI in your browser, optionally add a
desktop shortcut (`foxschema shortcut`). See **[install.md](install.md)**.

```bash
npm install -g foxschema
# or:
# brew tap tedious-code/foxschema https://github.com/tedious-code/foxschema
# brew trust tedious-code/foxschema && brew install foxschema
foxschema                  # http://localhost:3210
foxschema shortcut
```

Maintainers: **[publish.md](publish.md)**.

### Sign-in + RBAC

Every install requires sign-in with an email and password — Docker and the CLI
(`foxschema` / `fox open`) alike. Roles are `admin` / `editor` / `owner` / `viewer`.

- **First run** shows a setup screen that creates the administrator account. On
  an install that was used before sign-in was required, setup *claims* the
  existing local account (email pre-filled from `fox setup` when bound), so
  saved connections and history carry over.
- **Setup from another machine** (a server, a container) creates the account
  straight away, but keeps it **limited** until you enter the first-run **setup
  code** under **Preferences → Security → Confirm this server**. See [The setup
  code](#the-setup-code). On an install that already holds connections and
  history, the code comes first, on the setup screen.
  From the machine itself no code is needed, when the browser addresses Fox as
  `localhost`, `127.0.0.1` or `[::1]`; opened by any other name (a hostname
  alias, a LAN address) it needs the code too. A web page can point a name
  it controls at 127.0.0.1 (DNS rebinding), so a connection from this machine
  alone does not prove that someone at it asked. Behind a reverse proxy every
  visitor counts as remote.
- **Anyone who can open the address can sign up**, since 0.3.149, with an email and
  password or with SSO. This includes an updated install where no admin had set the
  switch. A new account is a **Viewer**, or the role an admin picks. To let in only the
  people you invite, turn off **Allow people to sign up** under **Access control →
  Sign-in**, or set `FOX_SELF_REGISTRATION=off`, which overrides that switch. Sign-up
  stays closed until [the setup code](#the-setup-code) is entered, where one is needed.
- **Admins invite people** under **Profile → App users & roles → App users**: an invite
  sends a one-time code, and the person chooses their own password. (A starting password
  to hand over still works.)
- **Forgot password** on the sign-in page sends a one-time reset code (30
  minutes, works once, ends every other session). Admins can also send one from
  the user's row. See [Email for invites and resets](#email-for-invites-and-resets).
- **Google, GitHub, Microsoft and email through Clerk** is one switch under
  **Access control → Sign-in**, with no keys to enter. Sign-in apps of your own
  use the `SSO_*` variables. Either way it opens an existing account whose email
  the provider has verified, unless automatic accounts are on. See
  [Access: sign-in + SSO](#access-sign-in--sso).
- **Sign-in is rate-limited** per address (20 per 15 minutes). After 5 wrong
  passwords for one email from one address, that address is locked out of that
  email for 15 minutes; after 50 from any addresses together, the email is
  locked for everyone. Emails with and without an account are counted alike,
  and a guesser from one address cannot lock the account's owner out. New passwords need 10+ characters and must not be a common
  password or contain the email name.
- **Workspace invites are rate-limited** per inviter (20 per 15 minutes): an
  invite can create an account and email it a code.
- First UI open can still show the **email subscriber wizard** (public; before sign-in).
- Admins configure role permissions and assign users under **Profile → App users & roles**.
  **Admins: One / Several** lives there (`FOX_ADMIN_POLICY` overrides it). Saved
  connections, snapshots, runs and secrets belong to a **workspace**; every
  account has a personal one. Admins see every workspace and open one only by
  joining. [USER_GUIDE — Workspaces](user-guide.md#workspaces).
- Permissions cover Schema Sync (browse / compare / migrate), SQL Editor (sidebar, variables, writes, Data grid insert/update/delete, code cells), Utilities, Secrets, Access, Workflow (`workflow.access` / `design` / `run` / `admin`), and Workspaces (`workspace.members` / `settings` / `create`). Code cells, Git, workflow and `workspace.create` are install-wide (account role); the rest follow the member’s role in the current workspace.
- **Database Access** catalog (`POST /schema/db-access`) is an OR gate: **Use utilities** *or* any Access-workspace permission (`access.access`, Users, builder, diff, inspector, report) may load it. GRANT / REVOKE still needs **Grant privileges**.

**Servers / teams:** Fox Schema ships as a **single Docker image** (all dialects including
Db2) that serves both the UI and the API on one configurable port (default **3210**).

- [Install (all channels)](install.md)
- [CLI / Homebrew](install.md#homebrew-macos)
- [Quick start (Docker)](#quick-start-pull-and-run)
- [Configuration (environment variables)](#configuration-environment-variables)
- [The encryption key](#the-encryption-key)
- [Choosing a port](#choosing-a-port)
- [Where app data lives](#where-app-data-lives)
- [Access: sign-in + SSO](#access-sign-in--sso)
- [Email for invites and resets](#email-for-invites-and-resets)
- [Cloud platforms](#cloud-platforms)
- [Database drivers](#database-drivers)
- [Building the image](#building-the-image)

## Quick start (pull and run)

No `.env` required. The image auto-generates `APP_ENCRYPTION_KEY` on first boot
and stores it on the `/data` volume.

```bash
docker pull 5nickels/foxschema:latest
docker run -d --name foxschema \
  -p 3210:3210 \
  -v foxschema_data:/data \
  5nickels/foxschema:latest
```

Open http://localhost:3210

Defaults baked into the image: sign-in required (first open creates the admin —
confirm it with the setup code from `docker logs`), SQLite metadata on
`/data`, port `3210`, **Db2 client included**. Image is **linux/amd64** only
(`ibm_db` has no linux/arm64 build). Keep the same volume across upgrades so saved
connections and the encryption key survive.

There is no separate `db2-latest` tag — `latest` is the one image.

### Optional: pin your own encryption key

```bash
docker run -d --name foxschema \
  -p 3210:3210 \
  -e APP_ENCRYPTION_KEY="$(openssl rand -hex 32)" \
  -v foxschema_data:/data \
  5nickels/foxschema:latest
```

### docker compose

```bash
docker compose -f docker-compose.app.yml up -d
# or build locally: docker compose -f docker-compose.app.yml up -d --build
```

## Configuration (environment variables)

| Variable | Default | Purpose |
|----------|---------|---------|
| `PORT` | `3210` | Host port published by docker-compose (what you open in a browser). |
| `API_PORT` | `3210` | Port the app listens on **inside** the container. `PORT` maps to it. |
| `APP_ENCRYPTION_KEY` | auto on `/data` | Encrypts saved DB passwords. Optional in Docker: entrypoint creates `/data/.app_encryption_key` if unset. Set explicitly for managed/secret-store deploys. |
| `APP_DB_ENGINE` | `sqlite` | The app's own metadata store: `sqlite`, `postgres`, or `mysql`. |
| `APP_DB_PATH` | `/data/foxschema.db` | SQLite file location (when `APP_DB_ENGINE=sqlite`). |
| `APP_DB_URL` | — | Connection URL for the metadata store when engine is `postgres`/`mysql`. |
| `APP_KEY_SCHEME` | `v1` | `v1` = key used directly. `v2` = key bound to `APP_USER_EMAIL` (anti-copy); leave `v1` for stateless servers. |
| `LOCAL_SINGLE_USER` | `true` | Whether this is a personal install (`true`) or a shared server (`false`). Sign-in is required either way; this only decides machine-level actions (installing drivers, self-update, changing the metadata DB, host cloud credentials), which a shared server refuses. **The Docker image sets `true`** — see the note below the table. |
| `SIGNUP_WEBHOOK_URL` | `https://foxschema.com/wp-json/foxschema/v1/signup` | Where opt-ins go: the first-open subscriber wizard, and a new account whose owner ticks **Email me Fox news** at sign-up or when accepting an invite (unticked by default; never on a password reset). Every sign-up is also archived locally in Fox's `email_signups` table (inspectable via `GET /api/admin/signups`). Set to `cloudflare` (or `https://fox-ui.foxschema.workers.dev/signup`) to store opt-ins on the Cloudflare Worker (R2/KV/D1), or `off` to keep them strictly local on this install. A failure never blocks sign-up. |
| `SIGNUP_WEBHOOK_SECRET` | — | Optional shared secret sent as `X-Foxschema-Signup-Secret`. |
| `FOX_UI_UPDATES` | on | Set `off` to disable signed Cloudflare CDN UI bundle checks and always serve the packaged frontend. |
| `FOX_UI_FEED_URL` | `https://fox-ui.foxschema.workers.dev` | Cloudflare Workers CDN base URL serving `channels/stable.json`, release manifests, and UI packs (`?ui=packaged` falls back to packaged assets). |
| `FOX_UI_DIR` | beside metadata DB (`ui-bundles`), else `~/.foxschema/ui-bundles` | Cache directory for verified Cloudflare CDN UI bundles. |
| `FOX_UI_PUBLIC_KEYS` | — | Optional extra pinned Ed25519 signing keys (`id:x,...` or JSON `[{id,x}]`) extending `UI_BUNDLE_PUBLIC_KEYS`. |
| `FOX_MAIL_SECRET` | — | Optional shared secret sent as `X-Foxschema-Mail-Secret` to the mail service (`FOX_VERIFY_MAIL_URL`, `FOX_ACCOUNT_MAIL_URL`). Set it only when you run your own relay with `FOXSCHEMA_MAIL_SECRET` defined; the public foxschema.com relay takes none. See [Fox mail service](#fox-mail-service). |
| `UPDATE_FEED_URL` | npm `foxschema/latest` | Version check for in-app update toasts. Default is the npm registry. The “What’s new” link opens the matching GitHub Release page. Set `off` to disable. |
| `APP_VERSION` | from `package.json` | Running version compared against the feed. The CLI sets this from the installed npm package. |
| `FOXSCHEMA_SELF_UPDATE` | `true` via CLI open | When `true`, UI can run `npm install -g foxschema@latest`. Off in Docker / set `false` to require a manual terminal upgrade. |
| `FOXSCHEMA_MANAGED_DRIVERS` | off | When `true`, the database drivers ship with the program that runs Fox (the desktop app): installing, updating and removing them is refused, and the buttons are hidden. |
| `FOXSCHEMA_APP_SIGN_IN_KEY` | none | Set by the program that runs Fox in its own window (the desktop app), never by hand: a random key, new at each start, that lets it finish a Google, Microsoft or GitHub sign-in done in the person's browser. |
| `ALLOW_HOST_CLOUD_CREDENTIALS` | off | When `true`, cloud secret resolve may use the host IAM/ADC chain without saved user credentials. **Keep off** on multi-user hosts. |
| `FOX_GCP_WIF_TOKEN_FILES` | none | Comma-separated absolute paths a **pasted** Workload Identity Federation config may read its subject token from (e.g. a projected Kubernetes token). Unset: no pasted config may read a file. |
| `FOX_GCP_WIF_TOKEN_URLS` | none | Comma-separated URLs (exact match) a pasted Workload Identity Federation config may fetch its subject token from. Unset: no pasted config may fetch one. |
| `LISTEN_HOST` | `0.0.0.0` with `NODE_ENV=production`, else `127.0.0.1` | Address the server listens on. Outside production, a network address is refused at startup unless `FOX_INSECURE_DEV=1`. |
| `FOX_DUCKDB_BACKUP_DIR` | `./backups` (under the server's working directory) | The one folder DuckDB SQL may write to or read from, so **Run backup now** can `EXPORT DATABASE` there. Every other file is off limits to DuckDB SQL. Fox creates it on the first backup if it is missing (only this folder, never a path from the SQL). |
| `FOX_INSECURE_DEV` | off | `1` lets a development server (no `NODE_ENV=production`) listen on a network address. Such a server encrypts saved credentials with a development key when `APP_ENCRYPTION_KEY` is unset and sends its session cookie without the Secure flag (unless the request came over HTTPS), so use it only on a network you trust. |
| `FOX_SESSION_IDLE_HOURS` | `8` | A session unused this long ends, whatever its 7-day expiry. `0` turns the idle limit off. People can also end their other sessions from the profile menu (**Sign out other sessions**). |
| `SSO_*` | — | Clerk's page as the sign-in page, and sign-in apps of your own: Google / Microsoft / GitHub / Clerk. See [Access: sign-in + SSO](#access-sign-in--sso). |
| `GCP_OAUTH_CLIENT_ID`, `GCP_OAUTH_CLIENT_SECRET` | — | A Google OAuth client just for **Connect Google Cloud** (Secret Manager). Unset: it uses the Google sign-in client. Its only redirect URI is `{APP_PUBLIC_URL}/api/app-secrets/providers/gcp/oauth/callback`. |
| `SSO_GOOGLE_CONNECT_GCP` | off | `on`: signing in with this install's own Google app also asks for read-only Google Cloud access and, on the first grant, saves a **Google Cloud** connection in the person's personal workspace (see **Google Cloud Secret Manager (OAuth)** below). Also a switch on the Google card under Access control → Sign-in. |
| `APP_PUBLIC_URL` | — | The URL people reach Fox at (`https://fox.example.com`). Invite and reset emails link here; SSO callbacks use it. `SSO_REDIRECT_BASE` is read as a fallback. Can also be set on the Sign-in screen. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURITY`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_FROM` | — | Relay for invite and password-reset emails. `SMTP_SECURITY` is `tls` (465), `starttls` (587, default) or `none`. Needs at least `SMTP_HOST` and `SMTP_FROM`. See [Email for invites and resets](#email-for-invites-and-resets). |
| `FOX_GIT_DIR` | beside the metadata DB (`<dir>/git`), else `~/.foxschema/git` | Where Fox keeps local copies of the Git repositories migrations are committed to (bare clones; safe to delete — they are fetched again). |
| `FOX_GIT_ALLOW_HTTP` | off | Development only: accept `http://` Git remotes. Ignored when `NODE_ENV=production`; production remotes are always `https://`. |
| `FOX_TRUST_PROXY` | `loopback, linklocal, uniquelocal` | Which peers' `X-Forwarded-*` headers are believed. Only a proxy may say who the client is; trusting everyone let any client pick its own address and skip rate limits. Set to your proxy's address or CIDR if it is on a public IP, or `true` / `false`. A trusted peer that forwards for others is also charged as one connection on the sign-in, setup and reset limits, at ten clients' worth, so a client in a trusted range that invents `X-Forwarded-For` addresses cannot step around them. |
| `FOX_ADMIN_POLICY` | — | `one` or `several`. When set, it is the install’s admin policy and the Access control switch is read-only. Unset: stored setting (new installs default to **one**; an upgrade with more than one active admin is set to **several**). |
| `FOX_REGISTRATION_GRACE_DAYS` | `7` | How long the owner of a personal install may use Fox through the `foxschema open` launch link before creating an account. `0` asks for the account straight away. See [Using Fox before creating an account](#using-fox-before-creating-an-account). |
| `FOX_VERIFY_MAIL_URL` | `https://foxschema.com/wp-json/foxschema/v1/verify-email` | Where email-verification codes go when the install has no SMTP relay. `off` sends them nowhere: a new account then stays unverified until email is set up. See [Fox mail service](#fox-mail-service). |
| `FOX_ACCOUNT_MAIL_URL` | `https://foxschema.com/wp-json/foxschema/v1/account-email` | Where password-reset and invite emails go when the install has no SMTP relay. `off` (or `FOX_VERIFY_MAIL_URL=off`) writes those codes to the server log instead. See [Fox mail service](#fox-mail-service). |
| `FOX_FEEDBACK_URL` | `https://foxschema.com/wp-json/foxschema/v1/feedback` | Where reports from the bug button go: the Fox mail service, which emails them to contact@foxschema.com. A report holds what the person wrote, the app details they left ticked and the reply address they gave. `off` (or `FOX_VERIFY_MAIL_URL=off`) sends none: the form then offers the person's own mail app and GitHub. |
| `FOX_ANTHROPIC_URL` | `https://api.anthropic.com` | Where Claude questions go, for a gateway of your own. The Claude key goes to this address, so use one you trust. Other AIs use the base URL saved with that provider (https, or http only on a private host; no cloud-metadata addresses). |
| `FOX_PYODIDE_CDN` | off | `1`: production Content-Security-Policy allows the pinned Pyodide WASM (`https://cdn.jsdelivr.net/pyodide/v0.27.5/full/`) so `-- @py` cells can run in the browser. Unset: Python cells fail to load the runtime in production. |
| `SENTRY_DSN` | — | Opt-in production error reporting for the API. Inactive unless this is set **and** (`NODE_ENV=production` or `SENTRY_ENABLED=1`). Never under Vitest, and never when `SENTRY_ENABLED=0`. Request bodies, cookies, credentials, raw SQL, bind parameters and row data are scrubbed before anything is sent (`packages/server/src/platform/logger/sentry.ts`). |
| `SENTRY_FRONTEND_DSN` | — | Separate DSN for browser errors (exposed via `GET /api/config` and added to CSP `connect-src`). The server DSN is never sent to the browser. Unset: no frontend Sentry. |
| `SENTRY_ENABLED` | — | `1` turns Sentry on outside production (for a staging host). `0` turns it off even when a DSN is set. |
| `SENTRY_ENVIRONMENT` | `NODE_ENV` | Sentry environment tag. |
| `SENTRY_RELEASE` | `foxschema@<version>` | Sentry release. |
| `SENTRY_TRACES_SAMPLE_RATE` | `0` | Fraction of transactions to sample (`0`–`1`). Unset or invalid is `0` (no traces). |
| `SENTRY_LOGS_ENABLED` | on | `0` skips forwarding `warn`/`error`/`fatal` Pino lines to Sentry. |
| `FOX_SETUP_ALLOW_LOCAL_WITHOUT_CODE` | off | Set Fox up without the first-run setup code from a direct loopback request. The `foxschema open` launcher sets this because it binds only to loopback. Never enable it behind a reverse proxy: an unlabelled proxy request is indistinguishable from a local one. Applies only to a request addressed to `localhost`, `127.0.0.1` or `[::1]` (Host, and `X-Forwarded-Host` when present). |
| `NODE_ENV` | `production` | Set in the image; enables production security defaults (HSTS, Secure cookies, loopback proxy protection). Outside production the session cookie is still Secure whenever the request came over HTTPS, directly or through a proxy in `FOX_TRUST_PROXY` that sends `X-Forwarded-Proto: https`. The install `foxschema open` starts leaves it off for a direct request to `http://localhost`, where Safari does not keep a Secure cookie. |
| `FOX_ALLOWED_ORIGINS` | — | Comma-separated browser origins allowed to call the API with cookies. When set, it is the entire allowlist. See [Origin policy](#origin-policy). |
| `FOXFLOW_ALLOW_PRIVATE_HTTP` | off | `true` lets workflow HTTP pipes call RFC1918 / private LAN hosts. Loopback and cloud metadata stay blocked. Leave off on multi-user installs. |
| `FOX_CODE_CELL_ALLOW_PRIVATE_FETCH` | off | `true` lets `-- @node` / `-- @nodets` `fetch` skip the private-IP filter (loopback, metadata, RFC1918). Lab / test only. |
| `FOX_EDITOR_MAX_SESSIONS_PER_DATABASE` | `20` | Cap on dedicated SQL-editor sessions (open transaction or session settings: `SET`, `USE`, `ALTER SESSION`, a temporary table) per destination, all users together. A Run that would need one more is refused before anything runs. Reads and autocommitted writes still use the pool. |
| `FOX_SHARED_LOGIN_QUERY_SECONDS` | `5` | How long one SQL-editor run of a shared login (an account without **Manage own account**, as the Demo role is) may take before Fox stops it; at most `300`. See [Publishing a demo](#publishing-a-demo). |
| `FOX_EDITOR_SESSION_IDLE_MS` | `600000` (10 min) | Unused pinned editor session is closed (rolled back first). |
| `FOX_EDITOR_TRANSACTION_IDLE_MS` | `1800000` (30 min) | Pinned editor session that still holds a transaction is closed after this idle time (rolled back). |

> **Team or multi-user install? Set `LOCAL_SINGLE_USER=false`.** The Docker
> image defaults to `LOCAL_SINGLE_USER=true` (a personal install) so that
> pull-and-run works for one person. Left at `true` on a server several people
> sign in to, it keeps the personal-install allowances on for all of them:
> probing an arbitrary host through the metadata-DB connection test, Git remotes
> on private addresses, the host's own cloud credentials (IAM role / ADC) for
> secret lookups, and self-update. Pass `-e LOCAL_SINGLE_USER=false` (or set it
> in your compose file / secret store) for every shared deployment — see
> [Access: sign-in + SSO](#access-sign-in--sso).
>
> Independently of this setting, `-- @node` code cells in the SQL Editor run in
> a separate sandbox process per run, started under Node's permission model
> with no filesystem, child-process or worker access (and `node:sqlite` off),
> an environment of timezone/locale (plus `NODE_EXTRA_CA_CERTS`) only, a 128 MB
> V8 heap, the cell timeout and a hard per-run ceiling — they cannot read the
> metadata DB or the encryption key. The sandbox is still a process of the
> server's own OS user with the server's network: they can make outbound HTTP
> requests (to public addresses only — a JavaScript-level guard, not a network
> policy), so only give the `editor.advanced` permission to people you trust to
> make requests from the server's network. For a hard boundary, run Fox in a
> container with its own network policy. Details and limits:
> [Code-cell sandbox](../architecture/BACKEND_ARCHITECTURE.md#code-cell-sandbox).
>
> The sandbox needs a Node whose `node:sqlite` can be switched off
> (`--no-experimental-sqlite`, every Node 22.13+ / 23.4+) or is not on by
> default (22.5–22.12); on any other, Node code cells refuse to start. A cell's
> `console.log` does not reach the server's stdout.
>
> Behind a reverse proxy, the proxy's read timeout now ends a running Node cell:
> when the proxy drops the request (nginx's `proxy_read_timeout` defaults to
> 60 s), the server kills the cell's sandbox. Raise it if cells legitimately run
> longer (a run can take up to 10 minutes including its `sql` queries).
>
> On Linux and macOS the sandbox is started through `/bin/sh` with a CPU-time
> limit (`ulimit -t`) the kernel enforces, so one left behind by a SIGKILLed
> server ends by itself; on Windows (or without `/bin/sh`) it has no such limit.

> The app also reads `APP_USER_EMAIL` (only for the `v2` key scheme).
> Update checks default to the npm `foxschema` registry feed (see below).

### Workflow engine

The workflow engine runs **in the FoxSchema API process**. The browser talks to
`/api/workflow/engine/*` with a session; public webhook
ingress is `/api/hooks/*` (by path) and `/api/triggers/*` (by workflow and trigger id).
By default it shares the install's `APP_ENCRYPTION_KEY` on first boot; set
`FOXFLOW_ENCRYPTION_KEY` (32 bytes, hex or base64) only if you want a separate
key for workflow credentials.

Home → **Services** (`GET /api/system/services`) shows whether the engine
started; it does not start it. The Workflow rail item is on (`NAV_FLAGS.workflow`).

| Variable | Default | Purpose |
|----------|---------|---------|
| `FOXFLOW_ENCRYPTION_KEY` | falls back to `APP_ENCRYPTION_KEY` | Optional 32-byte key (hex or base64) encrypting the engine's credential store. Shares `APP_ENCRYPTION_KEY` when omitted. A malformed key is logged and the rest of the API still boots. |
| `FOXFLOW_DB_PATH` | Image: `/data/workflow-engine.sqlite`. `foxschema` from npm or Homebrew: Fox's data folder. From source: `workflow-engine.sqlite` at the repo root | The engine's SQLite database. Keep it on `/data` in Docker so it survives recreate. |
| `FOXFLOW_FILES_DIR` | Image: `/data/workflow-files`. Otherwise `workflow-files/` next to the engine database | The only directory the file pipes read or write. |
| `FOXFLOW_PLUGINS_ALLOWLIST` | empty (load nothing) | `name@sha256:<hex>` pins. A name without a digest is ignored. |
| `WORKFLOW_LOG_DIR` | `workflow-logs/` next to the engine database | Directory for the JSON / text run-event sinks. A sink target is a file name inside it, never a path. |
| `FOXFLOW_ALLOW_PRIVATE_HTTP` | off | `true` lets HTTP / HTTP Multi pipes call private LAN addresses. Loopback and cloud metadata stay blocked. See [workflow.md](workflow.md#constraints-and-pitfalls). |
| `FOXFLOW_AMBIENT_POSTGRES` | off | `1` / `true` lets a PostgreSQL workflow step with no credential use the server's `POSTGRES_*` login. Off: those steps fail (and the sandbox is not given `POSTGRES_*`). Development with nothing set still uses the `docker compose` database. Never on a shared install. |

`Disabled` refuses new runs, `Draining` finishes work in flight, and
`Max parallel runs` caps runs executing at once. Full runbook: [workflow.md](workflow.md).

### Product update emails

The form that creates an account has a checkbox for Fox news, off by default. An
address is stored in `email_signups` and forwarded to the configured archive
(`SIGNUP_WEBHOOK_URL`: foxschema.com, `cloudflare` for the Cloudflare Worker
R2/KV/D1 endpoint, or `off` to stay local only). Admins can view them at
`GET /api/admin/signups` and retry pending ones via `POST /api/admin/signups/retry`.
Fox no longer shows a separate page for this on first open. The public routes it used
(`GET /api/signup/state`, `POST /api/signup`, `POST /api/signup/skip`) still answer,
for older web UI versions.

**Sign-in upgrade:** installs that ran without sign-in open on the setup screen,
which claims the existing local account — nothing is lost. Deployments that
already ran with `LOCAL_SINGLE_USER=false` keep their accounts and passwords and
never show setup; their local account cannot be claimed.

**Query files / SQL Editor:** browser localStorage (`foxschema-sql-editor:<workspace>:<account>`) and
saved credentials keep working. New **Utilities → Query files** workspaces appear
as `Files: …` SQLite connections; expired temp DBs (~24h) are removed and their
orphan credentials are pruned on the next connections/Files list load — regular
saved credentials are never touched. Keep `APP_ENCRYPTION_KEY` (or the Docker
`/data` volume that stores it) stable across upgrades.

## The encryption key

`APP_ENCRYPTION_KEY` protects the database passwords Fox stores.

- **Docker pull-and-run:** leave it unset; the entrypoint writes a random key to
  `/data/.app_encryption_key` and reuses it on later starts (as long as you keep
  the `/data` volume).
- **Pin your own key** (recommended for production secret managers):

```bash
openssl rand -hex 32
```

- **Keep it stable and secret.** If it changes, previously saved passwords can't be
  decrypted and must be re-entered.
- Bare Node deploys (`serve.ts`) also auto-load or auto-generate `.app_encryption_key`
  (under `APP_ENCRYPTION_KEY_FILE`, alongside `APP_DB_PATH`, or `/data/.app_encryption_key`)
  and share it with `FOXFLOW_ENCRYPTION_KEY` when unset. A key file that is there but
  cannot be read stops the start, so a new key never replaces it.
- The npm package (`foxschema`) keeps the key in the system keychain, or in a file where
  there is none. On a server, set `FOXSCHEMA_KEY`, or `FOXSCHEMA_KEYCHAIN=off` to use the
  file. See the [user guide](user-guide.md).

## Choosing a port

Default is **3210** (CLI, Docker, and `npm run dev` API — avoids crowded 3000/3001).
If it conflicts, set `PORT` (and optionally `API_PORT`):

```bash
# .env
PORT=8090          # published on the host — open http://localhost:8090
API_PORT=3210      # inside the container; PORT maps to it (fine to leave as-is)
```

With `docker run`, just change the left side of `-p 8090:3210`.

Local CLI: `foxschema open` will try **3211–3229** automatically when 3210 is busy
unless you pass `--port` (or set `FOXSCHEMA_PORT`).

## Where app data lives

Fox Schema's **own** database (saved connections, migration history, settings — *not* the
databases you compare) defaults to a SQLite file on the **`/data` volume**.

- **Keep the volume** to keep your data across restarts/upgrades. `docker compose down`
  keeps it; `docker compose down -v` **deletes** it.
- **Stateless / ephemeral-disk platforms** (e.g. Cloud Run) reset local disk on each
  start. There, point the metadata store at a managed database instead of the volume:

  ```bash
  APP_DB_ENGINE=postgres
  APP_DB_URL=postgresql://user:pass@db-host:5432/foxmeta
  # (mysql works too: APP_DB_ENGINE=mysql, APP_DB_URL=mysql://…)
  ```

  Then you don't need the `/data` volume at all.

### Run exactly one instance

Fox Schema keeps some security and coordination state in the server's memory, not in
the metadata database. Two instances behind one URL would each enforce half of it.
Each would count failed sign-ins, rate limits and replayed sign-in assertions on its
own, and each would let a migration, a commit or a schema snapshot start while the
other ran one. So run one instance, even with a managed metadata database. On Cloud
Run, set the maximum instances to 1 (`--max-instances=1`).

What is held in memory:

| State | Where |
|---|---|
| Failed sign-in counts and lockouts | `packages/server/src/platform/identity/sign-in-throttle.ts` |
| First-run setup, one at a time | `packages/server/src/platform/identity/auth.service.ts` |
| Rate-limit buckets | `packages/server/src/platform/guards/rate-limit-core.ts` |
| Idempotency keys for retried writes | `packages/server/src/platform/guards/idempotency.ts` |
| One migration per target database at a time | `packages/server/src/platform/guards/target-lock.ts` |
| One commit per Git repository at a time | `packages/server/src/features/git/git-repo.service.ts` |
| One schema snapshot per database at a time | `packages/server/src/features/history/lokee-weave.service.ts` |
| File uploads in progress | `packages/server/src/features/files/file-session.service.ts` |

A restart clears all of it. That is harmless, except that lockouts and rate limits
start counting again.

## Access: sign-in + SSO

**Every install requires sign-in.** Until the first admin exists the server is
in setup, and anyone who completes setup owns it — which is why setup from
another machine needs the one-time code from the server log. Complete setup
before exposing a new deployment, and still keep internet-facing installs behind
TLS and, ideally, a VPN or your platform's access controls.

**The simple way:** nothing to set. The sign-in page shows email and password, and
a **Google, GitHub or Microsoft** button that goes through Fox's own Clerk app. To
open Clerk's page first instead, an admin turns on **Open this sign-in page first**
(Access control → Sign-in), or the server sets `SSO_CLERK_SIGN_IN_PAGE=on`; `off`
removes the button. That app is a public OAuth client with PKCE, so there is no secret
to set or leak. It works only at `https://web.foxschema.com`,
`https://demo.foxschema.com`, `http://localhost:3210` and `http://localhost:5173`.

**At any other address,** or to use your own apps, declare the shared deployment
and set them up:

```bash
LOCAL_SINGLE_USER=false
SSO_REDIRECT_BASE=https://fox.example.com     # your public URL

# Enable one or more providers (both ID and SECRET required per provider):
SSO_GOOGLE_CLIENT_ID=...
SSO_GOOGLE_CLIENT_SECRET=...
SSO_GITHUB_CLIENT_ID=...
SSO_GITHUB_CLIENT_SECRET=...
SSO_MICROSOFT_CLIENT_ID=...
SSO_MICROSOFT_CLIENT_SECRET=...
SSO_MICROSOFT_TENANT=common
SSO_CLERK_CLIENT_ID=...                       # the OAuth application's, not a pk_/sk_ key
SSO_CLERK_CLIENT_SECRET=...
SSO_CLERK_ISSUER=https://your-app.clerk.accounts.dev   # or the Discovery URL
```

Set each provider's OAuth redirect/callback to `${SSO_REDIRECT_BASE}/api/auth/sso/<provider>/callback`
(the Sign-in screen shows it, ready to copy).
SSO proves who someone is; an admin still has to add their account first, unless
automatic accounts are on:

| Variable | Default | Meaning |
|---|---|---|
| `EDITION` | `community` | `enterprise`: the **Sign-in** tab also offers sign-in apps of your own (Enterprise SSO). It changes only what the tab shows: `SSO_*` works in every edition. |
| `SSO_CLERK_SIGN_IN_PAGE` | none | `off`: no button for Fox's own Clerk app. `on`: opening Fox goes straight to Clerk's sign-in page (also the first switch on the **Sign-in** tab). Without `SSO_CLERK_*` it uses Fox's own Clerk app, which works only at `https://web.foxschema.com`, `https://demo.foxschema.com`, `http://localhost:3210` and `http://localhost:5173`. Fox passwords still work at `/?password=1`. |
| `FOX_SELF_REGISTRATION` | on | `off`: only invited people get an account. Overrides **Allow people to sign up** on the **Sign-in** tab. |
| `FOX_SELF_REGISTRATION_ROLE` | `viewer` | The role a new sign-up gets: `demo`, `viewer`, `editor`, `owner` or `admin`. Any other value means `viewer`. |
| `SSO_AUTO_PROVISION` | off | `on`: a verified SSO sign-in without an account gets a **Viewer** account and a personal workspace. |
| `SSO_ALLOWED_DOMAINS` | none | The email domains that may get one, such as `acme.com, acme.io`. Without it `SSO_AUTO_PROVISION` stays off. It limits SSO only: to keep others out, also set `FOX_SELF_REGISTRATION=off`. `*` allows any verified email: only when the provider limits who can sign in. |
| `FOX_ALLOW_LOCAL_ISSUER` | off | `1`: accept a Clerk issuer on `localhost` / `127.0.0.1` with `NODE_ENV=production`. For testing. |

Fox reaches the Clerk issuer only at public addresses, and connects to the address
it checked.

Which email SSO trusts, per provider — the part that decides whose account opens:

| Provider | Accepted email |
|---|---|
| Google | only with `email_verified: true` |
| GitHub | the account's **primary, verified** address from `/user/emails` |
| Clerk | only with `email_verified: true`; the login is tied to that Clerk instance |
| Microsoft | a personal Microsoft account; a work account whose domain Microsoft marks verified (`xms_edov`); or any account of the tenant in `SSO_MICROSOFT_TENANT` when it is a single tenant ID. With `common` / `organizations`, an unverified work-account email is refused — any tenant's admin can type any address into it. |

The flow uses PKCE (S256) and a state cookie compared in constant time.

### Using Fox before creating an account

`foxschema open` lets the owner of a personal install in before they have an
account. It mints a one-time token in the metadata database (which whoever runs
the CLI already holds) and opens `http://localhost:<port>/#launch=<token>`; the
app exchanges it for a **launch session** as the install's owner. The limits are
what make that safe:

- The token works **once**, for **two minutes**, and is stored only as SHA-256.
  It travels in the URL fragment, so it never reaches a server log.
- The server takes it only on a **personal install** (`LOCAL_SINGLE_USER` not
  `false`) that **listens on loopback only**, and only from a **direct local
  request** (no proxy headers). Docker images, shared servers and any install
  opened to the network keep first-run setup exactly as above.
- A launch session can never manage users or sign-in settings (SSO, email, the
  public URL): **Access control** needs a real account.
- After `FOX_REGISTRATION_GRACE_DAYS` (7) from the first launch, the launch
  session is refused and the app shows *Create your account*. Creating the
  account ends every launch session and every unused launch token for good.

### The setup code

Whoever opens a new server first can create its first account, so an account
made from another machine proves nothing yet. Until someone enters the setup
code, **every** account on the install can only look around, like the Demo role:
it cannot save connections, connect to a database it types in, run workflows,
add people, change sign-in settings or install drivers. Self-registration and
SSO let nobody in, and Fox sends no email for it.

The code is 8 characters, only `0-9` and `A-F` (`1A2B-3C4D`). Three ways to get it:

1. Read it in the server log, on the line `First-run setup: enter code …`. On a
   hosting service that is the app's runtime log. With Docker:

   ```bash
   docker logs foxschema 2>&1 | grep 'enter code'
   ```

2. Paste the whole `APP_ENCRYPTION_KEY` in the same box instead. A container that
   made its own key keeps it in `/data/.app_encryption_key`.
3. Work it out from the key. Run this, paste the key and press Enter (nothing is shown):

   ```bash
   read -rs APP_ENCRYPTION_KEY
   ```

   Then this, which prints the code:

   ```bash
   printf '%s' 'foxschema-first-run-setup-code:v1:0' | openssl dgst -sha256 -hmac "$APP_ENCRYPTION_KEY" | sed -E 's/.*= *//' | tr a-f A-F | sed -E 's/^(.{4})(.{4}).*/\1-\2/'
   ```

If someone else reached the server first, open its sign-in page and choose **Is
this your server? Use its setup code**. Their account becomes yours, with your
email and password, and they are signed out everywhere.

Confirm a new server soon after you deploy it: until then anyone who can reach it
can create that first account, although it is worth nothing without the code.

### Email verification

The account created at first-run setup (from the setup page or from a launch
session) is asked to verify its address: Fox sends a code, and the app shows a
**Verify your email** banner until it is entered. A server set up from another
machine sends it once it is confirmed. Accounts an admin adds, and
every account that existed before this, are not asked. Verification codes are
60 random bits like reset codes, work once for 30 minutes, are never accepted as
a reset or invite code, and are **never written to the server log** — a code
read from the log would prove nothing about the address. They go out through
the SMTP relay below when one is configured, otherwise through the Fox mail
service.

### Fox mail service

Without an SMTP relay, Fox asks foxschema.com to deliver the verification code:

```http
POST https://foxschema.com/wp-json/foxschema/v1/verify-email
Content-Type: application/json

{ "email": "owner@example.com", "code": "ABCD-EFGH-JKMN", "expiresAt": "2026-10-07T12:30:00.000Z" }
```

Any `2xx` means sent. Any other status, or no answer within 5 seconds, is
reported to the person, with **Send a new code** to retry.

Password-reset and invite codes go the same way when there is no SMTP relay:

```http
POST https://foxschema.com/wp-json/foxschema/v1/account-email
Content-Type: application/json

{ "purpose": "invite", "email": "new@example.com", "code": "ABCD-EFGH-JKMN",
  "expiresAt": "2026-10-14T12:30:00.000Z", "link": "https://fox.example.com/#invite=ABCD-EFGH-JKMN" }
```

`link` is sent only when the install has a public URL. The service puts it in
the email only when it is https on a host name (http for `localhost`) and its
fragment carries the same code, and it prints the link's host next to it.
When the service fails, the code is written to the server log and the failure
is reported: an admin sees **failed** with the code to pass on.

The site side is [`packaging/wordpress/foxschema-mail.php`](../../packaging/wordpress/foxschema-mail.php).
It keeps a private **Fox sign-ups** list in wp-admin: one row per address that
came through for an account email or a news opt-in, with no codes.
Fox checks the code itself; the service never learns whether it was entered.

What the endpoint must do, since anyone can call it:

- Send a **fixed** message — the address, the code, its lifetime, and "if you did
  not create a Fox account, ignore this email" — and nothing else taken from the
  request.
- Accept only a valid address and a code matching `^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$`.
- Rate-limit per address and per client IP, and not store the code.

The address is sent to foxschema.com for delivery and recorded in its sign-up
list; set `FOX_VERIFY_MAIL_URL=off` (or configure SMTP) for an install that
must not do that.

The service also takes reports from the bug button (`/feedback`). Those carry
free text, so they go to one fixed address, contact@foxschema.com
(`FOXSCHEMA_FEEDBACK_TO` on a relay of your own), at most 10 an hour per client
IP and 200 a day in all, and are not stored.

A relay you host yourself (point `FOX_VERIFY_MAIL_URL`, `FOX_FEEDBACK_URL` and
`FOX_ACCOUNT_MAIL_URL` at it) can refuse callers other than your installs:
define `FOXSCHEMA_MAIL_SECRET` in its `wp-config.php` and set the same value
as `FOX_MAIL_SECRET` on each install, which then sends it as
`X-Foxschema-Mail-Secret`. Defining it on one side only makes every
verification, reset, invite and report email fail with `403`. The foxschema.com relay
cannot use a secret, since every public install calls it.

### Email for invites and resets

With a relay configured, invites and reset codes are emailed. Without one, the
code is written to the server log (the same channel as the setup code) and
shown to the admin who issued it, and `foxschema reset-password [email]` prints a
fresh reset code on the machine Fox runs on.

Configure it on **Access control → Sign-in → Email** (presets for Hostinger,
Gmail and Microsoft 365, and a *Send test email* button), or:

```bash
SMTP_HOST=smtp.hostinger.com
SMTP_PORT=465
SMTP_SECURITY=tls
SMTP_USERNAME=contact@example.com
SMTP_PASSWORD=...                  # the mailbox password
SMTP_FROM="Fox <contact@example.com>"
APP_PUBLIC_URL=https://fox.example.com
```

Links in the emails use the public URL only — never the request's `Host`
header, which the requester controls. Without a public URL the email carries
the code alone. Codes are 60 random bits, stored only as SHA-256 (as are
session tokens), and the link puts the code in the URL fragment so it never
reaches a server log.

**App Secrets / cloud credentials on multi-user hosts:** with `LOCAL_SINGLE_USER=false`,
resolving AWS/GCP/Azure secrets requires a saved credential under **Credentials → Cloud
providers** for that user. Host instance profiles / ADC are **not** used unless you
explicitly set `ALLOW_HOST_CLOUD_CREDENTIALS=true` (not recommended on shared servers).
Azure `vaultUrl` values must be HTTPS `*.vault.azure.net` (or known sovereign-cloud vault
hostnames).

**Google Cloud Secret Manager (OAuth):** Connect Google Cloud uses a Google
OAuth client of this install: `GCP_OAUTH_CLIENT_ID` / `GCP_OAUTH_CLIENT_SECRET`
when both are set (a client just for Google Cloud, server environment only),
otherwise the Google sign-in client (`SSO_GOOGLE_CLIENT_ID` /
`SSO_GOOGLE_CLIENT_SECRET`, or Access control → Sign-in → Google). Switching
from one to the other breaks existing connections: Google refreshes a token
only with the client that granted it, so each must reconnect. Add this
authorized redirect URI on that Google Cloud OAuth app:

```
{APP_PUBLIC_URL}/api/app-secrets/providers/gcp/oauth/callback
```

That is separate from the sign-in callback (`/api/auth/sso/google/callback`).
Signing in through Clerk does not grant Secret Manager. The Google user still needs
IAM `secretmanager.secretAccessor` (and `secretmanager.viewer` to list) on the
chosen secrets. Do not download a service-account JSON key. For CI / headless,
use **Workload Identity Federation** (`external_account` client config on the
named credential, or `GOOGLE_APPLICATION_CREDENTIALS` on the host) or the
instance’s attached identity (GCE / Cloud Run / GKE). Existing stored keys still
resolve until replaced.

A Workload Identity Federation config pasted into Fox is input from a user, and
it names a file or URL for the server to read and an endpoint to send it to. Fox
therefore accepts one only when its `token_url` is Google’s
(`https://sts.googleapis.com/v1/token`; any impersonation URL must be
`iamcredentials.googleapis.com`), and its `credential_source` is a file listed in
`FOX_GCP_WIF_TOKEN_FILES` or a URL listed in `FOX_GCP_WIF_TOKEN_URLS`. Executable,
AWS and certificate sources are refused in a pasted config: use
`GOOGLE_APPLICATION_CREDENTIALS` on the host for those. The check runs when the
config is saved and again each time it is used.

**Connect at Google sign-in (optional).** With `SSO_GOOGLE_CONNECT_GCP=on`, or
**Also connect Google Cloud for secrets** on the Google card under Access
control → Sign-in, signing in with Google asks for the same read-only scope.
Google shows that consent once; that first grant returns a refresh token, and
Fox saves it as **Google Cloud** in the person's personal workspace. No second
redirect URI is needed: it comes back through the sign-in callback. A name
already in use there is never replaced, a grant the person turns down on
Google's screen saves nothing, and the sign-in succeeds either way. Google
sends no refresh token on later sign-ins, so someone who deletes that
connection reconnects with **Connect Google Cloud**. It needs this install's
own Google app. And it
does nothing while `GCP_OAUTH_CLIENT_ID` / `GCP_OAUTH_CLIENT_SECRET` give Google
Cloud a client of its own: Fox refreshes the token with that client, and Google
refuses a token granted to another one. The admin card says so.

Connecting under a name that is already a Google Cloud connection reconnects it,
and needs **Edit secrets**; a name used by any other credential is refused. The
connection is stored in the workspace selected when you clicked Connect: if
another workspace is selected by the time Google returns, nothing is stored and
you start again.

**Workflow GCP secrets:** prefer the engine’s GCE/Cloud Run/GKE metadata identity
or `GOOGLE_ACCESS_TOKEN`. For other hosts, point `GOOGLE_APPLICATION_CREDENTIALS`
at a Workload Identity Federation client config — do not paste a downloaded
key. A legacy `GOOGLE_SERVICE_ACCOUNT_JSON` / `GCP_SERVICE_ACCOUNT_JSON` still
mints a token if present. The JSON never returns to the browser.

**Always terminate TLS** (via your reverse proxy or platform) for any internet-facing
deployment — Fox Schema handles database credentials.

## Publishing a demo

A public demo can run either with **self-registration into the `demo` role**
(each visitor creates their own isolated `demo` account and auto-joins a public
**Demo Workspace**) or with **one shared `demo` login**. Both use the same
guardrails. They differ in how much one visitor can use up:

| | Sign-up into `demo` | One shared login |
| --- | --- | --- |
| Each visitor has | their own account and settings | the same account as everyone |
| Query limits below count | each **account**: someone who signs up twice gets twice as much, and no limit covers all accounts together | all visitors **together** |
| Email addresses | visitors give you theirs | none |

With sign-up, one person can therefore keep more database connections busy. Only
the rate limit on sign-ups (20 tries per address in 15 minutes) slows that down.
If the demo must stay up for everyone, choose the shared login.

- **The Demo role (`demo`).** Browses and compares schemas, reads history and
  access reports, and runs `SELECT` queries. Four permissions are **hard-locked
  off** for `demo` (`DEMO_FORBIDDEN_PERMISSIONS` — cannot be granted even in
  Access control → Roles): **Save and change** (`app.write`), **Manage own
  account** (`account.self`), **Execute migrations** (`schema.migrate`), and
  **Force-migrate** (`schema.migrate.force`). The server enforces this on every
  request regardless of workspace membership or role. Inline connection details
  are refused (demo accounts may only use saved connections in a workspace they
  belong to). Forgot-password works for `demo` accounts without disclosing
  whether an email exists. The code arrives only if this install [can send
  email](#email-for-invites-and-resets); otherwise it is in the server log.
  Read-only utilities (`utility.access`) can optionally be enabled for `demo`
  and `viewer` in **Access control → Roles** while keeping destructive controls
  (`utility.index.drop`, `utility.dba.control`, `utility.trace`) off.

  **Privacy & host-hiding for `demo`:**
  - `GET /api/connections` exposes **only Credential Name and Dialect** (no
    host, port, username, database, schema, TLS details, or file paths).
  - `GET /api/workspaces/:id/members` returns **only the caller's own row** (no
    admin or other visitors' emails or user IDs).
  - `GET /api/files/browse` is refused (`403`, requires `app.write`).
  - `GET /api/activity` blanks `target` and strips server IPs/hosts/paths from
    `label`, and error responses strip server IPs, internal URLs, hosts, and
    filesystem paths (`redactServerDetails`).
- **Public Demo Workspace + auto-join.** Create a shared workspace (for example
  `Demo Workspace`), set its visibility to **Public** with join role **Viewer**,
  and save your read-only demo connections inside it. Any `demo` account that
  loads the app without a selected workspace automatically joins non-archived
  public shared workspaces (capped at `viewer`) and lands directly in the first
  public workspace — no manual workspace switching required.
- **Demo mode** (Access control → Sign-in → Demo mode). Shows a demo banner on
  every page and an optional sign-in hint on the sign-in page.

To set it up:

1. In **Access control → Sign-in**, choose how visitors get in:
   - **Sign-up:** keep **Allow people to sign up** on and set **Default role for
     new sign-ups** to **Demo**. It is Viewer until you do.
   - **Shared login:** turn **Allow people to sign up** off; it is on by default.
     Then create one account with the `demo` role and a password you are happy to
     publish.
2. Create a **Public** shared workspace (`Demo Workspace`, join role `viewer`)
   and add your demo connections inside it. The shared login lands there too. To
   give it connections of its own instead, as an admin join its workspace (Access
   control → Workspaces → Join), open it, add them, then leave.
3. Point every demo connection at a **read-only database account** with a
   statement timeout. Fox's `demo` role is the first lock; the database account
   is the second. For example:
   - **PostgreSQL:** `default_transaction_read_only = on` and
     `statement_timeout = '5s'`.
   - **MySQL and MariaDB:** `SELECT`, `SHOW VIEW`, `TRIGGER` and `EXECUTE` on the
     demo schemas only. Without `TRIGGER`, triggers are missing from Compare.
     Routine bodies also need `SHOW_ROUTINE` (MySQL 8.0.20 or later) or `SHOW
     CREATE ROUTINE` (MariaDB 11.3 or later), unless this account created them.
   - **TiDB:** `SELECT` and `SHOW VIEW` are enough; it has no triggers or
     routines.
4. Turn on **Demo mode** for the banner. For a shared login, put the login in its
   hint.

Visitors of a shared login are kept out of each other's way. Request limits count
each visitor's address, with ten visitors' worth for the login as a whole. A
visitor may have 3 editor runs going at once and all visitors together 6, and
Fox stops a run after 5 seconds (`FOX_SHARED_LOGIN_QUERY_SECONDS`). It does this
itself because a visitor can lift MySQL's and MariaDB's own timeout from inside a
SELECT. Behind a proxy this needs the visitor's real address: see
`FOX_TRUST_PROXY`.

Do not publish a demo on **SQLite or DuckDB** connections: they run inside the
Fox process, so a heavy query cannot be stopped and holds up every visitor. Nor
can Fox stop a query on SQL Server, Db2, ClickHouse, Redis or MongoDB; there the
database account's own timeout is the only limit.

To run one on a Hostinger website, see
[`packaging/hostinger`](../../packaging/hostinger/README.md).

Limits worth knowing: the shared account's sign-in lockout is shared too — 50
wrong passwords from all addresses within 15 minutes lock it for everyone until
the window passes (a correct sign-in clears the count). Preferences such as the
theme are one account's, so every visitor shares them.

## Origin policy

The API holds database credentials and can run migrations, so only named browser
origins may call it with cookies (`packages/server/src/platform/guards/origin-policy.ts`).
The allowlist is explicit, not “any localhost”.

| Mode | Who may call |
|------|----------------|
| `FOX_ALLOWED_ORIGINS` set | **Only** those comma-separated origins (scheme + host + port). Wins over everything else. |
| Production, unset | The origin this process is served from, plus same-origin `fetch` (`Origin` matching this request's host). Docker / `foxschema open` work without extra config. |
| `npm run dev` | This machine's **literal** addresses (`localhost`, `127.0.0.1`, `[::1]`, and `os.networkInterfaces()` IPs) on ports **5173**, **5199**, **3210**, **3211**. Hostnames other than `localhost` are refused — DNS rebinding can point `evil.com` at 127.0.0.1, and Vite (`allowedHosts: true`) would serve it. |

A missing `Origin` is allowed (curl, health checks). A refused Origin is **403**
with `This origin is not allowed to call the Fox Schema API.` — that is why a
LAN Vite URL used to look like a blank / disconnected UI.

```bash
# Split UI hostname in production
FOX_ALLOWED_ORIGINS=https://fox.example.com,https://fox.example.com:443
```

## Cloud platforms

The image is a standard single-port web server, so it runs anywhere containers do:

- **VPS / your own Docker host:** `docker compose -f docker-compose.app.yml up -d` with
  a persistent volume; front it with nginx/Caddy/Traefik for TLS.
- **Render / Railway / Fly.io / Cloud Run / ECS:** deploy the image, set the env vars
  as secrets, and let the platform's injected `PORT` be honored (the server reads
  `API_PORT` then `PORT`). On ephemeral-disk platforms, use an external metadata DB
  (above) instead of the volume.

The image is **linux/amd64** (includes Db2). On arm64 hosts, use emulation or the
npm/Homebrew CLI.

## Database drivers

The published image includes **all dialects, including Db2** (`ibm_db`). It is
**linux/amd64 only** because `ibm_db` has no linux/arm64 build.

On Apple Silicon, pull with Docker Desktop (emulation) or use the npm/Homebrew CLI
instead. There is no separate “common” vs “db2” image.

## Pulling the published image

Every tagged release (`v*`) publishes one image via `.github/workflows/web-release.yml`.

**Docker Hub** ([5nickels/foxschema](https://hub.docker.com/repository/docker/5nickels/foxschema/tags)):

```bash
docker pull 5nickels/foxschema:latest
```

**GitHub Container Registry:**

```bash
docker pull ghcr.io/tedious-code/foxschema:latest
```

CI pushes both registries when these Actions secrets are set:

| Secret | Value |
|--------|--------|
| `DOCKERHUB_USERNAME` | `5nickels` |
| `DOCKERHUB_TOKEN` | Hub **Access Token** with Read & Write (not your password) |

## Building the image

The build copies the checkout, so the engine submodules must be present first.

```bash
git submodule update --init          # packages/sql, db, db-db2
docker build --platform=linux/amd64 -t foxschema .
# or:  docker compose -f docker-compose.app.yml up -d --build
```

The image:
- Uses `npm install` (no committed lockfile), builds the Vite frontend to
  `apps/web/dist`, then runs the API + static server via
  `apps/web/src/serve.ts`.
- Runs as a non-root user and exposes a `/api/health` healthcheck.
- Includes Db2 by default (`WITH_DB2=true`). For a local lean build without Db2:
  `docker build --build-arg WITH_DB2=false -t foxschema:lite .`
