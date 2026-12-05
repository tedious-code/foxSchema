/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Engine credentials: list, create, delete, and unlink saved FoxSchema
 * connections. Secret values go to the engine and never return to the browser.
 */
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Database,
  Info,
  KeyRound,
  Plus,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { linkedConnectionId } from '@foxschema/shared';
import type { CredentialKind, CredentialSource } from '@foxschema/workflow-engine/definitions';
import { useAuthStore } from '@/platform/authStore';
import { api, type CredentialMeta } from '../api/engineClient';
import { invalidateEngineQueries } from '../api/engineQueries';
import { workflowConnections } from '../api/workflowApi';
import type { SameMembers } from '../lib/engineShapes';
import { toast } from '../lib/notify';
import { Badge, Button, Input, Label, Select, Textarea } from './controls';

const KINDS = ['http', 'oauth', 'webhook', 'llm', 'email', 'sms', 'database'] as const;
const SOURCES = ['local', 'env', 'gcp', 'aws', 'azure'] as const;
// A kind or source the engine adds must appear here, or the build fails —
// rather than compiling and never being offered.
const _kindsMatch: SameMembers<(typeof KINDS)[number], CredentialKind> = true;
// `foxschema` is left out on purpose: a linked saved connection is created by
// linking it in the SQL pipe, never typed in here.
const _sourcesMatch: SameMembers<(typeof SOURCES)[number], Exclude<CredentialSource, 'foxschema'>> = true;
void [_kindsMatch, _sourcesMatch];

type Kind = CredentialKind;
type Source = Exclude<CredentialSource, 'foxschema'>;

type CredField = {
  key: string;
  label: string;
  secret?: boolean;
  placeholder?: string;
  rows?: number;
  options?: ReadonlyArray<{ value: string; label: string }>;
  defaultValue?: string;
  advanced?: boolean;
};

type SubModeDef = {
  id: string;
  label: string;
  fields: CredField[];
};

const KIND_META: Record<
  Kind,
  { label: string; badge: string; placeholder: string; variant: 'sink' | 'source' | 'accent' | 'default' }
> = {
  http: { label: 'HTTP / API', badge: 'HTTP / API', placeholder: 'Stripe API', variant: 'source' },
  oauth: { label: 'OAuth 2.0', badge: 'OAuth 2.0', placeholder: 'GitHub OAuth', variant: 'source' },
  webhook: { label: 'Webhook', badge: 'Webhook', placeholder: 'Incoming webhook secret', variant: 'accent' },
  llm: { label: 'AI / LLM', badge: 'AI / LLM', placeholder: 'OpenAI API', variant: 'accent' },
  email: { label: 'Email', badge: 'Email', placeholder: 'SendGrid / SMTP', variant: 'default' },
  sms: { label: 'SMS', badge: 'SMS', placeholder: 'Twilio SMS', variant: 'default' },
  database: {
    label: 'Database (standalone / external)',
    badge: 'Database',
    placeholder: 'External Postgres',
    variant: 'sink',
  },
};

const SOURCE_LABELS: Record<CredentialSource, string> = {
  local: 'Encrypted in FoxSchema',
  env: 'Environment variable',
  gcp: 'GCP Secret Manager',
  aws: 'AWS Secrets Manager',
  azure: 'Azure Key Vault',
  foxschema: 'Saved connection',
};

const SOURCE_HELP: Record<Source, string> = {
  local: 'Values are encrypted at rest in the workflow engine and never sent back to the browser.',
  env: 'Map each field to a server environment variable name (resolved at run time).',
  gcp: 'Fetches from GCP Secret Manager using metadata identity, GOOGLE_ACCESS_TOKEN, or Workload Identity Federation.',
  aws: 'Fetches from AWS Secrets Manager using AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY.',
  azure:
    'Fetches from Azure Key Vault using AZURE_ACCESS_TOKEN or AZURE_TENANT_ID + AZURE_CLIENT_ID + AZURE_CLIENT_SECRET.',
};

const SUB_MODES: Partial<Record<Kind, ReadonlyArray<SubModeDef>>> = {
  http: [
    {
      id: 'bearer',
      label: 'Bearer token',
      fields: [{ key: 'bearerToken', label: 'Bearer token', secret: true, placeholder: 'Paste token…' }],
    },
    {
      id: 'apiKey',
      label: 'API key',
      fields: [
        { key: 'apiKey', label: 'API key', secret: true, placeholder: 'Paste API key…' },
        { key: 'headerName', label: 'Header name (optional)', placeholder: 'X-API-Key' },
      ],
    },
    {
      id: 'basic',
      label: 'Basic auth',
      fields: [
        { key: 'username', label: 'Username' },
        { key: 'password', label: 'Password', secret: true },
      ],
    },
  ],
  email: [
    {
      id: 'smtp',
      label: 'SMTP server',
      fields: [
        { key: 'host', label: 'SMTP host', placeholder: 'smtp.example.com' },
        { key: 'port', label: 'SMTP port', placeholder: '587' },
        {
          key: 'security',
          label: 'Security',
          defaultValue: 'starttls',
          options: [
            { value: 'tls', label: 'TLS (port 465)' },
            { value: 'starttls', label: 'STARTTLS (port 587)' },
            { value: 'none', label: 'None (unencrypted)' },
          ],
        },
        { key: 'username', label: 'SMTP username' },
        { key: 'password', label: 'SMTP password', secret: true },
      ],
    },
    {
      id: 'api',
      label: 'API key (SendGrid / Resend)',
      fields: [{ key: 'apiKey', label: 'API key', secret: true, placeholder: 'Paste provider API key…' }],
    },
  ],
  sms: [
    {
      id: 'twilio',
      label: 'Twilio',
      fields: [
        { key: 'accountSid', label: 'Twilio account SID', placeholder: 'AC…' },
        { key: 'authToken', label: 'Twilio auth token', secret: true },
      ],
    },
    {
      id: 'vonage',
      label: 'Vonage',
      fields: [
        { key: 'apiKey', label: 'Vonage API key' },
        { key: 'apiSecret', label: 'Vonage API secret', secret: true },
      ],
    },
  ],
};

const DIRECT_KIND_FIELDS: Record<Exclude<Kind, 'http' | 'email' | 'sms'>, CredField[]> = {
  oauth: [
    { key: 'clientId', label: 'Client ID' },
    { key: 'clientSecret', label: 'Client secret', secret: true },
    { key: 'refreshToken', label: 'Refresh token', secret: true },
    { key: 'accessToken', label: 'Access token (optional)', secret: true },
  ],
  webhook: [{ key: 'secret', label: 'Shared secret', secret: true }],
  llm: [{ key: 'apiKey', label: 'API key', secret: true, placeholder: 'sk-…' }],
  database: [
    { key: 'host', label: 'Host', placeholder: 'db.example.com' },
    { key: 'port', label: 'Port', placeholder: '5432' },
    { key: 'database', label: 'Database' },
    { key: 'user', label: 'User' },
    { key: 'password', label: 'Password', secret: true },
  ],
};

const CLOUD_FORMAT_FIELD: CredField = {
  key: 'format',
  label: 'Secret format',
  defaultValue: 'json',
  options: [
    { value: 'json', label: 'JSON object' },
    { value: 'text', label: 'Plain text' },
  ],
};

const CLOUD_VALUE_KEY_FIELD: CredField = {
  key: 'valueKey',
  label: 'Text value key',
  placeholder: 'value',
};

const SOURCE_FIELDS: Record<Exclude<Source, 'local' | 'env'>, CredField[]> = {
  gcp: [
    { key: 'projectId', label: 'GCP project ID' },
    { key: 'secretId', label: 'Secret ID' },
    { key: 'version', label: 'Version', placeholder: 'latest' },
    CLOUD_FORMAT_FIELD,
    CLOUD_VALUE_KEY_FIELD,
    {
      key: 'serviceAccountJson',
      label: 'Service account JSON',
      placeholder: 'Leave empty to use workload/metadata identity.',
      rows: 4,
      advanced: true,
    },
  ],
  aws: [
    { key: 'secretId', label: 'Secret ID / ARN' },
    { key: 'region', label: 'Region', placeholder: 'us-east-1' },
    { key: 'versionId', label: 'Version ID (optional)' },
    CLOUD_FORMAT_FIELD,
    CLOUD_VALUE_KEY_FIELD,
  ],
  azure: [
    { key: 'vaultUrl', label: 'Key Vault URL', placeholder: 'https://my-vault.vault.azure.net' },
    { key: 'secretName', label: 'Secret name' },
    { key: 'version', label: 'Version (optional)' },
    CLOUD_FORMAT_FIELD,
    CLOUD_VALUE_KEY_FIELD,
  ],
};

interface CredentialForm {
  name: string;
  kind: Kind;
  subMode: string;
  source: Source;
  fields: Record<string, string>;
}

function defaultSubMode(kind: Kind): string {
  return SUB_MODES[kind]?.[0]?.id ?? '';
}

const EMPTY_FORM: CredentialForm = {
  name: '',
  kind: 'http',
  subMode: defaultSubMode('http'),
  source: 'local',
  fields: {},
};

function fieldsFor(form: CredentialForm): CredField[] {
  if (form.source !== 'local' && form.source !== 'env') {
    const format = form.fields.format || 'json';
    return SOURCE_FIELDS[form.source].filter(
      (field) => field.key !== 'valueKey' || format === 'text',
    );
  }
  const modes = SUB_MODES[form.kind];
  if (modes) {
    const active = modes.find((m) => m.id === form.subMode) ?? modes[0]!;
    return active.fields;
  }
  return DIRECT_KIND_FIELDS[form.kind as Exclude<Kind, 'http' | 'email' | 'sms'>];
}

function validate(form: CredentialForm): { name?: string; fields?: string } {
  const activeFields = fieldsFor(form);
  const hasValue = activeFields.some((f) => {
    if (f.options && form.source !== 'env') return false;
    return Boolean(form.fields[f.key]?.trim());
  });
  let fieldsError: string | undefined = hasValue ? undefined : 'Fill at least one credential field';
  if (!fieldsError && form.source === 'local' && activeFields.some((f) => f.key === 'port')) {
    const rawPort = form.fields.port?.trim();
    if (rawPort) {
      const portNum = Number(rawPort);
      if (!/^\d+$/.test(rawPort) || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
        fieldsError = 'Port must be a whole number between 1 and 65535';
      }
    }
  }
  return {
    ...(form.name.trim() ? {} : { name: 'Name is required' }),
    ...(fieldsError ? { fields: fieldsError } : {}),
  };
}

export function CredentialsPanel({
  credentials,
  onChange,
}: {
  credentials: CredentialMeta[];
  onChange: () => void;
}) {
  // Storing a secret takes workflow.admin; the proxy enforces it, this only says so up front.
  const canManage = useAuthStore((s) => s.can('workflow.admin'));
  const [showForm, setShowForm] = useState(false);
  const [showGcpAdvanced, setShowGcpAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<CredentialForm>(EMPTY_FORM);
  const [errors, setErrors] = useState<{ name?: string; fields?: string }>({});
  const [confirmTarget, setConfirmTarget] = useState<{
    credential: CredentialMeta;
    mode: 'delete' | 'unlink';
  } | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const confirmCancelRef = useRef<HTMLButtonElement | null>(null);

  const closeForm = () => {
    setShowForm(false);
    setForm(EMPTY_FORM);
    setErrors({});
    setShowGcpAdvanced(false);
  };

  const openConfirm = (credential: CredentialMeta, mode: 'delete' | 'unlink') => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setConfirmTarget({ credential, mode });
  };

  useEffect(() => {
    if (!confirmTarget) return;
    confirmCancelRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setConfirmTarget(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      previousFocusRef.current?.focus();
    };
  }, [confirmTarget]);

  const workflowCredentials = credentials.filter((c) => c.source !== 'foxschema');
  const linkedDatabases = credentials.filter((c) => c.source === 'foxschema');

  // Errors appear on submit, then follow the input until they are fixed.
  const patch = (next: CredentialForm) => {
    setForm(next);
    if (errors.name || errors.fields) setErrors(validate(next));
  };

  const setField = (key: string, value: string) => {
    patch({ ...form, fields: { ...form.fields, [key]: value } });
  };

  const create = async (event: FormEvent) => {
    event.preventDefault();
    const found = validate(form);
    setErrors(found);
    if (found.name || found.fields) return;
    setBusy(true);
    try {
      const data: Record<string, unknown> = {};
      for (const field of fieldsFor(form)) {
        const raw = (form.fields[field.key] ?? (field.options && form.source !== 'env' ? field.defaultValue : ''))?.trim();
        if (raw) {
          data[field.key] = form.source === 'local' && field.key === 'port' ? Number(raw) : raw;
        }
      }
      const name = form.name.trim();
      await api.createCredential({ name, kind: form.kind, source: form.source, data });
      setForm(EMPTY_FORM);
      setShowGcpAdvanced(false);
      setShowForm(false);
      toast.success(`Credential "${name}" created`);
      onChange();
    } catch (err) {
      toast.error('Create failed', { description: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const executeConfirm = async () => {
    if (!confirmTarget) return;
    const { credential, mode } = confirmTarget;
    setConfirmTarget(null);
    setBusy(true);
    try {
      if (mode === 'unlink') {
        const connId = linkedConnectionId(credential.id);
        if (connId) {
          await workflowConnections.revoke(connId);
          invalidateEngineQueries('credentials');
        } else {
          await api.deleteCredential(credential.id);
        }
        toast.success(`Unlinked "${credential.name}" from workflows`);
      } else {
        await api.deleteCredential(credential.id);
        toast.success(`Credential "${credential.name}" deleted`);
      }
      onChange();
    } catch (err) {
      toast.error(mode === 'unlink' ? 'Unlink failed' : 'Delete failed', {
        description: (err as Error).message,
      });
    } finally {
      setBusy(false);
    }
  };

  const activeFields = fieldsFor(form);
  const regularFields = activeFields.filter((f) => !f.advanced);
  const advancedFields = activeFields.filter((f) => f.advanced);
  const activeSubModes = form.source === 'local' || form.source === 'env' ? SUB_MODES[form.kind] : undefined;

  const renderField = (field: CredField) => {
    const useSelect = Boolean(field.options) && form.source !== 'env';
    const currentValue = form.fields[field.key] ?? (useSelect ? (field.defaultValue ?? '') : '');
    return (
      <div key={field.key}>
        <Label htmlFor={`cred-${field.key}`}>
          {field.label}
          {form.source === 'env' ? ' (env var name)' : ''}
        </Label>
        {useSelect && field.options ? (
          <Select
            id={`cred-${field.key}`}
            data-testid={`workflow-cred-field-${field.key}`}
            value={currentValue}
            onChange={(event) => setField(field.key, event.target.value)}
          >
            {field.options.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>
        ) : field.rows ? (
          <Textarea
            id={`cred-${field.key}`}
            data-testid={`workflow-cred-field-${field.key}`}
            rows={field.rows}
            autoComplete="off"
            placeholder={field.placeholder}
            value={currentValue}
            onChange={(event) => setField(field.key, event.target.value)}
          />
        ) : (
          <Input
            id={`cred-${field.key}`}
            data-testid={`workflow-cred-field-${field.key}`}
            type={field.secret && form.source !== 'env' ? 'password' : 'text'}
            autoComplete="off"
            placeholder={
              form.source === 'env'
                ? `e.g. FOXFLOW_${field.key.toUpperCase()}`
                : field.placeholder
            }
            value={currentValue}
            onChange={(event) => setField(field.key, event.target.value)}
          />
        )}
      </div>
    );
  };

  return (
    <div className="credentials-panel">
      <div className="panel-header">
        <div>
          <h2>Credentials</h2>
          <p className="panel-sub">
            Store API keys, OAuth tokens, and service secrets encrypted at rest or resolved from env / cloud vaults —
            never returned to the browser.
          </p>
        </div>
        <Button
          data-testid="workflow-cred-toggle-form"
          variant={showForm ? 'default' : 'primary'}
          disabled={!canManage}
          title={canManage ? undefined : 'Managing credentials needs the workflow admin permission'}
          onClick={() => (showForm ? closeForm() : setShowForm(true))}
        >
          {showForm ? <X /> : <Plus />}
          {showForm ? 'Cancel' : 'New credential'}
        </Button>
      </div>

      <div className="mb-5 flex items-start gap-2 rounded-lg border border-slate-800 bg-slate-900/60 px-3.5 py-2.5 text-xs text-slate-300">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-400" />
        <span>
          <strong>Workflow credentials</strong> are for HTTP APIs, webhooks, AI/LLM, email, and SMS pipes.{' '}
          <strong>Saved FoxSchema databases</strong> are linked automatically when you pick a connection inside any SQL,
          Lookup, Compare, or Snapshot pipe.
        </span>
      </div>

      {showForm && (
        <form className="cred-form" onSubmit={(event) => void create(event)}>
          <Label htmlFor="cred-name">Name</Label>
          <Input
            id="cred-name"
            data-testid="workflow-cred-name"
            placeholder={KIND_META[form.kind].placeholder}
            value={form.name}
            onChange={(event) => patch({ ...form, name: event.target.value })}
          />
          {errors.name && (
            <div className="field-error" role="alert">
              {errors.name}
            </div>
          )}

          <Label htmlFor="cred-kind">Kind</Label>
          <Select
            id="cred-kind"
            data-testid="workflow-cred-kind"
            value={form.kind}
            onChange={(event) => {
              const nextKind = event.target.value as Kind;
              patch({ ...form, kind: nextKind, subMode: defaultSubMode(nextKind), fields: {} });
            }}
          >
            {KINDS.map((item) => (
              <option key={item} value={item}>
                {KIND_META[item].label}
              </option>
            ))}
          </Select>

          {form.kind === 'database' && (
            <p className="mt-1 rounded-md border border-cyan-500/30 bg-cyan-950/30 px-2.5 py-2 text-[11px] text-cyan-200">
              Tip: For databases already saved in FoxSchema, pick them directly inside your SQL, Lookup, Compare, or
              Snapshot pipe — no manual credential needed.
            </p>
          )}

          <Label htmlFor="cred-source">Secret source</Label>
          <Select
            id="cred-source"
            data-testid="workflow-cred-source"
            value={form.source}
            onChange={(event) => {
              setShowGcpAdvanced(false);
              patch({ ...form, source: event.target.value as Source, fields: {} });
            }}
          >
            {SOURCES.map((item) => (
              <option key={item} value={item}>
                {SOURCE_LABELS[item]}
              </option>
            ))}
          </Select>
          <p className="hint">{SOURCE_HELP[form.source]}</p>

          {activeSubModes && (
            <div className="mt-2">
              <span className="mb-1.5 block text-[11px] uppercase tracking-wide text-slate-500">
                Authentication method
              </span>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Authentication method">
                {activeSubModes.map((mode) => {
                  const active = form.subMode === mode.id;
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      data-testid={`workflow-cred-submode-${mode.id}`}
                      aria-pressed={active}
                      onClick={() => patch({ ...form, subMode: mode.id, fields: {} })}
                      className={`rounded-md border px-2.5 py-1 text-xs font-medium transition ${
                        active
                          ? 'border-cyan-500/50 bg-cyan-950/50 text-cyan-100 hover:bg-cyan-950/70'
                          : 'border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-600 hover:bg-slate-800 hover:text-slate-200'
                      }`}
                    >
                      {mode.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {regularFields.map(renderField)}

          {advancedFields.length > 0 && (
            <div className="mt-2">
              <button
                type="button"
                data-testid="workflow-cred-gcp-advanced"
                aria-expanded={showGcpAdvanced}
                onClick={() => setShowGcpAdvanced((open) => !open)}
                className="inline-flex items-center gap-1 border-none bg-transparent p-0 text-xs text-slate-400 hover:bg-transparent hover:text-slate-200"
              >
                {showGcpAdvanced ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                Advanced: manual JSON key (not recommended)
              </button>
              {showGcpAdvanced && <div className="mt-1">{advancedFields.map(renderField)}</div>}
            </div>
          )}

          {errors.fields && (
            <div className="field-error" role="alert">
              {errors.fields}
            </div>
          )}

          <Button
            data-testid="workflow-cred-submit"
            variant="primary"
            type="submit"
            disabled={busy}
            className="mt-3 justify-self-start"
          >
            <KeyRound />
            Save credential
          </Button>
        </form>
      )}

      <section aria-labelledby="workflow-creds-heading" data-testid="workflow-credentials-section">
        <div className="mb-2 flex items-center justify-between">
          <h3 id="workflow-creds-heading" className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Workflow credentials ({workflowCredentials.length})
          </h3>
        </div>

        {workflowCredentials.length === 0 ? (
          <div className="empty-state flex flex-col items-center gap-3 text-center">
            <p className="m-0 text-xs text-slate-400">
              No API or service credentials yet. Create one to attach to HTTP, OAuth, webhook, AI/LLM, email, or SMS
              pipes.
            </p>
            {!showForm && (
              <Button
                data-testid="workflow-cred-empty-new"
                variant="primary"
                disabled={!canManage}
                title={canManage ? undefined : 'Managing credentials needs the workflow admin permission'}
                onClick={() => setShowForm(true)}
              >
                <Plus />
                New credential
              </Button>
            )}
          </div>
        ) : (
          <table className="cred-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Kind</th>
                <th>Source</th>
                <th>Updated</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {workflowCredentials.map((credential) => {
                const kindInfo = KIND_META[credential.kind as Kind];
                const sourceLabel =
                  SOURCE_LABELS[(credential.source as CredentialSource) ?? 'local'] ?? credential.source ?? 'local';
                return (
                  <tr key={credential.id}>
                    <td>
                      <strong>{credential.name}</strong>
                    </td>
                    <td>
                      <Badge variant={kindInfo?.variant ?? 'default'}>{kindInfo?.badge ?? credential.kind}</Badge>
                    </td>
                    <td>
                      <Badge variant="default">{sourceLabel}</Badge>
                    </td>
                    <td>{credential.updatedAt ? new Date(credential.updatedAt).toLocaleString() : '—'}</td>
                    <td>
                      <Button
                        data-testid={`workflow-cred-delete-${credential.id}`}
                        size="icon"
                        variant="ghost"
                        aria-label={`Delete ${credential.name}`}
                        title={`Delete ${credential.name}`}
                        disabled={busy || !canManage}
                        onClick={() => openConfirm(credential, 'delete')}
                      >
                        <Trash2 />
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <section
        className="mt-6"
        aria-labelledby="workflow-linked-dbs-heading"
        data-testid="workflow-linked-databases-section"
      >
        <div className="mb-1 flex items-center gap-1.5">
          <Database className="h-3.5 w-3.5 text-emerald-400" />
          <h3 id="workflow-linked-dbs-heading" className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Linked saved databases ({linkedDatabases.length})
          </h3>
        </div>
        <p className="mb-3 text-xs text-slate-500">
          Linked automatically when you select a saved FoxSchema connection in a SQL, Lookup, Compare, or Snapshot pipe.
        </p>

        {linkedDatabases.length === 0 ? (
          <div className="rounded-xl border border-slate-800 bg-slate-900/40 px-4 py-3 text-xs text-slate-400">
            No saved databases linked to workflows yet. Pick a saved connection inside any SQL or Schema pipe to link it
            automatically.
          </div>
        ) : (
          <table className="cred-table">
            <thead>
              <tr>
                <th>Connection</th>
                <th>Source</th>
                <th>Linked</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {linkedDatabases.map((credential) => (
                <tr key={credential.id}>
                  <td>
                    <strong>{credential.name}</strong>
                  </td>
                  <td>
                    <Badge variant="sink">Saved connection</Badge>
                  </td>
                  <td>{credential.updatedAt ? new Date(credential.updatedAt).toLocaleString() : '—'}</td>
                  <td>
                    <Button
                      data-testid={`workflow-cred-unlink-${credential.id}`}
                      size="sm"
                      variant="ghost"
                      aria-label={`Unlink ${credential.name}`}
                      title={`Unlink ${credential.name} from workflows`}
                      disabled={busy || !canManage}
                      onClick={() => openConfirm(credential, 'unlink')}
                    >
                      <Unlink />
                      Unlink
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {confirmTarget &&
        createPortal(
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
            onClick={() => setConfirmTarget(null)}
          >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="workflow-cred-confirm-title"
            className="w-full max-w-md rounded-xl border border-slate-700 bg-slate-900 p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" />
              <div>
                <h3 id="workflow-cred-confirm-title" className="text-sm font-semibold text-slate-100">
                  {confirmTarget.mode === 'unlink'
                    ? `Unlink "${confirmTarget.credential.name}" from workflows?`
                    : `Delete credential "${confirmTarget.credential.name}"?`}
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                  {confirmTarget.mode === 'unlink'
                    ? 'Your saved FoxSchema connection will remain intact, but workflows using this database will fail until it is linked again.'
                    : 'This secret will be permanently removed from the workflow engine. Any workflows using it will fail at run time.'}
                </p>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <Button
                ref={confirmCancelRef}
                data-testid="workflow-cred-confirm-cancel"
                variant="default"
                onClick={() => setConfirmTarget(null)}
              >
                Cancel
              </Button>
              <button
                type="button"
                data-testid="workflow-cred-confirm-action"
                onClick={() => void executeConfirm()}
                className="rounded-md border border-rose-500/50 bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-500"
              >
                {confirmTarget.mode === 'unlink' ? 'Unlink database' : 'Delete credential'}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
