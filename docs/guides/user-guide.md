# Fox Schema — User Guide

Fox Schema compares two databases and shows you exactly what's different, then writes the
SQL to make one match the other. This guide is for **using** Fox Schema — no coding required.

- [What Fox Schema is for](#what-fox-schema-is-for)
- [Install & run](#install--run)
- [Updates](#updates)
- [First run](#first-run)
- [Workspaces](#workspaces)
- [Connect a database](#connect-a-database)
- [Run a comparison](#run-a-comparison)
- [Read the diff](#read-the-diff)
- [Generate & apply a migration](#generate--apply-a-migration)
- [SQL Editor](#sql-editor)
- [Utilities](#utilities)
- [Workflow](#workflow)
- [Access control](#access-control)
- [Snapshots](#snapshots-schema-history)
- [Drift alerts](#drift-alerts)
- [Applies](#applies-migration-runs)
- [Troubleshooting](#troubleshooting)

## What Fox Schema is for

Typical uses:

- **"Is staging the same as production?"** — compare the two and get a list of every
  difference.
- **"Bring dev up to date with the new schema."** — generate the migration SQL and apply it.
- **"What changed between these two databases?"** — a clear, grouped, searchable diff.

Fox Schema never changes your **source** database. It only ever writes to the **target**, and
only when you explicitly apply a migration.

## Install & run

**Option A — CLI (recommended on your laptop).** Install, then open the local UI:

```bash
npm install -g foxschema
# or Homebrew:
# brew tap tedious-code/foxschema https://github.com/tedious-code/foxschema
# brew trust tedious-code/foxschema && brew install foxschema
foxschema                         # http://localhost:3210
foxschema shortcut                # optional Fox icon on your Desktop
```

Full install matrix (npm, Homebrew, Windows, Docker): [install.md](install.md).

**Option B — Docker (shared/team server):**

```bash
docker pull 5nickels/foxschema:latest
docker run -d --name foxschema -p 3210:3210 -v foxschema_data:/data 5nickels/foxschema:latest
```

Open **http://localhost:3210**. Details: [DEPLOYMENT.md](DEPLOYMENT.md).

## Updates

Fox Schema checks npm for a newer `foxschema` version when you open the UI.

1. An **Update available** toast appears (and a badge on the profile menu).
2. **What's new** opens the [GitHub Release](https://github.com/tedious-code/foxschema/releases)
   page for that version (ship notes from `docs/releases/RELEASE_*.md`).
3. **Update now** (local npm CLI installs only) installs the latest package and
   restarts the UI — **no terminal**, no `npm update -g foxschema` by hand.
   You can also use **User Preference → Update now**.

Docker / Homebrew / locked-down servers get **Copy command** (or use
`brew upgrade foxschema` / `docker pull …:latest` — see [install.md](install.md)).

## First run

Every install asks you to **sign in**. The first time, the page is **Create
your account** — the first account on this install is its administrator
(email and password). From another machine — including through a reverse
proxy — setup also asks for a first-run code (`XXXX-XXXX`) derived from the
install encryption key and printed in the server log (`docker logs <container>`
on Docker), or you can paste your `APP_ENCRYPTION_KEY` directly. On the
machine itself, the code is skipped only when the browser opened Fox as
`localhost`, `127.0.0.1` or `[::1]`; any other name for it asks for the code.
After that, only an administrator can add people by default. An admin can turn on
**Allow people to sign up** in **App users & roles → Sign-in**; new accounts are **Viewer**.

**Sign in with Google, GitHub or Microsoft:** the sign-in page shows email and
password, and a button for these below it. There are no keys to enter. The button
opens the Clerk sign-in page, and signs in people who already have an account in
Fox. It works at `https://web.foxschema.com`, `https://demo.foxschema.com` and
`http://localhost:3210`. At any other address it is greyed out, and you need a sign-in
app of your own (below), whose button then takes its place.

To skip Fox's page, an administrator opens account menu → **App users & roles** →
**Sign-in** and turns on **Open this sign-in page first**. Which buttons the page shows
is set in the Clerk app, not in Fox. Signing out of Fox opens that page again and signs
you out of Clerk too. It does not sign you out of Google, GitHub or Microsoft
themselves. If Clerk is unavailable, a Fox password still works at `/?password=1`.

Email for invites, the public URL and demo mode are under **Advanced**.

**Enterprise SSO:** Google, Microsoft, GitHub or Clerk apps of your own. The tab
shows this section only when the server runs with `EDITION=enterprise`; in other
editions, apps already set up stay under **Sign-in already set up**. `SSO_*` environment variables
work in every edition. For **Clerk**,
create an OAuth application under *Clerk Dashboard → Configure → OAuth
applications*, add the Redirect URL shown in Fox
(`/api/auth/sso/clerk/callback`) with **Add URI** and then **Save**, and paste
the Client ID, Client Secret, and Discovery or Issuer URL.
When an SSO sign-in matches an existing account
that already has a password, Fox asks you to confirm your existing password
once to link the provider safely (with a **Forgot password?** option if needed);
future SSO sign-ins go straight in. **App users** shows which SSO logins each
account has linked, and an administrator can remove them there: the person is
signed out and confirms their password again next time. A password reset removes
them too. To keep out someone who has no password, deactivate the account.
A Clerk login belongs to one Clerk instance: after changing the issuer URL,
people confirm their password once more. Administrators can also opt in to
automatic accounts for **New people** (`SSO_AUTO_PROVISION` / `SSO_ALLOWED_DOMAINS`)
on the same screen, so verified users signing in through Clerk or an
SSO app of your own automatically receive a least-privilege **Viewer** account
and personal workspace. It needs the email domains that may get an account; `*`
allows any verified email, which is safe only when the provider itself limits who
can sign in, because a Viewer can add connections in their own workspace.

**Opened with `foxschema open`** on your own machine, Fox skips that page the
first time: it opens straight into the workspace, signed in as the install's
owner through a one-time launch link. A banner asks you to **Create your
account**; it is in the profile menu too, after you hide the banner. You have 7 days; after that Fox asks for the account before anything
else. Adding people or changing sign-in settings needs it from the start. Your
connections and history stay where they are when you create it.

Once the account exists, Fox emails a code to confirm the address: enter it in
the **Verify your email** banner, or choose **Send a new code** if it did not
arrive. Without a mail server set up on the install, the code goes out through
the Fox mail service on foxschema.com.

The first time you sign in, Fox asks one question, **What would you like to do
first?**, and opens that screen. You can skip it. To get Fox news by email, tick
the box on the form that creates your account.

Otherwise you land on **Home**: quick-launch cards for **Last compare** (or *Run Compare* on a fresh workspace), **Last query** (or *Run SQL*), **Snapshots**, **Utilities**, and **Workflow**, plus saved connections grouped by dialect. A **Services** card lists the **API**
(this server, with its version), the **Web UI** (this page loaded), and the
**Workflow engine** — Running, Disabled or Draining (as set under **Workflow →
Engine**), Not configured, or Unreachable. The card
refreshes every 10 seconds while Home is open. Status only: there is no Start
or Stop from here yet. Under it, **Drivers** lists each database driver package
this install can load (several dialects share one package, e.g. `pg`), whether
it is installed and which version. Opening Home checks npm for a newer
release; **Check versions** runs that again. **Install**, **Update**, and **Remove**
need the **Install drivers** permission (admins by default). Only SQLite
(`better-sqlite3`, the metadata store) cannot be removed. **⌘K** / **Ctrl+K** searches the same views the left rail
shows, plus recents. Press **?** (outside an input or the editor) or the **?**
button on the top toolbar for keyboard shortcuts (command palette, SQL Editor
run / format / bookmark / Safe mode, Workflow save / box-select / delete). The left rail is the Fox mark (Home), the **workspace**
button (the one workspace this account is acting in), then **Compare**,
**Editor**, **Utils**, **Access**, **Workflow**, **Snapshots**, **Drift**, and **Creds** and
**Applies** at the bottom. Home → **Services** still reports the workflow
engine. Accounts without Workflow access are sent Home. A launch session
(`foxschema open` before you create an account) hides the workspace button —
you are already in the install owner's personal workspace.

Saved connections, snapshots, migration runs and secrets belong to a
**workspace** — every account has its own, and you can share others. See
[Workspaces](#workspaces).

Fox also sets up an **encryption key** that protects the database passwords you save.
On your own computer it is kept in the system keychain (macOS Keychain, Windows
Credential Manager, or the Secret Service on Linux), so a copy of Fox's data folder does
not open your passwords. Where there is no keychain, it is a file in that folder. Docker
keeps it on the `/data` volume (or use `APP_ENCRYPTION_KEY` in `.env`).

**Upgrading.** Older versions kept the key in a file, `.app_encryption_key`. The next
start copies it to the keychain and leaves the file. `foxschema doctor` tells you when the
file can be deleted; until you delete it, anyone who copies the folder can still read your
passwords. It is also your only spare copy of the key, so consider moving it to a password
manager instead. Do not go back to an older Fox after deleting it: it would make another key.

**The keychain asks.** macOS may ask whether `node` may use `com.foxschema.cli`, for
example after you change your Node version. Choose **Always Allow**. To keep Fox out of the
keychain, set `FOXSCHEMA_KEYCHAIN=off` before its first start; the key then stays in a file.

> Keep that key stable. If it changes, previously saved passwords can no longer be
> read and you'll need to re-enter them.

## Workspaces

Connections, snapshots, migration runs, secrets and data-migrate history belong
to a **workspace**, not to one account. Switching workspaces reloads the app,
because every open view holds data from the old one.

### Your own workspace

Every account has a **personal workspace** (named like `ana's workspace`). Its
role follows the account: an admin is its owner, an editor is its editor. It
stays **private**, cannot be made public, and cannot be archived. You always
manage its members, whatever your role there — but you can only **grant** a
role your account holds. A viewer account invites viewers only; an editor
account invites viewers or editors, never an owner. Sharing the workspace
lends its connections; it does not lend DDL, GRANT or migrate that the
account itself was never given. A membership stored above that ceiling still
**acts** at the ceiling (raising the account later raises what it lends). A
shared workspace's owners can still give any role, owner included. The
**Demo** role is a viewer in every workspace, whatever role a workspace stored.

### Switch, create, invite

One workspace is open at a time. Switching reloads the app, and the SQL
editor's saved tabs follow that workspace (they live in this browser, keyed by
workspace id).

1. Click the **workspace** button under the Fox mark on the left rail. It
   names the workspace you are in. An amber dot means you have invitations.
2. The menu is switch, invites, **Workspace settings**, browse public, and
   **New workspace**. Settings opens the current one: rename, members, invites,
   public / private.
3. **New workspace** creates a shared one and makes you its owner. Admins
   always can; other accounts only when an admin turns on **Members can create
   workspaces** (Access control, next to Admins: One / Several). Everyone still
   has their own personal workspace. A new shared workspace starts private.

To bring someone in: Workspace settings → invite by email with a role
(`viewer` / `editor` / `owner`). They see it under **Invitations** in the
workspace menu and join only when they **Accept** (14 days to accept;
**Decline** drops it). Inviting an email with no account creates one as a
viewer — only an admin can, unless **Workspace owners can invite new people**
is on. Only an admin ever sees that new account’s one-time code; otherwise it
is emailed. Each person can send 20 invites per 15 minutes.

### Public vs private

- **Private — invite only** (default). Not listed to anyone else.
- **Public — anyone signed in can join.** Listed under **Browse public
  workspaces**. The join role is viewer or editor, never owner — a stranger
  joining cannot remove the owners and archive it. Making a workspace public
  asks you to confirm: joiners can use its saved connections.

### Admins

**Access control → Workspaces** lists every workspace on the install: names,
owners and sizes, never its connections or secrets. An admin **opens** one
only by **Join**, and its members see that. Inside a workspace they have
joined, an admin keeps every permission.

A workspace always keeps an owner. **Admins: One / Several** on Access control
chooses whether this install allows one admin (hand the role over with **Make
admin**) or several. `FOX_ADMIN_POLICY` on the server overrides the switch.

## Connect a database

1. Click **Creds** on the left rail (or a connection chip → new).
2. Pick the **type**. Saved credentials are **grouped by dialect**; search by name.
   PostgreSQL, MySQL, MariaDB, SQL Server, Azure SQL, Oracle, Db2, SQLite, DuckDB,
   ClickHouse, Redshift, CockroachDB, YugabyteDB, and TiDB are first-class SQL.
   MongoDB and Redis appear in the list too: browse their keys or collections
   as tables and run the SQL subset in the editor (no schema compare).
   Redis shows two kinds of table: a **prefix** (`users` covers `users:*`, one
   key per row — hash fields and JSON object fields become columns) and a
   **collection** (a list, set, sorted set or stream key is a table of its
   own; its elements are the rows). Reads are bounded; the explorer never
   walks the whole keyspace in one command.
   MongoDB lists each collection, view and time series with the top-level
   fields its first 100 documents hold (`mixed` when a field has more than one
   type). Rows are read-only in the grid; write with SQL in the editor.
   MongoDB and Redis run a fail-closed SQL subset in the editor (single-table
   SELECT / INSERT / UPDATE / DELETE with `column = value`). A MongoDB SELECT
   returns **only the columns you name** — Mongo would otherwise add `_id` to
   every find. `_id` is shown as text; an UPDATE or DELETE that uses that value
   finds the document even when Mongo stored it as an ObjectId. A field name
   that starts with `$` (`$where`, `a.$expr`) and a WHERE value that is an object
   or array (`{"$ne": null}`) are refused: MongoDB would read them as query
   operators. Stored values may be documents or arrays, but not with a `$` key.
   A multi-row `INSERT … VALUES (…), (…)` works on both: MongoDB inserts the
   rows in one ordered `insertMany`, Redis writes one hash per row (every row is
   checked before any is written). On MongoDB a dotted name such as
   `address.city` is a **path into a nested document** in every clause: INSERT
   stores `{ address: { city: … } }`, and SET, WHERE and SELECT address the same
   field. A SELECT that names `address.city` returns it as a column of that name.
   An INSERT that names both `address` and `address.city` is refused.
3. Fill in host, port, database, username, and password. Schema is optional on
   PostgreSQL (the form matches the engine). SQLite and DuckDB are **file paths**
   — use **Browse…** or the **Quick fill** chips (`:memory:`, `demo_a.db`,
   `demo_b.db`); they have no password. Fox refuses to open its own metadata or
   workflow database as one, and also another install's copied or renamed under
   any name: it recognises them by their tables (saved credentials stored as
   ciphertext), not by file name, when you connect. A SQLite file whose tables
   cannot be read is refused too, since it cannot be checked.
   **Quick fill from connection URL** keeps CockroachDB, YugabyteDB or Redshift
   for a `postgresql://` URL (and MariaDB or TiDB for `mysql://`, Azure SQL for
   `mssql://`), with that engine's default port when the URL has none.
   Redis has no database name or schema: its one namespace is the **Database
   number** (0–15 by default, more if the server's `databases` setting allows);
   **Load Schema** lists the numbers that hold keys. MongoDB has an **Auth
   source** — the database that holds the user (blank means `admin`); a pasted
   URL's `authSource` fills it.
   Redis and MongoDB offer a **Login method**: **No password** for a server
   with no auth (nothing is sent or asked for), or **Password** — which a
   Redis with only `requirepass` needs even without a username. Saved without
   its password, a Password connection asks for it when you run.
4. **Test** the connection, then save it. Testing an edit of a saved
   connection without retyping the password uses the stored one (on the
   server), under the same rule as saving it below. A refused login or an
   unreachable server shows as **Connection Failed** with the driver's message.
   The **name** is free text (a host/db,
   a file path, or `Files: report.csv` are all fine), at most 120 characters,
   with no line breaks — saving an edit keeps the name as you left it.
   Passwords are encrypted — they're stored safely and never shown back to your
   browser.
   Editing a saved connection keeps its stored password only while it points
   at the same place over TLS that is at least as strict. Changing the host,
   port, dialect, username or domain — or turning TLS off, loosening
   certificate verification, or changing the trusted CA — asks you to type the
   password again. Turning TLS on, or verification on, does not. A TLS client
   certificate and key stored with the connection are never sent to the
   browser; an edit keeps them unless it supplies new ones, and they do not
   follow the connection to a different server.

   With **Enable SSL Connection** on, MySQL, MariaDB, TiDB and Redshift show
   **Check the server's certificate**, on for new connections. Fox then
   connects only if a trusted authority signed the certificate and it names the
   host you typed (a name, not an IP address). Turn it off only for a
   self-signed certificate on a network you trust. For a private authority,
   start Fox with `NODE_EXTRA_CA_CERTS=/path/to/ca.pem`. A connection saved
   before this option existed is not checked, and the list says **Certificate
   not checked** until you tick the box. PostgreSQL, CockroachDB and YugabyteDB
   always check.

Who may enter connection details directly (host, port, file path) is who may
save a connection in the workspace: an admin, the workspace's owners and
editors, and a viewer account in its own personal workspace. Everyone else —
the **Demo** role, a viewer in a shared workspace — picks one of the saved
connections they were given; details typed in by hand (an unsaved connection
in Compare, say) are refused with “Use a saved connection”.

Do this for both the database you're comparing **from** (Original) and the one you're
comparing **to** (Target).

## Run a comparison

1. On the left rail, open **Compare**.
2. Choose an **Original Server** connection and a **Target** connection (or click
   **Pin pair** to save the pair and recall it later from the **Saved pairs**
   dropdown).
3. Click **Compare**.

A **Same DB** warning appears only after **both** sides are picked and they name the
same database and schema. Two empty chips are not “the same database”.

Fox Schema reads both schemas and builds the diff. You can narrow what it looks at (tables
only, views, functions, etc.) with the scope filter.

## Read the diff

Results are grouped by object type with a summary at the top:

- **+ Added** (green) — exists in source, missing in target.
- **~ Modified** (yellow) — exists in both but differs.
- **− Removed** (red) — exists in target, not in source.
- **= Unchanged** (dim) — identical.

Click any object to drill in and see the exact column, index, foreign-key, and
trigger differences. Index changes are opt-in: tick each one you want in the
script. Unticking a table takes all of its changes out of the script, its
index opt-ins included (they are cleared). A table that is unchanged apart
from its indexes (an index rename) has no table box, so ticking its index
changes is what puts them in the script. Use the search box (with its `×` clear button and
`filtered / total objects` counter) to jump to a specific name. In **Browse**
mode, selecting any table, view, or routine also displays its formatted `CREATE`
DDL script with a **Copy DDL** button. Browsing Redis or MongoDB shows each
key or collection with its store type (for example **Redis hash**) and no
status, target or CREATE script: the fields come from a sample, and there is no
schema to compare.

**Comparing two different database types?** (e.g. Postgres → MySQL) Fox is
cross-dialect aware: equivalent types aren't flagged as changes, and a readiness
panel tells you up front which object types translate cleanly and which need a manual
look (view/function bodies, for instance, aren't auto-translated).

## Generate & apply a migration

1. From the **Diff briefing** panel (or the **Migration SQL** tab on any object),
   you can **Copy Migration SQL**, **Download `.sql`**, or **Open in SQL Editor**
   (bound to the Target connection).
2. On the **Migration SQL** tab, switch between **Up (Migrate)** and **Down
   (Rollback)** to preview, copy, or download either the forward migration
   script or the inverse rollback DDL. Nothing has been applied yet.
3. To apply it, choose **Execute Sync Script**. You'll get a confirmation and a
   pre-migration snapshot is taken first.
4. **Skip failures (optional):** turn this on and Fox continues past any single object
   that fails, instead of rolling back the whole run — useful for large migrations
   where you want to apply what you can and fix the rest afterward. When some steps
   fail, the run is **partial**, not failed and not rolled back: the steps that
   applied stay committed, the panel reads **Completed With Failures** with how many
   objects deployed and how many failed, the comparison refreshes to show what is
   left, and Migration History records it as **Partial (skipped failures)**
   (`PARTIAL_SUCCESS`). Running a committed migration file from Git that ends this
   way says it partly applied. Steps that lose data —
   DROP TABLE, a dropped column, a view or routine dropped with no replacement — run
   only while nothing has failed yet; once a step fails, each later one is listed as
   "Held back" with the step that failed. Steps keep the plan's order; a pure removal
   that no later step depends on is moved to the end, so it waits for everything else. A step whose SQL names an object whose step failed
   (a view on the table whose ADD COLUMN failed) is skipped rather than created broken.
5. **If a run fails**, the panel says "All changes were rolled back — the target
   is unchanged" only when that is true. Where a statement committed on its own —
   any DDL on MySQL, MariaDB, TiDB, Oracle or CockroachDB, or the
   `CALL SYSPROC.ADMIN_CMD('REORG TABLE …')` Fox runs after Db2 column changes — it
   says "Partly applied — these steps were committed: …" and names them. When Fox
   cannot tell, it says "Rollback could not be confirmed". A step whose statements
   are all comments (a generator `-- review:` note) shows as skipped with
   "Nothing ran", not as deployed. The progress panel sits in the bottom-right
   corner; its arrow button collapses it to the one-line outcome so it stops
   covering the blueprint, and the X dismisses it.

   On **ClickHouse**, making a `Nullable` column non-nullable is such a note, not
   DDL: ClickHouse runs it as a mutation that fails on the first NULL and blocks
   the table. The note gives the `ALTER TABLE … UPDATE … WHERE … IS NULL` to fill
   the NULLs first and the `MODIFY COLUMN` to run once that mutation finishes.
   A retyped column that stays nullable keeps its `Nullable(…)` wrapper.

   Other notes you may see instead of DDL:
   - A sequence whose **START** differs: PostgreSQL, CockroachDB and MariaDB
     change only the declared start (the next value is not reset); SQL Server,
     Db2 and Oracle can only change it by resetting the live sequence, so Fox
     leaves that to you. A changed sequence's ALTER carries only what changed
     (on MariaDB any ALTER SEQUENCE still moves the next value to the end of the
     cached block). Oracle does not record a start, so an Oracle sequence's
     start is never compared, and a sequence created on Oracle has no START
     WITH: it starts at its MINVALUE (MAXVALUE when descending).
   - On MySQL, MariaDB and TiDB, an index a **foreign key needs** (on either
     table) that the source no longer has: Fox keeps it rather than fail with
     error 1553 or weaken the key. A changed index under a foreign key is
     rebuilt in place, and the key is never dropped and re-added.
   - Across engines, a column **default** that is not a plain number, string or
     NULL (`nextval(…)`, `getdate()`): set it by hand on the target.

You can always just copy the generated SQL and run it yourself instead of applying it
through Fox Schema.

### Execute will not skip a conflict

**Execute** does not deploy a plan that would leave the target inconsistent, or
that you have not acknowledged:

- A foreign key that would point at a table missing from the target, or a type
  change that **narrows** (for example `varchar(100)` → `varchar(20)`): the
  button stays clickable and **opens that review** instead of deploying.
  Include the missing table, drop the FK, or acknowledge the narrowing.
- A drop that would break a dependent object, a **destructive drop**, or MySQL
  `CREATE FUNCTION` when binlog privilege is a risk: the button stays disabled
  until you resolve or acknowledge it.

The button is also disabled when your role cannot migrate, nothing is
selected, the target is disconnected, or a required Git commit is missing.

### Commit the migration to Git first

When an admin has added a Git repository (**Access control → Git**), Migrate shows
**Commit to Git** next to Execute:

1. Choose the repository and a branch — or **New branch…**, which starts from the
   repository's default branch.
2. Write a **note**. It becomes the commit message, so say what the migration does
   and why.
3. Review the **file** Fox will add — `migrations/20261002-153012__your-note.sql`.
   It is plain SQL anyone can read and run; the plan's steps are kept in comments
   so Fox can run exactly those steps later. Passwords in account statements are
   replaced with `<password>` and never reach the repository. If Fox cannot read
   how a password is written, it refuses the commit and names the line; put
   `<password>` there yourself.
4. **Commit**, or **Commit & push** to send it to the remote for review.

Execute then says **Execute committed abc1234** and runs the migration *from that
commit*: the database gets exactly what was committed. Change the selection after
committing and the commit no longer describes the plan, so Execute goes back to
the plan on screen. An admin can make a repository **require a commit**; then
nothing runs until the plan is committed, and schema history **revert** and
**force-migrate** are turned off, since they change the schema the same way.
Statements run in the SQL editor or by workflows are not covered.

### Migrations from your team

**Applies → Git** shows a repository's branch:

- **Fetch** gets the remote's branches and shows how far behind or ahead you are.
- **Pull** brings the branch up to date. If both sides changed it, Fox makes a merge
  commit; if the same file changed on both sides it stops and changes nothing.
- **Push** sends your commits. If the remote moved on, pull first.
- Each migration on the branch is marked **Applied** to the target you are connected
  to, or **Incoming** — not yet run there. **Review** shows the file; **Run**
  applies an incoming migration from its commit, through the same confirmation and
  progress view as Execute.

Fox remembers what ran against which database for good, so an old migration never
shows up as incoming again.

**Activity** next to a repository in **Access control → Git** shows admins who
added or changed it (a replaced token is noted, never shown), created branches,
committed, pushed and pulled. Everyone pushes with the repository's one token,
so this is the record of who acted. **Who can see it** limits a repository to
some app roles: for everyone else it does not exist, in the lists and when a
migration from it is run. Admins see every repository.

## SQL Editor

Use the **SQL Editor** to run ad-hoc queries and inspect data (separate from schema
compare / migrate). It lives in the same local web UI you open with `foxschema`.

1. Open Fox Schema (`foxschema` or the Desktop shortcut).
2. On the left rail, click **Editor** (next to **Compare**).
3. Under **Destinations**, check one or more saved connections — the same SQL runs
   against every checked server (handy for comparing data across environments).
   Picking a connection in the **Schema explorer** checks that one alone, so Run
   hits the tables on screen; check more Destinations afterwards to fan out.
   Each tab keeps **its own** Destinations; click the **Shared** chip to give every
   tab one checklist. **Open in editor** on another screen (Access, Rename Column,
   Backup, Top SQL …) opens a **new tab** on that one connection and leaves your
   current tab's SQL and Destinations alone. With **Shared** on, that turns sharing
   off: every open tab keeps the shared list as its own, and only the new tab runs
   on the one connection.
4. Type SQL in the editor. Multiple statements are fine. The **run rail** on the
   left of the editor gives each statement a row on its first line: its **In [n]**
   number (the one the Run tooltip and `Out [n]` use — click it to select **only
   that** statement), a ▶ that runs that cell alone, and a checkbox that includes it in
   **Run**. With Safe mode on, the number turns amber for a write Run will ask you
   to confirm and red with `!` for an UPDATE or DELETE with no WHERE. Or **select**
   a statement (or any SQL) in the editor — Run becomes **Run selection** and only
   that text is executed (variables still expand).
5. Click **Run**. Results appear below, grouped by connection (stack or side-by-side).
   A write (INSERT, UPDATE, DELETE, MERGE) says how many rows it changed, as the
   database reported it (all engines except Db2, ClickHouse, Redis and MongoDB,
   which report none; DuckDB returns a `Count` row instead). On SQL Server that
   is the statement's own count — rows a trigger wrote are not added — and a
   batch of several writes reports the last one's. Dates and zoneless
   timestamps show the database's own value, never shifted by the Fox server's
   time zone: `2024-01-15`, `2024-01-15 10:20:30.123456` (PostgreSQL family,
   MySQL / MariaDB / TiDB, SQL Server — whose `time` shows as `10:11:12.5000000`).
   Oracle `DATE` shows date and time (`2024-01-15 00:00:00`) and `TIMESTAMP`
   keeps milliseconds only (the driver drops the rest), so a grid edit keyed on
   a `TIMESTAMP(6)` value with microseconds finds no row. Fox leaves Oracle's
   session date format (`NLS_DATE_FORMAT`) alone, so your own `'01-JAN-24'`
   literals keep working; grid Save, Data Peek, data migrate and its Restore
   write Oracle dates through `TO_DATE` / `TO_TIMESTAMP` with that format (the
   row form's Preview shows them). Zoned timestamps
   (`timestamptz`, Oracle `WITH TIME ZONE`, SQL Server `datetimeoffset`) show in
   UTC.

6. **Compare data across servers** — switch the results layout to **Side-by-side**
   and check two or more Destinations. **Compare data** is off by default so grids
   stay plain until you turn it on. Rows then **line up by key columns** (PK / your
   **Keys** checkboxes in Data migrate — same set for Compare and migrate), so
   matching IDs share a row instead of comparing by ORDER BY index. Differing cells
   are colored: amber (modified), rose (missing / only in original), emerald (extra /
   only in dest). Pick **Source** (and **Destination** when more than two). The
   default follows what you already chose: Compare Schema's Source and Target
   when both are among the grids, otherwise the order you ticked the
   Destinations (first ticked is the Source). It no longer follows the
   saved-connection list, which is newest first and made the newest connection
   the Source.
   **Skip trigger cols** (on by default) ignores audit fields such as `createdAt` /
   `updatedBy`. The destination grid shows a **Sync** column (on by default for all
   differing rows) so you can include or exclude individual rows before migrate.
   The pages each grid has **already loaded** do not line up (each side pages with
   OFFSET on its own). On a **partial** page (not page 1, a next page exists, or
   the result was truncated), rows that appear only on the other side stay
   **unresolved** — they are not colored as missing/extra, because they may simply
   be on another page.

   **Compare 2,000 rows** re-reads both sides in **key order**, a fixed window of
   2,000 rows each (the server fetches one extra row so the summary can say
   “more follow”). Every row inside that window is classified; paging and
   filters (**All / Changed / Only in source / Only in target / Unresolved /
   Matching**, 50–500 per page) walk the window in memory — they do not ask
   the databases again. **Back to loaded rows** returns to the grids you ran.
   The button needs a statement and key columns on both sides, and an SQL
   engine (Redis and MongoDB have no ordered window).

7. **Data migrate (≤2,000 row ops)** — with Compare on, **Data migrate** appears.
   Rows match by the **Keys** you check (PK/unique columns are marked; you can pick
   any shared column, e.g. compare by name only — name Keys are fine for alignment
   and **Add-only** migrate). **Edit** and **Delete** require the table’s unique
   key (primary key, or a non-partial unique index) to be **in the SELECT and
   checked** — otherwise a name column would UPDATE/DELETE every matching row on
   the destination, including rows you never saw. **Sync all** re-checks every
   differing row without changing your Add / Edit / Delete choices. Migrate only runs
   when **both** grids show the **full** result on **page 1** (no next page) —
   otherwise “missing on this page” is not “missing from the table” and Delete could
   remove real destination rows. The same rule applies to a compare window that
   says “more follow”. You choose **Add / Edit / Delete**: Add and Edit start
   on, **Delete starts off** (it removes destination rows the source does not
   have), and your choice is kept when Apply refreshes the destination. Only
   rows still checked in **Sync** are applied. On a **ClickHouse** destination
   Edit and Delete are off and greyed (ClickHouse changes rows by background
   mutation, so Fox does not write it row by row); Add still runs. Refusals —
   a source column the destination table does not have, missing keys,
   duplicate keys — show **before** the Safe mode confirm, not after it. Redis
   and MongoDB destinations are not checked for columns: a hash or a document
   takes any field. Safety
   assists: **Transaction** (all-or-nothing when Stop is on) and **Stop on error** /
   **Continue on error**. Optional **Include identity / IDs**. When the INSERTs
   write an id that a sequence hands out (a PostgreSQL `SERIAL`, which is
   written even with Include identity off, or an identity column with it on),
   Fox advances the sequence past the highest id after the run on PostgreSQL,
   YugabyteDB and CockroachDB, so the destination's next plain INSERT does not
   hit a duplicate key. It never moves a sequence back: one that is already
   ahead, or a fresh one starting above the copied ids, is left alone. On Oracle and Db2 it tells you to advance it yourself;
   MySQL, MariaDB, TiDB, SQLite and SQL Server move their counter on their own.
   With **Skip trigger
   cols**, migrate does not treat audit columns as edits and omits them from
   INSERT/UPDATE so destination triggers can fill them. Progress lists each row;
   failures show the key and error. Fox snapshots affected destination rows and
   records the run under **Data migrate history**. The screen and
   `POST /api/data-migrate/execute` share one cap (`DATA_MIGRATE_MAX_OPS`,
   2,000) so a compare window's differences can be applied from the screen
   that found them. More than 2,000 ops shows a toast with Server Beam
   instructions instead of applying.

Tips:

- **What Run is allowed to do** is priced the way **that destination’s dialect**
  reads the text (MySQL `#` comments, `/*! … */` executable comments,
  PostgreSQL dollar quotes, and so on). The same statement can be a read on
  one engine and a schema change on another — a `viewer` is refused the write.
  On SQL Server / Azure SQL a batch needs no `;` between statements:
  `SELECT 1 DROP TABLE dbo.t` is a write (and paging will not wrap it).
  `EXPLAIN ANALYSE` / `EXPLAIN ANALYZE` / MySQL `DESC ANALYZE` of a write is
  also a write — it runs the inner statement. A `-- @js` / `-- @node` fence
  pasted as SQL that actually reaches the database is two `--` comments; the
  SQL between them still runs and still needs its permission. Closed code
  cells in the editor are run by Fox itself, not posted as SQL.
- **Tabs** — open several buffers; rename with double-click. SQL text is remembered
  locally; result grids are not.
- **Schema explorer** — browse objects on the left; click a name to insert it at the
  cursor. Autocomplete uses the checked connections’ schemas when available.
  Type a schema name then `.` (`demo_a.`) to list that schema’s tables; in
  `FROM` / `JOIN` the insert is `table alias` so you can qualify columns with the
  short name. In the SELECT list, `schema.` inserts the bare table (no alias).
  `table.` and `alias.` still suggest columns. A name that is both a schema and
  a table keeps its **columns** (`orders.`). An unknown qualifier shows a short
  explanation instead of an empty popup.
  Run applies that connection's saved schema the same way a migration does
  (`SET CURRENT SCHEMA` / `search_path` / equivalent), so an unqualified
  `ORDERS` resolves to the schema you saved — not the database user's default
  (Db2 would otherwise look in the auth-id schema).
  **SQL Server / Azure SQL** have no session schema to set: an unqualified name
  resolves to the login's default schema (usually `dbo`), whatever schema the
  connection names. Fox's own queries (Data peek, FK drill-downs, row lookups,
  orphan checks, row writes, Data migrate) name the connection's schema for you;
  your SQL is run as typed. When a connection names another schema than `dbo`
  and a statement uses bare table names, the results show a hint (the run is not
  stopped) — write `demo_b.customers` to read that schema, which is also what
  comparing two such connections in one database needs.
  **Edit table** shows each index’s fragmentation % for every dialect (physical or
  estimated probe; SQLite / DuckDB / ClickHouse / Redshift list indexes when no
  native % exists). Paste custom SELECT if the default fails — it must be **one
  read-only** `SELECT` (or `WITH … SELECT`); a write, `SELECT … INTO`, or a
  second statement is refused. Use the wrench to insert rebuild/reorg/optimize/REINDEX
  SQL when useful. On **Db2**, that SQL reorganises **every** index on the table
  (`REORG INDEXES ALL FOR TABLE` through `SYSPROC.ADMIN_CMD`) and quotes catalog
  names: the schema folded to uppercase, the table exactly as the catalog stores
  it, so a table created as `"orders"` is not aimed at `ORDERS`.
  The index form opens under the selected index (no jump to a form at the bottom
  of the section). Index Management, Clone Table, and Query files live in
  **Utils** — see [Utilities](#utilities).
- **Data peek** — two ways in:
  - **Schema:** hold **Cmd** (macOS) or **Ctrl** (Windows/Linux) and click a
    table, view or MQT to see its rows without writing a query.
  - **Results:** after Run, foreign-key cells are underlined in rust — click one
    to open the related parent rows in Data Peek.
  In the peek window you can follow more FKs (panels stack and scroll), edit
  WHERE / ORDER BY / LIMIT (filters auto-apply when you edit, blur, or press Enter; Apply still works), use Prev/Next, drag ⋮⋮ to rearrange, and resize.
  Redis and MongoDB peeks have no ORDER BY row: their SQL subset cannot sort.
  **Esc** closes. Values are bind parameters.

  **Add / Edit / Clone row** — when you have **Change data** plus the matching
  **Data grid** permission (**Insert** / **Update** / **Delete**), peek and
  single-table result grids show row actions. Viewers stay read-only. The form:

  - Sparkles **Generate** fills a field (or all editable fields) from a curated
    list (person, location, number, date…). English faker loads on first use;
    a local fallback list works before that chunk arrives.
  - Number fields accept a simple `=` formula on blur: digits, `.`, `+`, `-`,
    `*`, `/`, and parentheses only (`=10+5`, `=100*1.1`). No function names.
  - Date / timestamp fields have a calendar; you can still type the catalog format.
  - Edit mode: pick which columns go in `SET` (All / None; typing a field selects it).
    Identity columns, and primary keys while editing, stay locked.
  - **Preview** shows the SQL (and an edit diff) before **Save** — the exact
    statement that runs, schema included. With Safe mode on, that step is the
    Safe-mode confirmation for Add, Clone and Edit (it says so, and the button
    reads **Confirm and run**); Delete asks in the Safe-mode dialog. Every grid
    write is confirmed, INSERT included.
  - The peek and every row write name the table in the credential's schema
    (`[demo_b].[customers]`, `"DEMO_B"."CUSTOMERS"`), so they reach the table
    you are looking at even where the engine has no session schema (SQL Server)
    or the login's own schema is a different one. Oracle and Db2 fold the typed
    schema to uppercase, as the catalog stores it. Data migrate and its
    **Restore** do the same on the destination.

  Catalog checks (NOT NULL, ranges, UUID, JSON, length) run in the form.
  Engine CHECK / FK / uniqueness still fail at execute time. Subquery `FROM`,
  joins, and `UNION` result grids stay read-only.
- **Stop** — while a run is in flight, **Stop** (or **⌘.** / **Ctrl+.**) appears
  next to Run. On PostgreSQL, YugabyteDB, CockroachDB, Redshift, MySQL, MariaDB,
  TiDB and Oracle, Fox asks the database to cancel the statement; anything already
  finished is kept. On the other engines Fox only stops waiting, so the statement
  may still finish there. An open transaction on that tab stays open: `COMMIT` or
  `ROLLBACK` it. A code cell that was already running may still finish; Stop then
  says so.
- **Explain** — inspect the execution plan of a read-only `SELECT` on the checked
  destinations (writes, DDL and a pasted `EXPLAIN ANALYZE` are refused). The
  result is a flowchart with cost/time hotspots, join and subquery warnings, and
  suggested indexes you can copy. Tick **Actual timing** only where the engine
  supports a read-only `EXPLAIN ANALYZE` (PostgreSQL family except CockroachDB
  and Redshift, MySQL, DuckDB, SQL Server / Azure SQL via `SHOWPLAN_XML`).
  MariaDB, TiDB and CockroachDB get a plain `EXPLAIN`.
- **Schedule** — turn the selected SQL, or the whole tab, into a workflow that runs on a
  schedule. It opens in the designer as an unsaved draft with the schedule paused: save
  it and turn the schedule on yourself. The other way round, **Open in SQL Editor** on a
  workflow's SQL step opens that SQL here, and a banner puts your changes back into the
  draft. Shown to people who may design workflows.
- **Two windows** — each browser tab or window keeps its own open queries. A second one
  starts empty while the first is open, and the next one you open takes over the queries
  of those you closed. Bookmarks, **Recent**, variables and settings are shared; another
  open window shows a change after a reload. This needs https or `localhost`; at any other
  address, use one window, because the last one to save replaces the other's queries.
- **Format** (`⌘⇧F` / `Ctrl+Shift+F`) — pretty-print the buffer (SQL and JS/TS
  cells). **⌘S** / **Ctrl+S** bookmarks the active query; **⌘⇧S** / **Ctrl+Shift+S**
  toggles Safe mode; **⌘Enter** / **Ctrl+Enter** runs the selection or the
  statement under the cursor. Press **?** for the full list. **Clear** removes
  results for the active tab.
- **Bookmarks** — save reusable snippets from the sidebar. Opening a ★ Sample
  keeps the Destinations you already had checked.
- **Variables** — named values reused as `${{name}}` or `${{name.col}}` (table
  column → list). **Insert** on a Variables or Secrets row puts that ref at the
  editor cursor (the value is never pasted). Add them in the **Variables** sidebar; right-click a result
  **cell** (scalar), **column header** (list), or **# / empty grid** (table); or
  use leading comments so Run captures automatically — put `-- @set`
  **immediately above** the SELECT it applies to (not below the previous query):

  ```sql
  -- @set orderid
  SELECT id FROM "ORDER" ORDER BY id DESC FETCH FIRST 1 ROW ONLY;

  -- @set ids = column id
  SELECT id FROM ORDER_TIME WHERE orderId = ${{orderid}};

  -- @set t = table
  SELECT id, name FROM users;

  SELECT * FROM ORDER_ANSWER WHERE ORDERID IN (${{ids}});
  -- table column: ${{t.id}}   whole table: ${{t}} → VALUES (…)
  ```

  Typing `${{` / `${{name.` autocompletes names and table columns. Hover a ref for
  its value (or `N×M table`). Hover a statement's row on the run rail and click its
  copy button to copy it with its values filled in (secrets stay masked). Statements in one Run are sequential
  so later SQL can use vars set by earlier `@set`. Multi-destination: `@set` uses
  the first successful server’s result. Substitution is local (values are pasted
  into the SQL text before send — not database bind parameters). Missing/empty
  vars fail the run with a clear error; failed `@set` shows an amber warning above
  the results.

  **Secrets** — mark a variable as secret to mask it in the sidebar, hover,
  statement preview, **Out [n]** labels, and **Recent**. Secret **values are
  session-only** (not written to localStorage); after reload, re-enter them or
  capture again with `@set` / the grid. Note: substitution still embeds the
  value in the SQL sent to the server (never in Recent or result labels).
  Secret variables **are available in code cells** as `vars.<name>.value` (for API
  tokens, etc.). `-- @node` cells send those values to the FoxSchema server sandbox
  under the same trust model as Node cells generally.

  **App Secrets vault** — use the **Secrets** sidebar to **Fetch** a key via a
  **named cloud credential**. For Google Cloud, click **Connect Google Cloud**
  (Credentials → Cloud providers, or the Secrets empty state): this install’s
  own Google OAuth app asks for Secret Manager access; FoxSchema stores only a
  **refresh token** (encrypted) and never shows it again. Then pick the
  credential, project, secret, and version and **Fetch**. Do not download a
  service-account JSON key. Connecting under a name that is already connected
  reconnects it (this needs **Edit secrets**); a name used by another kind of
  credential is refused. If an admin turned on **Also connect Google Cloud for
  secrets** (Access control → Sign-in → Google), signing in with Google asks for
  that access too, and the first time you grant it Fox saves **Google Cloud** in
  your personal workspace — no separate Connect. For machines, paste a **Workload Identity Federation**
  client config (`type: "external_account"`) or use the host identity (GCE / Cloud
  Run / GKE metadata, or `GOOGLE_APPLICATION_CREDENTIALS`). A pasted config must
  use Google’s own token endpoint, and may read its token only from a file or URL
  the person running the install has listed (`FOX_GCP_WIF_TOKEN_FILES`,
  `FOX_GCP_WIF_TOKEN_URLS`, see [DEPLOYMENT.md](DEPLOYMENT.md)). Add AWS or Azure keys
  the same way (e.g. “Prod AWS”), or **manually** enter a secret key. Cloud secrets
  are registered as **Variables** with the secret flag — the UI shows **••••** only;
  retrieved values stay in the session and are not copied into the vault.
  On Fetch / Refresh / Run, FoxSchema resolves cloud refs with that credential
  (or the host default chain when no credential is linked, on a single-user
  host). Workflow GCP secrets prefer the engine’s metadata identity or
  `GOOGLE_ACCESS_TOKEN`; a legacy JSON key still works if already set. Optional host packages:
  `@aws-sdk/client-secrets-manager`, `@google-cloud/secret-manager`,
  `@azure/keyvault-secrets` + `@azure/identity`.

  Vault secrets also merge into `vars` / `${{name}}` for that Run. A session Variable
  with the **same name wins** over a vault-only entry. Multi-user hosts should treat
  vault + cloud credentials as high privilege.

  **Per connection** — scalars and lists can override the global value per saved
  destination (expand **Per connection…** in the sidebar). Multi-destination runs
  substitute each server with its override. `@set` and grid capture still update
  the **global** base value.

  **Export / import** — download or upload JSON from the Variables panel. Secret
  entries export as stubs (name + flag only, no values). Click a table variable’s
  size line to preview columns and rows.
- **Max rows / Rows/page** — caps how many rows each statement returns per page (default
  200). Use **Next** / **Prev** on a result grid to page through more rows;
  visited pages stay cached in memory so going back does not re-query the server
  (at most five pages per statement; pages farthest from the one you are on are
  dropped). Sibling result grids from the same Run sync vertical scroll by row index.
  **Last Id** (keyset) paging is used only for a single-table query whose
  `ORDER BY` is covered by a unique key. Subqueries, joins, `UNION` / set
  operations, and `CROSS` / `OUTER APPLY` fall back to `OFFSET` (Next/Prev still
  work; they just are not seek-based).
  On a result grid, **Find** (`⌘F` / `Ctrl+F`) searches cell text; **Grid | Record**
  (`Alt+V`) shows one row at a time. Double-click a cell to stage an edit; the bar
  at the bottom commits or discards every staged change. Safe mode confirms those
  writes. Staged edits use their own connection: they do not join the tab's
  open transaction.
- **Size limit** — one run returns at most 64 MB, all its statements together. A result
  that reaches it keeps the rows that fit and says so under the grid; **Next** is off,
  because it would skip the missing rows. Choose fewer columns or lower Rows/page.
- **Code cells (JS / TS / Node / Python)** — mix SQL with local transforms in the same buffer. Fence
  a cell with `-- @js` / `-- @ts` … `-- @end` (runs in the browser; inner semicolons are fine)
  or `-- @node` / `-- @nodets` … `-- @end` (runs on the FoxSchema **Node** server). You can use
  local `let`/`const`/`var`, **functions**, loops (`for`, `while`, `for…of`), **`async`/`await`**,
  and, in `-- @node` / `-- @nodets` cells, **`fetch`** (headers, query string, JSON body). A browser
  cell cannot call other sites: Fox's page rules block it. Allowlisted **imports** (bundled, no CDN):
  `lodash`, `lodash-es`, `date-fns`, `@faker-js/faker` (English locale; call `faker.seed(n)`
  for reproducible values) — put `import` lines at the top of the cell. In `-- @node`
  cells lodash comes without `template` / `templateSettings`, which compile strings into code. Prefer `//`
  comments inside cells (`--` is the JS decrement operator). Cells are **isolated**
  (imports/functions do not carry to the next cell; use `last` / `vars` to pass data).
  JS / TS / Node cells receive `last` (previous statement’s grid) and `vars` (Variables **including
  secrets**, plus App Secrets vault entries for the Run). **You must `return`** either
  `{ columns, rows }` or an array of plain objects.

  **Python** (`-- @py` / `-- @python` … `-- @end`) runs in your browser through
  Pyodide (WebAssembly). There is no Python on the Fox server, and no `sql`
  bridge: transform the previous grid, then show a table. Use `last["records"]`
  for rows as dicts, or end with an expression, `result = …`, or `print(…)`.
  Secrets in Variables are not passed in. The first run downloads the WASM
  (up to 30 seconds); later runs time out after 10 seconds unless you set a
  longer cell timeout. Output is capped (256 KB of stdout, 4 MB of JSON).
  Python cannot call Fox's API or other sites. In a production install the page
  will not load Pyodide unless you set `FOX_PYODIDE_CDN=1` (pinned
  `cdn.jsdelivr.net/pyodide/v0.27.5`). **Bookmarks → Add samples** includes
  ★ Sample · SQL → Python transform.

  In the SQL Editor sidebar, **Bookmarks → Add samples** installs ready-made ★ Sample
  scripts (also under `docs/guides/examples/sql-editor/`) — including API POST with
  headers/query/body and Bearer from `vars.apiToken`.

  > **`-- @node` cells run code on the FoxSchema server.** Each run gets its own
  > sandbox process (`node --permission`), started with no access to files
  > (`node:sqlite` is switched off too), other processes or worker threads, no secrets
  > in its environment, and no way to compile code from strings (`eval`, `Function`,
  > lodash's `_.template` are unavailable). A cell cannot read Fox's metadata database
  > or its encryption key; SQL goes back through the `sql` bridge to the connection the
  > run uses. `fetch` is allowed only to public `http:` / `https:` addresses —
  > loopback, link-local, cloud metadata, and private LAN are refused (including
  > after DNS lookup and across redirects). Set
  > `FOX_CODE_CELL_ALLOW_PRIVATE_FETCH=true` on the server if a cell must call an
  > internal API (lab / test only). The JS sandbox is a guardrail against accidents,
  > not a network policy: a determined cell can still reach the public internet and
  > burn CPU. If you host FoxSchema for **multiple users**, only grant
  > `editor.advanced` to people you trust at that level. Browser cells
  > (`-- @js` / `-- @ts`) run in the user's own tab and carry no such risk.
  >
  > **Limits per run:** a 128 MB JavaScript heap; the cell's timeout (paused while a
  > `sql` query is running); a hard ceiling on the whole run, database time included
  > (20 × the timeout, at least 5 minutes — 5 min by default, 10 min at the 30 s
  > maximum); at most 4 `sql` queries running at once (the rest wait) and 1000 in
  > total; statement text up to 100,000 characters; `sql` parameters up to 4 MB and
  > the returned result up to 8 MB. If the request goes away before the cell finishes
  > — the tab is closed or reloaded, or a reverse proxy in front of FoxSchema times it
  > out — the server stops the run. **Stop** next to Run also aborts that request;
  > a cell that was already running may still finish, and the result says so.
  > `console.log` inside a Node cell goes nowhere — return what you want to see.
  >
  > What a cell **can** do is make HTTP requests from the server with `fetch` (public
  > addresses only — loopback, private and cloud-metadata addresses are refused,
  > checked at the moment of connecting and again on every redirect; the server's
  > `NODE_EXTRA_CA_CERTS` is trusted) and use CPU up to its limits. These are
  > guard rails inside the sandbox, not an operating-system boundary: the process
  > still runs as the server's own OS user, with its network. If you host FoxSchema
  > for **multiple users**, grant `editor.advanced` (which allows `-- @node` cells)
  > only to people you trust to make requests from the server's network. Browser
  > cells (`-- @js` / `-- @ts`) run in the user's own tab.

  **Running SQL from a Node cell.** `-- @node` / `-- @nodets` cells get a `sql`
  tagged template bound to the credential the run is using. Interpolations become
  **bind parameters**, so values never become SQL text:

  ```sql
  -- @node
  const rows = [
    { id: 2, email: "o'brien@x.com", note: null },
    { id: 3, email: 'ada@x.com', note: 'new' },
  ];
  await sql`INSERT INTO ${sql.id('accounts')} ${sql.values(rows)}`;
  return await sql`SELECT id, email FROM accounts WHERE id IN ${[2, 3]}`;
  -- @end
  ```

  | Form | Produces |
  | --- | --- |
  | `${value}` | one bind parameter (`$1` / `?` / `:1` per dialect) |
  | `${[a, b]}` | an `IN` list — `($1, $2)` |
  | `sql.values(rows)` | `("a", "b") VALUES ($1, $2), ($3, $4)` from objects |
  | `sql.id('schema', 't')` | a quoted identifier (engines cannot bind these) |
  | `sql.raw(text)` | verbatim text — the one unescaped form, use deliberately |

  A value containing `'`, a `null`, a `Date` or an object is safe in every form
  except `sql.raw`. **Safe mode applies**: with it on, a cell's write/DDL
  statement is rejected server-side — turn it off to let cells write. Each
  `await sql` is its own round trip and may land on a different pooled
  connection, so transactions and temp tables do not carry across calls.

  ```sql
  SELECT id, email FROM user;

  -- @js
  import _ from 'lodash';

  function doubleRow(r) {
    return { id: r[0], name: r[1], n: Number(r[0]) * 2 };
  }
  return _.map(last.rows, doubleRow);
  -- @end
  ```

  Python (browser; no `sql` bridge):

  ```sql
  SELECT id, email FROM user;

  -- @py
  records = (last or {}).get("records", [])
  [
      {"id": int(r["id"]), "domain": str(r["email"]).split("@")[-1]}
      for r in records
  ]
  -- @end
  ```

  Async + fetch (a Node cell; browser cells cannot call other sites):

  ```sql
  -- @node
  const res = await fetch('https://httpbin.org/get');
  const json = await res.json();
  return [{ status: res.status, url: json.url }];
  -- @end
  ```

- **Safe mode** — when on, every statement that changes something needs an
  extra confirmation before run: INSERT, UPDATE, DELETE, MERGE, REPLACE and
  upserts (`ON CONFLICT`, `ON DUPLICATE KEY UPDATE`, CockroachDB `UPSERT`), DDL,
  GRANT / REVOKE / DENY, statements that act on other sessions or the server
  (`KILL`, CockroachDB `CANCEL` / `PAUSE` / `RESUME`, `FLUSH`, `SHUTDOWN`,
  `BACKUP` / `RESTORE`, ClickHouse `SYSTEM`, `ATTACH` …), and a SELECT that calls
  a function with side effects (`pg_terminate_backend`, `pg_read_file`,
  `LOAD_FILE`, `OPENROWSET` …) — the same functions the server refuses to a
  read-only role. MariaDB's `SET STATEMENT … FOR <statement>` is judged by the
  statement after `FOR`, and the content of a MySQL / MariaDB / TiDB executable
  comment (`/*!50000 DROP TABLE t */`, `/*M! … */`, `/*T! … */`) is judged as the
  server runs it. A statement written only as such a comment is sent as written
  when every checked Destination runs it (MySQL `/*!`; MariaDB also `/*M!`;
  TiDB also `/*T!`); anywhere else it is a comment and is not sent.
  Reads, `BEGIN` / `COMMIT` / `ROLLBACK`, `SET` and `USE` run without asking.
- **Request limit** — Run sends consecutive SQL statements to each destination
  in one request (up to 25 per request), so a long script costs a few requests,
  not one per statement. A batch ends before a code cell and after a statement
  with `-- @set` (the next statement may read what it sets). Each statement
  still gets its own result, Out [n] and paging. The server allows 120 SQL
  requests a minute per user. A run that reaches the limit stops at the refused
  batch: the statements before it keep their results, and the run says which
  statement was refused and how many after it did not run.
- **One transaction** — when on, every SQL statement in that Run is one
  transaction **per destination**. A failure rolls the batch back and leaves
  later statements unrun (the result row says so). Code cells and `-- @set`
  stay statement by statement — the checkbox then warns instead of wrapping.
  Engines that auto-commit DDL (MySQL, MariaDB, TiDB, Oracle, CockroachDB) commit
  everything before a CREATE/ALTER/DROP/GRANT (or a CALL, which may run one), so
  such a batch cannot be one transaction there; Db2's `CALL SYSPROC.ADMIN_CMD(…)`
  (REORG, RUNSTATS) commits too, and Redis, MongoDB and ClickHouse cannot roll back
  at all. The status bar says **1-Tx (atomic)** only for a batch that really is;
  otherwise it reads **1-Tx off (…): statement by statement** (hover for the reason),
  and Run sends the batch one statement at a time with that reason above the
  results. Pure INSERT/UPDATE/DELETE batches still run as one transaction. The
  server refuses such a batch sent as one transaction from anywhere else.
  Statements that change nothing permanent are not counted against a batch:
  Oracle's `ALTER SESSION` and `LOCK TABLE`, and `CREATE`/`DROP TEMPORARY TABLE`
  on the MySQL family. `SET autocommit = 1` commits the open transaction;
  `SET autocommit = 0` commits nothing but changes how the session commits after
  the Run, so neither is wrapped.
  This is separate from Data migrate's Transaction assist.
- **Your own BEGIN … COMMIT** — each editor tab keeps **one session per
  destination**: once the tab opens a transaction, every statement it runs, in
  this Run or a later one (and the result pages you open), goes to the same
  database connection, which no other tab or screen uses. So `BEGIN; UPDATE …` in one Run and `ROLLBACK` in the
  next is one real transaction on engines with transactional DML. With **One
  transaction** on, a batch with its own BEGIN/COMMIT is left alone — the status
  bar reads **1-Tx off (own BEGIN/COMMIT): your transaction**. With One
  transaction off the status bar says **Your transaction** for such a batch,
  **In transaction** while the tab holds an open one, and **Autocommit**
  otherwise; Redis, MongoDB and ClickHouse always read **No transactions**. Engines that commit
  DDL (MySQL, MariaDB, TiDB, Oracle, CockroachDB, Db2's `ADMIN_CMD`) still commit
  your open transaction at a CREATE/ALTER/DROP/GRANT: with One transaction on,
  the hover text names the statement before you run, and a note above the results
  says when a statement committed it.
  - **Oracle** has no `BEGIN` statement: in the editor each statement commits on
    its own, so `UPDATE …` then `ROLLBACK` in a later Run undoes nothing. To group
    statements, start with `SET TRANSACTION …` (for example `SET TRANSACTION READ
    WRITE`); the statements after it stay open until your `COMMIT` or `ROLLBACK`.
  - A `COMMIT` or `ROLLBACK` with no transaction open does nothing, and the result
    says so in a notice ("No transaction was open, so COMMIT had nothing to commit"
    / "ROLLBACK had nothing to undo") that names the statement that opens one on
    that engine (`BEGIN`, `START TRANSACTION`, `BEGIN TRAN`, or Oracle's `SET
    TRANSACTION …`).
  - A tab holds a database connection of its own only while it needs one: while a
    transaction is open, or after a statement that leaves a setting on the session
    (`SET`, `USE`, Oracle's `ALTER SESSION`, a temporary table). Reads and
    autocommitted writes run on the shared pool and hold nothing, and the
    connection is let go once nothing is open on it and it holds no setting.
  - At most **20** tabs (all users together) can hold their own connection to one
    database at a time; set `FOX_EDITOR_MAX_SESSIONS_PER_DATABASE` on the server to
    change it. A Run that would need one more is refused before anything runs
    ("There are already 20 editor sessions holding a transaction or session settings
    open on this database … Nothing was run."): commit or roll back a transaction in
    another tab, or wait for one to end. Statements that open no transaction and
    change no session setting still run.
  - While a transaction is open, the status bar shows **Open transaction · *name***
    for that tab. On PostgreSQL-family engines, after a statement fails inside it,
    it reads **Transaction failed on *name* — ROLLBACK to continue**: the database
    refuses everything else until you roll back.
  - **End session** next to the badge rolls back and closes the tab's session on
    every destination (after a confirmation); the next Run starts a new one.
  - Closing a tab with an open transaction asks first ("This tab has an open
    transaction on … — closing rolls it back"). Closing, reloading or leaving the
    page releases the tab's sessions, and the server rolls back what was open. A
    session left unused is closed after 10 minutes, one holding a transaction
    after 30, rolled back.
  - If the transaction is gone — the connection broke, the server restarted, the
    page was reloaded, or the session sat idle too long — the next statement says
    so (**"Your open transaction was lost …"** or **"This tab's open transaction is
    gone …"**) and nothing after it in that Run is executed on that destination, so an
    `UPDATE` meant for the transaction never autocommits on a fresh connection.
    The badge clears; run again to start a new session.
  - Data Peek, grid row edits, Utilities and code cells' `sql` do not join the
    tab's transaction: they use their own connections, and may wait on the locks
    it holds. While a tab has a transaction open on a connection, Data Peek on that
    connection says so above the grid before you save a row.

Writes and DDL are allowed when you confirm them. **SQLite** connections are
read-write (the file is opened that way on purpose). **ClickHouse** writes run
too, and Safe mode confirms them like any other engine's; only grid row editing
is off, because ClickHouse changes rows with `ALTER TABLE … UPDATE/DELETE`
mutations rather than keyed row updates. Other dialects that cannot apply a
given write show a clear error on that connection’s result cell.

The **Runs** list (recent queries) is saved in this browser, so account
passwords are masked in it (`PASSWORD '***'`, `IDENTIFIED BY '***'`, Redis
`>***`, MongoDB `"pwd": "***"`); the tab you ran keeps your SQL as typed.

Switch back to **Compare** anytime to compare and migrate schemas.

### Ask AI

**Ask AI** in the toolbar opens a chat next to the editor. Ask for a query, or about
your tables. **Add SQL from editor** sends the selected SQL with your message, to have
it explained, fixed or improved. **Fix with AI** under a failed statement puts the
statement and its error in the message box; nothing is sent until you press **Send**.

On every other screen, **AI** in the top toolbar opens the same chat; choose the
connection it is about. A button beside what you see puts that in the message box:

| Screen | Button | What goes in the box |
| --- | --- | --- |
| Compare: summary and Migration SQL | Explain with AI | The migration or rollback script |
| Compare: a run that failed | Fix with AI | The script, each step and how it ended, the error |
| Migration history | Explain or Fix with AI | The same, for a past run |
| Health Scorecard | Explain with AI | The report |
| SQL Tracer, Top SQL | Explain with AI | The statement |
| Access: Raw SQL | Explain with AI | The account's SQL, never the password you typed |
| Access: Effective, Reports, Insight | Explain with AI | Who has which access and where it comes from, with account and role names |
| Access: grant or revoke | Explain with AI, or Help me fix this when it failed | The statement, and the error |

The button shows only where the AI may use the connection. A past run does not keep
its port, so when two saved connections fit it, there is no button. A script or
report over 50,000 characters is not sent: Fox does not cut it.

A chat is about one connection. **New chat** starts over. Chats are kept in the
server's memory only: one ends an hour after its last message, or when Fox restarts.
With SQL in the editor, an empty chat also offers **Explain**, **Fix syntax**,
**Find problems**, **Make it safer**, **Make it faster** and **Sample data**. They fill
the message box; you still press **Send**.

**Choose the AI model** under the message box. Fox starts new chats on the workspace's
default model and remembers your chosen model in this browser.
A chat stays with one company's AI, so rows you allowed for one never go to another:
start a new chat to change. Under each answer Fox shows the model, the tokens read and
written, and the seconds it took; the top of the chat shows the total.

The AI answers about databases and SQL only. After 5 other questions in 10 minutes
it makes that person wait.

**Draft a workflow.** Describe a job, such as "copy customers and their orders from
shop to warehouse, safe to run twice, and check the counts". This needs the right to
design workflows. The AI looks up the structure of the connections it may use, and
Fox checks the draft the way it checks a workflow you save. The chat then shows each step, its
connection and its SQL, and marks the steps that change data. **Open in designer** puts
it on the canvas, not saved, and lets workflows use those connections. Nothing runs
until you save it and start it. A draft starts by hand and uses only steps that read,
change, check and write records in your databases, or write a CSV file. Add a schedule,
messages, web requests, secrets or scripts yourself in the designer. A step
that converts a value with a short expression shows it. The AI is told to end a data move
with a check that fails the run when rows are missing. It is drafted like the rest, so
read it: for a big table it may compare counts only, which rows already in the target
can hide.

**What the AI can do**

| | |
| --- | --- |
| Look up table structure | By itself, on connections an admin allowed |
| Save or run a workflow | Never. It drafts one; you open, save and run it |
| Read rows | Off until an admin allows it. Then it asks you, one query at a time |
| Change or delete anything | Never. It drafts SQL; you put it in the editor and run it |
| Connect to a server, use SSH or run commands | Never. It has no such tool, and Fox leaves such text out of answers |

A draft reaches the editor only through **Insert in editor**, **Replace in editor** or
**Open in new tab**. Your permissions and Safe mode apply when you run it. AI can be
wrong, so check a draft before you use it.

**What Fox checks itself.** These checks are Fox's own code, so the AI cannot be talked
out of them:

- **Risky SQL.** Under each draft, and for SQL you send, Fox lists what could go wrong
  and what to do instead: `UPDATE` or `DELETE` with no `WHERE`, dropped tables and
  columns, long locks, changed permissions, files or other servers. It uses the rules of
  `foxschema lint`, knows no table's size and can miss a risk.
- **Passwords and keys** it recognises in your message, SQL, errors and reports become
  `***` before they leave Fox. So do values in columns named like `password` or `api_key`
  when you allow a query. Put them back before you run a draft. Fox cannot recognise
  every secret, so do not paste any.
- **Left out of answers:** terminal commands such as SSH, SQL that runs programs on the
  database server, such as `xp_cmdshell` or `COPY … TO PROGRAM`, and the AI's own
  instructions repeated word for word. The admin's activity list records each one.

**When the AI asks to read rows**, the chat shows the whole query and waits.
**Run once and send rows** runs that exact query one time and sends at most 50 rows
(300 characters a cell) to the AI it names. **Don't run**, or writing another message,
refuses it. There is no "always allow". Fox enforces this on the server, whatever the
AI says or is told by text in your data:

- Before you see a query, Fox checks it: one plain `SELECT` on tables of that
  connection's schema, with common functions only. No writes, files, network
  functions, other schemas, comments or hidden characters. The chat says when Fox
  blocked one.
- It runs on its own connection, stopped after 30 seconds where the database has a time limit.
  PostgreSQL, CockroachDB, YugabyteDB, MySQL, MariaDB and Oracle also refuse writes
  there themselves. On other engines Fox's check is the only one, and the chat says so.
- Read the query before you allow it. It can still select personal data.

For the strongest limit, give the AI a connection whose database user can only read
the tables it needs.

**What is sent.** Fox sends the AI you chose, named under the message box, your messages, the SQL and errors you add, and
the names, types, keys and indexes of the tables in that connection's schema. Rows go
only when you allow a query. Column defaults and view and routine bodies are never
sent. SQL, errors and reports can contain a value, so the panel shows them first, and you can
edit the error. For a workflow, the names and structure of the other connections the AI may use can go too. In a large schema the tables you name go first; the AI can look up
the rest.

**Turn it on** (admin): your account button at the bottom left → **App users & roles** → **AI**.

1. Under **Providers**, add at least one AI. Fox stores its key encrypted and never shows it again. The key's
   owner pays for everyone's questions, so set a spend limit there.
   - **Claude**: paste a key from the [Claude Console](https://platform.claude.com/settings/keys).
   - **Other AIs**: any that speaks the OpenAI chat API, such as OpenAI, Gemini, Mistral,
     Groq, DeepSeek, xAI, OpenRouter, or Ollama on your own machine. Pick the service,
     paste its key, press **Find models** or type their names. The model must be able
     to use tools. To change a key or address, remove the AI and add it again.
2. Turn the assistant on.
3. Under **Permissions**, tick the connections it may use, in each workspace. New connections stay off.
4. Only if you want it, turn on **Let the AI ask to read rows**.
5. Only if you want it, turn on **Let workflows send records to the AI**, for the
   [Ask AI step](workflow.md#ask-ai). No one is asked while a workflow runs.

**Providers** shows each AI with the state of its key and its models.
**Test** checks that the AI answers, takes the key and lists your models. It asks no
question, so it costs nothing. Some AIs list their models to anyone; Fox then says that
the test cannot tell whether the key is right. **Default model** sets the model selected
by default for new chats and workflow Ask AI steps. Fox never moves a chat to another
company's AI, also not when its own is not answering.

**Usage and cost** adds up messages and tokens by day (UTC), person and model, for the
last 7, 30 or 90 days and everyone on this Fox. To see a cost, type in what each model
costs for a million tokens, from the AI company's price list. Fox does not know prices or
when they change. The cost is an estimate from the prices you typed last, also for
earlier days, and leaves out models without one. The part read from the AI's cache is
known from this version on; before it, all tokens read count at the full price.

**Limits.** In any 24 hours: 100 messages for one person, 500 messages and 5,000,000
tokens for everyone. An admin can change each under **Usage and cost**. Fixed: 10
messages a minute and 2 at once for one person, 10 at once for everyone, 2 at once
on one database. When an AI stops answering, Fox pauses it for a while instead of
making everyone wait. A message sent twice by a bad network is answered once. These
limits are for people signed in to one Fox server. Against a flood from the
internet, put a proxy or a service such as Cloudflare in front of Fox.

**Activity** lists who sent a message, each
query the AI wanted, and who allowed or refused it. Fox does not record the messages
or the rows. A query that cannot be recorded does not run.

People need the rights to run queries and browse the schema. The Demo role cannot use it. Claude Opus 5.6, the default
model, needs an Anthropic account that allows 30-day data retention; choose another
model if yours does not. To reach Anthropic through your own gateway, set
`FOX_ANTHROPIC_URL` on the server.

## Utilities

Left rail **Utils** — a workspace of its own, not a SQL Editor sidebar. Pick one
saved credential at the top, then a tool:

**Maintenance**

- **Index Management** — indexes grouped by table; filter by name or minimum
  fragmentation %; fetch fragmentation in batch (`POST /schema/index-fragmentation-batch`);
  defragment one index, the selected ones or all filtered rows. Every defragment
  (a row's button too) first shows the SQL it will run — REINDEX, ALTER INDEX …
  REBUILD, OPTIMIZE TABLE … — and warns it can lock the table and take a long
  time; nothing runs until you confirm. Custom probe SQL is the
  same read-only rule as Edit table (one `SELECT`). **Db2** cannot reorg a
  single index: defrag runs `REORG INDEXES ALL FOR TABLE` plus `RUNSTATS`
  through `SYSPROC.ADMIN_CMD`, quoting names the way `SYSCAT` stores them.
  A Db2 index with no statistics yet shows **Not analysed (run RUNSTATS)**
  instead of a percentage. A table name that does not exist is reported as
  such (it used to list every index on SQL Server, or nothing elsewhere).

  **Safe Index Advisor** (same pane) is read-only analysis of the schema Fox
  already loaded, plus optional scan-count / size from fragmentation. It finds
  unused non-PK / non-unique / non-FK-backing indexes (`scanCount === 0`),
  exact-duplicate and left-prefix redundant indexes, and foreign keys with no
  supporting index — on every SQL engine except **Redshift** (SORTKEY / DISTKEY)
  and **ClickHouse** (MergeTree sorting keys), which have no B-tree indexes to
  advise. Each finding shows preview SQL and a lock-impact badge (**Online**,
  **Brief**, or **Blocking**): PostgreSQL / YugabyteDB use `CONCURRENTLY`;
  MySQL / MariaDB / TiDB prefer in-place online DDL. Nothing runs until you
  confirm. **Drop** uses Index Management's confirmed drop (`utility.index.drop`
  and **Change schema**). **Create index** needs **Change schema** and a second
  confirmation. Copy SQL is always available.
- **Clone Table** — archive a huge table as `name_1` / next free `name_N` (or a
  fixed starting number), then recreate an empty table with the original name and
  columns so apps keep working. Toggle **Keep indexes** and **Foreign keys (auto)**
  for the new table; Insert SQL or Apply. Apply stops at the first failed
  statement and is not one transaction — if it stops after rename, recover by
  renaming the archive back. Inbound FKs from other tables still point at the
  archive until you update them. Not on Redis or MongoDB: they have no tables or
  DDL, so the tool says so and Insert SQL and Apply stay off (copy keys or
  documents with Data migrate instead).
- **Rename Column** — rename a column, change its type, or both.
  Pick a table and column, then a new name and/or type (types you already use
  on this connection are suggested). Fox shows **what it touches** from the
  schema it already loaded (indexes, unique constraints, outbound foreign keys,
  triggers, functions, procedures, and views whose definition *may* mention the
  column — a text match). A **rename alone**
  is one instant `RENAME COLUMN` (or `sp_rename`), and lists the lines of each
  view, trigger, function and procedure that name the column, with the new name.
  A **type change** is **one ALTER in place** by default — `ALTER COLUMN … TYPE`,
  MySQL's `MODIFY COLUMN` restating NOT NULL, default, collation and comment, or
  on SQL Server one transaction that takes the column's indexes, keys and default
  off and puts them back (a default someone named keeps its name). Fine for small and medium tables. From about a million
  rows or 1 GB (the catalog's estimate) Fox warns that it can block writes while
  it rewrites the table. Tick **Large table mode** to do it in three
  parts instead, each with preview SQL you can **Copy** or **Run** here (Safe mode
  confirms): **add** a nullable column with no default, **copy** rows in a
  loop of batches with progress (`copied / total`) — Copy SQL is the loop,
  Run still patches one batch at a time — then **constraints, triggers and
  description** (indexes, keys, catalog comment, table triggers rewritten to
  the new name, switch-over, drop the old column). **Execute all** runs the
  steps in order against this connection (Safe mode confirms once). PostgreSQL
  refuses an in-place type change while a view uses the column: drop the view
  first and recreate it after.
  **Copy all** and **Open in editor** still send the whole script to a new tab
  against this connection only.

  CockroachDB and TiDB have no copy trigger: pause writes, or run the copy
  once more before the last part. CockroachDB commits each schema change as it
  runs, so its switch-over is two renames run **step by step**, not one
  transaction: between them no column has the final name — pause writes to the
  table while it runs. Any other step that asks for one transaction on an engine
  that cannot give it runs statement by statement too, with a note saying so. MySQL and SQL Server need both sides of a
  foreign key to have the same type — the planner refuses and names the parent
  column when they would not. Changing to a smaller type, text to a number,
  text to boolean, or another conversion that can fail or truncate is a
  **warning**: acknowledge it before Run or Execute all. The copy still stops
  on the first value that does not convert.

  **Engines:** every SQL engine Fox supports. Large-table mode is offered on
  PostgreSQL, YugabyteDB, CockroachDB, MySQL, MariaDB, TiDB, SQL Server and
  Azure SQL; the others change the column in place, within what each engine can do:
  - **Oracle** — `MODIFY`; it changes a length or precision on a table with
    data, but another kind of type needs the column empty.
  - **Db2** — `SET DATA TYPE`, then a `REORG` of the table, which Db2 needs
    before it takes writes again.
  - **SQLite** — rename only (SQLite also updates the indexes, views and
    triggers that name the column). A type change needs a table rebuild, not
    covered yet.
  - **DuckDB** — rename and type change, but not while the table has an index:
    DuckDB will not alter it. Fox names the indexes to drop first.
  - **Redshift** — rename, and making a VARCHAR longer; no other type change.
  - **ClickHouse** — rename and `MODIFY COLUMN` (a nullable column stays
    `Nullable`); not a column in the table's sorting key.

  Fox refuses a change an engine cannot make, with the reason, rather than
  showing SQL that would fail there. Also refused for now: a primary-key
  column, a column other tables’ foreign keys point at, an identity column, and
  in large-table mode a table with no primary key (the copy batches through it).
- **Drop Column** — drop a column after seeing what depends on it. PostgreSQL,
  SQL Server, Azure SQL, MySQL, MariaDB and SQLite; other engines say "not yet".

  Pick a table and a column. Fox reads the catalog and lists the keys,
  constraints, foreign keys in both directions, indexes, generated columns,
  views, triggers, functions and procedures that use it. Each says whether it is
  **certain** (the catalog records it) or **possible** (Fox found the name in its
  text), and what happens to it:
  - **Dropped** — the column's own default, checks, single-column foreign key and
    single-column indexes.
  - **Rebuilt** — an ordinary index on several columns is created again without
    this one.
  - **Needs a decision** — no script until you deal with it: a primary key, a
    foreign key from another table, a unique or check rule shared with other
    columns, a partial or expression index, a generated column, a view the
    catalog ties to the column.
  - **Read it first** — a possible match. Tick that you have read it before
    **Run** is available.

  Fox never says a column is safe to drop. It lists what it could not read
  (missing permission, encrypted code, SQL built as text), and code outside the
  database is never seen.

  **Run** scans once more, stops if anything changed, asks for confirmation in
  Safe mode, and runs all steps or none. The column's data is lost: the
  **rollback** script restores the structure, not the values. Fox never writes
  `CASCADE`. On SQLite, a column in a table-level rule needs the table rebuilt,
  which Fox does not do yet.
- **Drop Type** — drop a user-defined type: an enum, a domain, an alias type,
  a composite or object type.
  Pick a type to see **what uses it** from the schema Fox already loaded:
  columns declared with it (arrays too), other types built on it, and views,
  functions, procedures and triggers whose text *may* name it (a text match,
  with the lines). A database will not drop a type a column still uses, so the
  steps first move each such column onto a built-in type — **Its columns
  become** suggests one (`text` for a PostgreSQL enum, the base type for a
  domain or alias) and you can type another — then drop the type. The values
  stay. For an enum, **Keep the allowed values** adds a check constraint to
  each column so it still accepts only the enum's values. A column default
  written with a cast to the type is set again without it. **Copy all**,
  **Open in editor** and **Execute all** (Safe mode confirms; stops at the
  first step the database refuses) work as in Rename Column.

  Fox never writes `CASCADE`: anything that still depends on the type and that
  Fox did not see makes the database refuse the drop and name it, rather than
  dropping it too. Views and routines that use the type are listed but not
  changed — drop or edit them first.

  **Engines:** PostgreSQL, YugabyteDB, CockroachDB (enums and domains; a
  composite type no column uses), SQL Server and Azure SQL (alias types; each
  column is changed the way Rename Column does it, with its indexes and default
  taken off and put back), DuckDB (enums; not while the table has an index). On
  **Oracle** and **Db2** Fox drops a type no column uses; a column of an object,
  structured or distinct type — or a PostgreSQL composite — has no in-place
  change to a built-in type, so the plan refuses and names it.

  Not covered: SQL Server **table types** and **CLR types** (Fox does not read
  them yet). MySQL, MariaDB and TiDB `ENUM` / `SET`, and ClickHouse `Enum`,
  `Tuple` and `Nested`, are written on the column itself, not as a named type:
  there is nothing to drop — change the column with **Rename Column**. SQLite
  and Redshift have no user-defined types. Refused
  everywhere: a type another type is built on, a function or procedure that
  takes the type as a parameter (the database would refuse the drop only after
  the columns had changed), a column with a foreign key, and a replacement too
  short for the longest enum value.
- **Backup & Restore** — Fox Schema writes the backup and restore commands
  for this connection. The amber banner says *where* they run, because that is
  what the folder means:
  - **Your machine** (`pg_dump`, `mysqldump`, `sqlite3`, SqlPackage, `mongodump`,
    `redis-cli --rdb`) — the file is written where you paste and run the command.
  - **Database server** (SQL Server `BACKUP DATABASE`, Oracle Data Pump, Db2,
    ClickHouse, CockroachDB, DuckDB `EXPORT DATABASE`) — the folder is a path,
    DIRECTORY object, or allowed disk *on that server*. DuckDB runs inside Fox's
    own server and may only write inside its backups folder
    (`FOX_DUCKDB_BACKUP_DIR`, `./backups` by default), which Fox creates the
    first time a backup runs.
  - **Cloud** (Redshift snapshots) — there is no file to place.

  Commands never contain the password (the notes say how the tool asks for it).
  Folder, format, scope, compression, and “only this schema” can be **Save as my
  default for** that engine (`GET` / `PUT /api/backup-settings`, per signed-in
  user). Table filters and the generated file name are not saved. SQL commands
  (SQL Server, CockroachDB, ClickHouse, DuckDB) offer **Open in SQL Editor**;
  shell tools you copy. Names with spaces are quoted so a pasted command does
  not split.

  Where the backup is SQL the database server runs (SQL Server, CockroachDB,
  ClickHouse, DuckDB), **Run backup now** runs it on this connection after a
  confirmation that names the file and the connection. It needs **Change
  schema** (`editor.ddl`), because the server treats BACKUP as a schema change.
  Where the server records its backups (SQL Server's `msdb`, Db2's
  `DB_HISTORY`, ClickHouse's `system.backups`), **List backups on this server**
  shows them newest first; **Restore this** points the restore command at that
  backup, and **Restore the newest instead** puts it back. A restore is never
  run from here: it replaces a database, so it stays a command you open in the
  SQL Editor and run yourself.

**Insights** (estimated where the engine has no physical figure)

- **Connection Pool**, **User Connections**, **System Info**, **Table & Index Size**.
  DuckDB reports worker threads, buffer memory, and database-file blocks (no
  per-table bytes — row counts are estimates). SQLite / DuckDB have no server pool
  or multi-user sessions. Each card shows only what its label says: MySQL,
  MariaDB and TiDB report no host CPU or RAM, so those cards stay empty and the
  InnoDB buffer pool (or TiDB's memory limit) is listed below them by name.
  **Available** is the headroom under `max_connections`; TiDB counts its own
  `PROCESSLIST` and shows no limit when `max_connections` is 0. CockroachDB
  sessions and pool counts come from `crdb_internal.cluster_sessions`
  (`pg_stat_activity` is always empty there).

  **User Connections** groups lock waits into an expandable **blocker → blocked**
  tree (root blocker, wait time, lock mode, object, both queries). Filter
  **All / Active / Blocking / Idle in transaction** (idle in transaction is
  detected on the PostgreSQL family, CockroachDB, MySQL / MariaDB / TiDB and
  SQL Server). **Live** auto-refresh is
  off, 5 s, 15 s, or 30 s — it pauses while a Cancel / Kill confirmation is
  open. Cancel and kill still need **DBA control** (`utility.dba.control`).
- **Table Health & Stats** — dead tuples, bloat, stale statistics, and safe
  `ANALYZE` / `VACUUM` / `OPTIMIZE` (maintenance also needs **DBA control**).
- **Health Scorecard** — one 0–100 DBA audit from pool saturation, blocking
  locks, idle-in-transaction sessions, table bloat, unused indexes, and five
  early warnings (below). Checks
  the engine cannot answer are **skipped**, not failed — and not counted: the
  score is over the checks that ran (“72 / 100 over 3 of 10 checks”) and the
  skipped ones are named. If none ran there is no score. Warnings alone never
  bring the score below 50; only a critical finding does. Dead-tuple bloat is
  scored on PostgreSQL / YugabyteDB only. Export Markdown, JSON,
  or HTML. Reports never include host, port, URL, or credentials.
  The early warnings are limits a database reaches without complaining first:

  | Check | Finds | Warning / critical | Engines |
  | --- | --- | --- | --- |
  | IDs running out | Identity, auto-increment and sequence counters close to the largest number their column holds. On PostgreSQL and YugabyteDB, also a foreign key column too small for the IDs it points at | 70% / 90% used | PostgreSQL, YugabyteDB, MySQL, MariaDB, TiDB, SQL Server, Azure SQL, Oracle, Db2 |
  | Transaction ID limit | Databases autovacuum is not keeping up with; at the limit PostgreSQL refuses writes | 40% / 75% of the limit | PostgreSQL |
  | Recent full backup | The last full backup the server recorded | over 7 / over 30 days, or none | SQL Server, Oracle (RMAN), Db2 |
  | Unfinished indexes and constraints | Invalid, unusable or disabled indexes; constraints disabled or never validated; Db2 tables waiting for an integrity check | warning only | PostgreSQL, YugabyteDB, CockroachDB, MySQL, SQL Server, Azure SQL, Oracle, Db2 |
  | Tables without a primary key | Tables whose rows cannot be told apart | warning only | All of the above, SQLite, DuckDB |

  They look at the connection's schema; the transaction ID limit covers the
  whole server. A check the account may not read is skipped, with the
  database's message. MySQL refreshes its auto-increment figures once a day by
  default, so they can be a day old.
- **Server Config & Drift** (`POST /schema/server-config`) — live server
  parameters (up to 2,000), grouped (Memory, Connections, WAL, Security & TLS,
  …). Names and values that look like secrets are `[REDACTED]` on the server.
  Filter non-default and pending-restart. Defaults: PostgreSQL family from
  `boot_val` (read with units, so CockroachDB's `0` ms equals `0s`), MariaDB
  and TiDB from their catalogs, MySQL from `variables_info` (MySQL names the
  compiled default only for unchanged variables). **Compare** two saved
  connections side by side (same or different engines) and export the diff;
  the same value in another unit spelling is identical, and settings that
  belong to the connection rather than the server (`search_path`, session id,
  GTID sets) are marked **Connection-specific** and not counted as drift. PostgreSQL /
  YugabyteDB / CockroachDB, MySQL / MariaDB / TiDB, SQL Server / Azure SQL,
  Oracle, Db2, ClickHouse, and SQLite (a fixed list of read-only `PRAGMA`s).
  Not DuckDB, Redshift, Redis, or MongoDB.
- **Top-SQL Profiler** (`POST /schema/top-sql`) — historical query digests
  from the engine (slowest / most frequent). Needs **SQL Tracer**
  (`utility.trace`), same as SQL Tracer, because digests can show other
  people's SQL. Sort by total time, mean time, calls, or rows; at most 100
  rows (50 by default). Text is masked the same way as a trace. PostgreSQL /
  YugabyteDB (`pg_stat_statements` — enable the extension if the hint says
  so), MySQL / MariaDB (`performance_schema` digest table), TiDB (statement
  summary), SQL Server / Azure SQL (`sys.dm_exec_query_stats`), Oracle
  (`V$SQLSTATS`), Db2 (`MON_GET_PKG_CACHE_STMT`), ClickHouse
  (`system.query_log`). Not SQLite / DuckDB (use SQL Tracer Fox activity),
  CockroachDB, Redshift, Redis, or MongoDB.
- **SQL Tracer** — watch the statements on this connection. Needs **SQL Tracer**
  (`utility.trace`; Owner and Admin by default), because a trace shows other
  people's SQL. Two modes:
  - **Fox activity** — each statement anyone runs on this saved connection from
    Fox (the SQL Editor), as it finishes, with its time, rows and any error.
    Works on every engine.
  - **Live** — the engine's own session list, read about once a second: a
    statement shows while it runs, from any client. Only where User Connections
    works (not SQLite or DuckDB).

  Passwords, keys and tokens in the text are masked (`'***'`) on the server
  before anything reaches the screen, and long statements are cut at 8,000
  characters. A trace stops itself after 15 minutes or 10,000 statements, when
  you press **Stop**, or when you leave the screen; one person runs at most
  three at once, one per connection. Nothing is written to disk or to the log.
  Click a row for the full text and **Open in editor**.

**Access**

- **DB users & grants** — same catalog as the Access workspace
  (`POST /schema/db-access`). GRANT / REVOKE still needs **Grant privileges**.

**Files**

- **Query files** — import **CSV/TSV** (comma, tab, semicolon, pipe, or custom),
  **JSON** (array or NDJSON), or **fixed-width text** (column start/length offsets).
  **Destination** choices:
  - **New temp SQLite workspace** (default) — short-lived `Files: …` credential;
    add more files later so several tables share one temp DB.
  - **Import into saved credential** — create a table on a saved server using
    chunked multi-row `INSERT` bulk loads.
  Large pastes/files upload in **chunks** (disk-backed session). List workspace
  tables, click one to load a sample SELECT in the Editor, delete one workspace,
  or clear all. **Replace previous file imports** (off by default) deletes earlier
  `Files:` workspaces when you create a new one; **Replace table if it exists**
  applies when adding to a workspace or credential. Temp DBs expire after about
  24 hours. **Insert SQL** from Clone Table / the table blueprint writes into the
  Editor tab even if the Editor is not on screen.

## Workflow

Optional workspace for scheduled and triggered jobs (SQL, HTTP, files, email/SMS)
beside Compare and the SQL Editor. The designer lives in the Fox Schema UI;
the engine is started by the Fox Schema server and runs the jobs in a sandboxed
child process.

Open **Workflow** from the activity rail or the command palette. Home →
**Services** still reports the engine. Accounts without `workflow.access` are
sent Home.

Developer / ops runbook: [workflow.md](workflow.md). Env vars:
[DEPLOYMENT.md](DEPLOYMENT.md#workflow-engine).

1. `npm run dev` and production installs start the API with the in-process
   engine (sharing `APP_ENCRYPTION_KEY` unless `FOXFLOW_ENCRYPTION_KEY` is set
   separately). Home → **Services** shows whether it started.
2. Open **Workflow** on the activity rail (or from the Home **Workflow** card).
3. **Engine** tab: health should read `engine ready`. New installs default to
   **Enabled**. **Enable** takes effect immediately (no extra Save). **Drain**
   and **Disable** ask once, then persist immediately: Drain finishes in-flight
   work and refuses new runs; Disable refuses new runs until you Enable again.
4. **Add samples** (Designer toolbar or the **Workflows** list) installs the
   built-in starters (25 as of 0.3.45) you can **Test run** once the engine is
   Enabled. Hello / Orders / Regions / SQL CRUD, the four DBA audits, and the
   ELT / file-source / cross-dialect samples need nothing extra (SQLite steps
   with no credential share one in-memory database for the run). API and
   PostgreSQL samples need the internet and/or a Postgres connection — see
   [workflow.md](workflow.md#local-development). Filter the Workflows list with
   the category chips (**All**, **DBA & SQL**, **Samples**, **Scheduled /
   Webhook**) or run any workflow in 1 click from the list. Re-clicking **Add
   samples** refreshes those same ids in place.
5. **Designer**: drop a trigger (Manual, Schedule, Webhook, Parent Workflow) and
   pipes. Switching to Compare, Utils, or another rail item and back keeps the
   loaded graph and unsaved edits; reloading the page does not. Besides SQL
   query / SQL write, the palette includes **DB watermark
   poll**, **SQL lookup**, **Sort & Top-N**, **Switch router**, **Write JSON
   file**, **Send chat alert**, **Schema compare**, and **Capture snapshot**.
   Picking a saved connection on a SQL pipe **links** it — Fox Schema records
   the grant; the pipe never holds a password. A saved connection belongs to
   **this workspace**. Saving or running a workflow that names another
   workspace's connection is refused (403) — the engine is install-wide, so
   this check is what keeps A's password out of B. **Schema compare** also
   refuses two connections from different workspaces. Full catalog:
   [workflow.md](workflow.md#built-in-pipes).
6. **Run** from the designer, or let a schedule or webhook fire. **Runs** lists
   history. A live run can be **cancelled**. A run paused on **Ask a person**
   shows the question there: **Send answer** continues it, **Resume** without
   an answer retries the gate. Steering reads the run's snapshot, so a run that
   already used a foreign connection cannot be cancelled or answered from this
   workspace either. **Variables** and **Credentials** are per-engine; linked
   Fox Schema connections show up as `foxschema-…` credentials (created by
   picking the connection on a SQL pipe, not by typing a password here).
7. **Troubleshoot a run** in **Runs**: filter by **Workflow** and **Status**
   (pick *failed*); the **Error** column shows why each run failed. Click a run
   for its failure summary, timeline (the failing pipe in red) and event log.
   Tick **Errors and warnings only** to see just the failure trail, expand a
   row (▸) for its data or row sample, and **Download** the log as `.log` text
   or `.json` to keep or send.
8. **A workflow's log**: in **Workflows**, click a row's **Log** button (or its
   *Last run* status). It shows that workflow's runs newest first, with its
   success rate, median time and last failure. The newest failure opens on its
   own: **What failed** names the step, **What to check** lists likely causes
   for that error (unreachable host, refused credentials, missing table or
   column, duplicate key, timeout, collided writes, API errors, …), and the
   **Error trail** shows how the failure spread. Tick **All events** for the
   full log, or download it.

Permissions (multi-user): **Open Workflow** to see the pane; **Design** to edit;
**Run** to start, cancel, and answer a paused job; **Workflow admin** for the
Engine tab. Viewers can open Workflow and read runs without seeing Designer
chrome.

## Access control

On a multi-user install, **Profile → App users & roles** assigns Fox Schema
**account** roles (`demo` / `viewer` / `editor` / `owner` / `admin`) and permission keys —
that is **app** access, not GRANT on a connected database. What you may do to
saved connections and schema in the current workspace also follows your
**workspace** role there ([Workspaces](#workspaces)). Code cells, Git,
workflow, creating workspaces, **Install drivers**, **Save and change**
(`app.write`) and **Manage own account** stay on the account role: owning a
workspace does not grant them. **Admins: One / Several**, **Members can create
workspaces** and **Workspace owners can invite new people** sit on the same
panel. **Workspaces** (the tab) lists every workspace; an admin opens one only
by joining.

The **Demo** role is the published-demo role: it browses, compares and runs
`SELECT` queries, and cannot save connections, secrets, scripts, run migrations
or modify its own profile (`app.write`, `account.self`, `schema.migrate` and
`schema.migrate.force` are hard-blocked for `demo` even in **App users & roles**).
Demo accounts automatically join public shared workspaces (capped at `viewer`),
see **only Credential Name and Dialect** on saved connections, and cannot list
other workspace members or browse server directories. How to publish a demo is
in [DEPLOYMENT.md](DEPLOYMENT.md#publishing-a-demo).

### What a Fox role stops, and what it cannot

Before the SQL editor runs a statement, Fox works out what kind it is. A read,
a data change (`editor.dml`), a schema change (`editor.ddl`) and a privilege
change (`editor.grant`) each need their permission, and the server checks the
same before anything reaches the database. A statement Fox cannot prove is a
read counts as a schema change. Fox reads MySQL's executable comments
(`/*! … */`) as code, as MySQL does.

Some functions act outside the rows a `SELECT` reads, so a `SELECT` that calls
one needs **Change schema**, as `CALL` / `EXEC` / `DO` do. Viewer and Demo
accounts cannot run these. Fox recognizes them by name per engine, including
schema-qualified and quoted names. Examples:
- PostgreSQL family: `pg_terminate_backend`, `pg_read_file`, `lo_export`,
  `dblink`, `set_config`, `nextval` / `setval`, and functions that run SQL from
  a string (`query_to_xml`, `ts_stat`, `crosstab`).
- SQL Server: `OPENROWSET`, `OPENQUERY`, `OPENDATASOURCE`, `xp_*`.
- Oracle and Db2: `UTL_*` packages and the `DBMS_*` packages that act (not
  `DBMS_METADATA`, `DBMS_XPLAN`), and Db2 `ADMIN_CMD`.
- MySQL `LOAD_FILE`; ClickHouse `url()`, `file()`, `s3()`, `remote()`,
  `executable()`; DuckDB `read_csv`, `read_text`, `FROM 'file.csv'`.

Bulk loads and exports through a server file or a program also need **Change
schema** on top of **Change data**: `COPY … PROGRAM`, `COPY … FROM / TO
'<file>'`, `LOAD DATA [LOCAL] INFILE`, any `LOAD …`, and Redshift `UNLOAD`.
`COPY … FROM STDIN` / `TO STDOUT` stay plain data changes.

A Viewer's or Demo account's statements also run in a **read-only session** on
PostgreSQL, CockroachDB, YugabyteDB, MySQL, MariaDB and Oracle, so the database
itself refuses a write that Fox cannot see. This covers code cells as well as
the editor. Other engines have no read-only session Fox can switch on and off.

What Fox still cannot see is what a **user-defined function** does inside. A
read-only session stops its writes on the engines above, but not its other side
effects. So a `viewer` is read-only only as far as the connection's database
account allows. **To make a connection truly read-only, save it with a database
account that has only read privileges.** Fox roles sit on top of database
privileges; they do not replace them.

**Database** users and privileges have two entry points that share one catalog
API (`POST /schema/db-access`):

- **Access** workspace (needs any `access.*` tab permission, including
  **Open Access**).
- **Utils → DB users & grants** (needs **Use utilities**).

Either family may load the catalog. Running GRANT / REVOKE still needs
**Grant privileges** (`editor.grant`). The script runs statement by statement
and **stops at the first failure** — later steps assume earlier ones (USAGE ON
SCHEMA before ON ALL TABLES). Statements before the failure stay applied;
nothing is wrapped in a transaction. SQLite / DuckDB have no GRANT catalog.
On ClickHouse, updating and deleting rows are the privileges `ALTER UPDATE` and
`ALTER DELETE`; **Alter objects** does not include them.

**Who can access this object?** and **Effective** count every way in: a direct grant, a
role, a grant on the schema or the whole database, what everyone holds through `PUBLIC`,
and superusers, who need no grant. A `DENY` on a schema (SQL Server) beats a grant on a
table in it. A grant on one column is listed as that column, not as the table.

TiDB 8.5.0 accepts a grant on a column and then still refuses the read; Fox warns about
it. Redshift refuses to drop a user who still holds a grant: revoke those first.

The Access workspace opens on **Permissions** (a principal list). Pick a user
or role, then **Account** / **Grants** / **Effective**:

- **Account** — identity, membership, add / drop. **Open in editor** sends the
  statement to a new editor tab on this connection with `<password>` still in it
  and a comment to replace it: a password typed in the form is not carried into
  the editor, which saves its tabs in this browser.
- **Grants** — one view: an object × privilege grid that opens on what that
  principal **holds now** (EXECUTE on procedures and functions included), a line
  under it listing what it also holds that the grid cannot show, and the
  database- and schema-wide grants to edit those. A new tick is GRANT; clearing a held box is REVOKE. Boxes that
  already match the catalog do not appear in the SQL. Privileges the grid cannot
  show (CONNECT on the database, USAGE on a schema, DENY, unknown verbs) are
  never touched — ticking SELECT on one table does not revoke the rest of the
  role. When a catalog row or a grant is missing a schema (MySQL by-name
  grants), the grid still matches on the object name.
- **Effective** — what they can actually do, including privileges inherited
  through roles.

**Users** is CREATE / ALTER / DROP USER and ROLE. **Diff** is a separate tab:
you write a desired grant set, load the live catalog, and copy reconciliation
SQL (including DENY gaps). Fox Schema never applies Diff SQL from that screen.

What the catalog shows:

- **Roles and groups** are listed apart from users on every engine that has
  them — MySQL, MariaDB and TiDB roles included — with who belongs to each.
  Every screen reads membership from one reconciled answer, so the list and
  the detail pane agree.
- **Allow-all accounts** carry an `allow-all` or `superuser` tag: a superuser
  (Postgres `rolsuper`, SQL Server `sysadmin`), every privilege on the whole
  server (`ON *.*`), or control of the whole database (SQL Server `db_owner`).
  Inherited through a role counts, and the banner says which role. Type
  `allow-all` or `superuser` in the filter to list only those.
- A **complete privilege set** on one object is one `ALL PRIVILEGES` row, which
  expands to the individual privileges and has **Revoke all**. `grantable`
  marks a privilege held WITH GRANT OPTION.

Granting:

- **Membership of a role** offers the listed roles and groups the principal is
  not yet in; **Other…** still takes a typed name.
- **All privileges (allow-all)** grants the engine's widest form — `*.*` or a
  whole database on the MySQL family and ClickHouse, a database or schema on
  Postgres (which reads no table; server-wide there is superuser), `CONTROL` on
  SQL Server, `ALL PRIVILEGES` on Oracle, `DBADM` on Db2. It states what it
  confers, and Run stays disabled until the principal's name is typed.
- **Add user / Add role** can put the new account in existing roles. On MySQL
  and TiDB it also emits `SET DEFAULT ROLE ALL`, and on MariaDB
  `SET DEFAULT ROLE`, because a granted role is otherwise inactive at login.

## Snapshots (schema history)

Left rail **Snapshots**. This tracks versions of **one** database (not a second
live connection). It is not the same list as **Applies** (migration runs) at the
bottom of the rail.

1. Pick a saved credential and **Take first snapshot** (or snapshot again after a
   live change). Applying a Compare migration also records a version.
2. The **graph** stays on screen while it reloads; use **Graph** to hide it.
3. **Original** and **Target** work like Compare: Original is a version; Target is
   the live database or another version. Changing the pickers does not hide the
   graph.
4. **Compare versions** is a preview. Nothing writes the live database until you
   press **Update** / **Revert**.
5. **Revert** always runs against the **live** database this history was captured
   from, snapshots first, and **appends** a new version (it never rewrites the
   version you picked). Tick objects, or **Select all**. Nothing ticked means
   nothing runs. A plan that would destroy data needs an extra confirmation; a
   **blocked** plan is refused. The button says **Update** when the plan only
   adds (the database has fallen behind) and **Revert** when it rolls back.
   Drops run in dependency order: a foreign key on a table that stays is dropped
   before the table it points at, a trigger before the function it calls, and a
   type or sequence only after the columns that used it are gone. If a revert
   fails, or is refused because the schema changed since the last snapshot, the
   reason stays in the dialog until you dismiss it. On engines whose DDL commits
   as it runs (Oracle, the MySQL family), the message says how many steps were
   already applied: snapshot, review the diff, and revert again from there.

   Versions taken before December 2026 can show a few columns as changed once
   against the live database: SQLite expression defaults (now read back with
   their parentheses) and UNIQUE constraints, and Oracle `CHAR`-length,
   `NVARCHAR2` and `BY DEFAULT` identity columns (now read exactly as
   declared). Take a new snapshot to clear it.
6. **Force migrate…** applies a stored version to a **different** database. It
   picks its own version and target (not whatever the graph is showing). You must
   confirm “this is not the history’s database”; if the plan destroys data you
   also confirm that. Those two acknowledgements are separate — agreeing to data
   loss is not agreeing to target another database.

View / routine / trigger “sameness” uses the **same rules as Compare**
(`normalizeDefinitionText` in `@foxschema/sql`): whitespace and a trailing `;`
are formatting; keyword and identifier case is folded; this history’s schema
qualifier is ignored (`app.orders` = `orders`); **string-literal case is kept**.
The definition Lokee stores is still the captured text — revert builds DDL from
it. After upgrading, the first capture of an existing history may record **one
extra version** for objects whose hash changed under the new rule; later versions
appear only for real changes.

SQLite and DuckDB file credentials can be picked from a Browse dialog on the
machine running Fox Schema.

## Drift alerts

Left rail **Drift**. A *monitor* compares one database with a baseline on a
schedule, and alerts you when its schema changed: a hotfix made by hand, a
migration that ran on staging only, a dropped index.

**Create one.** Press **New monitor** and choose:

- **Watch this database**: a saved connection, and a schema if it is not the
  connection's own. Checks run with nobody at the keyboard, so if the connection
  needs a password, save the password with it.
- **Compare it with**: **The schema now** (Fox takes a snapshot when you save),
  **A snapshot** you already have, or **Another database**, for example staging
  against production. Both must be engines Compare can compare.
- **Check**: every 15 minutes, hour or 6 hours, or daily, on weekdays or weekly
  at a time you choose. Times are in the time zone of the browser that created
  the monitor.
- **Email**: up to 10 addresses. Leave it empty to see alerts in Fox only.

Fox checks a new monitor at once, so one that cannot work says so right away.

**What you are told, and when**

| The check finds | What happens |
|---|---|
| Nothing changed | Nothing. The monitor shows **No drift** |
| A change | One alert that names each object, with **See the diff** |
| The same change as last time | Nothing. It was reported; the monitor stays on **Drift** |
| A further change | A new alert. Changes reported before are listed apart |
| A change undone, then made again | A new alert |
| It could not check | **Check failed** with the reason, at once. Fox tries again within 5 minutes, and sends one email if that fails too |

A failed check is never shown as "No drift". Failed includes a connection that
was deleted, a database file that is gone, a snapshot that no longer exists, a
schema where Fox can read no objects, and a view or routine whose text the
account may no longer read.

Open an alert to see the objects and their diff as they were when Fox looked,
even if the database has changed since. **Original** is the watched database,
**Target** is the baseline. Fox keeps the newest 50 alerts of each monitor.

**When a change was intended**, press **Accept as baseline**. If the schema
changed again after the last alert, nothing is accepted: you get an alert for the
new change first. A monitor that compares with another database has no such
button; it goes quiet when the two match.

**Before you rely on it**

- Checks run only while Fox is running. One that was missed runs once at the next
  start.
- Email needs this Fox's own mail server, and the link in it needs the public
  URL. An admin sets both under **App users & roles → Sign-in**. An alert that
  could not be sent says why, and is sent again at the next check while the
  change is still there.
- Database users and roles are not checked, only schema objects.
- When you restore a SQLite file from a backup, also delete the `-wal` and `-shm`
  files beside it. Otherwise SQLite applies the old changes to the restored file.

Monitors and alerts belong to the workspace. Seeing them takes permission to
compare (`schema.compare`); creating, changing, checking or accepting takes
**Manage drift alerts** (`schema.monitor`), which editors and owners have.

## Applies (migration runs)

Bottom of the left rail, **Applies**. Every Schema Compare migration you apply is
recorded — status, target, the exact script, the pre-migration snapshot, and
per-object results. Search by connection or script text, filter by status
(Success, Partial, Failed, Rolled back, Running), open a run's script in the
SQL Editor, or delete selected runs. No passwords are stored. Data migrate has
its own history in the Editor. A migration run from Git also shows the commit it
applied; **Git** in the header opens the branch view described in
[Commit the migration to Git first](#commit-the-migration-to-git-first).

## Send feedback

The **bug button** at the top right, beside **?**, opens a form for a problem, an
idea or a question. **Report a bug or send feedback** on the profile menu (the
avatar at the foot of the left rail) opens the same form.

Choose **Something is wrong**, **An idea** or **A question**, give it a title and
the details, then **Send**. It goes by email to the Fox team at
contact@foxschema.com. Your account's email is filled in so we can answer; clear
it to send none.

**Include app details** adds the Fox Schema version, your browser, the workspace
you were in and the engines your saved connections use (`postgres`, `oracle`,
never a host, database or connection name); the form lists exactly those lines,
and you can untick them. A line that looks like it carries a password
(`postgres://user:secret@…`, `PASSWORD '…'`) is flagged before you send.

If Fox cannot send it, the form keeps what you wrote and offers **Open in your
email app**, with the message filled in. A shared demo login always sends that
way.

**Post on GitHub** opens a new public issue on
[tedious-code/foxSchema](https://github.com/tedious-code/foxSchema/issues)
instead, filled in with the same text, for you to review and submit with your
GitHub account. A description too long for a link opens with its start, and the
form says so, so you can paste the rest there.

## Troubleshooting

**UI looks disconnected / API returns 403 "This origin is not allowed".** In
`npm run dev`, Vite binds every address and prints a **Network:** URL. Dev
allows Origins on this machine's own literal IPs at ports **5173**, **5199**,
**3210**, and **3211** — not an arbitrary hostname (DNS rebinding). Opening
`http://<this-machine-ip>:5173` works; `http://evil.com:5173` does not. In
production, UI and API share one origin; for a split hostname set
`FOX_ALLOWED_ORIGINS`. See [DEPLOYMENT.md](DEPLOYMENT.md#origin-policy).

**"Connection failed" / timeout.** Check host, port, and that the database accepts
connections from where Fox Schema runs (in Docker, `localhost` means *inside the container* —
use the host's IP or a service name, not `localhost`, to reach a DB on your machine).

**Port already in use (CLI).** Default is **3210**. If another app owns it,
`foxschema open` moves to the next free port (unless you passed `--port`).
Or stop Fox (`foxschema stop`) / free the port, then run `foxschema` again.

**Is the backend still running?** Closing the browser does **not** stop the
server. Check with `foxschema doctor` (shows **ui lock pid** and whether
http://localhost:3210 is up). In **Activity Monitor** / **Task Manager**, look
for process title **`foxschema`** (or `node` with `ui-server` in the command
line). Stop it with `foxschema stop`.

**Port already in use (Docker).** Change `PORT` in `.env` and restart
(`docker compose -f docker-compose.app.yml up -d`).

**"driver not installed" for a database type.** The credential form, the SQL
editor's schema browser and a failed run all offer **Install driver**. Installing
runs npm on the server, so it needs the **Install drivers** permission (admins by
default); without it the banner gives the command to run instead. Some drivers are
optional/platform-specific (notably IBM Db2 / `ibm_db`). Prefer:

```bash
foxschema drivers install db2
foxschema stop && foxschema
foxschema doctor
```

In a monorepo checkout you can also run
`npm install ibm_db@4.1.0 --foreground-scripts -w @foxschema/db`
(install into **@foxschema/db**, not only `@foxschema/web` — that is where the
driver is loaded from).
Install scripts **must** run (do not set `ignore-scripts`) so the IBM clidriver
downloads. On **linux/arm64**, `ibm_db` has no build — use Docker
`5nickels/foxschema:latest` (linux/amd64). See [DEPLOYMENT.md](DEPLOYMENT.md#database-drivers).

**"Cannot reach the key that protects saved passwords".** The keychain is locked, or the
data folder came from another computer or account. Fox does not start with a new key,
because that would make your saved passwords unreadable. Unlock the keychain, or set
`FOXSCHEMA_KEY` to the key. `foxschema doctor` says where the key should be, and the message
says how to start over.

**Saved passwords stopped working.** The encryption key changed. For the CLI, keep the
same data directory and computer account; for Docker, restore the original `APP_ENCRYPTION_KEY` / volume, or
re-enter the passwords.

**Desktop shortcut does nothing / browser does not open.** Run `foxschema doctor`, then
`foxschema` from a terminal. Re-create the shortcut with `foxschema shortcut`.

**Lost my saved connections/history after a restart (Docker).** The app data lives on
the `/data` volume — make sure you didn't remove it (`docker compose down -v` deletes
volumes). See [DEPLOYMENT.md](DEPLOYMENT.md).

**Saved connections disappeared after a switch.** They belong to the
**workspace** you were in. Click the workspace button under the Fox mark and
switch back; each workspace has its own connections, snapshots and runs. SQL
editor tabs follow that workspace too (they are stored in this browser).

**Signed out while the UI was open.** A session unused for **8 hours** ends,
whatever its 7-day expiry (`FOX_SESSION_IDLE_HOURS`; `0` turns the idle limit
off). From the profile menu, **Sign out other sessions** ends every session
except this one — useful if you left a browser open elsewhere.

**Workflow engine down / Run refused.** Home → **Services** shows whether the
engine is Running, Disabled, Draining, Not configured (set `FOXFLOW_ENCRYPTION_KEY` on the API) or
Unreachable (the key is set but the engine did not start). Check **Workflow →
Engine** health too. New installs default to **Enabled**; Enable takes effect
immediately.
Saved connections need an explicit grant (pick the connection on a SQL pipe). A
403 on save or run usually means the workflow names a connection from another
workspace. An HTTP pipe or **Send chat alert** that fails with “not a public
address” is the SSRF guard: it will not call loopback, cloud metadata, or
private LAN unless you set `FOXFLOW_ALLOW_PRIVATE_HTTP=true` (loopback and
metadata stay blocked). **Schema compare** / **Capture snapshot** only run
inside Fox Schema (they need the host bridge). See [workflow.md](workflow.md).

**“Your open transaction was lost” / “This tab's open transaction is gone”.**
The tab's dedicated connection broke, the server restarted, the page was
reloaded, or the session sat idle too long (10 minutes unused, 30 with a
transaction open — `FOX_EDITOR_SESSION_IDLE_MS` /
`FOX_EDITOR_TRANSACTION_IDLE_MS`). Nothing after that statement ran, so an
`UPDATE` meant for the transaction never autocommits on a fresh connection.
Run again to start a new session.

**“There are already 20 editor sessions holding a transaction or session
settings open on this database.”** At most 20 tabs (all users together) can
hold their own connection to one database (`FOX_EDITOR_MAX_SESSIONS_PER_DATABASE`).
Commit or roll back a transaction in another tab. Reads and autocommitted
writes still run.

**“This batch can't run as one transaction.”** A statement in the Run would
commit mid-batch (DDL on MySQL / MariaDB / TiDB / Oracle / CockroachDB, Db2
`ADMIN_CMD`, `SET autocommit`), or the batch already has its own BEGIN / COMMIT
/ ROLLBACK. Turn **One transaction** off, or run that statement on its own.
T-SQL `IF` / `WHILE` … `BEGIN` … `END` is not treated as your own transaction.
The status bar already says **1-Tx off (…)** before you run.

**“Use a saved connection: entering connection details here needs the right to
add connections.”** A Viewer, Demo, or anyone who cannot save connections in
this workspace cannot send host/port details inline (compare, execute, migrate,
history). Pick a saved connection instead.

**Run stopped with HTTP 429.** The editor sends up to 25 statements per request
and allows 120 SQL requests a minute per user. Results before the refused
batch stay; the run names the statement that was refused. Wait a minute, or
run fewer Destinations at once.

**Stop says the statement may still finish.** Fox can ask PostgreSQL, YugabyteDB,
CockroachDB, Redshift, MySQL, MariaDB, TiDB and Oracle to cancel. On SQL Server,
Azure SQL, SQLite, DuckDB, ClickHouse, Redis, MongoDB and Db2 it only stops
waiting. Check the database if a write must not complete.

**Python cell will not run.** `-- @py` needs Web Workers and, on a production
install, `FOX_PYODIDE_CDN=1` so the page may load the pinned Pyodide WASM. The
first run can take up to 30 seconds. Python has no `sql` bridge and does not
receive secret variables.

**Top-SQL Profiler empty / “not available”.** On PostgreSQL / YugabyteDB enable
`pg_stat_statements` (`shared_preload_libraries` and `CREATE EXTENSION`). On
MySQL / MariaDB the account needs `performance_schema` digest access, and
`performance_schema` must be ON — it is OFF by default on MariaDB; the hint
says so and names the `[mysqld]` setting (it needs a restart). SQLite,
DuckDB, CockroachDB, and Redshift have no digest view — use **SQL Tracer**
(Fox activity) instead.

**Safe Index Advisor has nothing for this engine.** Redshift and ClickHouse do
not use B-tree indexes (SORTKEY / MergeTree). Other SQL engines list unused,
duplicate, and unindexed-FK findings from the loaded schema.

**Sign-in buttons vanished.** They stay on the page once the providers list has
loaded, including through a brief network error. Installs that used the Fox
sign-in service (Google and GitHub through foxschema.com) lost those two buttons
when it was removed: use **Continue with Google, GitHub or Microsoft** on the sign-in page instead.
A first visit with an empty cache still waits on `GET /api/auth/sso/providers`;
if that never succeeds, check Access control → Sign-in (or `SSO_*`).

Still stuck? Open a GitHub issue with what you did and the error you saw.
