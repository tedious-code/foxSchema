# Fox Schema 0.3.132 — What's new

> **For users:** this is the page the in-app update toast links to (**What's new**).

Since `0.3.78`, the last version on npm. A few of the older entries were already in 0.3.78.

## Update

```bash
npm install -g foxschema@latest          # npm 11 and older
docker pull 5nickels/foxschema:latest    # Docker, then recreate the container
```

**On npm 12, use this command once instead, and do not click Update now in the app.**
Otherwise workflows saved in 0.3.89 or older are deleted before Fox can move them:

```bash
npm install -g --allow-scripts=foxschema foxschema@latest
```

`npm --version` shows which one you have. Docker is not affected.

## New: an AI chat across Fox

**Ask AI** opens a chat beside the SQL Editor and every other screen. It writes, explains and fixes SQL and
answers questions about your tables. It cannot change your data: it drafts, you
review and run, and Safe mode still asks before a write.

- It explains a migration before you run it, and helps repair one that failed. It also
  explains the Health Scorecard, slow queries and account SQL.
- In **Access** it explains why someone has access, what is more than they need, and how to
  take it away at the right place, or why a grant failed.
- Describe a job, such as moving data, and it drafts a workflow. Fox checks it and opens
  it in the designer, unsaved. Nothing runs until you say so.
- A new workflow step, **Ask AI**, explains records in plain words, for example in a
  drift alert. It is off until an admin allows it.
- Off until an admin adds an AI in **App users & roles → AI**, turns it on and allows
  each connection. The AI's company bills the key's owner; Fox adds nothing.
- Works with Claude and with any AI that speaks the OpenAI chat API: OpenAI, Gemini,
  Mistral, Groq, DeepSeek, xAI, OpenRouter, or Ollama on your own machine.
- Pick a model in the chat, or use the admin's default. Each answer shows its model,
  tokens and time.
- It answers about databases and SQL only. Limits on messages, tokens and load protect
  your bill and your databases, and an AI that is down is paused.
- It gets your messages, the SQL and errors you add, and the names, types and keys
  of the tables. No rows, unless an admin lets it ask.
- When it asks for rows, you see the exact query and allow it once or not at all.
  The server runs only that query, only if it is a plain `SELECT` on that schema.
- Admins see who asked, which queries the AI wanted, and who allowed them.
- Fox itself warns about risky SQL, in what you send and in each draft: a missing
  `WHERE`, dropped data, long locks, changed permissions, files or other servers.
- **Fix syntax** and **Make it safer** join the buttons for the SQL in the editor.
- Passwords and keys Fox recognises are hidden before anything goes to the AI.
- The AI cannot use SSH or run commands. Fox leaves terminal commands, SQL that runs
  programs on the server, and the AI's own instructions out of answers.

See the [user guide](../guides/user-guide.md#ask-ai).

## New in the SQL Editor

- **See why a query is slow.** **Explain** draws the plan as a diagram, marks the slowest
  steps in your SQL, and suggests indexes to copy. It runs read-only queries only.
- **Schedule a query.** **Schedule** turns the SQL into a workflow draft with its schedule
  paused. A workflow's SQL step can also open in the editor and go back again.
- **Stop** a running query, with the button or Cmd/Ctrl+`.`.
- **A better grid:** edit cells and review the SQL before it is saved, search with Cmd/Ctrl+F,
  see totals for the selected cells, pin columns, view one row at a time, and copy as
  `INSERT`, `IN (...)`, Markdown or JSON.
- **Python cells** (`-- @py`) run in your browser, without network access. The server must
  allow the Python download first: `FOX_PYODIDE_CDN=1`.

## Fixed: the editor could change the wrong row

On MySQL, MariaDB, TiDB, SQLite and Oracle, IDs above 9007199254740991 were rounded, so
editing one row could change its neighbour. They are now exact. If you edited rows with IDs
that large in an earlier version, check them.

- Valid queries no longer fail because of how Fox read a page: a comment at the end, two
  columns with the same name in a join, or `WITH` on SQL Server.
- Unnamed columns keep the database's own name, such as `count(*)`.
- Decimals with more than about 15 digits are still rounded on SQLite, SQL Server, Oracle,
  Db2 and ClickHouse.

## Fixed: two windows overwrote each other's queries

With the editor open in two windows or browser tabs, the last one to save removed what was
typed in the other. Each window now keeps its own queries, and the next window you open
takes over those of closed ones. This needs https or `localhost`.

## Fixed: a very large result could stop Fox

One run now shows at most 64 MB of results, and says so when it stops there. Before, a huge
result ended in "Internal server error" or stopped the server, running workflows included.

## Optional: let people sign up

An admin can turn on **Allow people to sign up** in **App users & roles → Sign-in**. New
accounts are **Viewer**. It is off by default.

## Fixed: one long word could freeze the server

Sending an error or text with a very long word made Fox take seconds to look for
passwords in it, and everyone else waited.

## Safer: the encryption key moves to your system keychain

On your own computer, Fox now keeps the key that protects saved passwords in the system
keychain. Your saved passwords keep working. The old key file stays until you delete it;
`foxschema doctor` says when you can. Docker and servers are unchanged.

- Fox no longer starts with a new key when it cannot reach the old one. It says so instead.
- `foxschema setup` refuses a second email. It used to make a new key, which left every
  saved password unreadable.
- `FOXSCHEMA_KEYCHAIN=off` keeps the key in a file.

See the [user guide](../guides/user-guide.md).

## New: drift alerts

**Drift** on the left rail watches a database on a schedule and alerts you when its
schema no longer matches a baseline: the schema as it is now, a snapshot, or
another saved database. An alert names the changed objects and opens their diff.

- No change, no message. The same change is reported once.
- A check that fails says **Check failed** and why, never "No drift". Two failures
  in a row send one email.
- Email goes through this Fox's own mail server; without one, alerts show in Fox.
- Editors and owners can create monitors (new permission **Manage drift alerts**);
  anyone who may compare can see them.

Checks run only while Fox is running. See the
[user guide](../guides/user-guide.md#drift-alerts).

## Let an AI tool read your database, safely

`foxschema mcp --connection dev` lets Claude Code, Cursor and other AI tools look
up tables, run read-only queries, compare two databases and check the migrations
they write. They see only the connections you name, never the passwords, and
cannot write. `--schema-only` keeps the rows private.

## Check migrations before they run

`foxschema lint migrations --dialect postgres` finds statements that would delete
data, fail on a table with rows, or lock it for a long time. It connects to
nothing, and can comment on the line in a GitHub pull request.

Both: [AI tools and migration checks](../guides/ai-and-ci.md).

## The Health Scorecard warns you early

Five new checks look for limits a database reaches without complaining first: IDs
running out, PostgreSQL's transaction ID limit, an old or missing full backup,
indexes and constraints left unfinished, and tables without a primary key. Each
says what to do about it. An engine that cannot answer a check skips it.

## Updating no longer deletes your workflows

An `npm install -g` update deleted every saved workflow, its credentials and its
run history: they were stored inside the package. They are now in Fox's data
folder, and this version moves them there on its first start.

On npm 12 this needs the command under [Update](#update).

npm 11 and older need nothing extra. Docker was not affected.

## Fixed: terminal commands after starting the app

If you started Fox with `foxschema` and never ran `foxschema setup`, every terminal
command that needs a saved connection, such as `compare` and `migrate`, stopped
with "Encryption key unavailable", and so did `reset-password`. They work now.
`foxschema setup` also keeps the key you already have; before, it made a new one
and your saved passwords could no longer be read.

## Fox's data folder is private

Other accounts on the same computer could read Fox's databases (accounts, query
history; passwords in them are encrypted). The folder is now open to its owner
only, also on an existing install.

## Fixed: features that only worked from source

In an installed Fox (npm, Docker, desktop) the page's own security rule stopped:

- JavaScript and TypeScript cells in the SQL editor
- the Zod schema boxes of the workflow HTTP and CSV steps
- `=` formulas in number fields (`=100*1.1`)

They work again. Typed code runs in a background worker without access to the
page; the page itself still refuses to run text as code.

A JavaScript cell can still call only your Fox server. To call another website, use a
`-- @node` cell.

## Fixed: a restored SQLite or DuckDB file was not noticed

If a database file was deleted, replaced or restored from a backup while Fox was
running, Fox went on reading the old one until it was restarted, in every feature
including Compare. It now reads the new file at once. If the file is gone, it says
so. Work already running on the old file finishes there first.

When you restore a SQLite file, also delete the `-wal` and `-shm` files beside it.
SQLite would otherwise apply the old changes in them to the restored database.

## Fixed: Clone Table on SQLite with a UNIQUE rule

It stopped halfway: the rows were in `<table>_1`, and the live table was empty,
without its UNIQUE rule. If that happened to you, drop the empty table and rename
`<table>_1` back.

## Sign in with Google, GitHub, Microsoft or email

The sign-in page always shows both ways in: email and password, and a **Google,
GitHub or Microsoft** button. One switch, **Open this sign-in page first** (profile
menu → App users & roles → Sign-in), opens Clerk's page instead. The button signs in
people who already have an account; it does not create one. There are no keys to enter. It
works at `https://web.foxschema.com` and `http://localhost:3210`; other addresses
need a Clerk app of their own (`SSO_CLERK_*`). Fox passwords keep working at
`/?password=1`, and signing out opens the sign-in page again.

An admin can also let new people in automatically, as **Viewer**, for the email
domains they name. It is off by default.

Setting up Google, Microsoft, GitHub or Clerk apps of your own on the Sign-in tab
is now an Enterprise option (`EDITION=enterprise`). Apps already set up keep
working and stay editable there, and `SSO_*` works in every edition.

**Removed: the Fox sign-in service** (Google and GitHub through foxschema.com,
`FOX_SSO_BROKER*`). If your install used it, those two buttons disappear after
the upgrade. Turn on the switch above if your address supports it, or set up your
own app with `SSO_*`. Until then people sign in with their Fox password. Someone
who never had one can use **Forgot password**; an admin locked out can run
`foxschema reset-password` on the server.

## MySQL 8 connections without TLS

Connecting to MySQL 8 without TLS failed after each restart of the server, with a
driver message about its "RSA public key". A MySQL on the same machine
(`localhost`, `127.x.x.x`, `::1`) works again without TLS, for saved connections,
workflows, SQL schedules and Fox's own database (`APP_DB_URL`).

For a server on another host, Fox still does not fetch that key, because someone
on the network could swap it and read the password. The message now says what to
do: turn on **Enable SSL Connection**.

## Workflow: correct totals, de-duplication and values between databases

Found by running a 2,500-row PostgreSQL ↔ MySQL migration through the engine;
each of these finished `succeeded` with wrong data.

- **Aggregate and Deduplicate work over the whole input.** They answered per
  batch, so with the SQL query pipe's 1,000-row batches three regions came out
  as nine group rows, and duplicates in different batches were kept.
- **Aggregate sums and compares numbers exactly.** A `numeric` arrives as
  text: `max` ranked `997.4760` above `12345678901235.8023`, and sums rounded
  (`461188.2134999999`). Sums are now exact, and min/max compare numbers as
  numbers.
- **SQL pipes keep dates, timestamps and big integers intact.** Microseconds
  were cut to milliseconds, MySQL `BIGINT` past 2^53 was rounded, and
  timestamps were written to MySQL in the engine host's local time. A
  PostgreSQL → MySQL → PostgreSQL copy now comes back identical.
- **Redact PII reaches nested fields** (`contact.email`), which it skipped
  while reporting success, and hashes an object by its content instead of as
  `[object Object]`.
- **A second run reads its source again.** HTTP, CSV, JSON, text and the
  PostgreSQL / MySQL table sources started each new run where the previous one
  stopped, so from the second run on they delivered nothing, or only rows past
  the old position. A retried or resumed run still continues where it stopped,
  and **DB watermark poll** still picks up only what is new.

## Utilities → Drop Column

Pick a column and Fox lists what depends on it (constraints, foreign keys both
ways, indexes, generated columns, views, triggers, functions, procedures), what
happens to each, and whether that is certain or only a text match. It then writes
an ordered script and a rollback that restores the structure, not the data. It
never uses `CASCADE`, and it gives no script while a key, a view or another
table's foreign key still needs a decision. PostgreSQL, SQL Server, Azure SQL,
MySQL, MariaDB and SQLite.

## Utilities → Drop Type

Drop a user-defined type (enum, domain, alias type). Fox lists what uses it —
columns, other types, and views, functions, procedures and triggers that may
name it — then writes the steps: move each column onto a built-in type (the
values stay; for an enum, optionally a check constraint keeps the allowed
values), then drop the type. Never `CASCADE`. Copy, open in the editor, or
execute them here. PostgreSQL, YugabyteDB, CockroachDB, SQL Server, Azure SQL
and DuckDB; on Oracle and Db2, and for a PostgreSQL composite type, a type no
column uses.

**PostgreSQL composite types are read.** `CREATE TYPE … AS (…)` types now
appear with their fields in the schema tree, Compare and migration scripts
(PostgreSQL, YugabyteDB, CockroachDB).

**PostgreSQL domains in Compare and migration scripts.** A domain was
scripted as `CREATE TYPE email AS varchar(120)`, which PostgreSQL rejects,
and dropped with `DROP TYPE`, which it also rejects. It is now
`CREATE DOMAIN` with its `DEFAULT`, `NOT NULL` and named `CHECK`s, and
`DROP DOMAIN`. Those rules are read from the catalog, so Compare also shows a
domain whose rules differ between two databases.

**Rename Column on SQL Server keeps a named default's name.** A type change
takes the column's default off and puts it back; a default someone named
(`CONSTRAINT df_orders_phone DEFAULT …`) came back with a name SQL Server
made up. It now keeps its name.

## Google sign-in can connect Google Cloud

An admin can turn on **Also connect Google Cloud for secrets** on the Google
card under Access control → Sign-in (or `SSO_GOOGLE_CONNECT_GCP=on`). Signing
in with Google then also asks for read-only Google Cloud access, and the first
grant saves a **Google Cloud** connection in the person's personal workspace,
ready for **Secrets → Fetch**. Off by default. A connection already there is
never replaced, turning the access down still signs you in, and it needs the
install's own Google app. With a
dedicated Google Cloud client (`GCP_OAUTH_CLIENT_ID`) it stays off, because the
token would not refresh with that client.

## Interpolate Variables and Secrets into SQL

**Insert** on a Variables or Secrets row puts `${{name}}` at the editor cursor.
Run still substitutes the real value into the SQL sent to the engine. Secret
payloads stay out of **Out [n]** labels, copy-with-values, and **Recent**
(those keep `${{name}}` or `(secret)`). Public variables still fill in Recent
and labels as before.

## Google Cloud secrets: Connect Google Cloud (OAuth)

**Connect Google Cloud** on Credentials → Cloud providers (or SQL Editor →
Secrets) opens this install’s own Google OAuth client — PKCE, offline access,
`cloud-platform.read-only`. Only the **refresh token** is stored, encrypted, on
the named credential. Fetch lists projects / secrets / versions so you pick
instead of typing a resource name; the value is injected into session Variables
and is never written to `app_secrets.encrypted_value`. Disconnect revokes at
Google, then deletes the credential.

Register the callback
`{public URL}/api/app-secrets/providers/gcp/oauth/callback` on the same Google
OAuth app as Access control → Sign-in → Google.

Google Cloud warns that downloaded service-account keys pose a risk if
compromised. New named GCP credentials **refuse** a `private_key` JSON.
Interactive use is **Connect Google Cloud**. Machines paste a Workload
Identity Federation `external_account` client config (no private key), or
use the host identity (ADC / GCE metadata, including WIF via
`GOOGLE_APPLICATION_CREDENTIALS`). Existing stored keys still resolve until
you replace them. AWS and Azure fetch are unchanged.

A pasted Workload Identity Federation config is checked before it is saved and
before each use: its endpoints must be Google’s, and its token may come only
from a file or URL listed in `FOX_GCP_WIF_TOKEN_FILES` / `FOX_GCP_WIF_TOKEN_URLS`
on the server. Nothing is listed by default. Connecting under a name already in
use reconnects that Google Cloud connection and needs **Edit secrets**; it never
replaces another kind of credential.

## Unified install encryption key & derived first-run setup code

- **One key on first boot.** Docker (`docker-entrypoint.sh`), the CLI (`foxschema open`), and `serve.ts` auto-load or auto-generate the install encryption key on first boot and share it across both `APP_ENCRYPTION_KEY` and `FOXFLOW_ENCRYPTION_KEY`, so the sandboxed workflow engine starts out of the box without configuring a second key.
- **Deterministic first-run setup code.** When setting up the first administrator account from another machine, the `XXXX-XXXX` setup code printed in the server log is derived from the install encryption key (`HMAC-SHA256`), so it survives container or server restarts during initial setup. The setup screen accepts either the short `XXXX-XXXX` log code or the raw `APP_ENCRYPTION_KEY`.

## Compare & Browse: Rollback SQL preview, Open in SQL Editor, Saved compare pairs, and Table DDL

- **Up (Migrate) / Down (Rollback) SQL preview.** On the **Migration SQL** tab, switch between **Up (Migrate)** and **Down (Rollback)** to inspect, copy, or download (`Download .sql`) either the forward migration script or the inverse rollback DDL across all 14 SQL dialects.
- **Open in SQL Editor.** Both the **Diff briefing** panel and the **Migration SQL** tab offer **Open in SQL Editor** and **Download `.sql`**, loading the generated script directly into the SQL Editor bound to the Target connection.
- **Saved compare pairs.** Pin any `(Original → Target)` connection pair in the Compare toolbar (`Pin pair`) and switch between saved pairs in one click from the **Saved pairs** dropdown.
- **Browse `CREATE TABLE` DDL.** Browsing a single schema in **Browse** mode now renders formatted `CREATE TABLE` DDL with a **Copy DDL** button alongside column and index blueprints.

## Workflow samples: ELT warehouse, cross-dialect migration, file sources

**Add samples** installs **25** workflows (was documented as 7). New in 0.3.45:
**ELT: Raw Staging Load & In-DB SQL Warehouse Transform**, **Cross-Dialect Data
Migration** (legacy types, composite upsert, audit), and **File Sources:
Multi-Delimiter CSV/Text Ingest** with schema rules and rejects. Hello / DBA /
ELT / file samples Test-run on an in-memory SQLite; API and PostgreSQL samples
need the internet and/or `POSTGRES_*`. Filter chips remain **All**, **DBA &
SQL**, **Samples**, **Scheduled / Webhook**.

HTTP pipes refuse loopback, cloud metadata, and private LAN
(`FOXFLOW_ALLOW_PRIVATE_HTTP=true` allows RFC1918 only). `-- @node` `fetch`
uses the same rule (`FOX_CODE_CELL_ALLOW_PRIVATE_FETCH=true` for lab use).

## Keyboard shortcuts and Applies search

Press **?** or the toolbar help button for shortcuts (command palette, SQL
Editor run / format / bookmark / Safe mode, Workflow save / box-select /
delete). **Applies** searches by connection or script and filters by status.
Sign-in buttons stay on the sign-in page through a brief network error once the
provider list has loaded.

## Workflow DBA pipelines, new transform pipes, and SQL Editor shortcuts

- **Three new data/DBA transform pipes:** **Deduplicate rows** (`transform.dedupe`), **Aggregate / group rows** (`transform.aggregate`), and **Redact / mask fields** (`transform.redact` — mask, SHA-256 hash, last-4, email domain, or drop), with visual configuration forms in the Workflow Inspector.
- **Four practical DBA sample workflows:** **Add samples** now installs **DBA: Schema & Catalog Health Audit**, **DBA: Table Retention & Archival Maintenance**, **DBA: Ledger Verify & Quarantine**, and **DBA: PII Redact, Dedupe & Rollup**, with category filter chips (**All**, **DBA & SQL**, **Samples**, **Scheduled / Webhook**), 1-click **Run** from the Workflows list, and **Re-run** / **Open workflow** from Runs.
- **SQL Editor UX:** Added view-wide keyboard shortcuts (`Cmd/Ctrl+S` bookmark, `Cmd/Ctrl+Shift+F` format SQL, `Cmd/Ctrl+Shift+S` toggle Safe mode) and status-bar split-ratio presets (**Editor 75%**, **50:50**, **Results 78%**).

## Fixes from a new-user test of the installed app

- **Each person gets their own SQL Editor in a shared browser.** After one
  person signed out, the next one to sign in saw their open SQL and saved
  scripts. Open tabs, bookmarks and saved compare pairs now belong to the
  signed-in user. What was saved before this update goes to the first person
  who signs in on that browser afterwards.
- **A migration says what it left out.** Skip & retry lists every object it
  skipped, also skips later views and routines that use them, and ends
  "Completed, N Skipped". A run with nothing to execute says nothing was changed.
- **Index changes that are not included are named** before Deploy, with a button
  to include them.
- **SQLite: warned before a column that cannot be added.** SQLite refuses to add
  a NOT NULL column with no default, or one whose default is not a constant, to
  a table that has rows. The migration screen now names those columns first.
- **SQLite history: a blank schema and `main` are one database.** They kept two
  histories, and a revert was refused with "does not match this schema history".
  The history kept under the blank schema goes on. Where both exist, the older
  one stays readable and says which one to revert from.
- **The verify-email reminder says a code was sent only when one was**, and asks
  for no code on an install that cannot send email.
- **Data Peek confirmations show the values**, not `?` placeholders. Values are
  still sent as bind parameters and stay out of Recent.
- **SQL Editor samples that call a web API run on the server** (`-- @node`). A
  browser cell cannot call other sites, and now says so and what to change.
  Samples you already installed keep their old text until you choose **Bookmarks → Refresh samples**.
- Quick fill no longer offers the developers' demo SQLite files.
- The Workflows screen says that workflows and their runs are shared by every
  workspace on the install.
- **Migrating to SQL Server keeps all letters.** Text columns became `VARCHAR`,
  which stored letters outside its code page (Chinese, emoji) as `?`. They are
  now `NVARCHAR`. Tables created by an earlier version keep `VARCHAR`: check
  them, because letters already stored as `?` cannot be recovered.
- **Migrating between different engines works more often.** Scripts no longer
  carry the source's collation names, PostgreSQL's identity sequences as
  separate objects, or (from or to Db2) roles of the whole database. A second
  migration to PostgreSQL or CockroachDB is no longer refused for these.
- **A true/false default moves between engines.** `DEFAULT 1` was refused by
  PostgreSQL and CockroachDB, and `DEFAULT true` was left out elsewhere.
- **Compare Schema between different engines stops reporting what is not a
  change:** a type that became the nearest one the other engine has (boolean and
  SQLite `INTEGER`, integer and Oracle `NUMBER(10)`), `int` and `int(11)`,
  foreign-key names on SQLite, and the index MySQL makes for a foreign key. A
  text length on a SQLite target is no longer reported, as SQLite ignores it.
- **Oracle times in the hour daylight saving skips** were shown, and copied to
  other databases, an hour late.
- **SQL Server times migrated to PostgreSQL** are created with the six digits of
  a second PostgreSQL keeps, and the script says so.
- **Db2 `TIMESTAMP(n)`** keeps its precision; it was read as plain `TIMESTAMP`.
- **Two SQLite foreign keys to one parent** get different names. The same name
  twice made PostgreSQL and others refuse the script.
- **SQLite with Schema set to `main`:** a script with a foreign key was refused.
- **Copying rows between engines** uses the destination's spelling of column
  names (Oracle and Db2 `ID`, PostgreSQL `id`), and copies true/false to SQLite.
- **`ORDER BY` works in paged results on MariaDB, TiDB and CockroachDB.** Data
  Peek and the SQL editor showed the rows unsorted.

## Safer: SSL connections check who they talk to

With SSL on, Fox did not check the server's certificate on MySQL, MariaDB, TiDB and
Redshift, so someone between Fox and the database could pose as it and read the password.

- New connections to these engines check the certificate and the server's name. Untick
  **Check the server's certificate** for a self-signed one on a network you trust.
- Saved connections keep working as they were. **Credentials** marks the ones that are
  not checked: edit them and tick the box.
- A pasted address with `sslmode=verify-full`, or MySQL's `ssl-mode=VERIFY_IDENTITY`,
  turns the check on. It used to turn on SSL alone.

## Steadier: less memory, and a quick return after a crash

- A code cell that forgets its `LIMIT` no longer loads a whole table into Fox's memory:
  the database stops just past 10,000 rows, and the cell gets the same error as before.
- Large files in a result no longer take twice their size to show their first bytes.
- After a crash, workflows are back in seconds. A long run used to hold them back, and
  could keep them from coming back at all.
- A run during which Fox stops more than five times is marked as failed instead of being
  started again without end. Its failure workflow runs as usual.
- The AI chat lets go of a database's structure after a minute, and of old chats even when
  nobody uses it.
- **Large workflow reads no longer fill memory.** A SQL query step on SQLite,
  DuckDB, PostgreSQL or MySQL reads in batches and keeps waiting rows in a
  temporary file. There is no row limit. Db2, SQL Server, Oracle and the other
  engines still read a result whole.
- **The SQL editor stops keeping rows it will not show.** A `RETURNING` or `CALL`
  that returns many rows still completes all its writes.
- **A MySQL `CALL` that returns rows** works in the SQL editor; it failed with
  "Cannot read properties of undefined".
- **Deleted file imports free their memory and disk space** at once. SQLite and
  DuckDB files nobody has used for ten minutes are closed.
- **Redis, MongoDB and ClickHouse** keep at most 16 clients open. A Redis
  server that cannot be reached is reported; the connection used to hang.

## Fixed: Access shows who really has access

We signed in as test accounts on eleven engines and compared what each server allowed
with what Fox said.

- **"Who can access this object?" named too few people.** It now counts grants on the
  schema, the database and the server, `PUBLIC`, and superusers.
- **A `DENY` on a SQL Server schema** is applied to the tables in it, and schema grants show
  their schema's name.
- **Grants on one column** are shown, with the column. Most engines left them out, and
  ClickHouse showed them as the whole table.
- **Db2** grants on a whole schema, and its `DATAACCESS`, `DBADM` and `CONTROL`, are read.
- **ClickHouse has a permission builder**, and a grant taken back in part is no longer
  shown as a second grant.
- **Insight** no longer lists a grant as missing because the engine has its own word for it.
- Fox warns before dropping a Redshift user who holds grants, and about TiDB versions that
  accept a grant on a column but ignore it.
- A grant or revoke that fails now says why in the window you ran it from.

## Fixed: a downloaded migration script runs by hand

The script on the **Migration SQL** tab now follows the order Fox itself uses, so a
new view comes after the columns it reads. It also sets the target schema first, and
on PostgreSQL and YugabyteDB it runs as one transaction. Before, a script could work
with **Execute** and fail in `psql`. Views, triggers and routines still need your
client's own separators when you run the file outside Fox: `GO` in `sqlcmd`,
`DELIMITER` in `mysql`, `/` in SQL*Plus.

## Fixed: rolling back a changed view or routine

On the **Migration SQL** tab, the **Down (Rollback)** script put back the new text of a
changed view, function, procedure or trigger instead of the old one. It now restores
what the target had. If you saved a rollback script earlier that covers one of these,
make it again before you need it, while the target still has the old version.
