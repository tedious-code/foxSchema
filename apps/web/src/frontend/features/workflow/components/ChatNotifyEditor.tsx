/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Inspector editor for `sink.notify.chat` — structured chat webhook alerts for
 * Slack, Discord, Microsoft Teams, and generic webhooks.
 */
import { Eye, EyeOff, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { Input, Select, Textarea } from './controls';

interface Props {
  config: Record<string, unknown>;
  onConfigChange: (next: Record<string, unknown>) => void;
}

const PROVIDERS = [
  { id: 'slack', label: 'Slack' },
  { id: 'discord', label: 'Discord' },
  { id: 'teams', label: 'Microsoft Teams' },
  { id: 'generic', label: 'Generic Webhook' },
] as const;

const SEVERITIES = [
  { id: 'info', label: 'Info' },
  { id: 'success', label: 'Success' },
  { id: 'warning', label: 'Warning' },
  { id: 'error', label: 'Error / Critical' },
] as const;

export function ChatNotifyEditor({ config, onConfigChange }: Props) {
  const [revealUrl, setRevealUrl] = useState(false);

  const provider =
    typeof config.provider === 'string' &&
    PROVIDERS.some((p) => p.id === config.provider)
      ? config.provider
      : 'slack';
  const webhookUrl = typeof config.webhookUrl === 'string' ? config.webhookUrl : '';
  const mode = config.mode === 'per-record' ? 'per-record' : 'summary';
  const severity =
    typeof config.severity === 'string' &&
    SEVERITIES.some((s) => s.id === config.severity)
      ? config.severity
      : 'info';
  const title = typeof config.title === 'string' ? config.title : '';
  const message = typeof config.message === 'string' ? config.message : '';
  const mention = typeof config.mention === 'string' ? config.mention : '';
  const maxSampleRows =
    typeof config.maxSampleRows === 'number' ? config.maxSampleRows : 5;
  const maxMessages =
    typeof config.maxMessages === 'number' ? config.maxMessages : 20;
  const failOnError = config.failOnError !== false;

  const isLiteralUrl =
    /^https?:\/\//i.test(webhookUrl.trim()) && !webhookUrl.includes('{{');
  const patch = (key: string, value: unknown) => {
    const next = { ...config, [key]: value };
    if (value === '' || value === undefined) delete next[key];
    onConfigChange(next);
  };

  return (
    <div className="chat-notify-editor">
      <label>Chat provider</label>
      <Select
        aria-label="Chat provider"
        data-testid="workflow-chat-provider"
        value={provider}
        onChange={(ev) => patch('provider', ev.target.value)}
      >
        {PROVIDERS.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
      </Select>

      <label>Webhook URL</label>
      <div className="flex items-center gap-1.5">
        <Input
          aria-label="Webhook URL"
          data-testid="workflow-chat-webhook-url"
          type={isLiteralUrl && !revealUrl ? 'password' : 'text'}
          placeholder="{{secrets.SLACK_WEBHOOK}}"
          value={webhookUrl}
          onChange={(ev) => patch('webhookUrl', ev.target.value)}
        />
        {isLiteralUrl && (
          <button
            type="button"
            className="execution-collapse-btn"
            data-testid="workflow-chat-webhook-toggle"
            aria-label={revealUrl ? 'Hide webhook URL' : 'Show webhook URL'}
            title={revealUrl ? 'Hide webhook URL' : 'Show webhook URL'}
            onClick={() => setRevealUrl((v) => !v)}
          >
            {revealUrl ? <EyeOff size={14} /> : <Eye size={14} />}
          </button>
        )}
      </div>
      {isLiteralUrl ? (
        <div
          className="inline-confirm-bar"
          role="note"
          data-testid="workflow-chat-secret-tip"
        >
          <span className="flex items-center gap-1.5">
            <ShieldAlert size={13} aria-hidden />
            Webhook URLs contain embedded secret tokens. Store it in Credentials / Variables and reference{' '}
            <code>{'{{secrets.SLACK_WEBHOOK}}'}</code> instead.
          </span>
        </div>
      ) : (
        <div className="hint">
          Recommended: store your webhook in Secrets and use{' '}
          <code>{'{{secrets.SLACK_WEBHOOK}}'}</code> so tokens never live in workflow JSON.
        </div>
      )}

      <label>Delivery mode</label>
      <Select
        aria-label="Chat delivery mode"
        data-testid="workflow-chat-mode"
        value={mode}
        onChange={(ev) => patch('mode', ev.target.value)}
      >
        <option value="summary">Summary — 1 alert per batch (recommended)</option>
        <option value="per-record">Per record — 1 alert per row</option>
      </Select>

      {mode === 'summary' ? (
        <>
          <label>Sample rows included (0–20)</label>
          <Input
            aria-label="Max sample rows"
            data-testid="workflow-chat-max-sample-rows"
            type="number"
            min={0}
            max={20}
            value={maxSampleRows}
            onChange={(ev) => {
              const n = Number(ev.target.value);
              patch(
                'maxSampleRows',
                Number.isFinite(n) ? Math.min(20, Math.max(0, Math.floor(n))) : 5,
              );
            }}
          />
        </>
      ) : (
        <>
          <label>Max messages per batch (1–100)</label>
          <Input
            aria-label="Max messages per batch"
            data-testid="workflow-chat-max-messages"
            type="number"
            min={1}
            max={100}
            value={maxMessages}
            onChange={(ev) => {
              const n = Number(ev.target.value);
              patch(
                'maxMessages',
                Number.isFinite(n) ? Math.min(100, Math.max(1, Math.floor(n))) : 20,
              );
            }}
          />
          <div className="hint">
            Safety cap per batch to prevent webhook rate-limit storms on large record sets.
          </div>
        </>
      )}

      <label>Severity</label>
      <Select
        aria-label="Alert severity"
        data-testid="workflow-chat-severity"
        value={severity}
        onChange={(ev) => patch('severity', ev.target.value)}
      >
        {SEVERITIES.map((s) => (
          <option key={s.id} value={s.id}>
            {s.label}
          </option>
        ))}
      </Select>

      <label>Title</label>
      <Input
        aria-label="Alert title"
        data-testid="workflow-chat-title"
        placeholder="e.g. {{workflow.name}} — {{count}} alert(s)"
        value={title}
        onChange={(ev) => patch('title', ev.target.value)}
      />

      <label>Message</label>
      <Textarea
        aria-label="Alert message"
        data-testid="workflow-chat-message"
        placeholder="e.g. Processed {{count}} record(s)."
        value={message}
        onChange={(ev) => patch('message', ev.target.value)}
      />

      <label>Mention (optional)</label>
      <Input
        aria-label="Chat mention"
        data-testid="workflow-chat-mention"
        placeholder="e.g. <!channel> or @here"
        value={mention}
        onChange={(ev) => patch('mention', ev.target.value)}
      />

      <label className="checkbox-row" style={{ marginTop: '8px' }}>
        <input
          type="checkbox"
          data-testid="workflow-chat-fail-on-error"
          checked={failOnError}
          onChange={(ev) => patch('failOnError', ev.target.checked)}
        />
        Fail workflow run if webhook delivery fails
      </label>
    </div>
  );
}
