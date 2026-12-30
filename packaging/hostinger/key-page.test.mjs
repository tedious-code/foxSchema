/** The page the demo website shows while its key is missing or wrong. */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import { isKey, keyPage } from './key-page.js';

const here = dirname(fileURLToPath(import.meta.url));
const cleanup = [];
afterEach(() => cleanup.splice(0).forEach((undo) => undo()));

/** Starts server.js as the website does, and waits until it answers. */
async function start({ key, usedBefore }) {
  const data = mkdtempSync(join(tmpdir(), 'fox-key-page-'));
  if (usedBefore) writeFileSync(join(data, 'foxschema.db'), '');
  const port = 20000 + Math.floor(Math.random() * 20000);
  const env = { PATH: process.env.PATH, HOME: data, FOX_DATA_DIR: data, PORT: String(port) };
  if (key) env.APP_ENCRYPTION_KEY = key;
  const child = spawn(process.execPath, [join(here, 'server.js')], { env });
  let log = '';
  child.stderr.on('data', (chunk) => (log += chunk));
  cleanup.push(() => {
    child.kill();
    rmSync(data, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      const page = await fetch(url);
      return { url, page, html: await page.text(), log: () => log };
    } catch {
      await new Promise((done) => setTimeout(done, 50));
    }
  }
  throw new Error(`server.js did not answer: ${log}`);
}

/** Runs the page's own script with stand-ins for the browser. */
function runScript(html) {
  const element = () => ({ textContent: '', onclick: undefined });
  const elements = { key: element(), said: element(), copy: element(), again: element() };
  const copied = [];
  vm.runInNewContext(/<script[^>]*>([\s\S]*)<\/script>/.exec(html)[1], {
    document: { getElementById: (id) => elements[id] },
    navigator: { clipboard: { writeText: async (text) => void copied.push(text) } },
    crypto: globalThis.crypto,
    Uint8Array,
  });
  return { elements, copied };
}

describe('the key page', () => {
  it('knows a key: 64 hex characters, whatever is around them', () => {
    expect(isKey('ab'.repeat(32))).toBe(true);
    expect(isKey(` ${'AB'.repeat(32)}\n`)).toBe(true);
    expect(isKey('ab'.repeat(16))).toBe(false);
    expect(isKey('zz'.repeat(32))).toBe(false);
    expect(isKey(undefined)).toBe(false);
  });

  it('makes a key Fox accepts, a different one each time, and copies what it shows', async () => {
    const { elements, copied } = runScript(keyPage(false, 'n'));
    const first = elements.key.textContent;
    expect(isKey(first)).toBe(true);
    elements.again.onclick();
    expect(isKey(elements.key.textContent)).toBe(true);
    expect(elements.key.textContent).not.toBe(first);
    await elements.copy.onclick();
    expect(copied).toEqual([elements.key.textContent]);
  });

  it('is what a website without a key serves, with the API down', async () => {
    const { url, page, html } = await start({});
    expect(page.status).toBe(200);
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(html).toContain('data-testid="key-copy"');
    // Made in the browser: the server sends no key.
    expect(html).not.toMatch(/[0-9a-f]{64}/i);
    expect((await fetch(`${url}/api/health`)).status).toBe(503);
  });

  it('never repeats a wrong key, on the page or in the log', async () => {
    const wrong = 'c0ffee'.repeat(5) + 'ab';
    const { html, log } = await start({ key: wrong });
    expect(html).not.toContain(wrong);
    expect(log()).toContain('has 32 characters');
    expect(log()).not.toContain(wrong);
  });

  it('offers no new key when saved passwords need the old one', async () => {
    const { html } = await start({ usedBefore: true });
    expect(html).toContain('same key as before');
    expect(html).not.toContain('data-testid="key-copy"');
    expect(html).not.toContain('<script');
  });
});
