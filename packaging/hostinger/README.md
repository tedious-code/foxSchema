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

> `package.json` pins `foxschema` to 0.3.149. Do not go lower: that is the first
> version on npm with the full demo hardening (hard-locked `demo` role, Name+Dialect-only connections,
> member isolation, `/api/files/browse` block, `/api/activity` redaction, and
> zero-click auto-join into public workspaces).

### Optional drivers on Hostinger

Hostinger's runtime container does not expose `npm` on `PATH`, so clicking
**Install** in **Home → Drivers** fails at runtime (`spawn npm ENOENT`).
Instead, add pure-JS optional drivers (such as `"mongodb"` and `"redis"`) to
`package.json` so Hostinger installs them during deployment, and set
`FOXSCHEMA_MANAGED_DRIVERS=true` in `server.js` defaults (or hPanel env vars).
Native C++ drivers without a Node 24 Linux prebuild (`ibm_db`) require Docker
or a VPS with a C++ build toolchain.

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
2. Follow [Publishing a demo](../../docs/guides/DEPLOYMENT.md#publishing-a-demo) and pick one of
   its two ways to let visitors in. Sign-up is on by default since Fox 0.3.149: for one shared
   login, turn it off. Do this before you link to the site.
3. For sign-up, decide how people reset a password. `server.js` turns Fox's mail service off, so
   reset codes go only to the server log until you set the `SMTP_*` variables in hPanel
   ([Email for invites and resets](../../docs/guides/DEPLOYMENT.md#email-for-invites-and-resets)).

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
