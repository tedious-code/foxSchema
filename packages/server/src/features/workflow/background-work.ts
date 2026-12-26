/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Whether workflows still have something to do when nobody has Fox open. The
 * desktop app asks before it quits: with work left it stays in the menu bar
 * instead of stopping this server.
 */
import type { WorkflowEngineHost } from './runtime/engine-host';

export interface BackgroundWork {
  /** Workflows that can start by themselves: on a schedule or a webhook. */
  automatic: number;
  /** Runs under way or about to start. One that waits for a person's answer is not. */
  running: number;
}

type Engine = Pick<WorkflowEngineHost, 'settings'> & {
  backend: Pick<WorkflowEngineHost['backend'], 'injectHttp'>;
  ctx?: Pick<NonNullable<WorkflowEngineHost['ctx']>, 'workflows' | 'runs'>;
};

const STARTS_BY_ITSELF = new Set(['cron', 'webhook']);
const UNDER_WAY = new Set(['queued', 'running']);

async function list<T>(engine: Engine, url: string): Promise<T[]> {
  const res = await engine.backend.injectHttp({ method: 'GET', url, headers: {} });
  const body: unknown = res.statusCode === 200 ? JSON.parse(Buffer.from(res.bodyBase64, 'base64').toString('utf8')) : null;
  if (!Array.isArray(body)) throw new Error(`The workflow engine did not answer ${url}`);
  return body as T[];
}

export async function readBackgroundWork(engine: Engine | undefined): Promise<BackgroundWork> {
  if (!engine) return { automatic: 0, running: 0 };
  const { state } = await engine.settings.getConfig();
  const [workflows, runs] = await Promise.all([
    engine.ctx ? engine.ctx.workflows.list() : list<{ triggers?: { kind: string; enabled: boolean }[] }>(engine, '/engine/workflows'),
    engine.ctx ? engine.ctx.runs.list(undefined, { limit: 200 }) : list<{ status: string }>(engine, '/engine/runs?limit=200'),
  ]);
  return {
    // Disabled and Draining start nothing new, but what runs is finished.
    automatic:
      state === 'enabled'
        ? workflows.filter((w) => w.triggers?.some((t) => t.enabled && STARTS_BY_ITSELF.has(t.kind))).length
        : 0,
    running: runs.filter((run) => UNDER_WAY.has(run.status)).length,
  };
}
