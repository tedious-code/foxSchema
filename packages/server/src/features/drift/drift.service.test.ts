/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Drift monitors end to end below HTTP: real SQLite files read through the
 * real providers, the real metadata store and snapshot store, a fixed clock,
 * and a mailer that records instead of sending.
 */
import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

process.env.APP_DB_PATH = ':memory:';
process.env.APP_ENCRYPTION_KEY ||= '0'.repeat(64);

import { ConnectionModule } from '@foxschema/db';
import type { DriftMonitorInput } from '@foxschema/shared';
import { getStore } from '../../database/store';
import { ConnectionStore } from '../../platform/connections/connection-store.service';
import { makeConnectionResolver } from '../../platform/connections/resolve';
import type { WorkspaceScope } from '../../platform/http/scope';
import { AuthModule } from '../../platform/identity/auth.service';
import { captureLiveSchemaFor, LokeeWeaveStore } from '../history';
import type { AlertMessageInput, DriftMailer } from './drift-mail';
import { DriftReader } from './drift-reader.service';
import { CLAIM_STALE_MS, DriftStore } from './drift-store.service';
import { DriftService, RETRY_AFTER_MS } from './drift.service';

let alice: WorkspaceScope;
let bob: WorkspaceScope;

const dir = mkdtempSync(join(tmpdir(), 'fox-drift-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let clock = new Date('2026-12-01T10:03:00.000Z');
const advance = (ms: number): void => {
  clock = new Date(clock.getTime() + ms);
};

const SCHEMA = `
  CREATE TABLE customers (id INTEGER PRIMARY KEY, email TEXT NOT NULL);
  CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id), total NUMERIC DEFAULT 0);
  CREATE INDEX idx_orders_customer ON orders(customer_id);
  CREATE VIEW big_orders AS SELECT id, total FROM orders WHERE total > 100;
  CREATE TRIGGER trg_orders AFTER INSERT ON orders BEGIN UPDATE orders SET total = 0 WHERE total IS NULL; END;
`;

let files = 0;
function database(sql = SCHEMA): { path: string; sql: (statement: string) => void } {
  const path = join(dir, `db-${++files}.sqlite`);
  const run = (statement: string) => {
    const db = new DatabaseSync(path);
    db.exec(statement);
    db.close();
  };
  run(sql);
  return { path, sql: run };
}

const connections = new ConnectionStore();
const resolver = makeConnectionResolver(new ConnectionModule(), connections);
const store = new DriftStore();
const lokee = new LokeeWeaveStore();

const sent: Array<{ to: string[]; input: AlertMessageInput }> = [];
let mail: 'on' | 'off' | 'broken' = 'on';
const mailer: DriftMailer = {
  configured: async () => mail !== 'off',
  linkConfigured: async () => true,
  send: async (to, input) => {
    if (mail === 'broken') throw new Error('mail server said no, password=hunter2');
    if (mail === 'off') return false;
    sent.push({ to, input });
    return true;
  },
};

const reader = new DriftReader({
  resolver,
  lokee,
  capture: captureLiveSchemaFor({ resolver } as never, lokee),
});
const service = new DriftService({ store, reader, mailer, connections, now: () => clock });

const connect = async (path: string, scope = alice, name = 'Shop'): Promise<string> =>
  (await connections.create(scope, { name, dialect: 'sqlite', schema: 'main', option: { database: path } as never })).id;

const input = (connectionId: string, over: Partial<DriftMonitorInput> = {}): DriftMonitorInput => ({
  name: 'Shop schema',
  connectionId,
  baseline: { kind: 'now' },
  schedule: { every: 'hourly', timezone: 'UTC' },
  recipients: ['dba@example.com'],
  enabled: true,
  ...over,
});

/** Let the next check come due and run it, as the scheduler does. */
async function scheduled(id: string, scope = alice): Promise<void> {
  const monitor = (await store.get(scope, id))!;
  if (monitor.nextRunAt && Date.parse(monitor.nextRunAt) > clock.getTime()) clock = new Date(monitor.nextRunAt);
  const due = (await store.due(clock, 100)).find((m) => m.id === id);
  if (!due) throw new Error('the monitor is not due');
  await service.runScheduled(due);
}
const state = async (id: string) => (await service.overview(alice)).monitors.find((m) => m.id === id)!;
const names = (index = -1) => sent.at(index)!.input.changes.map((c) => `${c.isNew ? '*' : ''}${c.status} ${c.name}`).sort();

beforeAll(async () => {
  const auth = new AuthModule();
  const scopeFor = async (email: string): Promise<WorkspaceScope> => {
    const user = await auth.createUser(email, 'correct-horse-9', 'editor');
    return { userId: user.id, workspaceId: (await auth.inWorkspace(user, undefined)).workspace.id };
  };
  alice = await scopeFor('alice@example.com');
  bob = await scopeFor('bob@example.com');
});

beforeEach(() => {
  sent.length = 0;
  mail = 'on';
});

describe('a SQLite file replaced at the same path', () => {
  it('is read as the new file, without a restart', async () => {
    const db = database();
    const { id } = await service.create(alice, input(await connect(db.path)));
    await scheduled(id);
    expect(await state(id)).toMatchObject({ status: 'ok' });
    const restored = database(`${SCHEMA} CREATE TABLE refunds (id INTEGER PRIMARY KEY);`);
    renameSync(restored.path, db.path);
    await scheduled(id);
    expect(await state(id)).toMatchObject({ status: 'drift', openChanges: 1 });
    expect(names()).toEqual(['*ADDED refunds']);
  });
});

describe('an unchanged schema', () => {
  it('stays quiet, check after check', async () => {
    const db = database();
    const { id } = await service.create(alice, input(await connect(db.path)));
    for (let i = 0; i < 3; i++) await scheduled(id);
    expect(await state(id)).toMatchObject({ status: 'ok', openChanges: 0, lastError: undefined });
    expect(sent).toEqual([]);
    expect(await service.alerts(alice, id)).toEqual([]);
  });

  it('is unchanged when only data moved', async () => {
    const db = database();
    const { id } = await service.create(alice, input(await connect(db.path)));
    db.sql(`INSERT INTO customers (email) VALUES ('a@example.com')`);
    await scheduled(id);
    expect((await state(id)).status).toBe('ok');
  });
});

describe('a changed schema', () => {
  it('alerts once, names the objects, and says what changed in them', async () => {
    const db = database();
    const { id } = await service.create(alice, input(await connect(db.path)));
    db.sql('ALTER TABLE orders ADD COLUMN note TEXT; CREATE TABLE refunds (id INTEGER PRIMARY KEY); DROP VIEW big_orders;');
    await scheduled(id);

    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toEqual(['dba@example.com']);
    expect(names()).toEqual(['*ADDED refunds', '*MODIFIED orders', '*REMOVED big_orders']);
    expect(sent[0]!.input.changes.find((c) => c.name === 'orders')!.details).toEqual(['column note added']);

    for (let i = 0; i < 3; i++) await scheduled(id);
    expect(sent).toHaveLength(1);
    expect(await service.alerts(alice, id)).toHaveLength(1);
    expect(await state(id)).toMatchObject({ status: 'drift', openChanges: 3 });
  });

  it('alerts again for a further change, and marks only that one new', async () => {
    const db = database();
    const { id } = await service.create(alice, input(await connect(db.path)));
    db.sql('CREATE TABLE refunds (id INTEGER PRIMARY KEY)');
    await scheduled(id);
    db.sql('ALTER TABLE customers ADD COLUMN phone TEXT');
    await scheduled(id);
    expect(sent).toHaveLength(2);
    expect(names()).toEqual(['*MODIFIED customers', 'ADDED refunds']);
  });

  it('alerts again when an object already reported changes further', async () => {
    const db = database();
    const { id } = await service.create(alice, input(await connect(db.path)));
    db.sql('ALTER TABLE customers ADD COLUMN phone TEXT');
    await scheduled(id);
    db.sql('ALTER TABLE customers ADD COLUMN city TEXT');
    await scheduled(id);
    expect(sent).toHaveLength(2);
    expect(names()).toEqual(['*MODIFIED customers']);
  });

  it('is quiet when drift is undone, and alerts if it comes back', async () => {
    const db = database();
    const { id } = await service.create(alice, input(await connect(db.path)));
    db.sql('CREATE TABLE refunds (id INTEGER PRIMARY KEY)');
    await scheduled(id);
    db.sql('DROP TABLE refunds');
    await scheduled(id);
    expect((await state(id)).status).toBe('ok');
    expect(sent).toHaveLength(1);
    db.sql('CREATE TABLE refunds (id INTEGER PRIMARY KEY)');
    await scheduled(id);
    expect(sent).toHaveLength(2);
  });

  it('keeps the diff as it was, with the live side as the source', async () => {
    const db = database();
    const { id } = await service.create(alice, input(await connect(db.path)));
    db.sql('CREATE TABLE refunds (id INTEGER PRIMARY KEY)');
    await scheduled(id);
    db.sql('DROP TABLE refunds');
    const detail = await service.alert(alice, sent[0]!.input.alertId);
    expect(detail).toMatchObject({ monitorName: 'Shop schema', liveDialect: 'sqlite', baselineDialect: 'sqlite', kind: 'drift' });
    expect(detail.tables.map((t) => [t.status, t.sourceTable?.name, t.targetTable?.name])).toEqual([['ADDED', 'refunds', undefined]]);
    expect(detail).not.toHaveProperty('workspaceId');
  });
});

describe('how a snapshot differs from a live read', () => {
  const bare = { columns: [], indices: [], foreignKeys: [], triggers: [] };
  const cases = {
    'a table engine, which is not stored': { dialect: 'mysql', extra: { engine: 'InnoDB' }, more: [] },
    'the order of the keys in a sequence or a type': {
      dialect: 'postgres',
      extra: {},
      more: [
        { ...bare, name: 's1', objectType: 'SEQUENCE', sequence: { start: '1', increment: '1', dataType: 'bigint', cycle: false, cache: 1 } },
        { ...bare, name: 'mood', objectType: 'TYPE', userType: { metaType: 'E', attributes: [{ name: 'a', type: '' }] } },
      ],
    },
  };
  it.each(Object.entries(cases))('is not drift: %s', async (_what, { dialect, extra, more }) => {
    const { tables } = await resolver.loadScopedTables('sqlite', { database: database().path } as never, 'main', ['TABLE']);
    const live = [...tables.map((t) => ({ ...t, ...extra })), ...more];
    const fake = new DriftReader({
      resolver: {
        resolveRef: async () => ({ dialect, option: { host: 'h', database: 'shop', password: 'x' }, schema: 'shop' }),
        loadScopedTables: async () => ({ tables: live, warnings: [] }),
      } as never,
      lokee,
      capture: captureLiveSchemaFor(
        { resolver: { ...resolver, loadScopedTables: async () => ({ tables: live, warnings: [] }) } } as never,
        lokee
      ),
    });
    const { databaseId, versionId } = await fake.captureNow(alice, { connectionId: 'c' });
    const { found } = await fake.compare(alice, { connectionId: 'c' }, { kind: 'snapshot', databaseId, versionId });
    expect(found).toEqual([]);
  });
});

describe('another connection as the baseline', () => {
  it('compares the two, and alerts on the first difference', async () => {
    const staging = database();
    const production = database();
    const baseline = { kind: 'connection' as const, connectionId: await connect(staging.path, alice, 'Staging') };
    const { id, baselineLabel } = await service.create(alice, input(await connect(production.path), { baseline }));
    expect(baselineLabel).toBe('Staging / main');
    await scheduled(id);
    expect(sent).toEqual([]);
    staging.sql('CREATE TABLE refunds (id INTEGER PRIMARY KEY)');
    await scheduled(id);
    // Missing from the watched database, so it reads as removed.
    expect(names()).toEqual(['*REMOVED refunds']);
  });

  it('refuses to watch a schema against itself', async () => {
    const connectionId = await connect(database().path);
    await expect(
      service.create(alice, input(connectionId, { baseline: { kind: 'connection', connectionId } }))
    ).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('refuses itself when only one side names the schema of a SQLite file', async () => {
    const { id: connectionId } = await connections.create(alice, {
      name: 'No schema',
      dialect: 'sqlite',
      schema: '',
      option: { database: database().path } as never,
    });
    await expect(
      service.create(alice, input(connectionId, { baseline: { kind: 'connection', connectionId, schema: 'main' } }))
    ).rejects.toMatchObject({ code: 'invalid_input' });
  });
});

describe('a check that cannot finish', () => {
  it('shows as failed at once, keeps what was known, and emails on the second in a row only', async () => {
    const db = database();
    const connectionId = await connect(db.path);
    const { id } = await service.create(alice, input(connectionId));
    db.sql('CREATE TABLE refunds (id INTEGER PRIMARY KEY)');
    await scheduled(id);
    sent.length = 0;

    rmSync(db.path);
    await scheduled(id);
    const first = await state(id);
    expect(first).toMatchObject({ status: 'failed', openChanges: 1 });
    expect(first.lastError).toMatch(/file no longer exists/);
    expect(Date.parse(first.nextRunAt!) - clock.getTime()).toBe(RETRY_AFTER_MS);
    expect(sent).toEqual([]);

    for (let i = 0; i < 3; i++) await scheduled(id);
    expect(sent.map((m) => m.input.kind)).toEqual(['failed']);
    expect(sent[0]!.input.error).toMatch(/file no longer exists/);

    // Back as it was: the drift is old news, and the failure is over.
    db.sql(`${SCHEMA}; CREATE TABLE refunds (id INTEGER PRIMARY KEY)`);
    await scheduled(id);
    expect(await state(id)).toMatchObject({ status: 'drift', lastError: undefined });
    expect(sent).toHaveLength(1);

    // A new run of failures is told again.
    rmSync(db.path);
    await scheduled(id);
    await scheduled(id);
    expect(sent).toHaveLength(2);
  });

  it('fails when the connection was deleted', async () => {
    const connectionId = await connect(database().path);
    const { id } = await service.create(alice, input(connectionId));
    await connections.remove(alice, connectionId);
    await scheduled(id);
    expect(await state(id)).toMatchObject({ status: 'failed', connectionName: undefined, lastError: expect.stringMatching(/not found/i) });
  });

  it('fails when the baseline snapshot is gone', async () => {
    const { id, baseline } = await service.create(alice, input(await connect(database().path)));
    await (await getStore()).run('DELETE FROM lokee_versions WHERE id = ?', [(baseline as { versionId: string }).versionId]);
    await scheduled(id);
    expect(await state(id)).toMatchObject({ status: 'failed', lastError: expect.stringMatching(/snapshot no longer exists/i) });
  });

  it('fails when the check runs too long, instead of holding the monitor', async () => {
    const { id } = await service.create(alice, input(await connect(database().path)));
    const stuck = new DriftService({
      store,
      reader: { compare: () => new Promise(() => {}) } as never,
      mailer,
      connections,
      now: () => clock,
      timeoutMs: 20,
    });
    expect(await stuck.checkNow(alice, id)).toMatchObject({ status: 'failed', checking: false });
  });

  it('does not count someone pressing Check now towards the email', async () => {
    const db = database();
    const { id } = await service.create(alice, input(await connect(db.path)));
    rmSync(db.path);
    for (let i = 0; i < 4; i++) expect((await service.checkNow(alice, id)).status).toBe('failed');
    expect(sent).toEqual([]);
    // Nor does it use the email up: the schedule still tells people.
    await scheduled(id);
    expect(sent.map((m) => m.input.kind)).toEqual(['failed']);
  });
});

describe('delivery', () => {
  it('says when an alert was not delivered, and delivers it once the mail server works', async () => {
    const db = database();
    const { id } = await service.create(alice, input(await connect(db.path)));
    db.sql('CREATE TABLE refunds (id INTEGER PRIMARY KEY)');
    mail = 'broken';
    await scheduled(id);
    const failed = (await state(id)).lastAlert!;
    expect(failed.delivery).toBe('failed');
    expect(failed.deliveryError).toMatch(/mail server said no/);
    expect(failed.deliveryError).not.toContain('hunter2');

    mail = 'off';
    await scheduled(id);
    expect((await state(id)).lastAlert!.delivery).toBe('not_configured');

    mail = 'on';
    await scheduled(id);
    await scheduled(id);
    expect(sent).toHaveLength(1);
    expect((await state(id)).lastAlert!.delivery).toBe('sent');
    expect(await service.alerts(alice, id)).toHaveLength(1);
  });

  it('records the alert and sends nothing when nobody is named', async () => {
    const db = database();
    const { id } = await service.create(alice, input(await connect(db.path), { recipients: [] }));
    db.sql('CREATE TABLE refunds (id INTEGER PRIMARY KEY)');
    await scheduled(id);
    expect(sent).toEqual([]);
    expect((await state(id)).lastAlert).toMatchObject({ delivery: 'none', newCount: 1 });
  });
});

describe('accepting the current schema', () => {
  it('makes it the baseline, so it is no longer drift', async () => {
    const db = database();
    const { id } = await service.create(alice, input(await connect(db.path)));
    db.sql('CREATE TABLE refunds (id INTEGER PRIMARY KEY)');
    await scheduled(id);
    expect(await service.accept(alice, id)).toMatchObject({ status: 'ok', openChanges: 0 });
    await scheduled(id);
    expect(sent).toHaveLength(1);
    db.sql('DROP TABLE refunds');
    await scheduled(id);
    expect(names()).toEqual(['*REMOVED refunds']);
  });

  it('accepts nothing when the schema changed after the last alert, and reports that change', async () => {
    const db = database();
    const { id, baseline } = await service.create(alice, input(await connect(db.path)));
    db.sql('CREATE TABLE refunds (id INTEGER PRIMARY KEY)');
    await scheduled(id);
    db.sql('DROP TABLE orders');
    await expect(service.accept(alice, id)).rejects.toMatchObject({ code: 'conflict' });
    expect(await state(id)).toMatchObject({ status: 'drift', baseline });
    expect(names()).toContain('*REMOVED orders');
    // Seen now, so the same button works.
    expect((await service.accept(alice, id)).status).toBe('ok');
  });
});

describe('editing', () => {
  it('forgets what it knew when what is compared changes, and only then', async () => {
    const db = database();
    const connectionId = await connect(db.path);
    const { id, baseline } = await service.create(alice, input(connectionId));
    db.sql('CREATE TABLE refunds (id INTEGER PRIMARY KEY)');
    await scheduled(id);
    const renamed = await service.update(alice, id, input(connectionId, { baseline, name: 'Renamed', recipients: ['x@example.com'] }));
    expect(renamed).toMatchObject({ name: 'Renamed', status: 'drift', openChanges: 1 });
    await scheduled(id);
    expect(sent).toHaveLength(1);
    expect(await service.update(alice, id, input(connectionId))).toMatchObject({ status: 'waiting', openChanges: 0 });
  });

  it('discards a check that was running while the monitor was edited', async () => {
    const db = database();
    const connectionId = await connect(db.path);
    const { id, baseline } = await service.create(alice, input(connectionId));
    db.sql('CREATE TABLE refunds (id INTEGER PRIMARY KEY)');
    const editing = new DriftService({
      store,
      mailer,
      connections,
      now: () => clock,
      reader: {
        compare: async (...args: Parameters<DriftReader['compare']>) => {
          const found = await reader.compare(...args);
          await service.update(alice, id, input(connectionId, { baseline, name: 'Edited' }));
          return found;
        },
      } as never,
    });
    await editing.checkNow(alice, id);
    expect(await state(id)).toMatchObject({ name: 'Edited', status: 'waiting', checking: false });
    expect(await service.alerts(alice, id)).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('pauses without reading the database', async () => {
    const db = database();
    const { id } = await service.create(alice, input(await connect(db.path)));
    rmSync(db.path);
    expect(await service.setEnabled(alice, id, false)).toMatchObject({ enabled: false, nextRunAt: undefined });
    advance(24 * 3_600_000);
    expect((await store.due(clock, 100)).map((m) => m.id)).not.toContain(id);
    expect((await service.setEnabled(alice, id, true)).nextRunAt).toBeDefined();
  });

  it('refuses a baseline with nothing in it', async () => {
    const empty = database('CREATE TABLE x (id INTEGER); DROP TABLE x;');
    await expect(service.create(alice, input(await connect(empty.path)))).rejects.toMatchObject({
      code: 'invalid_input',
      message: expect.stringMatching(/no objects/i),
    });
  });
});

describe('two checks of one monitor', () => {
  it('run once: the second is refused, and a dead claim is taken over', async () => {
    const { id } = await service.create(alice, input(await connect(database().path)));
    const monitor = (await store.get(alice, id))!;
    expect(await store.claim(monitor, clock, monitor.nextRunAt!)).toBeTruthy();
    expect((await state(id)).checking).toBe(true);
    await expect(service.checkNow(alice, id)).rejects.toMatchObject({ code: 'conflict' });
    advance(CLAIM_STALE_MS + 1);
    expect((await service.checkNow(alice, id)).status).toBe('ok');
  });

  it('one due time is run by one process only', async () => {
    const { id } = await service.create(alice, input(await connect(database().path)));
    clock = new Date((await store.get(alice, id))!.nextRunAt!);
    const [first, second] = [(await store.due(clock, 100)), (await store.due(clock, 100))].map((l) => l.find((m) => m.id === id)!);
    await service.runScheduled(first!);
    // Read before the first ran, tried after it finished: the due time is gone.
    expect(await store.claim(second!, clock, null)).toBeNull();
  });
});

describe('workspaces', () => {
  it('keep their monitors and alerts to themselves', async () => {
    const db = database();
    const { id } = await service.create(alice, input(await connect(db.path)));
    db.sql('CREATE TABLE refunds (id INTEGER PRIMARY KEY)');
    await scheduled(id);
    const alertId = sent[0]!.input.alertId;
    expect((await service.overview(bob)).monitors).toEqual([]);
    const missing = { code: 'not_found' };
    await expect(service.alerts(bob, id)).rejects.toMatchObject(missing);
    await expect(service.alert(bob, alertId)).rejects.toMatchObject(missing);
    expect(await store.alert(bob, alertId)).toBeNull();
    await expect(service.checkNow(bob, id)).rejects.toMatchObject(missing);
    await expect(service.accept(bob, id)).rejects.toMatchObject(missing);
    await expect(service.setEnabled(bob, id, false)).rejects.toMatchObject(missing);
    await expect(service.remove(bob, id)).rejects.toMatchObject(missing);
    expect(await state(id)).toBeDefined();
  });

  it('cannot watch, or compare with, what another one saved', async () => {
    const theirs = await connect(database().path, bob);
    const { baseline } = await service.create(bob, input(theirs));
    const mine = await connect(database().path);
    for (const bad of [
      input(theirs),
      input(mine, { baseline }),
      input(mine, { baseline: { kind: 'connection', connectionId: theirs } }),
    ]) {
      await expect(service.create(alice, bad)).rejects.toMatchObject({ code: 'not_found' });
    }
  });

  it('stop checking when archived', async () => {
    const { id } = await service.create(bob, input(await connect(database().path, bob)));
    advance(3_600_000);
    const due = async () => (await store.due(clock, 100)).map((m) => m.id);
    expect(await due()).toContain(id);
    const metadata = await getStore();
    await metadata.run('UPDATE workspaces SET archived_at = ? WHERE id = ?', [clock.toISOString(), bob.workspaceId]);
    expect(await due()).not.toContain(id);
    await metadata.run('UPDATE workspaces SET archived_at = NULL WHERE id = ?', [bob.workspaceId]);
  });

  it('delete the alerts with the monitor', async () => {
    const db = database();
    const { id } = await service.create(alice, input(await connect(db.path)));
    db.sql('CREATE TABLE refunds (id INTEGER PRIMARY KEY)');
    await scheduled(id);
    await service.remove(alice, id);
    const left = await (await getStore()).all('SELECT id FROM drift_alerts WHERE monitor_id = ?', [id]);
    expect(left).toEqual([]);
  });

  it('refuses creating more than the per-workspace monitor cap', async () => {
    const cappedStore = {
      list: async () => Array.from({ length: 50 }, (_, i) => ({ id: `m-${i}` })),
    } as unknown as DriftStore;
    const captureSpy = async () => {
      throw new Error('should not capture when over cap');
    };
    const cappedService = new DriftService({
      store: cappedStore,
      reader: { captureNow: captureSpy } as never,
      mailer,
      connections,
      now: () => clock,
    });
    await expect(
      cappedService.create(alice, input('conn-1'))
    ).rejects.toMatchObject({ code: 'invalid_input', message: expect.stringMatching(/50/) });
  });
});
