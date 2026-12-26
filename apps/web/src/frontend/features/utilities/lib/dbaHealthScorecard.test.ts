/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import {
  collectScorecardIndexes,
  computeDbaHealthScorecard,
  describeScoreBasis,
  escapeHtml,
  exportScorecardHtml,
  exportScorecardJson,
  exportScorecardMarkdown,
} from './dbaHealthScorecard';

const LOCK_SUPPORT = {
  supported: true,
  canCancelQuery: true,
  canTerminateSession: true,
  hint: '',
};

const HEALTH_SUPPORT = {
  supported: true,
  canAnalyze: true,
  canVacuum: true,
  canOptimize: false,
  canInspectHealth: true,
  hint: '',
};

describe('computeDbaHealthScorecard', () => {
  it('scores 100 (healthy) when all probes report healthy metrics', () => {
    const report = computeDbaHealthScorecard({
      connectionLabel: 'Prod Analytics',
      dialect: 'postgres',
      generatedAt: '2026-12-04T12:00:00.000Z',
      pool: {
        maxConnections: 100,
        currentConnections: 30,
        activeConnections: 12,
        availableConnections: 70,
        waitCount: 0,
        details: [],
      },
      sessions: [
        {
          sessionId: '101',
          userName: 'app',
          clientHost: '10.0.0.1',
          databaseName: 'appdb',
          state: 'active',
          waitEvent: null,
          queryText: 'SELECT 1',
          connectedAt: null,
          applicationName: 'web',
        },
      ],
      locks: { support: LOCK_SUPPORT, locks: [], chains: [] },
      tableHealth: {
        support: HEALTH_SUPPORT,
        tables: [
          {
            schemaName: 'public',
            tableName: 'orders',
            liveRows: 10000,
            deadRows: 500,
            deadRatioPct: 5,
            bloatBytes: 1024,
            staleStats: false,
            lastAnalyzed: '2026-12-04',
            lastVacuumed: '2026-12-04',
          },
        ],
      },
      indexes: [
        { tableName: 'orders', indexName: 'idx_orders_user', isUnique: false, isPrimary: false, scanCount: 42 },
        { tableName: 'orders', indexName: 'pk_orders', isUnique: true, isPrimary: true, scanCount: 0 },
      ],
    });

    expect(report.score).toBe(100);
    expect(report.grade).toBe('healthy');
    expect(report.counts).toEqual({ critical: 0, warning: 0, healthy: 5, skipped: 5 });
  });

  it('applies exact critical deductions across the 5 live checks and clamps to [0, 100]', () => {
    const report = computeDbaHealthScorecard({
      connectionLabel: 'Busy Primary',
      dialect: 'postgres',
      generatedAt: '2026-12-04T12:00:00.000Z',
      pool: {
        maxConnections: 100,
        currentConnections: 90, // >= 85% -> -25
        activeConnections: 60,
        availableConnections: 10,
        waitCount: 4,
        details: [],
      },
      locks: {
        support: LOCK_SUPPORT,
        locks: [
          {
            blockedSessionId: '202',
            blockingSessionId: '101',
            blockedUser: 'app',
            blockingUser: 'etl',
            lockMode: 'RowExclusiveLock',
            lockedObject: 'public.orders',
            waitSeconds: 18, // >= 10s -> -25
            blockedQuery: 'UPDATE orders SET status = 1',
            blockingQuery: 'ALTER TABLE orders ADD COLUMN note text',
          },
        ],
        chains: [],
      },
      sessions: Array.from({ length: 5 }, (_, i) => ({
        sessionId: String(300 + i),
        userName: 'worker',
        clientHost: null,
        databaseName: 'appdb',
        state: i % 2 === 0 ? 'idle in transaction' : 'IDLE_IN_TRANSACTION', // >= 5 -> -15
        waitEvent: null,
        queryText: 'BEGIN',
        connectedAt: null,
        applicationName: 'job',
      })),
      tableHealth: {
        support: HEALTH_SUPPORT,
        tables: [
          {
            schemaName: 'public',
            tableName: 'events',
            liveRows: 1000,
            deadRows: 900,
            deadRatioPct: 47.4, // >= 40% -> -15
            bloatBytes: 50_000_000,
            staleStats: true,
            lastAnalyzed: null,
            lastVacuumed: null,
          },
        ],
      },
      indexes: Array.from({ length: 5 }, (_, i) => ({
        tableName: 'events',
        indexName: `idx_unused_${i}`,
        isUnique: false,
        isPrimary: false,
        scanCount: 0, // >= 5 -> -8
        sizeBytes: 5 * 1024 * 1024,
      })),
    });

    // 100 - 25 - 25 - 15 - 15 - 8 = 12
    expect(report.score).toBe(12);
    expect(report.grade).toBe('critical');
    expect(report.counts).toEqual({ critical: 4, warning: 1, healthy: 0, skipped: 5 });
  });

  it('applies exact warning deductions (pool 70-84%, short lock <10s, 1-4 idle-tx, 20-39% bloat, 1-4 unused or >=100MB)', () => {
    const report = computeDbaHealthScorecard({
      connectionLabel: 'Staging DB',
      dialect: 'postgres',
      pool: {
        maxConnections: 100,
        currentConnections: 75, // -10
        activeConnections: 20,
        availableConnections: 25,
        waitCount: 0,
        details: [],
      },
      locks: {
        support: LOCK_SUPPORT,
        locks: [
          {
            blockedSessionId: '20',
            blockingSessionId: '10',
            blockedUser: 'a',
            blockingUser: 'b',
            lockMode: 'ShareLock',
            lockedObject: 'items',
            waitSeconds: 3, // -10
            blockedQuery: 'SELECT * FROM items FOR UPDATE',
            blockingQuery: 'UPDATE items SET qty = 2',
          },
        ],
        chains: [],
      },
      sessions: [
        {
          sessionId: '11',
          userName: 'api',
          clientHost: null,
          databaseName: 'app',
          state: 'idle in transaction', // -5
          waitEvent: null,
          queryText: 'BEGIN',
          connectedAt: null,
          applicationName: null,
        },
      ],
      tableHealth: {
        support: HEALTH_SUPPORT,
        tables: [
          {
            schemaName: 'public',
            tableName: 'logs',
            liveRows: 750,
            deadRows: 250,
            deadRatioPct: null, // computed 25% -> -8
            bloatBytes: null,
            staleStats: false,
            lastAnalyzed: null,
            lastVacuumed: null,
          },
        ],
      },
      indexes: [
        {
          tableName: 'logs',
          indexName: 'idx_logs_tag',
          isUnique: false,
          isPrimary: false,
          scanCount: 0, // 1 unused, small -> -3
          sizeBytes: 1024 * 1024,
        },
      ],
    });

    // 100 - 10 - 10 - 5 - 8 - 3 = 64
    expect(report.score).toBe(64);
    expect(report.grade).toBe('warning');
    expect(report.counts).toEqual({ critical: 0, warning: 5, healthy: 0, skipped: 5 });
  });

  it('applies -8 when unused indexes total >= 100 MB even if fewer than 5', () => {
    const report = computeDbaHealthScorecard({
      connectionLabel: 'Large Index DB',
      dialect: 'postgres',
      indexes: [
        {
          tableName: 'audit',
          indexName: 'idx_audit_huge',
          isUnique: false,
          isPrimary: false,
          scanCount: 0,
          sizeBytes: 120 * 1024 * 1024,
        },
      ],
    });
    const idxCheck = report.checks.find((c) => c.id === 'unused-indexes')!;
    expect(idxCheck.severity).toBe('warning');
    expect(idxCheck.deduction).toBe(8);
    // Only this check ran, and it lost all 8 of its points: the skipped
    // checks do not top the score up to 92, and 50 is as low as warnings go.
    expect(report.score).toBe(50);
    expect(report.grade).toBe('warning');
    expect(report.scoredChecks).toBe(1);
  });

  it('degrades gracefully with Skipped checks for unsupported dialects (e.g. SQLite)', () => {
    const report = computeDbaHealthScorecard({
      connectionLabel: 'Local SQLite',
      dialect: 'sqlite',
      pool: null,
      sessions: null,
      locks: {
        support: { supported: false, canCancelQuery: false, canTerminateSession: false, hint: 'SQLite is file-based.' },
        locks: [],
        chains: [],
      },
      tableHealth: null,
      indexes: [
        { tableName: 'users', indexName: 'idx_users_email', isUnique: false, isPrimary: false, scanCount: null },
      ],
    });

    // Nothing ran, so there is no score — it used to read 100 / 100.
    expect(report.score).toBeNull();
    expect(report.grade).toBe('unscored');
    expect(report.counts).toEqual({ critical: 0, warning: 0, healthy: 0, skipped: 10 });
    expect(report.checks.every((c) => c.severity === 'skipped')).toBe(true);
  });

  it('merges catalog tables, batch fragmentation, and index sizes in collectScorecardIndexes', () => {
    const out = collectScorecardIndexes(
      [
        {
          name: 'orders',
          objectType: 'TABLE',
          columns: [],
          foreignKeys: [],
          indices: [
            { name: 'pk_orders', columns: ['id'], unique: true, constraint: true },
            { name: 'idx_orders_status', columns: ['status'], unique: false },
          ],
        },
      ],
      {
        dialect: 'postgres',
        schema: 'public',
        results: [
          {
            table: 'orders',
            ok: true,
            rows: [
              { indexName: 'pk_orders', fragmentationPercent: 1, scanCount: 0 },
              { indexName: 'idx_orders_status', fragmentationPercent: 12, scanCount: 0 },
            ],
            defrag: {},
          },
        ],
      },
      [
        {
          schemaName: 'public',
          objectName: 'idx_orders_status',
          objectType: 'index',
          tableName: 'orders',
          totalBytes: 2048,
          dataBytes: null,
          indexBytes: 2048,
          rowCount: null,
        },
      ],
    );

    expect(out).toEqual([
      { tableName: 'orders', indexName: 'pk_orders', isUnique: true, isPrimary: true, scanCount: 0, sizeBytes: null },
      { tableName: 'orders', indexName: 'idx_orders_status', isUnique: false, isPrimary: false, scanCount: 0, sizeBytes: 2048 },
    ]);
  });
});

describe('DBA Health Scorecard exporters & security', () => {
  it('escapes HTML entities strictly in exportScorecardHtml to prevent XSS', () => {
    const xssPayload = `<script>alert("xss'&")</script>`;
    expect(escapeHtml(xssPayload)).toBe('&lt;script&gt;alert(&quot;xss&#39;&amp;&quot;)&lt;/script&gt;');

    const report = computeDbaHealthScorecard({
      connectionLabel: `Prod ${xssPayload}`,
      dialect: 'postgres',
      generatedAt: '2026-12-04T12:00:00.000Z',
      system: {
        cpuCount: 4,
        cpuUsagePercent: 10,
        memoryTotalBytes: null,
        memoryUsedBytes: null,
        memoryAvailableBytes: null,
        storageTotalBytes: null,
        storageUsedBytes: null,
        storageAvailableBytes: null,
        uptimeSeconds: 100,
        serverVersion: `PostgreSQL 16 <img src=x onerror=alert(1)>`,
        details: [],
      },
      tableHealth: {
        support: HEALTH_SUPPORT,
        tables: [
          {
            schemaName: 'public',
            tableName: `evil"'><svg onload=alert(1)>`,
            liveRows: 100,
            deadRows: 200,
            deadRatioPct: 66.7,
            bloatBytes: null,
            staleStats: false,
            lastAnalyzed: null,
            lastVacuumed: null,
          },
        ],
      },
    });

    const html = exportScorecardHtml(report);
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<svg onload');
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&#39;&amp;&quot;)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('evil&quot;&#39;&gt;&lt;svg onload=alert(1)&gt;');
  });

  it('never leaks credentials, passwords, or connection URIs in Markdown, JSON, or HTML exports', () => {
    const report = computeDbaHealthScorecard({
      connectionLabel: 'Analytics postgres://admin:SuperSecretPass123@db.internal:5432/prod',
      dialect: 'postgres',
      generatedAt: '2026-12-04T12:00:00.000Z',
    });

    const md = exportScorecardMarkdown(report);
    const json = exportScorecardJson(report);
    const html = exportScorecardHtml(report);

    for (const out of [md, json, html]) {
      expect(out).not.toContain('SuperSecretPass123');
      expect(out).not.toContain('db.internal:5432');
      expect(out).not.toContain('admin:');
    }

    const parsed = JSON.parse(json) as Record<string, unknown>;
    expect(parsed).not.toHaveProperty('password');
    expect(parsed).not.toHaveProperty('host');
    expect(parsed).not.toHaveProperty('port');
    expect(parsed).not.toHaveProperty('connectionString');
    expect(parsed.score).toBeNull();
    expect(md).toContain('# DBA Health Scorecard');
    expect(md).toContain('Not scored: all 10 checks were skipped');
  });

  it('redacts URI credentials from skipReasons in all exported formats', () => {
    const report = computeDbaHealthScorecard({
      connectionLabel: 'Prod DB',
      dialect: 'postgres',
      generatedAt: '2026-12-04T12:00:00.000Z',
      pool: null,
      skipReasons: {
        'connection-pool': 'Connection failed for postgres://dba_admin:TopSecret99@prod-db.internal:5432/app',
      },
    });

    const md = exportScorecardMarkdown(report);
    const json = exportScorecardJson(report);
    const html = exportScorecardHtml(report);

    for (const out of [md, json, html]) {
      expect(out).not.toContain('TopSecret99');
      expect(out).not.toContain('dba_admin:');
      expect(out).not.toContain('prod-db.internal:5432');
      expect(out).toContain('[redacted-uri]');
    }
  });

  describe('P2: skipped checks do not count as passing', () => {
    const healthyPool = {
      maxConnections: 100,
      currentConnections: 10,
      activeConnections: 2,
      availableConnections: 90,
      waitCount: 0,
      details: [],
    };

    it('scores Db2 over what ran and skips idle-in-tx and bloat it cannot measure', () => {
      const report = computeDbaHealthScorecard({
        connectionLabel: 'Db2',
        dialect: 'db2',
        pool: healthyPool,
        sessions: [
          { sessionId: '1', userName: 'DB2INST1', clientHost: null, databaseName: null, state: 'UOWWAIT', waitEvent: null, queryText: null, connectedAt: null, applicationName: null },
        ],
        locks: { support: { supported: true, canCancelQuery: false, canTerminateSession: true, hint: '' }, locks: [], chains: [] },
        tableHealth: {
          support: { ...HEALTH_SUPPORT, canInspectHealth: true },
          tables: [
            { schemaName: 'DEMO_A', tableName: 'ORDERS', liveRows: 10, deadRows: null, deadRatioPct: null, bloatBytes: null, staleStats: false, lastAnalyzed: null, lastVacuumed: null },
          ],
        },
        indexes: null,
      });
      const byId = new Map(report.checks.map((c) => [c.id, c]));
      expect(byId.get('idle-in-transaction')!.severity).toBe('skipped');
      expect(byId.get('idle-in-transaction')!.summary).toMatch(/Db2 sessions do not report/);
      expect(byId.get('table-bloat')!.severity).toBe('skipped');
      expect(byId.get('table-bloat')!.summary).not.toMatch(/vacuum/i);
      expect(report.scoredChecks).toBe(2);
      expect(report.score).toBe(100);
      expect(describeScoreBasis(report)).toBe(
        '100 / 100 over 2 of 10 checks (skipped, not counted: Idle-in-Transaction Sessions, Table Dead-Tuple Ratio / Bloat, Unused Indexes, IDs Running Out, Transaction ID Limit, Recent Full Backup, Unfinished Indexes and Constraints, Tables Without a Primary Key)',
      );
    });

    it('does not read SQL Server modification counters as dead tuples', () => {
      const report = computeDbaHealthScorecard({
        connectionLabel: 'MSSQL',
        dialect: 'sqlserver',
        tableHealth: {
          support: HEALTH_SUPPORT,
          tables: [
            { schemaName: 'dbo', tableName: 'orders', liveRows: 100, deadRows: 900, deadRatioPct: null, bloatBytes: null, staleStats: true, lastAnalyzed: null, lastVacuumed: null },
          ],
        },
      });
      const bloat = report.checks.find((c) => c.id === 'table-bloat')!;
      expect(bloat.severity).toBe('skipped');
      expect(bloat.summary).toMatch(/SQL Server does not count dead rows/);
    });

    it('uses engine wording in recommendations (no PgBouncer / vacuum on MySQL)', () => {
      const report = computeDbaHealthScorecard({
        connectionLabel: 'MariaDB',
        dialect: 'mariadb',
        pool: { ...healthyPool, currentConnections: 95 },
        sessions: [
          { sessionId: '7', userName: 'app', clientHost: null, databaseName: null, state: 'idle in transaction', waitEvent: null, queryText: null, connectedAt: null, applicationName: null },
        ],
      });
      const byId = new Map(report.checks.map((c) => [c.id, c]));
      expect(byId.get('connection-pool')!.recommendation).toMatch(/ProxySQL/);
      expect(byId.get('connection-pool')!.recommendation).not.toMatch(/PgBouncer/);
      expect(byId.get('idle-in-transaction')!.recommendation).not.toMatch(/vacuum|idle_in_transaction_session_timeout/i);
    });
  });
});
