/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * `sink.notify.chat` — structured chat webhook alerts for Slack, Discord,
 * Microsoft Teams, and generic JSON webhooks.
 *
 * Transport always goes through the SSRF-hardened HTTP layer (DNS-pinned
 * undici fetch in production, target validation + safe redirect stripping on
 * every hop, bounded response reads). Webhook URLs embed secret tokens in
 * their path, so every error and output record scrubs the URL to host-only.
 */
import * as z from 'zod';
import type { PipeContext, RecordBatch, SinkPipe } from '../../registry/index.js';
import { definePipeMetadata, interpolate, type PipeMetadata } from '../../sdk/index.js';
import {
  assertHttpTargetAllowed,
  unwrapHttpRefusal,
} from '../http/http-target.js';
import {
  fetchWithSafeRedirects,
  readBoundedText,
  reportableUrl,
} from '../http/request.js';
import { revealPipeSecret, templateScope } from '../pipe-context.js';
import type { NotifyTransports } from './notify.js';

export type ChatProvider = 'slack' | 'discord' | 'teams' | 'generic';
export type ChatSeverity = 'info' | 'success' | 'warning' | 'error';

/** Cap response body read from chat webhook endpoints to prevent OOM. */
const MAX_CHAT_RESPONSE_BYTES = 64 * 1024;
/** Max excerpt characters carried into a failure message. */
const MAX_ERROR_EXCERPT_CHARS = 200;
/** Max preview characters per formatted sample row. */
const MAX_ROW_PREVIEW_CHARS = 300;

interface SeverityVisual {
  label: string;
  emoji: string;
  discordColor: number;
  teamsStyle: 'accent' | 'good' | 'warning' | 'attention';
}

const SEVERITY_VISUALS: Record<ChatSeverity, SeverityVisual> = {
  info: { label: 'INFO', emoji: 'ℹ️', discordColor: 0x2563eb, teamsStyle: 'accent' },
  success: { label: 'SUCCESS', emoji: '✅', discordColor: 0x16a34a, teamsStyle: 'good' },
  warning: { label: 'WARNING', emoji: '⚠️', discordColor: 0xd97706, teamsStyle: 'warning' },
  error: { label: 'ERROR', emoji: '🚨', discordColor: 0xdc2626, teamsStyle: 'attention' },
};

export const chatNotifyConfigSchema = z.object({
  /** Target chat service payload format. */
  provider: z.enum(['slack', 'discord', 'teams', 'generic']).default('slack'),
  /** Webhook URL; supports `{{secrets.*}}` and `{{vars.*}}` templates. */
  webhookUrl: z.string().min(1),
  /** `summary` sends one alert for the batch (safe default); `per-record` sends per record up to `maxMessages`. */
  mode: z.enum(['summary', 'per-record']).default('summary'),
  /** Maximum messages sent per batch in `per-record` mode to prevent webhook storms. */
  maxMessages: z.number().int().min(1).max(100).default(20),
  /** Optional title template (supports `{{workflow.name}}`, `{{count}}`, `{{vars.*}}`, or record fields). */
  title: z.string().optional(),
  /** Optional body template. */
  message: z.string().optional(),
  /** Visual severity level mapped to each provider's styling. */
  severity: z.enum(['info', 'success', 'warning', 'error']).default('info'),
  /** Maximum sample rows attached in summary payloads (0 omits samples). */
  maxSampleRows: z.number().int().min(0).max(20).default(5),
  /** Optional mention text such as `<!channel>` or `@here`. */
  mention: z.string().optional(),
  /** Per-request HTTP timeout in milliseconds. */
  timeoutMs: z.number().int().min(100).max(120_000).default(10_000),
  /** Throw on non-2xx or delivery errors (default `true`). */
  failOnError: z.boolean().default(true),
});

export type ChatNotifyConfig = z.infer<typeof chatNotifyConfigSchema>;

export interface ChatPayloadInput {
  provider: ChatProvider;
  severity: ChatSeverity;
  title: string;
  message: string;
  count: number;
  sample: Record<string, unknown>[];
  timestamp: string;
  mention?: string;
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1))}…`;
}

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function formatRowPreview(row: Record<string, unknown>): string {
  const entries = Object.entries(row);
  if (entries.length === 0) return '(empty record)';
  const parts = entries
    .slice(0, 8)
    .map(([key, value]) => `${key}=${formatCellValue(value)}`);
  if (entries.length > 8) {
    parts.push(`+${entries.length - 8} more`);
  }
  return truncateText(parts.join(', '), MAX_ROW_PREVIEW_CHARS);
}

/**
 * Build a provider-specific JSON payload for Slack, Discord, Microsoft Teams,
 * or a generic webhook receiver.
 */
export function buildChatPayload(input: ChatPayloadInput): Record<string, unknown> {
  const visual = SEVERITY_VISUALS[input.severity];
  const title = input.title.trim() || 'FoxSchema notification';
  const message = input.message.trim() || `Processed ${input.count} record(s).`;
  const mention = input.mention?.trim() || undefined;

  switch (input.provider) {
    case 'slack': {
      const headerText = truncateText(`${visual.emoji} ${title}`, 150);
      const bodyText = truncateText(
        mention ? `${mention}\n${message}` : message,
        3_000,
      );
      const fallbackText = truncateText(
        `${mention ? `${mention} ` : ''}[${visual.label}] ${title} — ${message}`,
        500,
      );
      const blocks: Record<string, unknown>[] = [
        {
          type: 'header',
          text: { type: 'plain_text', text: headerText, emoji: true },
        },
        {
          type: 'section',
          text: { type: 'mrkdwn', text: bodyText },
        },
      ];
      // Slack section `fields` allows up to 10 items per block.
      for (let offset = 0; offset < input.sample.length; offset += 10) {
        const chunk = input.sample.slice(offset, offset + 10);
        blocks.push({
          type: 'section',
          fields: chunk.map((row, idx) => ({
            type: 'mrkdwn',
            text: `*#${offset + idx + 1}*\n${formatRowPreview(row)}`,
          })),
        });
      }
      blocks.push({
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text: `*Severity:* ${visual.label} · *Records:* ${input.count} · ${input.timestamp}`,
          },
        ],
      });
      return { text: fallbackText, blocks };
    }

    case 'discord': {
      const fields: Array<{ name: string; value: string; inline: boolean }> = [
        { name: 'Severity', value: visual.label, inline: true },
        { name: 'Records', value: String(input.count), inline: true },
      ];
      // Discord embeds allow up to 25 fields total.
      for (let i = 0; i < Math.min(input.sample.length, 23); i++) {
        fields.push({
          name: `Row ${i + 1}`,
          value: truncateText(formatRowPreview(input.sample[i]!), 1_024),
          inline: false,
        });
      }
      return {
        content: mention ?? '',
        embeds: [
          {
            title: truncateText(`${visual.emoji} ${title}`, 256),
            description: truncateText(message, 4_096),
            color: visual.discordColor,
            fields,
            timestamp: input.timestamp,
          },
        ],
      };
    }

    case 'teams': {
      const facts: Array<{ title: string; value: string }> = [
        { title: 'Severity', value: visual.label },
        { title: 'Records', value: String(input.count) },
        { title: 'Timestamp', value: input.timestamp },
        ...input.sample.map((row, idx) => ({
          title: `Row ${idx + 1}`,
          value: formatRowPreview(row),
        })),
      ];
      const body: Record<string, unknown>[] = [
        {
          type: 'Container',
          style: visual.teamsStyle,
          bleed: true,
          items: [
            {
              type: 'TextBlock',
              text: `${visual.emoji} ${title}`,
              weight: 'Bolder',
              size: 'Medium',
              wrap: true,
            },
          ],
        },
      ];
      if (mention) {
        body.push({ type: 'TextBlock', text: mention, wrap: true });
      }
      body.push(
        { type: 'TextBlock', text: message, wrap: true },
        { type: 'FactSet', facts },
      );
      return {
        type: 'message',
        attachments: [
          {
            contentType: 'application/vnd.microsoft.card.adaptive',
            contentUrl: null,
            content: {
              $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
              type: 'AdaptiveCard',
              version: '1.4',
              body,
            },
          },
        ],
      };
    }

    case 'generic': {
      return {
        title,
        message,
        severity: input.severity,
        count: input.count,
        sample: input.sample,
        timestamp: input.timestamp,
        ...(mention ? { mention } : {}),
      };
    }
  }
}

const GENERIC_WEBHOOK_PATH_SEGMENTS: ReadonlySet<string> = new Set([
  'api',
  'v1',
  'v2',
  'services',
  'webhooks',
  'webhook',
  'webhookb2',
  'incomingwebhook',
  'notify',
  'hooks',
]);

function collectSecretNeedles(
  resolvedUrl: string,
  secret?: Record<string, unknown>,
): string[] {
  const needles = new Set<string>();
  if (resolvedUrl) needles.add(resolvedUrl);
  try {
    const parsed = new URL(resolvedUrl);
    if (parsed.pathname && parsed.pathname.length > 1) {
      needles.add(parsed.pathname);
      for (const segment of parsed.pathname.split('/')) {
        if (
          segment.length >= 6 &&
          !GENERIC_WEBHOOK_PATH_SEGMENTS.has(segment.toLowerCase())
        ) {
          needles.add(segment);
        }
      }
    }
    if (parsed.search && parsed.search.length > 1) {
      needles.add(parsed.search);
      for (const [, value] of parsed.searchParams.entries()) {
        if (value.length >= 6) {
          needles.add(value);
        }
      }
    }
    if (parsed.password) needles.add(parsed.password);
    if (parsed.username) needles.add(parsed.username);
  } catch {
    // Keep full resolvedUrl as the needle.
  }
  if (secret) {
    for (const value of Object.values(secret)) {
      if (typeof value === 'string' && value.length >= 6) {
        needles.add(value);
      }
    }
  }
  return [...needles].sort((a, b) => b.length - a.length);
}

/**
 * Scrub a chat webhook URL down to its origin (`https://hooks.slack.com/***`).
 * Slack, Discord, and Teams embed secret bearer tokens directly in the URL path.
 */
export function scrubWebhookUrl(
  rawUrl: string,
  secret?: Record<string, unknown>,
): string {
  const safeBase = reportableUrl(rawUrl, { type: 'none' }, { secret });
  try {
    const parsed = new URL(safeBase);
    return `${parsed.protocol}//${parsed.host}/***`;
  } catch {
    return '[redacted-webhook-url]';
  }
}

function scrubText(
  text: string,
  resolvedUrl: string,
  secret?: Record<string, unknown>,
): string {
  let out = text;
  for (const needle of collectSecretNeedles(resolvedUrl, secret)) {
    if (!needle) continue;
    if (out.includes(needle)) {
      out = out.split(needle).join('REDACTED');
    }
    const encoded = encodeURIComponent(needle);
    if (encoded !== needle && out.includes(encoded)) {
      out = out.split(encoded).join('REDACTED');
    }
  }
  return out;
}

function workflowTemplateObject(
  context: PipeContext,
  baseScope: Record<string, unknown>,
): Record<string, unknown> {
  const existing =
    baseScope.workflow &&
    typeof baseScope.workflow === 'object' &&
    !Array.isArray(baseScope.workflow)
      ? (baseScope.workflow as Record<string, unknown>)
      : {};
  const fallbackName =
    context.invocation?.metadata?.workflowName ??
    context.invocation?.workflowId ??
    context.pipelineId;
  return {
    id: context.invocation?.workflowId ?? '',
    name: fallbackName,
    runId: context.workflowRunId,
    pipelineId: context.pipelineId,
    ...existing,
  };
}

function isSsrfRefusalError(error: unknown): boolean {
  const unwrapped = unwrapHttpRefusal(error);
  return (
    typeof unwrapped === 'object' &&
    unwrapped !== null &&
    (unwrapped as { code?: unknown }).code === 'ERR_FOX_HTTP_REFUSED'
  );
}

export class ChatNotifySinkPipe implements SinkPipe {
  readonly type = 'sink.notify.chat';
  readonly role = 'sink';

  constructor(private readonly transports: Pick<NotifyTransports, 'fetch'> = {}) {}

  metadata(): PipeMetadata {
    return definePipeMetadata({
      type: this.type,
      name: 'Send chat alert',
      category: 'Output/Notification',
      family: 'notify',
      tags: ['slack', 'teams', 'discord', 'webhook', 'chat', 'notification', 'alert'],
      version: '0.1.0',
      role: 'sink',
      inputs: [{ name: 'in', type: 'records' }],
      outputs: [{ name: 'out', type: 'records' }],
      configSchema: chatNotifyConfigSchema,
    });
  }

  validateConfig(config: Record<string, unknown>): void {
    chatNotifyConfigSchema.parse(config);
  }

  async write(batch: RecordBatch, context: PipeContext): Promise<RecordBatch | void> {
    if (batch.records.length === 0) return;

    const config = chatNotifyConfigSchema.parse(context.pipe.config);
    const secret = await revealPipeSecret(context);
    const baseScope = templateScope(context);
    const workflow = workflowTemplateObject(context, baseScope);

    // Only webhookUrl may resolve `{{secrets.*}}`; title/message/mention never see secrets.
    const resolvedWebhookUrl = interpolate(config.webhookUrl, {
      ...baseScope,
      workflow,
      secrets: secret ?? {},
    }).trim();

    if (!resolvedWebhookUrl) {
      throw new Error(
        'Chat notification webhookUrl resolved to an empty value (check credential or variable)',
      );
    }

    // Fail-closed SSRF & protocol check before attempting any delivery.
    await assertHttpTargetAllowed(resolvedWebhookUrl, { resolveHost: false });

    const safeUrl = scrubWebhookUrl(resolvedWebhookUrl, secret);
    const secretValues = collectSecretNeedles(resolvedWebhookUrl, secret);
    const timestamp = new Date().toISOString();

    const payloads: Record<string, unknown>[] = [];
    let truncated = 0;

    if (config.mode === 'summary') {
      const count = batch.records.length;
      const sample =
        config.maxSampleRows > 0 ? batch.records.slice(0, config.maxSampleRows) : [];
      const scope: Record<string, unknown> = {
        ...baseScope,
        workflow,
        count,
        records: batch.records,
        sample,
      };
      const title = config.title
        ? interpolate(config.title, scope)
        : `${String(workflow.name || 'Workflow')} notification`;
      const message = config.message
        ? interpolate(config.message, scope)
        : `Processed ${count} record${count === 1 ? '' : 's'}.`;
      const mention = config.mention ? interpolate(config.mention, scope) : undefined;
      payloads.push(
        buildChatPayload({
          provider: config.provider,
          severity: config.severity,
          title,
          message,
          count,
          sample,
          timestamp,
          mention,
        }),
      );
    } else {
      const recordsToSend = batch.records.slice(0, config.maxMessages);
      truncated = Math.max(0, batch.records.length - recordsToSend.length);
      for (const record of recordsToSend) {
        const scope: Record<string, unknown> = {
          ...baseScope,
          ...record,
          vars: baseScope.vars,
          trigger: baseScope.trigger,
          workflow,
          record,
          count: 1,
        };
        const title = config.title
          ? interpolate(config.title, scope)
          : `${String(workflow.name || 'Workflow')} alert`;
        const message = config.message
          ? interpolate(config.message, scope)
          : formatRowPreview(record);
        const mention = config.mention ? interpolate(config.mention, scope) : undefined;
        const sample = config.maxSampleRows > 0 ? [record] : [];
        payloads.push(
          buildChatPayload({
            provider: config.provider,
            severity: config.severity,
            title,
            message,
            count: 1,
            sample,
            timestamp,
            mention,
          }),
        );
      }
    }

    let sent = 0;
    let failed = 0;
    const errors: string[] = [];

    for (const payload of payloads) {
      try {
        await this.deliverOne(
          resolvedWebhookUrl,
          safeUrl,
          payload,
          config,
          secret,
          secretValues,
          context.signal,
        );
        sent += 1;
      } catch (error: unknown) {
        // SSRF refusals (including on redirects) always fail closed.
        if (isSsrfRefusalError(error)) {
          throw unwrapHttpRefusal(error);
        }
        const rawMessage = error instanceof Error ? error.message : String(error);
        const scrubbedMessage = scrubText(rawMessage, resolvedWebhookUrl, secret);
        if (config.failOnError) {
          throw new Error(scrubbedMessage);
        }
        failed += 1;
        errors.push(scrubbedMessage);
      }
    }

    return {
      id: batch.id,
      partitionId: batch.partitionId,
      records: [
        {
          provider: config.provider,
          mode: config.mode,
          severity: config.severity,
          target: safeUrl,
          attempted: payloads.length,
          sent,
          failed,
          ...(truncated > 0 ? { truncated } : {}),
          ...(errors.length > 0 ? { errors } : {}),
        },
      ],
    };
  }

  private async deliverOne(
    resolvedWebhookUrl: string,
    safeUrl: string,
    payload: Record<string, unknown>,
    config: ChatNotifyConfig,
    secret: Record<string, unknown> | undefined,
    secretValues: readonly string[],
    parentSignal?: AbortSignal,
  ): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeoutMs);
    const onAbort = () => controller.abort();
    if (parentSignal?.aborted) {
      clearTimeout(timer);
      throw new Error(`Chat notification (${config.provider}) to ${safeUrl} aborted`);
    }
    parentSignal?.addEventListener('abort', onAbort, { once: true });

    try {
      const response = await fetchWithSafeRedirects(
        resolvedWebhookUrl,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        },
        {
          fetch: this.transports.fetch,
          signal: controller.signal,
          secretValues,
        },
      );

      if (!response.ok) {
        let excerpt = '';
        try {
          const rawBody = await readBoundedText(response, MAX_CHAT_RESPONSE_BYTES);
          excerpt = truncateText(
            scrubText(rawBody.replace(/\s+/g, ' ').trim(), resolvedWebhookUrl, secret),
            MAX_ERROR_EXCERPT_CHARS,
          );
        } catch {
          await response.body?.cancel().catch(() => undefined);
        }
        throw new Error(
          `Chat notification (${config.provider}) to ${safeUrl} failed with HTTP ${response.status}${excerpt ? `: ${excerpt}` : ''}`,
        );
      }

      // Drain/cancel body cleanly so connections return to the pool.
      await response.body?.cancel().catch(() => undefined);
    } finally {
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort', onAbort);
    }
  }
}
