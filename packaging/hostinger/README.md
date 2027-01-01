# The public demo on a Hostinger website slot

A small Node.js app that runs the published `foxschema` package as a read-only demo, for a
Hostinger web or cloud plan (no Docker, no root). What makes a demo safe to publish is in
[Publishing a demo](../../docs/guides/DEPLOYMENT.md#publishing-a-demo); this file is only the
Hostinger part.

| File | What it is |
|---|---|
| `package.json` | Pins the Fox version. |
| `server.js` | Entry file. Keeps Fox's data outside the app folder and turns outgoing mail off. |
| `env.example` | The environment variables to set in hPanel. |
| `sample-data/` | Two MariaDB databases to compare, with rows. |

> **Before going public**, pin `foxschema` to a release that has the shared-login limits
> (`FOX_SHARED_LOGIN_QUERY_SECONDS`). 0.3.132 does not: there, one visitor can use up everyone's
> allowance and hold every database connection.

## 1. Databases

1. In hPanel create two databases, for example `…_demo_a` and `…_demo_b`.
2. Import `sample-data/demo_a.sql` into the first and `demo_b.sql` into the second (phpMyAdmin →
   Import), signed in as **the database user Fox will connect with**. MariaDB shows a function's
   body only to the user who created it. Each file needs an empty database.
3. Then cut that same user's permissions down to **SELECT**, **SHOW VIEW**, **TRIGGER** and
   **EXECUTE**. Fox itself refuses a demo visitor every write; this is the second lock.

## 2. The website

1. Create `demo.foxschema.com` as **its own website** (not a folder of foxschema.com), as a
   Node.js app.
2. Upload this folder as a `.zip`. Framework **Other**, Node **24.x**, package manager **npm** (hPanel may preselect bun), entry file `server.js`, no
   build command.
3. Deploy, then open the site. Without a key it shows a new one with a **Copy key** button: save it
   in a password manager and set it as `APP_ENCRYPTION_KEY`, with the other variables from
   `env.example`. The browser makes the key; the server never sees it until you set it. Without this
   key the saved database passwords cannot be read, so keep it.

The page asks for the old key instead when Fox has already run there: a new one could not read what
is saved.

Fox writes to `~/fox-demo-data` (`FOX_DATA_DIR` changes it). It must not be inside the app's
folder, which each deploy replaces.

## 3. First start

Do this straight after the first deploy.

1. Open the site and create the administrator. Then confirm the server under **Preferences →
   Security**: enter [the setup code](../../docs/guides/DEPLOYMENT.md#the-setup-code), or paste
   `APP_ENCRYPTION_KEY`. Fox before 0.3.135 asks for it on the first screen instead.
2. Follow [Publishing a demo](../../docs/guides/DEPLOYMENT.md#publishing-a-demo): the `demo`
   account, its two connections, demo mode and the hint. The published password may not contain
   the account's email name.
3. Leave self-registration off.

## 4. Check before linking to it

Hostinger's documentation does not settle these, so test them on the site:

- **It starts**, and answers at `/api/health`.
- **Data survives**: redeploy, then sign in again and open a connection.
- **Compare is right**: comparing the two databases lists `FN_GET_DISCOUNT` as modified. If it
  says unchanged, Fox cannot read function bodies: import again as the user Fox connects with.
- **Visitors are told apart**: from one network, run `SELECT SLEEP(4)` in four tabs at once. The
  fourth is refused. During that, a phone on mobile data can still run `SELECT 1`. If the phone is
  refused too, Fox sees one address for everyone: see `FOX_TRUST_PROXY`.
- **Slow queries stop**: `SELECT SLEEP(60)` ends after 5 seconds.
- **The plan copes**: watch the process count in hPanel. Every website on the plan shares it.
