/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import type { CredentialStore } from '../../common/index.js';
import type { PipeContext, RecordBatch } from '../../registry/index.js';
import { ChatNotifySinkPipe, scrubWebhookUrl } from './chat.js';

const SLACK_HOOK =
  'https://hooks.slack.com/services/T00000000/B00000000/SECRET_SLACK_TOKEN_999999';
const DISCORD_HOOK =
  'https://discord.com/api/webhooks/123456789012345/SECRET_DISCORD_TOKEN_888888';
const TEAMS_HOOK =
  'https://contoso.webhook.office.com/webhookb2/aaaa/IncomingWebhook/SECRET_TEAMS_TOKEN_777/bbbb';
const GENERIC_HOOK = 'https://alerts.example.com/webhooks/notify?token=SECRET_QUERY_TOKEN_666';

function makeContext(
  config: Record<string, unknown>,
  secret?: Record<string, unknown>,
  extra: Partial<PipeContext> = {},
): PipeContext {
  return {
    workflowRunId: 'run-42',
    pipelineId: 'main-pipeline',
    pipe: {
      id: 'chat-alert',
      type: 'sink.notify.chat',
      role: 'sink',
      config,
      concurrency: 1,
      ...(secret ? { credentialId: 'chat-cred' } : {}),
    },
    credentials: {
      revealSecret: async (id: string) => (id === 'chat-cred' ? secret : undefined),
    } as unknown as CredentialStore,
    ...extra,
  };
}

const batchOf = (records: Record<string, unknown>[]): RecordBatch => ({
  id: 'batch-1',
  partitionId: '0',
  records,
});

function mockOkFetch() {
  const calls: Array<{ url: string; init: RequestInit; body: Record<string, unknown> }> = [];
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    calls.push({ url, init: init ?? {}, body });
    return new Response('ok', { status: 200 });
  });
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}

describe('scrubWebhookUrl', () => {
  it('redacts path tokens, query strings, and userinfo to host-only', () => {
    expect(scrubWebhookUrl(SLACK_HOOK)).toBe('https://hooks.slack.com/***');
    expect(scrubWebhookUrl(DISCORD_HOOK)).toBe('https://discord.com/***');
    expect(scrubWebhookUrl(GENERIC_HOOK)).toBe('https://alerts.example.com/***');
    expect(scrubWebhookUrl('https://user:pass@alerts.example.com/secret')).toBe(
      'https://alerts.example.com/***',
    );
    expect(scrubWebhookUrl('not a url')).toBe('[redacted-webhook-url]');
  });
});

describe('sink.notify.chat', () => {
  it('formats a Slack Block Kit summary payload with sample rows and mention', async () => {
    const { calls, fetchImpl } = mockOkFetch();
    const sink = new ChatNotifySinkPipe({ fetch: fetchImpl });

    const result = await sink.write(
      batchOf([
        { id: 1, status: 'failed' },
        { id: 2, status: 'failed' },
        { id: 3, status: 'failed' },
      ]),
      makeContext(
        {
          provider: 'slack',
          webhookUrl: '{{secrets.webhookUrl}}',
          title: '{{workflow.name}}: {{count}} failures',
          message: 'Detected {{count}} failed jobs in {{vars.env}}.',
          severity: 'error',
          mention: '<!channel>',
          maxSampleRows: 2,
        },
        { webhookUrl: SLACK_HOOK },
        {
          variables: { env: 'prod', workflow: { name: 'Nightly ETL' } },
        },
      ),
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(SLACK_HOOK);
    expect(calls[0]!.init.method).toBe('POST');

    const payload = calls[0]!.body as {
      text: string;
      blocks: Array<{ type: string; text?: { text: string }; fields?: Array<{ text: string }> }>;
    };
    expect(payload.text).toContain('<!channel>');
    expect(payload.text).toContain('[ERROR]');
    expect(payload.text).toContain('Nightly ETL: 3 failures');
    expect(payload.blocks[0]?.type).toBe('header');
    expect(payload.blocks[0]?.text?.text).toContain('Nightly ETL: 3 failures');
    expect(payload.blocks[1]?.type).toBe('section');
    expect(payload.blocks[1]?.text?.text).toContain('Detected 3 failed jobs in prod.');
    // Sample block capped to maxSampleRows = 2
    expect(payload.blocks[2]?.fields).toHaveLength(2);
    expect(payload.blocks[2]?.fields?.[0]?.text).toContain('id=1, status=failed');

    // Result metadata NEVER contains the webhook secret token!
    expect(result?.records[0]).toMatchObject({
      provider: 'slack',
      mode: 'summary',
      severity: 'error',
      target: 'https://hooks.slack.com/***',
      attempted: 1,
      sent: 1,
      failed: 0,
    });
    expect(JSON.stringify(result)).not.toContain('SECRET_SLACK_TOKEN');
  });

  it('formats a Discord embed payload with severity color and fields', async () => {
    const { calls, fetchImpl } = mockOkFetch();
    const sink = new ChatNotifySinkPipe({ fetch: fetchImpl });

    await sink.write(
      batchOf([{ orderId: 'ORD-9', total: 420 }]),
      makeContext({
        provider: 'discord',
        webhookUrl: DISCORD_HOOK,
        title: 'High-value order',
        message: 'Order batch completed ({{count}}).',
        severity: 'warning',
        mention: '@here',
      }),
    );

    expect(calls).toHaveLength(1);
    const payload = calls[0]!.body as {
      content: string;
      embeds: Array<{
        title: string;
        description: string;
        color: number;
        fields: Array<{ name: string; value: string }>;
      }>;
    };
    expect(payload.content).toBe('@here');
    expect(payload.embeds).toHaveLength(1);
    expect(payload.embeds[0]!.title).toContain('High-value order');
    expect(payload.embeds[0]!.description).toBe('Order batch completed (1).');
    expect(payload.embeds[0]!.color).toBe(0xd97706);
    expect(payload.embeds[0]!.fields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Severity', value: 'WARNING' }),
        expect.objectContaining({ name: 'Records', value: '1' }),
        expect.objectContaining({ name: 'Row 1', value: 'orderId=ORD-9, total=420' }),
      ]),
    );
  });

  it('formats a Microsoft Teams Adaptive Card envelope', async () => {
    const { calls, fetchImpl } = mockOkFetch();
    const sink = new ChatNotifySinkPipe({ fetch: fetchImpl });

    await sink.write(
      batchOf([{ table: 'orders', drifted: true }]),
      makeContext({
        provider: 'teams',
        webhookUrl: TEAMS_HOOK,
        title: 'Schema check passed',
        message: 'Checked {{count}} table.',
        severity: 'success',
      }),
    );

    expect(calls).toHaveLength(1);
    const payload = calls[0]!.body as {
      type: string;
      attachments: Array<{
        contentType: string;
        content: {
          type: string;
          version: string;
          body: Array<{ type: string; style?: string; facts?: Array<{ title: string; value: string }> }>;
        };
      }>;
    };
    expect(payload.type).toBe('message');
    expect(payload.attachments[0]?.contentType).toBe('application/vnd.microsoft.card.adaptive');
    expect(payload.attachments[0]?.content.type).toBe('AdaptiveCard');
    expect(payload.attachments[0]?.content.body[0]?.style).toBe('good');
    const factSet = payload.attachments[0]?.content.body.find((b) => b.type === 'FactSet');
    expect(factSet?.facts).toEqual(
      expect.arrayContaining([
        { title: 'Severity', value: 'SUCCESS' },
        { title: 'Records', value: '1' },
        { title: 'Row 1', value: 'table=orders, drifted=true' },
      ]),
    );
  });

  it('formats a generic JSON webhook payload', async () => {
    const { calls, fetchImpl } = mockOkFetch();
    const sink = new ChatNotifySinkPipe({ fetch: fetchImpl });

    await sink.write(
      batchOf([{ a: 1 }, { a: 2 }]),
      makeContext({
        provider: 'generic',
        webhookUrl: GENERIC_HOOK,
        title: 'Sync summary',
        message: 'Synced {{count}} rows',
        severity: 'info',
        maxSampleRows: 1,
      }),
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toMatchObject({
      title: 'Sync summary',
      message: 'Synced 2 rows',
      severity: 'info',
      count: 2,
      sample: [{ a: 1 }],
      timestamp: expect.any(String),
    });
  });

  it('enforces maxMessages cap in per-record mode and interpolates record fields', async () => {
    const { calls, fetchImpl } = mockOkFetch();
    const sink = new ChatNotifySinkPipe({ fetch: fetchImpl });
    const records = Array.from({ length: 10 }, (_, idx) => ({
      id: idx + 1,
      customer: `User-${idx + 1}`,
    }));

    const result = await sink.write(
      batchOf(records),
      makeContext({
        provider: 'generic',
        webhookUrl: GENERIC_HOOK,
        mode: 'per-record',
        maxMessages: 3,
        title: 'Alert for {{customer}}',
        message: 'Record #{{record.id}} triggered an alert',
      }),
    );

    expect(calls).toHaveLength(3);
    expect(calls.map((c) => c.body.title)).toEqual([
      'Alert for User-1',
      'Alert for User-2',
      'Alert for User-3',
    ]);
    expect(calls[1]!.body.message).toBe('Record #2 triggered an alert');
    expect(result?.records[0]).toMatchObject({
      attempted: 3,
      sent: 3,
      failed: 0,
      truncated: 7,
    });
  });

  it.each([
    ['loopback IPv4', 'http://127.0.0.1:8080/hook'],
    ['cloud metadata IMDS', 'http://169.254.169.254/latest/meta-data/'],
    ['localhost', 'http://localhost:3210/api/health'],
    ['private RFC1918', 'http://10.0.0.5/webhook'],
    ['loopback IPv6', 'http://[::1]:3210/hook'],
    ['non-HTTP protocol', 'file:///etc/passwd'],
  ])('refuses SSRF targets (%s: %s) before calling fetch, even with failOnError=false', async (_label, url) => {
    const fetchImpl = vi.fn(async () => new Response('ok', { status: 200 }));
    const sink = new ChatNotifySinkPipe({ fetch: fetchImpl as unknown as typeof fetch });

    await expect(
      sink.write(
        batchOf([{ id: 1 }]),
        makeContext({
          provider: 'slack',
          webhookUrl: url,
          failOnError: false,
        }),
      ),
    ).rejects.toThrow(/HTTP request refused/);

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refuses SSRF redirects even when failOnError is false', async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(null, {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data/' },
      });
    });
    const sink = new ChatNotifySinkPipe({ fetch: fetchImpl as unknown as typeof fetch });

    await expect(
      sink.write(
        batchOf([{ id: 1 }]),
        makeContext({
          provider: 'slack',
          webhookUrl: SLACK_HOOK,
          failOnError: false,
        }),
      ),
    ).rejects.toThrow(/HTTP request refused/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('scrubs webhook secret tokens from thrown errors and failOnError=false results', async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(
        `Invalid payload for ${SLACK_HOOK} token SECRET_SLACK_TOKEN_999999`,
        { status: 500 },
      );
    });
    const sink = new ChatNotifySinkPipe({ fetch: fetchImpl as unknown as typeof fetch });

    // failOnError: true (default)
    let caughtError: Error | undefined;
    try {
      await sink.write(
        batchOf([{ id: 1 }]),
        makeContext(
          { provider: 'slack', webhookUrl: '{{secrets.webhookUrl}}' },
          { webhookUrl: SLACK_HOOK },
        ),
      );
    } catch (err) {
      caughtError = err as Error;
    }
    expect(caughtError).toBeDefined();
    expect(caughtError!.message).toContain('https://hooks.slack.com/***');
    expect(caughtError!.message).toContain('HTTP 500');
    expect(caughtError!.message).not.toContain('SECRET_SLACK_TOKEN_999999');
    expect(caughtError!.message).not.toContain('T00000000');

    // failOnError: false
    const result = await sink.write(
      batchOf([{ id: 1 }]),
      makeContext(
        { provider: 'slack', webhookUrl: '{{secrets.webhookUrl}}', failOnError: false },
        { webhookUrl: SLACK_HOOK },
      ),
    );
    expect(result?.records[0]).toMatchObject({
      target: 'https://hooks.slack.com/***',
      attempted: 1,
      sent: 0,
      failed: 1,
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('SECRET_SLACK_TOKEN_999999');
    expect(serialized).not.toContain('T00000000');
  });

  it('never exposes secrets inside title or message templates', async () => {
    const { calls, fetchImpl } = mockOkFetch();
    const sink = new ChatNotifySinkPipe({ fetch: fetchImpl });

    await sink.write(
      batchOf([{ id: 1 }]),
      makeContext(
        {
          provider: 'generic',
          webhookUrl: '{{secrets.webhookUrl}}',
          title: 'Token: {{secrets.webhookUrl}}',
          message: 'ApiKey: {{secrets.apiKey}}',
        },
        { webhookUrl: GENERIC_HOOK, apiKey: 'SUPER_SECRET_KEY_12345' },
      ),
    );

    const payloadJson = JSON.stringify(calls[0]!.body);
    expect(payloadJson).not.toContain('SUPER_SECRET_KEY_12345');
    expect(payloadJson).not.toContain('SECRET_QUERY_TOKEN_666');
  });

  it('sends nothing for an empty batch', async () => {
    const { calls, fetchImpl } = mockOkFetch();
    const sink = new ChatNotifySinkPipe({ fetch: fetchImpl });

    const result = await sink.write(
      batchOf([]),
      makeContext({ provider: 'slack', webhookUrl: SLACK_HOOK }),
    );

    expect(result).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it('rejects empty webhookUrl at config validation time', () => {
    const sink = new ChatNotifySinkPipe();
    expect(() => sink.validateConfig({})).toThrow();
    expect(() => sink.validateConfig({ webhookUrl: '' })).toThrow();
  });
});
