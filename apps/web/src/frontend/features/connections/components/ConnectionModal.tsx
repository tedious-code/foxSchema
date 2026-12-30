import React, { useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { X, CheckCircle, AlertTriangle, FolderOpen, Loader2, ListTree, Download, Link2, PlugZap } from "lucide-react";
import {
  type ConnectionOptions,
  type Dialect,
  buildConnectionString,
  DEFAULT_PORTS,
  getProviderSettings,
  isFileDialect as isFileDialectOf,
  PROVIDER_SETTINGS,
  authMethodsForDialect,
  resolveAuthMethod,
  storedAuthMethod,
  parseWindowsAccount,
  passwordFieldLabel,
  type ConnectionAuthMethod,
} from '@/shared/lib/provider-settings';
import { fetchSchemaList, testConnection, type ConnectionRef } from "@/shared/api/schemaApi";
import { driverStatusOf, installDriverFor, useDialectsNotIncluded, useDriverStatus } from '@/shared/lib/driverStatus';
import { DriverInstallHints } from '@/shared/components/DriverInstallHints';
import { useAuthStore } from '@/platform/authStore';
import { PasswordInput } from '@/shared/components/PasswordInput';
import { Autocomplete } from '@/shared/components/Autocomplete';
import { DatabaseFilePicker } from './DatabaseFilePicker';
import { useEscapeKey } from '@/shared/lib/useEscapeKey';
import { certificateCheckIsOptional, isCertificateUnchecked } from '../lib/certificateCheck';
import { CONNECTION_NAME_MAX } from '@foxschema/shared';


interface CredentialInput {
  name: string;
  dialect: string;
  schema?: string;
  option: ConnectionOptions;
  savePassword: boolean;
}

interface Props {
  open: boolean;
  dialect: Dialect;
  initialOptions?: ConnectionOptions;
  /** 'side' binds to source/target; 'credential' defines a reusable saved credential. */
  mode?: 'side' | 'credential';
  initialName?: string;
  /** Edit mode: whether the saved credential currently has a stored password. */
  initialHasPassword?: boolean;
  /**
   * Edit mode: the saved connection being edited. Test Connection / Load Schema
   * name it so the server can use the stored password when the field is left
   * blank and the edit still points at the same server (never sent to the browser).
   */
  connectionId?: string;
  onClose: () => void;
  onSave?: (options: ConnectionOptions, dialect: Dialect) => void;
  onSaveCredential?: (input: CredentialInput) => Promise<void>;
}

const defaultPorts = DEFAULT_PORTS;
const dialectOptions = Object.values(PROVIDER_SETTINGS).sort((a, b) =>
  a.label.localeCompare(b.label)
);

// The server applies the same rule (checkConnectionName): free text, so a name
// the app made itself (`127.0.0.1/foxdb`, `Files: …`) survives being saved
// again. Only characters that cannot be seen are dropped.
const MAX_NAME_LEN = CONNECTION_NAME_MAX;
const sanitizeName = (raw: string) => raw.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, MAX_NAME_LEN);

const SCHEME_TO_DIALECT: Record<string, Dialect> = {
  postgres: 'postgres',
  postgresql: 'postgres',
  cockroach: 'cockroachdb',
  cockroachdb: 'cockroachdb',
  yugabyte: 'yugabytedb',
  yugabytedb: 'yugabytedb',
  redshift: 'redshift',
  mysql: 'mysql',
  mysql2: 'mysql',
  mariadb: 'mariadb',
  tidb: 'tidb',
  mssql: 'sqlserver',
  sqlserver: 'sqlserver',
  azuresql: 'azuresql',
  oracle: 'oracle',
  db2: 'db2',
  clickhouse: 'clickhouse',
  sqlite: 'sqlite',
  sqlite3: 'sqlite',
  duckdb: 'duckdb',
  mongodb: 'mongodb',
  'mongodb+srv': 'mongodb',
  redis: 'redis',
  rediss: 'redis',
};

/**
 * Engines that speak another engine's wire protocol, and so take its URL:
 * a postgresql:// URL is just as much a CockroachDB, YugabyteDB or Redshift
 * URL, and mysql:// a MariaDB or TiDB one. Quick fill keeps the dialect the
 * form is on when the URL's scheme is the generic one of its family.
 */
const URL_SCHEME_FAMILY: Partial<Record<Dialect, readonly Dialect[]>> = {
  postgres: ['cockroachdb', 'yugabytedb', 'redshift'],
  mysql: ['mariadb', 'tidb'],
  sqlserver: ['azuresql'],
};

/** The dialect a pasted URL fills: the current one when the URL's scheme also serves it. */
function dialectForUrl(current: Dialect, fromScheme: Dialect): Dialect {
  return URL_SCHEME_FAMILY[fromScheme]?.includes(current) ? current : fromScheme;
}

/** Redis keeps its database number in `schema` (the engine SELECTs it); it has no named database. */
const REDIS_DB_NUMBER = /^\d+$/;

/**
 * Engines commonly run locally without a password (e.g. CockroachDB `root` in
 * insecure mode, ClickHouse `default`, local Redis/MongoDB). Leaving the
 * password blank on save automatically turns off `savePassword` instead of
 * blocking the user.
 */
const PASSWORDLESS_FRIENDLY_DIALECTS = new Set<Dialect>([
  'cockroachdb',
  'clickhouse',
  'redis',
  'mongodb',
]);

function parseConnectionUrlInput(raw: string): {
  dialect: Dialect;
  host?: string;
  /** Only when the URL names one; the form applies the dialect's default otherwise. */
  port?: number;
  database?: string;
  username?: string;
  password?: string;
  schema?: string;
  sslEnabled?: boolean;
  /** The URL asks for the server's certificate to be checked. */
  sslVerify?: boolean;
  /** MongoDB: the database holding the user's credentials. */
  authSource?: string;
} | null {
  const trimmed = raw.trim();
  const schemeMatch = /^([a-z0-9+.-]+):\/\//i.exec(trimmed);
  if (!schemeMatch) return null;
  const scheme = schemeMatch[1]!.toLowerCase();
  const dialect = SCHEME_TO_DIALECT[scheme];
  if (!dialect) return null;

  if (dialect === 'sqlite' || dialect === 'duckdb') {
    const filePath = trimmed.slice(schemeMatch[0].length);
    return { dialect, database: decodeURIComponent(filePath || '') };
  }

  try {
    const normalized = `http://${trimmed.slice(schemeMatch[0].length)}`;
    const u = new URL(normalized);
    const db = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
    const sslMode = (
      u.searchParams.get('sslmode') ??
      u.searchParams.get('ssl-mode') ??
      u.searchParams.get('ssl') ??
      ''
    ).toLowerCase();
    // PostgreSQL's names, then MySQL's `ssl-mode`.
    const sslVerify = ['verify-ca', 'verify-full', 'verify_ca', 'verify_identity'].includes(sslMode);
    const sslEnabled =
      scheme === 'rediss' ||
      scheme === 'mongodb+srv' ||
      sslMode === 'true' ||
      sslMode === '1' ||
      sslMode === 'require' ||
      sslMode === 'required' ||
      sslVerify;
    const schema = u.searchParams.get('schema') || u.searchParams.get('currentSchema') || undefined;
    // redis://host:6379/3 — the path is the database number, which lives in `schema`.
    const redisDb = dialect === 'redis' && REDIS_DB_NUMBER.test(db) ? db : undefined;
    return {
      dialect,
      host: u.hostname || undefined,
      port: u.port ? Number(u.port) : undefined,
      database: dialect === 'redis' ? undefined : db || undefined,
      username: u.username ? decodeURIComponent(u.username) : undefined,
      password: u.password ? decodeURIComponent(u.password) : undefined,
      schema: redisDb ?? schema,
      sslEnabled,
      sslVerify,
      authSource: dialect === 'mongodb' ? u.searchParams.get('authSource') || undefined : undefined,
    };
  } catch {
    return null;
  }
}

export const ConnectionModal: React.FC<Props> = ({
  open,
  dialect,
  initialOptions,
  mode = 'side',
  initialName,
  initialHasPassword,
  connectionId,
  onClose,
  onSave,
  onSaveCredential,
}) => {
  const isCredential = mode === 'credential';
  const [selDialect, setSelDialect] = useState<Dialect>(dialect);
  const [name, setName] = useState('');
  // New credentials default to saving the password (encrypted). Edit reflects storage.
  const [savePassword, setSavePassword] = useState(true);
  const [form, setForm] = useState<ConnectionOptions>({
    host: 'localhost',
    port: 5432,
    database: '',
    schema: '',
    username: '',
    password: '',
    ssl: { enabled: false, rejectUnauthorized: true },
    pool: { min: 1, max: 10 },
  });

  const [schemaList, setSchemaList] = useState<string[]>([]);
  const schemaRequired = getProviderSettings(selDialect).schemaRequired;
  /**
   * SQLite and DuckDB are a file on disk, not a server. Host, port, user,
   * password and SSL have no meaning for them, and showing the boxes anyway
   * has people filling in `localhost` and wondering why it changes nothing.
   */
  const isFileDialect = isFileDialectOf(selDialect);
  const isRedis = selDialect === 'redis';
  /** MongoDB's authSource, trimmed; never sent for another dialect. */
  const authSourceFields = (): Pick<ConnectionOptions, 'authSource'> => ({
    authSource: selDialect === 'mongodb' ? form.authSource?.trim() || undefined : undefined,
  });

  const [browsing, setBrowsing] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [urlHint, setUrlHint] = useState<string | null>(null);
  // Shared with the SQL editor's banners: an install from either shows on both.
  // Checked only while the form is open, as before.
  const driver = useDriverStatus(open ? selDialect : '');
  const driverInfo = driver.info;
  const installing = driver.installing;
  const mayInstallDriver = useAuthStore((s) => s.can('admin.drivers'));
  const canInstallDriver = mayInstallDriver && !driverInfo?.managed;
  const notIncluded = useDialectsNotIncluded(open && !!driverInfo?.managed);

  const [testingState, setTestingState] = useState<{
    status: 'idle' | 'testing' | 'success' | 'failed';
    kind?: 'connection' | 'validation';
    testedBlankPassword?: boolean;
    error?: string;
  }>({ status: 'idle' });

  // Stable snapshot — callers often pass a fresh `initialOptions` object each
  // render; depending on that reference would wipe a typed password mid-edit.
  const initialOptionsKey = [
    initialOptions?.host ?? '',
    initialOptions?.port ?? '',
    initialOptions?.database ?? '',
    initialOptions?.schema ?? '',
    initialOptions?.username ?? '',
    initialOptions?.password ?? '',
    initialOptions?.authMethod ?? '',
    initialOptions?.domain ?? '',
    initialOptions?.authSource ?? '',
    initialOptions?.ssl?.enabled ? '1' : '0',
    String(initialOptions?.ssl?.rejectUnauthorized ?? ''),
    initialOptions?.ssl?.ca ?? '',
    initialOptions?.pool?.min ?? '',
    initialOptions?.pool?.max ?? '',
  ].join('\0');

  useEffect(() => {
    if (!open) return;
    setSelDialect(dialect);
    setName(sanitizeName(initialName ?? ''));
    setForm({
      host: initialOptions?.host || 'localhost',
      port: initialOptions?.port || defaultPorts[dialect],
      database: initialOptions?.database || '',
      schema: initialOptions?.schema || getProviderSettings(dialect).defaultSchema || '',
      username: initialOptions?.username || '',
      password: initialOptions?.password || '',
      authMethod: resolveAuthMethod(dialect, initialOptions?.authMethod, initialOptions?.username),
      domain: initialOptions?.domain || '',
      authSource: initialOptions?.authSource || '',
      ssl: {
        enabled: initialOptions?.ssl?.enabled || false,
        // Kept as given: a saved connection's verification setting must survive an
        // edit, "never set" included. On by default where SSL was not yet in use.
        ...(typeof initialOptions?.ssl?.rejectUnauthorized === 'boolean'
          ? { rejectUnauthorized: initialOptions.ssl.rejectUnauthorized }
          : initialOptions?.ssl?.enabled
            ? {}
            : { rejectUnauthorized: true }),
        ca: initialOptions?.ssl?.ca || '',
      },
      pool: { min: initialOptions?.pool?.min || 1, max: initialOptions?.pool?.max || 10 },
    });
    setSchemaList([]);
    setBrowsing(false);
    setUrlInput('');
    setUrlHint(null);
    // New credential → save password on by default; edit → match what's stored.
    setSavePassword(initialHasPassword ?? true);
    setTestingState({ status: 'idle' });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initialOptionsKey is the stable snapshot
  }, [open, dialect, initialName, initialHasPassword, initialOptionsKey]);


  useEscapeKey(onClose, open && !browsing);

  if (!open) return null;

  const updateField = (key: keyof ConnectionOptions, value: any) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setTestingState((s) =>
      s.status === 'failed' || (key === 'password' && s.status === 'success')
        ? { status: 'idle' }
        : s
    );
  };

  const changeDialect = (d: Dialect) => {
    setSelDialect(d);
    setSchemaList([]); // schemas are provider-specific — clear stale list
    setTestingState({ status: 'idle' });
    // refresh dialect-specific defaults
    setForm((prev) => ({
      ...prev,
      port: defaultPorts[d],
      schema: getProviderSettings(d).defaultSchema || '',
      authMethod: resolveAuthMethod(d, prev.authMethod, prev.username),
      domain: resolveAuthMethod(d, prev.authMethod, prev.username) === 'windows' ? prev.domain : '',
      // Redshift and Azure SQL expect TLS. Another engine starts with the server
      // certificate checked: an exception made for one server is not carried to
      // the next. Local stand-ins configure theirs in e2e helpers.
      ssl: {
        ...prev.ssl,
        enabled: d === 'redshift' || d === 'azuresql' ? true : !!prev.ssl?.enabled,
        rejectUnauthorized: true,
      },
    }));
  };

  const applyConnectionUrl = (rawValue?: string) => {
    const candidate = (rawValue ?? urlInput).trim();
    if (!candidate) return;
    const parsed = parseConnectionUrlInput(candidate);
    if (!parsed) {
      setUrlHint('Enter a full URL such as postgresql://user:pass@host:5432/dbname or sqlite:///path/to/app.db');
      return;
    }
    const nextDialect = dialectForUrl(selDialect, parsed.dialect);
    setSelDialect(nextDialect);
    setSchemaList([]);
    setTestingState({ status: 'idle' });
    setForm((prev) => {
      const nextUsername = parsed.username ?? (isFileDialectOf(nextDialect) ? '' : prev.username);
      const nextAuth = resolveAuthMethod(
        nextDialect,
        parsed.password ? 'password' : undefined,
        nextUsername,
      );
      return {
        ...prev,
        host: parsed.host ?? prev.host,
        port: parsed.port ?? defaultPorts[nextDialect],
        database: parsed.database ?? (nextDialect === 'redis' ? '' : prev.database),
        username: nextUsername,
        password: parsed.password ?? prev.password,
        schema: parsed.schema ?? getProviderSettings(nextDialect).defaultSchema ?? '',
        authMethod: nextAuth,
        authSource: nextDialect === 'mongodb' ? parsed.authSource ?? prev.authSource : '',
        ssl: {
          ...prev.ssl,
          enabled: Boolean(parsed.sslEnabled) || nextDialect === 'redshift' || nextDialect === 'azuresql',
          rejectUnauthorized:
            parsed.sslVerify || nextDialect !== selDialect ? true : prev.ssl?.rejectUnauthorized,
        },
      };
    });
    if (isCredential && !name.trim() && (parsed.database || parsed.host)) {
      setName(sanitizeName(parsed.database || parsed.host || ''));
    }
    setUrlHint(`Filled ${PROVIDER_SETTINGS[nextDialect]?.label ?? nextDialect} fields from URL.`);
  };

  const handleInstall = async () => {
    setTestingState({ status: 'idle' });
    if (!(await installDriverFor(selDialect))) {
      setTestingState({ status: 'failed', error: driverStatusOf(selDialect).installError });
    }
  };

  // Connect with the entered params and pull the list of selectable schemas.
  // Test Connection first runs the connection test, whose failure is a clear
  // connection error; Load Schema goes straight to the schema list.
  const loadSchemas = async (withTest = false) => {
    if (isFileDialect && !form.database?.trim()) {
      setTestingState({
        status: 'failed',
        kind: 'validation',
        error: 'Enter a database file path (or :memory:) before testing.',
      });
      return;
    }
    const authMethod = resolveAuthMethod(selDialect, form.authMethod);
    if (authMethod === 'windows') {
      const account = parseWindowsAccount(form.username, form.domain);
      if (!account.domain || !account.userName) {
        setTestingState({
          status: 'failed',
          kind: 'validation',
          error: 'Windows login needs a domain and a user (CONTOSO\\alice, or Domain + User).',
        });
        return;
      }
    }
    const blankPassword = !form.password?.trim();
    setTestingState({ status: 'testing' });
    try {
      const option: ConnectionOptions = {
        ...form,
        authMethod: storedAuthMethod(selDialect, authMethod),
        domain: authMethod === 'windows' ? (form.domain?.trim() || undefined) : undefined,
        ...(authMethod === 'none' ? { password: undefined } : {}),
        ...authSourceFields(),
        connectionString: buildConnectionString(selDialect, authMethod === 'none' ? { ...form, password: undefined } : form),
      };
      const ref: ConnectionRef & { baseConnectionId?: string } = {
        dialect: selDialect,
        option,
        ...(isCredential && connectionId ? { baseConnectionId: connectionId } : {}),
      };
      if (withTest) await testConnection(ref);
      const list = await fetchSchemaList(ref);
      setSchemaList(list);
      if (list.length && !list.includes(form.schema || '')) {
        // For single-schema-per-database dialects (MySQL/MariaDB), "schema" and
        // "database" are the same concept — prefer the already-entered database
        // name over the first alphabetical entry in the list.
        const preferred = form.database && list.includes(form.database) ? form.database : list[0];
        updateField('schema', preferred);
      }
      setTestingState({ status: 'success', testedBlankPassword: blankPassword });
    } catch (error: any) {
      setTestingState({
        status: 'failed',
        kind: 'connection',
        error: error.message || 'Failed to load schemas',
      });
    }
  };

  const handleSave = async () => {
    if (isFileDialect && !form.database?.trim()) {
      setTestingState({
        status: 'failed',
        kind: 'validation',
        error: 'Enter a database file path (or :memory:) before saving.',
      });
      return;
    }
    if (schemaRequired && !form.schema?.trim()) {
      setTestingState({
        status: 'failed',
        kind: 'validation',
        error: 'Load schemas and pick one before saving.',
      });
      return;
    }
    if (isRedis && form.schema?.trim() && !REDIS_DB_NUMBER.test(form.schema.trim())) {
      setTestingState({
        status: 'failed',
        kind: 'validation',
        error: 'The Redis database number is a whole number: 0–15 by default, or up to the server’s `databases` setting.',
      });
      return;
    }

    const noPassword = resolveAuthMethod(selDialect, form.authMethod) === 'none';
    const hasBlankPassword = !form.password?.trim() && !initialHasPassword;
    const allowBlankPasswordSave =
      PASSWORDLESS_FRIENDLY_DIALECTS.has(selDialect) ||
      (testingState.status === 'success' && testingState.testedBlankPassword === true);

    if (isCredential && !isFileDialect && !noPassword && savePassword && hasBlankPassword && !allowBlankPasswordSave) {
      setTestingState({
        status: 'failed',
        kind: 'validation',
        error: 'Enter a password, or untick “Save password” to store the credential without one.',
      });
      return;
    }

    const effectiveSavePassword =
      isCredential && !isFileDialect && !noPassword && hasBlankPassword && allowBlankPasswordSave
        ? false
        : savePassword;

    const authMethod = resolveAuthMethod(selDialect, form.authMethod);
    if (authMethod === 'windows') {
      const account = parseWindowsAccount(form.username, form.domain);
      if (!account.domain || !account.userName) {
        setTestingState({
          status: 'failed',
          kind: 'validation',
          error: 'Windows login needs a domain and a user (CONTOSO\\alice, or Domain + User).',
        });
        return;
      }
    }

    const option: ConnectionOptions = {
      ...form,
      authMethod: storedAuthMethod(selDialect, authMethod),
      domain: authMethod === 'windows' ? (form.domain?.trim() || undefined) : undefined,
      // Empty password on edit means “keep stored”; never send "" which looks unset.
      // No password sends none (the server drops a stored one too).
      password: authMethod !== 'none' && form.password?.trim() ? form.password : undefined,
      ...authSourceFields(),
      schemaRequired,
      connectionString: buildConnectionString(selDialect, {
        ...form,
        password: form.password?.trim() ? form.password : undefined,
      }),
    };

    try {
      if (isCredential) {
        // Server persists option.password when savePassword !== false.
        await onSaveCredential?.({
          name: (
            name.trim() ||
            (isFileDialect ? form.database || selDialect : `${form.host}/${form.database}`)
          ).slice(0, MAX_NAME_LEN),
          dialect: selDialect,
          schema: form.schema,
          option,
          savePassword: effectiveSavePassword,
        });
      } else {
        onSave?.(option, selDialect);
      }
      onClose();
    } catch (error: any) {
      setTestingState({
        status: 'failed',
        kind: 'connection',
        error: error.message || 'Could not save credential',
      });
    }
  };

  const inputCls = 'mt-1 w-full bg-slate-950 border border-slate-850 accent-focus text-sm text-slate-200 rounded px-3 py-2 outline-none font-mono';
  const labelCls = 'text-[10px] uppercase font-bold text-slate-400 tracking-wider';
  const loginMethod = resolveAuthMethod(selDialect, form.authMethod);
  const authChoices = authMethodsForDialect(selDialect);

  return createPortal(
    <>
    {browsing && (
      <DatabaseFilePicker
        initialPath={form.database || undefined}
        onCancel={() => setBrowsing(false)}
        onSelect={(path) => {
          updateField('database', path);
          setBrowsing(false);
        }}
      />
    )}
    <div data-testid="conn-modal" className="modal-overlay">
      {/* Never taller than the window: the overlay centres it and cannot scroll,
          so a taller form lost its title and its Save button. The fields scroll. */}
      <div
        data-testid="conn-modal-card"
        role="dialog"
        aria-modal="true"
        aria-label={isCredential ? (initialName ? 'Edit Credential' : 'Add Credential') : 'Connection Parameters'}
        className="w-full max-w-[500px] max-h-[calc(100dvh-2rem)] flex flex-col bg-slate-900 border border-slate-700/80 rounded-xl shadow-2xl ring-1 ring-black/40 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 flex items-center justify-between px-6 py-4 border-b border-slate-800 bg-slate-950">
          <div>
            <h2 className="text-slate-100 font-bold text-base">{isCredential ? (initialName ? 'Edit Credential' : 'Add Credential') : 'Connection Parameters'}</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {isCredential ? 'Saved encrypted and reusable from the connection dropdowns' : `Configure options for ${selDialect.toUpperCase()}`}
            </p>
          </div>
          <button data-testid="conn-close" aria-label="Close" onClick={onClose} className="p-1 hover:bg-slate-800 rounded text-slate-400 hover:text-slate-200 transition">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div data-testid="conn-modal-body" className="flex-1 min-h-0 overflow-y-auto p-6 pb-8 space-y-4">
          <div className="rounded-lg border border-slate-800/90 bg-slate-950 p-2.5">
            <label htmlFor="conn-url-input" className={`${labelCls} flex items-center gap-1.5`}>
              <Link2 className="h-3 w-3 text-cyan-400" /> Quick fill from connection URL
            </label>
            <div className="mt-1.5 flex gap-1.5">
              <input
                id="conn-url-input"
                data-testid="conn-url-input"
                type="text"
                value={urlInput}
                onChange={(e) => {
                  setUrlInput(e.target.value);
                  if (urlHint) setUrlHint(null);
                }}
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData('text');
                  if (parseConnectionUrlInput(pasted)) {
                    e.preventDefault();
                    setUrlInput(pasted);
                    applyConnectionUrl(pasted);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    applyConnectionUrl();
                  }
                }}
                placeholder="postgresql://user:pass@host:5432/mydb"
                className="min-w-0 flex-1 rounded border border-slate-800 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-200 outline-none accent-focus placeholder:text-slate-500"
              />
              <button
                type="button"
                data-testid="conn-url-apply"
                onClick={() => applyConnectionUrl()}
                disabled={!urlInput.trim()}
                className="shrink-0 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-semibold text-slate-200 hover:border-cyan-500/40 hover:text-cyan-200 disabled:opacity-40 cursor-pointer transition"
              >
                Fill
              </button>
            </div>
            {urlHint && (
              <p data-testid="conn-url-hint" className="mt-1 text-[11px] text-cyan-300/90">
                {urlHint}
              </p>
            )}
          </div>

          {isCredential && (
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <label className={labelCls}>Credential Name</label>
                <input
                  data-testid="conn-name-input"
                  placeholder="e.g. Prod DB2"
                  value={name}
                  onChange={(e) => setName(sanitizeName(e.target.value))}
                  maxLength={MAX_NAME_LEN}
                  className={inputCls.replace('font-mono', '')}
                />
                <p className="text-[10px] text-slate-500 mt-1">Up to {MAX_NAME_LEN} characters</p>
              </div>
              <div>
                <label className={labelCls}>Dialect</label>
                <select data-testid="conn-dialect-select" value={selDialect} onChange={(e) => changeDialect(e.target.value as Dialect)} className={inputCls}>
                  {dialectOptions.map((d) => (
                    <option key={d.dialect} value={d.dialect} disabled={notIncluded.has(d.dialect) && d.dialect !== selDialect}>
{d.label}{notIncluded.has(d.dialect) ? ' (not in this app)' : ''}
</option>
                  ))}
                </select>
              </div>
            </div>
          )}

          {!isCredential && (
            <div>
              <label className={labelCls}>Provider</label>
              <select data-testid="conn-dialect-select" value={selDialect} onChange={(e) => changeDialect(e.target.value as Dialect)} className={inputCls}>
                {dialectOptions.map((d) => (
                  <option key={d.dialect} value={d.dialect} disabled={notIncluded.has(d.dialect) && d.dialect !== selDialect}>
{d.label}{notIncluded.has(d.dialect) ? ' (not in this app)' : ''}
</option>
                ))}
              </select>
            </div>
          )}

          {driverInfo && (
            driverInfo.installed ? (
              <div className="flex items-center gap-1.5 text-[11px] text-emerald-400/90 px-0.5">
                <CheckCircle className="w-3.5 h-3.5" />
                Driver ready · {driverInfo.packageName}{driverInfo.version ? ` ${driverInfo.version}` : ''}
              </div>
            ) : (
              <div className="flex flex-col gap-2 p-2.5 rounded-lg bg-amber-950/20 border border-amber-500/30">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-amber-300 min-w-0">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    Driver "{driverInfo.packageName}" is not {driverInfo.managed ? 'in this app' : 'installed'}
                  </span>
                  {canInstallDriver && <button data-testid="conn-install-driver-package"
                    onClick={handleInstall}
                    disabled={installing}
                    title="Install the driver package on the server"
                    className="shrink-0 text-xs font-bold on-accent-fg bg-amber-400 hover:bg-amber-300 disabled:bg-slate-700 disabled:text-slate-400 px-3 py-1 rounded flex items-center gap-1.5 cursor-pointer disabled:cursor-wait"
                  >
                    {installing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                    {installing ? 'Installing…' : 'Install'}
                  </button>}
                </div>
                {installing && (
                  <div className="w-full h-1 rounded-full bg-amber-950/40 overflow-hidden">
                    <div className="w-1/3 h-full rounded-full bg-amber-400 animate-indeterminate-progress" />
                  </div>
                )}
                <DriverInstallHints
                  info={driverInfo}
                  packageName={driverInfo.packageName}
                  installing={installing}
                  installError=""
                  canInstall={canInstallDriver}
                />
              </div>
            )
          )}

          {!isFileDialect && (
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <label className={labelCls}>Host</label>
                <input data-testid="conn-host-input" placeholder="localhost" value={form.host} onChange={(e) => updateField('host', e.target.value)} className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Port</label>
                <input data-testid="conn-port-input" type="number" placeholder={String(defaultPorts[selDialect])} value={form.port} onChange={(e) => updateField('port', Number(e.target.value))} className={inputCls} />
              </div>
            </div>
          )}

          {isFileDialect ? (
            <div>
              <label className={labelCls}>Database File</label>
              <div className="mt-1 flex gap-2">
                <input
                  data-testid="conn-database-input"
                  placeholder={selDialect === 'duckdb' ? '/path/to/analytics.duckdb' : '/path/to/app.db'}
                  value={form.database}
                  onChange={(e) => updateField('database', e.target.value)}
                  className={`${inputCls} mt-0 flex-1`}
                />
                <button
                  type="button"
                  data-testid="conn-database-browse"
                  onClick={() => setBrowsing(true)}
                  title="Pick a database file on the server"
                  className="shrink-0 flex items-center gap-1.5 rounded border border-slate-700 bg-slate-950 px-3 text-xs font-semibold text-slate-200 hover:border-cyan-600 hover:text-cyan-200"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  Browse…
                </button>
              </div>
              <p className="text-[10px] text-slate-500 mt-1">
                Path on the machine running Fox Schema. A file that does not exist yet is
                created on first connect
                {selDialect === 'sqlite' ? (
                  <>
                    ; <code className="font-mono text-slate-400">:memory:</code> opens a scratch database
                  </>
                ) : (
                  ''
                )}
                .
              </p>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  Quick fill:
                </span>
                <button
                  type="button"
                  data-testid="conn-quick-path-memory"
                  onClick={() => updateField('database', ':memory:')}
                  className="rounded border border-slate-800 bg-slate-950 px-2 py-0.5 font-mono text-[10px] text-slate-300 hover:border-cyan-500/40 hover:text-cyan-200"
                >
                  :memory:
                </button>
                {/* Seeded by scripts/seed: these files exist only on a developer's machine. */}
                {selDialect === 'sqlite' && import.meta.env.DEV && (
                  <>
                    <button
                      type="button"
                      data-testid="conn-quick-path-demo-a"
                      onClick={() => updateField('database', '/tmp/foxschema-sqlite/demo_a.db')}
                      className="rounded border border-slate-800 bg-slate-950 px-2 py-0.5 font-mono text-[10px] text-slate-300 hover:border-cyan-500/40 hover:text-cyan-200"
                    >
                      demo_a.db
                    </button>
                    <button
                      type="button"
                      data-testid="conn-quick-path-demo-b"
                      onClick={() => updateField('database', '/tmp/foxschema-sqlite/demo_b.db')}
                      className="rounded border border-slate-800 bg-slate-950 px-2 py-0.5 font-mono text-[10px] text-slate-300 hover:border-cyan-500/40 hover:text-cyan-200"
                    >
                      demo_b.db
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : isRedis ? null : (
            <div>
              <label className={labelCls}>Database Name</label>
              <input data-testid="conn-database-input" placeholder="my_database" value={form.database} onChange={(e) => updateField('database', e.target.value)} className={inputCls} />
            </div>
          )}

          {selDialect === 'mongodb' && (
            <div>
              <label className={labelCls}>Auth source</label>
              <input
                data-testid="conn-auth-source-input"
                placeholder="admin"
                value={form.authSource ?? ''}
                onChange={(e) => updateField('authSource', e.target.value)}
                className={inputCls}
              />
              <p className="text-[10px] text-slate-500 mt-1">
                The database that holds the user (authSource). Blank means admin.
              </p>
            </div>
          )}

          {!isFileDialect && (
            <>
              {authChoices.length > 1 && (
                <div>
                  <label className={labelCls}>Login method</label>
                  <select
                    data-testid="conn-auth-method"
                    value={loginMethod}
                    onChange={(e) =>
                      updateField('authMethod', e.target.value as ConnectionAuthMethod)
                    }
                    className={inputCls}
                  >
                    {authChoices.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {loginMethod === 'windows' && (
                <div>
                  <label className={labelCls}>Domain</label>
                  <input
                    data-testid="conn-domain-input"
                    placeholder="CONTOSO"
                    value={form.domain || ''}
                    onChange={(e) => updateField('domain', e.target.value)}
                    className={inputCls}
                  />
                  <p className="text-[10px] text-slate-500 mt-1">
                    Optional if Username is CONTOSO\alice. This is NTLM (Windows password), not
                    SSO.
                  </p>
                </div>
              )}

              {loginMethod === 'ldap' && selDialect === 'db2' && (
                <p
                  data-testid="conn-ldap-hint"
                  className="text-[11px] text-slate-400 leading-snug rounded-md border border-slate-800 bg-slate-950/50 px-3 py-2"
                >
                  Db2 has no CREATE USER. Directory / LDAP is checked on the server — Fox Schema
                  still sends UID and the directory password (Authentication=SERVER_ENCRYPT).
                </p>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Username</label>
                  <input
                    data-testid="conn-username-input"
                    placeholder={loginMethod === 'windows' ? 'CONTOSO\\alice' : 'user'}
                    value={form.username}
                    onChange={(e) => updateField('username', e.target.value)}
                    className={inputCls}
                  />
                </div>
                {loginMethod !== 'none' && (
                <div>
                  <label className={labelCls}>{passwordFieldLabel(loginMethod)}</label>
                  <PasswordInput
                    data-testid="conn-password-input"
                    placeholder={
                      isCredential && initialHasPassword && !form.password
                        ? '•••••••• (saved)'
                        : '••••••••'
                    }
                    value={form.password}
                    onChange={(e) => updateField('password', e.target.value)}
                    className={inputCls}
                  />
                </div>
                )}
              </div>
            </>
          )}

          {isCredential && !isFileDialect && loginMethod !== 'none' && (
            <label className="flex items-center gap-2.5 text-xs text-slate-350 cursor-pointer select-none pt-1">
              <input
                data-testid="conn-save-password"
                type="checkbox"
                checked={savePassword}
                onChange={(e) => setSavePassword(e.target.checked)}
                className="w-4 h-4 rounded border-slate-800 bg-slate-950 text-cyan-600 focus:ring-0 focus:ring-offset-0"
              />
              Save password (encrypted)
              <span className="text-slate-500">— recommended; off = enter each session</span>
            </label>
          )}

          {!isFileDialect && (
          <div className="flex flex-col gap-2 pt-2">
            <label className="flex items-center gap-2.5 text-xs text-slate-350 cursor-pointer select-none">
              <input
                data-testid="conn-ssl-enabled"
                type="checkbox"
                checked={form.ssl?.enabled}
                onChange={(e) => setForm((prev) => ({ ...prev, ssl: { ...prev.ssl, enabled: e.target.checked } }))}
                className="w-4 h-4 rounded border-slate-800 bg-slate-950 text-cyan-600 focus:ring-0 focus:ring-offset-0"
              />
              Enable SSL Connection
            </label>
            {form.ssl?.enabled && certificateCheckIsOptional(selDialect) && (
              <div className="pl-6.5">
                <label className="flex items-center gap-2.5 text-xs text-slate-350 cursor-pointer select-none">
                  <input
                    data-testid="conn-ssl-verify"
                    type="checkbox"
                    checked={!isCertificateUnchecked(selDialect, form.ssl)}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        ssl: { ...prev.ssl, enabled: true, rejectUnauthorized: e.target.checked },
                      }))
                    }
                    className="w-4 h-4 rounded border-slate-800 bg-slate-950 text-cyan-600 focus:ring-0 focus:ring-offset-0"
                  />
                  Check the server&apos;s certificate
                </label>
                <p
                  data-testid="conn-ssl-verify-hint"
                  className={`mt-1 text-[10px] ${isCertificateUnchecked(selDialect, form.ssl) ? 'text-amber-400' : 'text-slate-500'}`}
                >
                  {isCertificateUnchecked(selDialect, form.ssl)
                    ? 'Not checked: someone between Fox and the database could pose as it and read your password.'
                    : 'The host must be the name on the certificate, not an IP address. Turn this off only for a self-signed certificate on a network you trust.'}
                </p>
              </div>
            )}
            {selDialect === 'db2' && form.ssl?.enabled && (
              <div>
                <label className={labelCls}>SSL server certificate</label>
                <textarea
                  data-testid="conn-ssl-ca-input"
                  rows={3}
                  placeholder="Absolute path to .arm / .pem / .crt, or paste the PEM. Not a Java .jks."
                  value={form.ssl?.ca ?? ''}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, ssl: { ...prev.ssl, enabled: true, ca: e.target.value } }))
                  }
                  className={`${inputCls} font-mono text-[11px] leading-snug`}
                />
                <p className="mt-1 text-[10px] text-slate-500">
                  ibm_db needs the server certificate as a file. Use the TLS listener port (often 50001, not 50000).
                  Security=SSL alone is not enough for a self-signed or private CA.
                </p>
              </div>
            )}
          </div>
          )}

          <div>
            <label className={labelCls}>
              {isRedis ? 'Database number' : 'Schema'}
              {schemaRequired ? <span className="text-rose-400 ml-1">*</span> : <span className="text-slate-600 ml-1">(optional)</span>}
            </label>
            <div className="flex gap-2 mt-1">
              <div className="flex-1 min-w-0">
                <Autocomplete
                  data-testid="conn-schema-input"
                  value={form.schema ?? ''}
                  onChange={(v) => updateField('schema', v)}
                  options={[...new Set(schemaList)].map((s) => ({ value: s }))}
                  placeholder={
                    isRedis
                      ? '0–15 by default; Load Schema lists the ones in use'
                      : schemaList.length > 0
                      ? schemaRequired
                        ? 'Required — pick or type a schema'
                        : 'Leave blank for all schemas, or pick one'
                      : schemaRequired
                        ? 'Required — load or type schema name'
                        : 'Optional — leave blank or type a schema name'
                  }
                  className={`${inputCls} !mt-0`}
                />
              </div>
              <button
                data-testid="conn-load-schema-btn"
                onClick={() => void loadSchemas()}
                disabled={testingState.status === 'testing'}
                title="Connect and list available schemas"
                className="shrink-0 px-3 rounded text-xs font-bold bg-slate-800 border border-slate-700 hover:border-cyan-500/40 text-cyan-400 transition flex items-center gap-1.5 disabled:opacity-60 disabled:cursor-wait cursor-pointer"
              >
                {testingState.status === 'testing' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ListTree className="w-3.5 h-3.5" />}
                Load Schema
              </button>
            </div>
          </div>

          {testingState.status !== 'idle' && (
            <div data-testid={`conn-test-${testingState.status}`} className={`mt-3 p-3 rounded-lg border flex items-start gap-2.5 text-xs ${
              testingState.status === 'testing' ? 'bg-slate-950/40 border-slate-800 text-slate-400'
                : testingState.status === 'success' ? 'bg-emerald-950/20 border-emerald-500/20 text-emerald-400'
                : testingState.kind === 'validation' ? 'bg-amber-950/20 border-amber-500/30 text-amber-300'
                : 'bg-rose-950/20 border-rose-500/20 text-rose-400'
            }`}>
              {testingState.status === 'testing' && <Loader2 className="w-4 h-4 animate-spin text-slate-400 shrink-0 mt-0.5" />}
              {testingState.status === 'success' && <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />}
              {testingState.status === 'failed' && (
                <AlertTriangle className={`w-4 h-4 shrink-0 mt-0.5 ${testingState.kind === 'validation' ? 'text-amber-400' : 'text-rose-400'}`} />
              )}
              <div>
                <p className="font-semibold">
                  {testingState.status === 'testing' && 'Testing connection & loading schemas…'}
                  {testingState.status === 'success' &&
                    `Connection verified${schemaList.length > 0 ? ` · ${schemaList.length} schema${schemaList.length === 1 ? '' : 's'} loaded` : ''}`}
                  {testingState.status === 'failed' &&
                    (testingState.kind === 'validation' ? 'Check the form' : 'Connection Failed')}
                </p>
                {testingState.error && <p className="mt-1 text-slate-400 font-mono text-[10px] leading-relaxed break-all">{testingState.error}</p>}
              </div>
            </div>
          )}
        </div>

        <div className="shrink-0 flex justify-between items-center gap-2 px-6 py-4 bg-slate-950 border-t border-slate-800">
          <button
            type="button"
            data-testid="conn-test-btn"
            onClick={() => void loadSchemas(true)}
            disabled={testingState.status === 'testing'}
            className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-cyan-300 hover:border-cyan-500/50 hover:bg-slate-800 disabled:opacity-60 disabled:cursor-wait cursor-pointer transition"
          >
            {testingState.status === 'testing' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <PlugZap className="w-3.5 h-3.5" />
            )}
            Test Connection
          </button>
          <div className="flex items-center gap-2">
            <button data-testid="conn-cancel" onClick={onClose} className="px-4 py-2 text-xs font-semibold text-slate-400 hover:text-slate-200 hover:bg-slate-850/50 rounded transition cursor-pointer">
              Cancel
            </button>
            <button
              data-testid="conn-save-btn"
              onClick={handleSave}
              disabled={testingState.status === 'testing'}
              className="px-4 py-2 text-xs font-bold accent-grad on-accent-fg rounded transition shadow-md cursor-pointer disabled:opacity-60 disabled:cursor-wait flex items-center gap-1.5"
            >
              {isCredential ? 'Save Credential' : 'Apply & Connect'}
            </button>
          </div>
        </div>
      </div>
    </div>
    </>,
    document.body
  );
};
