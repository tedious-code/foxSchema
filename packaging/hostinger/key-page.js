/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What the website shows while APP_ENCRYPTION_KEY is missing or wrong: a new
 * key to copy, and where to put it. The visitor's own browser makes the key,
 * so it never crosses the network and the server never learns it. Anyone may
 * see this page: it says nothing about the value that is set.
 */
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

export const isKey = (value) => /^[0-9a-f]{64}$/i.test((value ?? '').trim());

const NEW_KEY = `
<p>Fox needs a key to protect the database passwords it saves. This one was made just now, in your browser.</p>
<div class="key"><code id="key" data-testid="key-value"></code></div>
<p class="row"><button id="copy" data-testid="key-copy">Copy key</button>
<button id="again" class="plain" data-testid="key-new">Make another</button>
<span id="said" role="status"></span></p>
<ol>
<li>Copy the key and <b>save it in your password manager</b>.</li>
<li>In hPanel, open this website’s <b>Environment variables</b>.</li>
<li>Set <code>APP_ENCRYPTION_KEY</code> to the key, with no quotes or spaces, and save.</li>
<li>Wait for the site to restart, then reload this page.</li>
</ol>
<noscript><p>JavaScript is off. Make a key with <code>openssl rand -hex 32</code> instead.</p></noscript>`;

// A new key could not read what is already saved, so none is offered.
const OLD_KEY = `
<p><b>Fox has run here before, so it needs the same key as before.</b> With a new key it could not read the database passwords it has saved.</p>
<ol>
<li>Find the key where you saved it, for example in your password manager.</li>
<li>In hPanel, open this website’s <b>Environment variables</b>.</li>
<li>Set <code>APP_ENCRYPTION_KEY</code> to that key, all 64 characters, with no quotes or spaces, and save.</li>
</ol>`;

const SCRIPT = `
const key = document.getElementById('key'), said = document.getElementById('said');
const make = () => {
  key.textContent = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
  said.textContent = '';
};
make();
document.getElementById('again').onclick = make;
document.getElementById('copy').onclick = async () => {
  let copied = true;
  try {
    await navigator.clipboard.writeText(key.textContent);
  } catch {
    // Refused, or a browser without it: select the key and copy the old way.
    getSelection().selectAllChildren(key);
    copied = document.execCommand('copy');
  }
  said.textContent = copied ? 'Copied. Save it before you close this page.' : 'Press Ctrl+C or Cmd+C to copy.';
};`;

const STYLE = `
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#020617;color:#cbd5e1;font:16px/1.6 system-ui,sans-serif}
main{max-width:36rem;padding:2rem 1.25rem}h1{color:#f8fafc;font-size:1.4rem;margin:0 0 .75rem}b{color:#f1f5f9}
code{font-family:ui-monospace,monospace;color:#7dd3fc;overflow-wrap:anywhere}
.key{background:#0f172a;border:1px solid #334155;border-radius:.5rem;padding:.9rem 1rem}
.row{display:flex;flex-wrap:wrap;gap:.6rem;align-items:center}li{margin:.35rem 0}
button{font:inherit;font-weight:600;cursor:pointer;border-radius:.5rem;padding:.5rem 1rem;border:1px solid #38bdf8;background:#38bdf8;color:#020617}
button.plain{background:none;color:#cbd5e1;border-color:#475569}button:focus-visible{outline:2px solid #f8fafc;outline-offset:2px}`;

export function keyPage(usedBefore, nonce) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Fox needs its key</title><style nonce="${nonce}">${STYLE}</style></head>
<body><main><h1>${usedBefore ? 'Fox needs its key back' : 'One step left: give Fox its key'}</h1>${usedBefore ? OLD_KEY : NEW_KEY}</main>
${usedBefore ? '' : `<script nonce="${nonce}">${SCRIPT}</script>`}</body></html>`;
}

/** Serves the page at every address; the API answers 503, so a monitor sees Fox is not up. */
export function serveKeyPage(usedBefore) {
  return createServer((req, res) => {
    const nonce = randomBytes(16).toString('base64');
    const api = req.url?.startsWith('/api');
    res.writeHead(api ? 503 : 200, {
      'content-type': api ? 'application/json' : 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-frame-options': 'DENY',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    });
    res.end(api ? '{"ok":false,"error":"APP_ENCRYPTION_KEY is missing or wrong."}' : keyPage(usedBefore, nonce));
  }).listen(Number(process.env.PORT) || 3210);
}
