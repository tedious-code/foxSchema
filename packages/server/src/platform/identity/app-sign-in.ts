/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Provider sign-in for an app that shows Fox in its own window (the desktop
 * app). Google and Microsoft refuse to sign people in inside an app window, so
 * the sign-in runs in the person's browser and its result is handed over:
 *
 *   1. the app asks for a sign-in and opens the address it gets in the browser;
 *   2. the browser signs in as usual, but is given no session;
 *   3. the app, which has been asking, collects the session once.
 *
 * Only the program that started this server may ask. It proves that with a key
 * it chose and passed in the environment. Without the key, anyone able to call
 * this server could send a person to an address that signs them in at once
 * (the provider often remembers them) and collect their session.
 *
 * Kept in memory: a sign-in under way does not survive a restart, and the app
 * is then told to start again.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { newToken } from '../crypto/crypto';
import type { AppRequest } from '../http/types';
import { isDirectLocalRequest } from './setup-code';

/** As long as a sign-in in the browser may take. */
const WAIT_MS = 60 * 60 * 1000;
/** The app asks every second or so, so an uncollected result has no one waiting. */
const COLLECT_MS = 2 * 60 * 1000;
/** Sign-ins under way at once; the oldest is dropped after that. */
const MAX_WAITING = 8;
const MIN_KEY_LENGTH = 32;

/** What the browser's sign-in came to, as the app's window is to be told. */
export interface AppSignInResult {
  /** Where the window goes next. */
  next: string;
  /** A session for the window. */
  session?: string;
  /** The encrypted link waiting for the account's password. */
  link?: string;
}

interface Waiting {
  provider: string;
  expires: number;
  /** The browser's sign-in, once it began. */
  state?: string;
  result?: AppSignInResult;
}

/** This process's key, once taken: more than one feature answers the app. */
let taken = '';

/**
 * The key from the environment, taken out of it: programs this server starts
 * (code cells, workflow steps) must not inherit it.
 */
export function takeAppSignInKey(env: NodeJS.ProcessEnv = process.env): string {
  const found = env.FOXSCHEMA_APP_SIGN_IN_KEY?.trim() ?? '';
  delete env.FOXSCHEMA_APP_SIGN_IN_KEY;
  const key = found.length >= MIN_KEY_LENGTH ? found : '';
  if (env !== process.env) return key;
  if (key) taken = key;
  return taken;
}

const digest = (text: string) => createHash('sha256').update(text).digest();

const APP_KEY_HEADER = 'x-fox-app-key';

/** Whether the program that started this server asks, from this machine. */
export function isOwnerApp(req: AppRequest, key: string): boolean {
  const supplied = req.headers[APP_KEY_HEADER];
  return (
    key !== '' && typeof supplied === 'string' && isDirectLocalRequest(req) && timingSafeEqual(digest(supplied), digest(key))
  );
}

export class AppSignIns {
  private readonly waiting = new Map<string, Waiting>();

  constructor(
    private readonly key: string,
    private readonly now: () => number = Date.now
  ) {}

  mayAsk(req: AppRequest): boolean {
    return isOwnerApp(req, this.key);
  }

  /** A new sign-in, by the id the browser and the app both name it with. */
  create(provider: string): string {
    this.dropExpired();
    while (this.waiting.size >= MAX_WAITING) this.waiting.delete(this.waiting.keys().next().value!);
    const id = newToken();
    this.waiting.set(id, { provider, expires: this.now() + WAIT_MS });
    return id;
  }

  /** The browser begins sign-in `id`. False when it is unknown, or finished. */
  begin(id: string, provider: string, state: string): boolean {
    this.dropExpired();
    const entry = this.waiting.get(id);
    if (!entry || entry.result || entry.provider !== provider) return false;
    // Opening the address again starts over: the later sign-in is the one that counts.
    entry.state = state;
    return true;
  }

  /** Whether an app still waits for the browser sign-in that `state` belongs to. */
  awaits(state: string): boolean {
    return this.byState(state) !== undefined;
  }

  finish(state: string, result: AppSignInResult): void {
    const entry = this.byState(state);
    if (!entry) return;
    entry.result = result;
    entry.expires = this.now() + COLLECT_MS;
  }

  /** The result, once; `waiting` until there is one; `gone` when there never will be. */
  collect(id: string): AppSignInResult | 'waiting' | 'gone' {
    this.dropExpired();
    const entry = this.waiting.get(id);
    if (!entry) return 'gone';
    if (!entry.result) return 'waiting';
    this.waiting.delete(id);
    return entry.result;
  }

  cancel(id: string): void {
    this.waiting.delete(id);
  }

  private byState(state: string): Waiting | undefined {
    this.dropExpired();
    if (!state) return undefined;
    return [...this.waiting.values()].find((entry) => entry.state === state && !entry.result);
  }

  private dropExpired(): void {
    for (const [id, entry] of this.waiting) if (entry.expires <= this.now()) this.waiting.delete(id);
  }
}

/** The page the browser ends on. It names no account and repeats nothing from the address. */
export function appSignInPage(ok: boolean): string {
  const [title, text] = ok
    ? ['You are signed in', 'Go back to Fox Schema. You can close this tab.']
    : ['Sign-in did not finish', 'Go back to Fox Schema to see why, or to try again. You can close this tab.'];
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Fox Schema</title>
<style>
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #020617; color: #cbd5e1; font: 16px/1.5 system-ui, sans-serif; text-align: center; }
main { padding: 24px; }
h1 { margin: 0 0 8px; font-size: 22px; color: #f8fafc; }
p { margin: 0; }
</style>
</head>
<body><main><h1>${title}</h1><p>${text}</p></main></body>
</html>
`;
}
