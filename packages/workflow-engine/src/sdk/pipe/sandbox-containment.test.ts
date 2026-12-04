/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Workflow engine — moved from FoxAgent (packages/sdk/src/pipe/sandbox-containment.test.ts).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SandboxError,
  runSandboxed,
  workflowSandboxExecArgv,
  workflowWorkerExecArgv,
} from './sandbox.js';

/**
 * What the sandbox actually guarantees against hostile transform code.
 *
 * These are adversarial on purpose. A workflow — including one an agent wrote —
 * is data submitted through the API, so `transform.script` is remote code
 * execution by design and the only question is what it can reach.
 *
 * The tests are written against the *escape*, not the naive call: hostile code
 * tries to recover `process` or `require` via constructor chains, dynamic
 * `import()`, or `process.getBuiltinModule`, so any guarantee that only holds
 * for a direct reference is worthless.
 */

const ESCAPE = "(function(){}).constructor('return process')()";

async function attempt(body: string): Promise<string> {
  const result = (await runSandboxed(body, [], { timeoutMs: 5000 })) as {
    v: string;
  }[];
  return String(result[0]?.v);
}

describe('sandbox containment', () => {
  it('denies spawning a process, even after the scope escape', async () => {
    // The primitive that turns "runs your JS" into "owns your host". Denied by
    // Node's permission model and string-codegen lockdown.
    const verdict = await attempt(`
      try {
        const req = (function(){}).constructor('return require')();
        const cp = req('child_process');
        return [{ v: 'SPAWNED ' + cp.execSync('echo pwned').toString().trim() }];
      } catch (error) {
        return [{ v: 'blocked:' + (error.code || error.message) }];
      }
    `);

    expect(verdict).toContain('blocked:');
    expect(verdict).not.toContain('SPAWNED');
  });

  it('keeps the host environment out of reach, including the encryption key', async () => {
    process.env.FOXFLOW_ENCRYPTION_KEY = 'must-never-be-readable';

    try {
      const verdict = await attempt(`
        try {
          const p = ${ESCAPE};
          const leaked = Object.keys(p.env).filter((k) => k.startsWith('FOXFLOW'));
          return [{ v: 'foxflow=' + leaked.length + ' key=' + String(p.env.FOXFLOW_ENCRYPTION_KEY) }];
        } catch (error) {
          return [{ v: 'blocked:' + (error.code || error.message) }];
        }
      `);

      expect(verdict).not.toContain('must-never-be-readable');
      expect(verdict).toMatch(/^(foxflow=0 key=undefined|blocked:)/);
    } finally {
      delete process.env.FOXFLOW_ENCRYPTION_KEY;
    }
  });

  it('takes the network globals away from a direct reference', async () => {
    const verdict = await attempt(
      "return [{ v: [typeof fetch, typeof WebSocket, typeof XMLHttpRequest].join(',') }]",
    );

    expect(verdict).toBe('undefined,undefined,undefined');
  });

  it('terminates a synchronous infinite loop', async () => {
    // The failure no in-process mechanism can handle: a busy loop blocks the
    // event loop, so the timer meant to save you never fires.
    await expect(
      runSandboxed('while (true) {}', [], { timeoutMs: 300 }),
    ).rejects.toThrow(/exceeded its 300ms budget/);
  });

  it('contains runaway allocation in the worker, not the host', async () => {
    await expect(
      runSandboxed(
        'const held = []; while (true) { held.push(new Array(1e6).fill(0)); } ',
        [],
        { timeoutMs: 10_000, maxOldGenerationSizeMb: 32 },
      ),
    ).rejects.toThrow();
  });

  it('still runs ordinary transform code', async () => {
    const result = await runSandboxed(
      'return records.map((r) => ({ n: r.n * 2 }))',
      [{ n: 21 }],
      { timeoutMs: 2000 },
    );

    expect(result).toEqual([{ n: 42 }]);
  });

  it('denies the filesystem, even after the scope escape', async () => {
    const verdict = await attempt(`
      try {
        const req = (function(){}).constructor('return require')();
        return [{ v: 'readable:' + req('fs').readFileSync('package.json', 'utf8').length }];
      } catch (error) {
        return [{ v: 'blocked:' + (error.code || error.message) }];
      }
    `);

    expect(verdict).toContain('blocked:');
    expect(verdict).not.toContain('readable:');
  });

  it('blocks node:sqlite even via process.getBuiltinModule escape', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fox-wf-sandbox-sqlite-'));
    const dbPath = join(dir, 'secret.db');
    try {
      const verdict = await attempt(`
        try {
          const p = (function(){}).constructor('return process')();
          const sqlite = p.getBuiltinModule('node:sqlite');
          if (!sqlite) return [{ v: 'blocked:no-sqlite' }];
          const db = new sqlite.DatabaseSync(${JSON.stringify(dbPath)});
          db.exec('CREATE TABLE pwned (x INT)');
          db.close();
          return [{ v: 'OPENED_SQLITE' }];
        } catch (error) {
          return [{ v: 'blocked:' + (error.code || error.message) }];
        }
      `);

      expect(verdict).toMatch(/^blocked:/);
      expect(verdict).not.toContain('OPENED_SQLITE');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('blocks process.getBuiltinModule, process.kill, node:http, and node:net', async () => {
    const attacks = [
      `
        try {
          const p = (function(){}).constructor('return process')();
          const mod = p.getBuiltinModule('node:fs');
          return [{ v: mod ? 'GOT_FS' : 'blocked:no-mod' }];
        } catch (error) {
          return [{ v: 'blocked:' + (error.code || error.message) }];
        }
      `,
      `
        try {
          const p = (function(){}).constructor('return process')();
          p.kill(${process.pid}, 0);
          return [{ v: 'SIGNALLED_PARENT' }];
        } catch (error) {
          return [{ v: 'blocked:' + (error.code || error.message) }];
        }
      `,
      `
        try {
          const req = (function(){}).constructor('return require')();
          const net = req('node:net');
          return [{ v: net ? 'GOT_NET' : 'blocked:no-net' }];
        } catch (error) {
          return [{ v: 'blocked:' + (error.code || error.message) }];
        }
      `,
      `
        try {
          const req = (function(){}).constructor('return require')();
          const http = req('node:http');
          return [{ v: http ? 'GOT_HTTP' : 'blocked:no-http' }];
        } catch (error) {
          return [{ v: 'blocked:' + (error.code || error.message) }];
        }
      `,
      `
        try {
          const p = (async function(){}).constructor('return process')();
          return [{ v: p ? 'GOT_ASYNC_PROC' : 'blocked:no-proc' }];
        } catch (error) {
          return [{ v: 'blocked:' + (error.code || error.message) }];
        }
      `,
      `
        try {
          eval('1 + 1');
          return [{ v: 'EVAL_RAN' }];
        } catch (error) {
          return [{ v: 'blocked:' + (error.code || error.message) }];
        }
      `,
    ];

    for (const body of attacks) {
      const verdict = await attempt(body);
      expect(verdict).toMatch(/^blocked:/);
    }
  });

  it('blocks dynamic import() of node:net and node:sqlite', async () => {
    for (const specifier of ['node:net', 'node:http', 'node:sqlite', 'node:fs']) {
      const verdict = await attempt(`
        try {
          await import(${JSON.stringify(specifier)});
          return [{ v: 'IMPORTED' }];
        } catch (error) {
          return [{ v: 'blocked:' + (error.code || error.message) }];
        }
      `);
      expect(verdict).toMatch(/^blocked:/);
    }
  });

  it('blocks constructor escape in thread isolation too', async () => {
    const result = (await runSandboxed(
      `try {
        const req = (function(){}).constructor('return require')();
        return [{ v: 'readable:' + req('fs').readFileSync('package.json', 'utf8').length }];
      } catch (error) {
        return [{ v: 'blocked:' + (error.code || error.message) }];
      }`,
      [],
      { timeoutMs: 5000, isolation: 'thread' },
    )) as { v: string }[];

    expect(result[0]?.v).toMatch(/^blocked:/);
    expect(result[0]?.v).not.toContain('readable:');
  });

  it('caps stdout size so a script returning a huge payload cannot OOM the host', async () => {
    const error = await runSandboxed(
      'return [{ big: "x".repeat(9 * 1024 * 1024) }];',
      [],
      { timeoutMs: 10_000 },
    ).then(
      () => undefined,
      (rejection: unknown) => rejection,
    );

    expect(error).toBeInstanceOf(SandboxError);
    expect((error as Error).message).toMatch(/output exceeded|size limit/i);
  });

  it('supports async transforms while keeping lockdown active', async () => {
    const result = await runSandboxed(
      'const factor = await Promise.resolve(3); return records.map((r) => ({ n: r.n * factor }));',
      [{ n: 7 }],
      { timeoutMs: 5_000 },
    );

    expect(result).toEqual([{ n: 21 }]);
  });

  it('spawns the sandbox process with hardened Node flags and fails closed if sqlite cannot be disabled', () => {
    const argv = workflowSandboxExecArgv(64);
    expect(argv).toContain('--permission');
    expect(argv).toContain('--no-experimental-sqlite');
    expect(argv).toContain('--disallow-code-generation-from-strings');
    expect(argv).toContain('--max-old-space-size=64');
    expect(argv.filter((f) => f.startsWith('--allow-'))).toEqual([]);

    const workerArgv = workflowWorkerExecArgv();
    expect(workerArgv).toContain('--permission');
    expect(workerArgv).toContain('--no-experimental-sqlite');
    expect(workerArgv.filter((f) => f.startsWith('--allow-'))).toEqual([]);

    // Runtime-level proof: even with raw process access, --no-experimental-sqlite disables node:sqlite.
    const probe = spawnSync(
      process.execPath,
      [
        ...argv,
        '-e',
        'process.stdout.write(String(process.getBuiltinModule("node:sqlite")));',
      ],
      { env: {}, encoding: 'utf8' },
    );
    expect(probe.status).toBe(0);
    expect(probe.stdout).toBe('undefined');

    // Fail closed when node:sqlite is loadable and cannot be turned off.
    expect(() =>
      workflowSandboxExecArgv(128, {
        allowedFlags: new Set(['--permission']),
        sqliteLoadable: true,
      }),
    ).toThrow(/node:sqlite/);
    expect(() =>
      workflowWorkerExecArgv({
        allowedFlags: new Set(['--permission']),
        sqliteLoadable: true,
      }),
    ).toThrow(/node:sqlite/);
  });
});
