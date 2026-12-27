/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The record of what the AI was asked and allowed to do (`assistant_activity`).
 *
 * Unlike most activity logs a failed write is not swallowed: a query the
 * record could not take does not run.
 */
import { randomUUID } from 'node:crypto';
import type { Tokens } from '@foxschema/ai';
import type { AssistantActivity, AssistantSettings } from '@foxschema/shared';
import { getStore } from '../../database/store';
import { redactCredentials } from '../../platform/http/redact';
import type { WorkspaceScope } from '../../platform/http/scope';
import { OFF_TOPIC_MINUTES } from './assistant-guards';

const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();

export interface ActivityEntry {
  connection: { id: string; name: string };
  action: AssistantActivity['action'];
  sql?: string;
  detail?: string;
}

export interface Spending extends Tokens {
  day: string;
  /** Null when the account is gone. */
  person: string | null;
  model: string;
  messages: number;
}

export class AssistantActivityStore {
  /** The new line's id, for `finish`. */
  async record(scope: WorkspaceScope, entry: ActivityEntry): Promise<string> {
    const id = randomUUID();
    await (await getStore()).run(
      `INSERT INTO assistant_activity (id, workspace_id, user_id, connection_id, connection_name, action, sql_text, detail, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        scope.workspaceId,
        scope.userId,
        entry.connection.id,
        entry.connection.name,
        entry.action,
        entry.sql === undefined ? null : redactCredentials(entry.sql),
        entry.detail ?? null,
        new Date(Date.now()).toISOString(),
      ]
    );
    return id;
  }

  /** What answering took. Kept for an answer that failed too: it was paid for. */
  async spent(id: string, model: string, { input, cached, output }: Tokens): Promise<void> {
    await (await getStore()).run('UPDATE assistant_activity SET model = ?, input_tokens = ?, cached_tokens = ?, output_tokens = ? WHERE id = ?', [
      model,
      input,
      cached,
      output,
      id,
    ]);
  }

  /** How an approved query ended. The approval itself is already on record. */
  async finish(id: string, detail: string): Promise<void> {
    await (await getStore()).run('UPDATE assistant_activity SET detail = ? WHERE id = ?', [detail, id]).catch(() => undefined);
  }

  /**
   * What made Claude work in the last 24 hours, for this person and for the
   * whole install: the key and its bill are shared by every workspace.
   */
  async usage(scope: Pick<WorkspaceScope, 'userId'>): Promise<{ mine: number; all: number; tokens: number; offTopic: number }> {
    const rows = await (await getStore()).all<{ userId: string; action: string; n: number | string; tokens: number | string }>(
      `SELECT user_id AS "userId", action AS "action", COUNT(*) AS "n",
              SUM(COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)) AS "tokens"
         FROM assistant_activity
        WHERE at > ? AND (action IN ('asked', 'approved', 'declined') OR (action = 'off_topic' AND at > ?))
        GROUP BY user_id, action`,
      [ago(24 * 60), ago(OFF_TOPIC_MINUTES)]
    );
    const used = { mine: 0, all: 0, tokens: 0, offTopic: 0 };
    for (const row of rows) {
      const mine = row.userId === scope.userId;
      used.tokens += Number(row.tokens);
      if (row.action === 'off_topic') used.offTopic += mine ? Number(row.n) : 0;
      else {
        used.all += Number(row.n);
        used.mine += mine ? Number(row.n) : 0;
      }
    }
    return used;
  }

  /** The last 24 hours by model, for the whole install. */
  async tokensByModel(): Promise<AssistantSettings['tokensToday']> {
    const rows = await (await getStore()).all<Record<'model' | 'messages' | 'input' | 'output', string | number>>(
      `SELECT model AS "model", COUNT(*) AS "messages", SUM(COALESCE(input_tokens, 0)) AS "input", SUM(COALESCE(output_tokens, 0)) AS "output"
         FROM assistant_activity WHERE at > ? AND model IS NOT NULL GROUP BY model`,
      [ago(24 * 60)]
    );
    return rows
      .map((r) => ({ model: String(r.model), messages: Number(r.messages), input: Number(r.input), output: Number(r.output) }))
      .sort((a, b) => b.input + b.output - (a.input + a.output));
  }

  /** Tokens by day (UTC), person and model, for the whole install. */
  async spending(days: number): Promise<Spending[]> {
    const from = new Date(Date.now() - (days - 1) * 24 * 60 * 60_000).toISOString().slice(0, 10);
    const rows = await (await getStore()).all<Record<'day' | 'model' | 'messages' | 'input' | 'cached' | 'output', string | number> & { person: string | null }>(
      `SELECT SUBSTR(a.at, 1, 10) AS "day", u.email AS "person", a.model AS "model", COUNT(*) AS "messages",
              SUM(COALESCE(a.input_tokens, 0)) AS "input", SUM(COALESCE(a.cached_tokens, 0)) AS "cached", SUM(COALESCE(a.output_tokens, 0)) AS "output"
         FROM assistant_activity a LEFT JOIN users u ON u.id = a.user_id
        WHERE a.at >= ? AND a.model IS NOT NULL
        GROUP BY SUBSTR(a.at, 1, 10), u.email, a.model`,
      [from]
    );
    // Some databases count in strings.
    return rows.map((r) => ({
      day: String(r.day),
      person: r.person,
      model: String(r.model),
      messages: Number(r.messages),
      input: Number(r.input),
      cached: Number(r.cached),
      output: Number(r.output),
    }));
  }

  /** This workspace's lines, newest first. */
  async list(scope: WorkspaceScope, limit = 100): Promise<AssistantActivity[]> {
    return (await getStore()).all<AssistantActivity>(
      `SELECT a.id AS "id", a.at AS "at", u.email AS "userEmail", a.connection_name AS "connectionName",
              a.action AS "action", a.sql_text AS "sql", a.detail AS "detail",
              a.model AS "model", a.input_tokens AS "inputTokens", a.output_tokens AS "outputTokens"
         FROM assistant_activity a LEFT JOIN users u ON u.id = a.user_id
        WHERE a.workspace_id = ?
        ORDER BY a.at DESC
        LIMIT ?`,
      [scope.workspaceId, limit]
    );
  }
}
