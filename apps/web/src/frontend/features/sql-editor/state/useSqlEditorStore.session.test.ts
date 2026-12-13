// @vitest-environment jsdom
/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * P0-9: a tab's statements share one server session.
 *
 * The editor sends each statement as its own request. With no session, a
 * typed BEGIN ran on one pooled connection and the ROLLBACK on another, so
 * the server now refuses a request that would leave a transaction open
 * without one. The tab names its session on every request, says when it
 * believes a transaction is open, and releases the session when it goes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const executeSql = vi.hoisted(() => {
  // The editor store loads the theme store, which reads the colour scheme.
  window.matchMedia ??= ((media: string) => ({
    matches: false,
    media,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  return vi.fn();
});

vi.mock('@/shared/api/sqlApi', () => ({
  executeSql: (...args: unknown[]) => executeSql(...args),
}));
vi.mock('@/shared/api/appSecretsApi', () => ({
  resolveAppSecrets: async () => ({ secrets: {}, errors: {} }),
}));
vi.mock('@/shared/api/schemaApi', () => ({
  loadSchema: vi.fn(async () => ({ tables: [] })),
}));

import { useSyncStore } from '@/features/compare';
import { ApiError } from '@/shared/api/client';
import { useSqlEditorStore } from './useSqlEditorStore';
import { createTab } from './sqlEditorTabLogic';

const SESSION_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

const ok = () => ({ ok: true as const, columns: [], rows: [], rowCount: 0, truncated: false, durationMs: 1 });

type SessionOpt = { id: string; expectTransaction?: boolean };
const sessionOf = (call: unknown[]) => (call[5] as { session?: SessionOpt } | undefined)?.session;
const statementsOf = (call: unknown[]) => call[1] as string[];

/** A server that keeps one transaction flag per session id. */
function fakeServer() {
  const open = new Map<string, boolean>();
  executeSql.mockImplementation(async (_ref: unknown, statements: string[], _m: unknown, _o: unknown, _p: unknown, opts?: { session?: SessionOpt }) => {
    const id = opts?.session?.id;
    for (const sql of statements) {
      if (!id) continue;
      if (/^\s*BEGIN/i.test(sql)) open.set(id, true);
      if (/^\s*(COMMIT|ROLLBACK)/i.test(sql)) open.set(id, false);
    }
    return {
      results: statements.map(ok),
      ...(id ? { session: { id, inTransaction: open.get(id) ?? false } } : {}),
    };
  });
}

function setTabs(...tabs: Array<{ id: string; sql: string; checked: number[] }>) {
  const made = tabs.map((t) =>
    createTab({ id: t.id, title: t.id, sql: t.sql, checkedStatements: t.checked, selectedConnectionIds: ['pg'] })
  );
  useSqlEditorStore.setState({ tabs: made, activeTabId: made[0]!.id });
}

function typeInto(tabId: string, sql: string, checked: number[]) {
  const s = useSqlEditorStore.getState();
  useSqlEditorStore.setState({
    activeTabId: tabId,
    tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, sql, checkedStatements: checked } : t)),
  });
}

const run = () => useSqlEditorStore.getState().execute();
const txOf = (tabId: string) => useSqlEditorStore.getState().tabSessions?.[tabId]?.pg;

const fetchMock = vi.fn(async () => new Response(JSON.stringify({ released: 1, rolledBack: 0 }), { status: 200 }));

beforeEach(async () => {
  await useSqlEditorStore.persist.rehydrate();
  executeSql.mockReset();
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  window.sessionStorage.clear();
  useSyncStore.setState({
    connections: [{ id: 'pg', name: 'PG', dialect: 'postgres', hasPassword: true } as never],
  });
  useSqlEditorStore.setState({
    oneTransaction: false,
    safeMode: false,
    shareDestinations: false,
    sharedConnectionIds: [],
    runningTabId: null,
    variables: [],
    resultsByTab: {},
    tabSessions: {},
  } as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window.navigator as { sendBeacon?: unknown }).sendBeacon;
});

describe('a typed transaction across runs', () => {
  it('(a) sends the same session on BEGIN/UPDATE and on the later ROLLBACK, expecting the transaction', async () => {
    fakeServer();
    setTabs({ id: 't1', sql: 'BEGIN;\nUPDATE t SET a = 1;', checked: [0, 1] });
    await run();
    expect(executeSql).toHaveBeenCalledTimes(2);
    const first = sessionOf(executeSql.mock.calls[0]!);
    expect(first?.id).toMatch(SESSION_ID);
    expect(first?.expectTransaction).toBeUndefined();
    // The UPDATE goes after the BEGIN opened the transaction.
    expect(sessionOf(executeSql.mock.calls[1]!)).toEqual({ id: first!.id, expectTransaction: true });
    expect(txOf('t1')?.inTransaction).toBe(true);

    typeInto('t1', 'ROLLBACK;', [0]);
    await run();
    const rollback = executeSql.mock.calls[2]!;
    expect(statementsOf(rollback)[0]).toMatch(/ROLLBACK/);
    expect(sessionOf(rollback)).toEqual({ id: first!.id, expectTransaction: true });
    expect(txOf('t1')?.inTransaction ?? false).toBe(false);

    // Closed: the next request no longer claims a transaction.
    typeInto('t1', 'SELECT 1;', [0]);
    await run();
    expect(sessionOf(executeSql.mock.calls[3]!)).toEqual({ id: first!.id });
  });

  it('sends the session on a One transaction run and on a result page', async () => {
    fakeServer();
    useSqlEditorStore.setState({ oneTransaction: true });
    setTabs({ id: 't1', sql: 'SELECT 1;\nSELECT 2;', checked: [0, 1] });
    await run();
    expect(executeSql).toHaveBeenCalledTimes(1);
    const opts = executeSql.mock.calls[0]![5] as { transaction?: boolean; session?: SessionOpt };
    expect(opts.transaction).toBe(true);
    expect(opts.session?.id).toMatch(SESSION_ID);

    await useSqlEditorStore.getState().loadResultPage({ connectionId: 'pg', statementIndex: 0, pageIndex: 1 });
    expect(executeSql).toHaveBeenCalledTimes(2);
    expect(sessionOf(executeSql.mock.calls[1]!)?.id).toBe(opts.session!.id);
  });
});

describe('one session per tab', () => {
  it('(b) gives two tabs different ids, each stable across runs and kept out of storage', async () => {
    fakeServer();
    setTabs({ id: 't1', sql: 'SELECT 1;', checked: [0] }, { id: 't2', sql: 'SELECT 2;', checked: [0] });
    await run();
    typeInto('t2', 'SELECT 2;', [0]);
    await run();
    typeInto('t1', 'SELECT 3;', [0]);
    await run();
    const [a, b, again] = executeSql.mock.calls.map((call) => sessionOf(call)!.id);
    expect(a).toMatch(SESSION_ID);
    expect(b).toMatch(SESSION_ID);
    expect(a).not.toBe(b);
    expect(again).toBe(a);
    // Not in localStorage (every window), nor sessionStorage: Duplicate tab and
    // window.open copy it, and two windows would share one server transaction.
    // The id is this page's (lib/editorSession.test.ts).
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(a);
    expect(JSON.stringify({ ...window.localStorage })).not.toContain(a);
  });
});

describe('releasing a session', () => {
  const releaseCalls = () =>
    (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>).filter(([url]) =>
      String(url).endsWith('/sql/session/release')
    );

  it('(c) releases the session of a tab that closes', async () => {
    fakeServer();
    setTabs({ id: 't1', sql: 'SELECT 1;', checked: [0] }, { id: 't2', sql: '', checked: [] });
    await run();
    const id = sessionOf(executeSql.mock.calls[0]!)!.id;
    useSqlEditorStore.getState().closeTab('t1');
    await vi.waitFor(() => expect(releaseCalls()).toHaveLength(1));
    const [, init] = releaseCalls()[0]!;
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ session: { id } });
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(id);
  });

  it('releases on reset and starts the tab on a new session', async () => {
    fakeServer();
    setTabs({ id: 't1', sql: 'BEGIN;', checked: [0] });
    await run();
    const id = sessionOf(executeSql.mock.calls[0]!)!.id;
    expect(txOf('t1')?.inTransaction).toBe(true);
    useSqlEditorStore.getState().resetTabSession('t1');
    await vi.waitFor(() => expect(releaseCalls()).toHaveLength(1));
    expect(txOf('t1')).toBeUndefined();
    typeInto('t1', 'SELECT 1;', [0]);
    await run();
    const next = sessionOf(executeSql.mock.calls[1]!)!;
    expect(next.id).toMatch(SESSION_ID);
    expect(next.id).not.toBe(id);
    expect(next.expectTransaction).toBeUndefined();
  });

  it('releases every used session with a JSON beacon when the page goes away', async () => {
    fakeServer();
    const sendBeacon = vi.fn(() => true);
    Object.defineProperty(window.navigator, 'sendBeacon', { value: sendBeacon, configurable: true });
    setTabs({ id: 't1', sql: 'BEGIN;', checked: [0] });
    await run();
    const id = sessionOf(executeSql.mock.calls[0]!)!.id;
    window.dispatchEvent(new Event('pagehide'));
    const beacons = await Promise.all(
      (sendBeacon.mock.calls as unknown as Array<[string, Blob]>).map(async ([url, blob]) => ({
        url,
        type: blob.type,
        body: JSON.parse(await blob.text()) as unknown,
      }))
    );
    const mine = beacons.find((b) => JSON.stringify(b.body) === JSON.stringify({ session: { id } }));
    expect(mine?.url).toMatch(/\/sql\/session\/release$/);
    expect(mine?.type).toBe('application/json');
    // A beacon went out, so no keepalive fetch duplicates it.
    expect(fetchMock).not.toHaveBeenCalled();
    // The released transaction is not shown as open, and the next run asks
    // the server, which says it is gone rather than quietly starting over.
    expect(txOf('t1')?.inTransaction).toBe(false);
    typeInto('t1', 'COMMIT;', [0]);
    await run();
    expect(sessionOf(executeSql.mock.calls[1]!)).toEqual({ id, expectTransaction: true });
  });

  it('lists the destinations a closing tab would roll back', async () => {
    fakeServer();
    setTabs({ id: 't1', sql: 'BEGIN;', checked: [0] });
    expect(useSqlEditorStore.getState().openTransactionNames('t1')).toEqual([]);
    await run();
    expect(useSqlEditorStore.getState().openTransactionNames('t1')).toEqual(['PG']);
  });
});

describe('a transaction the server no longer has', () => {
  it('(d) clears the open state on a 409 and shows the server message', async () => {
    fakeServer();
    setTabs({ id: 't1', sql: 'BEGIN;', checked: [0] });
    await run();
    expect(txOf('t1')?.inTransaction).toBe(true);

    const gone =
      "This tab's open transaction is gone: the server has no session for it any more (the server restarted, or the session was released).";
    executeSql.mockRejectedValueOnce(new ApiError(gone, 409, 'conflict'));
    typeInto('t1', 'UPDATE t SET a = 1;\nCOMMIT;', [0, 1]);
    await run();
    expect(sessionOf(executeSql.mock.calls[1]!)?.expectTransaction).toBe(true);
    // The COMMIT is not sent on a fresh session, where the UPDATE never ran.
    expect(executeSql).toHaveBeenCalledTimes(2);
    expect(txOf('t1')?.inTransaction ?? false).toBe(false);
    const results = useSqlEditorStore.getState().resultsByTab.t1!;
    const pg = results.runs.find((r) => r.connectionId === 'pg')!;
    expect(pg.results?.[0]).toMatchObject({ ok: false, error: gone });
    expect(pg.results?.[1]).toMatchObject({ ok: false });
    expect(results.warnings?.join('\n')).toContain(gone);

    fakeServer();
    typeInto('t1', 'SELECT 1;', [0]);
    await run();
    expect(sessionOf(executeSql.mock.calls[2]!)?.expectTransaction).toBeUndefined();
  });

  it('(d) stops sending expectTransaction after a lost connection, and says the transaction is lost', async () => {
    fakeServer();
    setTabs({ id: 't1', sql: 'BEGIN;', checked: [0] });
    await run();
    const id = sessionOf(executeSql.mock.calls[0]!)!.id;

    const lost = 'Your open transaction was lost: the connection to the database broke (ECONNRESET).';
    executeSql.mockResolvedValueOnce({
      results: [{ ok: false, error: lost, durationMs: 1 }],
      session: { id, inTransaction: false, lost: true },
    });
    typeInto('t1', 'UPDATE t SET a = 1;\nUPDATE t SET a = 2;', [0, 1]);
    await run();
    // Nothing after the lost statement runs on a new connection in this run.
    expect(executeSql).toHaveBeenCalledTimes(2);
    expect(txOf('t1')?.inTransaction ?? false).toBe(false);
    expect(useSqlEditorStore.getState().resultsByTab.t1!.warnings?.join('\n')).toContain(lost);

    fakeServer();
    typeInto('t1', 'SELECT 1;', [0]);
    await run();
    // `false`: the tab already knows, so the server does not refuse again.
    expect(sessionOf(executeSql.mock.calls[2]!)).toEqual({ id, expectTransaction: false });
    typeInto('t1', 'SELECT 1;', [0]);
    await run();
    expect(sessionOf(executeSql.mock.calls[3]!)).toEqual({ id });
  });

  it('shows an aborted PostgreSQL transaction and a server notice', async () => {
    setTabs({ id: 't1', sql: 'SELECT 1;', checked: [0] });
    executeSql.mockImplementation(async (_r: unknown, statements: string[], _m: unknown, _o: unknown, _p: unknown, opts?: { session?: SessionOpt }) => ({
      results: statements.map(() => ({ ok: false, error: 'division by zero', durationMs: 1 })),
      session: { id: opts!.session!.id, inTransaction: true, aborted: true, notice: 'That statement committed the open transaction.' },
    }));
    await run();
    expect(txOf('t1')).toMatchObject({ inTransaction: true, aborted: true });
    const warnings = useSqlEditorStore.getState().resultsByTab.t1!.warnings?.join('\n') ?? '';
    expect(warnings).toMatch(/the transaction failed — ROLLBACK to continue/);
    expect(warnings).toContain('That statement committed the open transaction.');
  });
});
