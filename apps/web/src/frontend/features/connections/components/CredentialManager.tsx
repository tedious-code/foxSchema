import React, { useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  Plus,
  Trash2,
  Pencil,
  KeyRound,
  Database,
  Server,
  ShieldAlert,
  User,
  Calendar,
  Search,
  ArrowDownUp,
  Cloud,
} from 'lucide-react';
import { useSyncStore } from '@/features/compare';
import { useAuthStore } from '@/platform/authStore';
import { useSqlEditorStore } from '@/features/sql-editor/state';
import { ConnectionModal } from './ConnectionModal';
import { isCertificateUnchecked } from '../lib/certificateCheck';
import { CloudProviderCredentialsSection } from '@/features/connections/components/CloudProviderCredentialsSection';
import { PROVIDER_SETTINGS, type ConnectionOptions, type Dialect } from '@/shared/lib/provider-settings';
import { dialectLabel } from '@/shared/lib/dialectLabel';
import { sessionPasswordMap, setSessionPassword } from '@/shared/lib/sessionPasswords';
import { useEscapeKey } from '@/shared/lib/useEscapeKey';
import type { SavedConnectionSummary } from '@/shared/api/authApi';

interface Props {
  open: boolean;
  onClose: () => void;
}

type CredTab = 'database' | 'cloud';

const DIALECT_STYLES: Record<string, { badge: string; dot: string }> = {
  postgres: { badge: 'bg-blue-950/80 text-blue-200 border-blue-700/60', dot: 'bg-blue-400' },
  mysql: { badge: 'bg-orange-950/60 text-orange-300 border-orange-700/50', dot: 'bg-orange-400' },
  mariadb: { badge: 'bg-amber-950/60 text-amber-300 border-amber-700/50', dot: 'bg-amber-400' },
  db2: { badge: 'bg-cyan-950/60 text-cyan-300 border-cyan-700/50', dot: 'bg-cyan-400' },
  sqlserver: { badge: 'bg-sky-950/60 text-sky-300 border-sky-700/50', dot: 'bg-sky-400' },
  oracle: { badge: 'bg-rose-950/60 text-rose-300 border-rose-700/50', dot: 'bg-rose-400' },
  sqlite: { badge: 'bg-emerald-950/60 text-emerald-300 border-emerald-700/50', dot: 'bg-emerald-400' },
  redis: { badge: 'bg-red-950/80 text-red-200 border-red-700/60', dot: 'bg-red-400' },
  mongodb: { badge: 'bg-lime-950/80 text-lime-200 border-lime-700/60', dot: 'bg-lime-400' },
};

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return '';
  }
}

/** Manage reusable, encrypted credentials (DB + cloud providers). */
export const CredentialManager: React.FC<Props> = ({ open, onClose }) => {
  const canWrite = useAuthStore((s) => s.can('app.write'));
  const canViewSecrets = useAuthStore((s) => s.can('secrets.view'));
  const connections = useSyncStore((s) => s.connections);
  const addConnection = useSyncStore((s) => s.addConnection);
  const updateConnection = useSyncStore((s) => s.updateConnection);
  const removeConnection = useSyncStore((s) => s.removeConnection);
  const [tab, setTab] = useState<CredTab>(() =>
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('gcp_oauth')
      ? 'cloud'
      : 'database'
  );
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<SavedConnectionSummary | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [dialectFilter, setDialectFilter] = useState('all');
  const [sortBy, setSortBy] = useState<'recent' | 'name' | 'provider'>('recent');

  // Full provider list (not only dialects already saved) — otherwise a single
  // Db2 credential makes the filter look like Db2 is the only engine Fox Schema
  // supports, and Mongo/Redis appear "missing" before the user clicks Add.
  const availableDialects = useMemo(
    () =>
      Object.values(PROVIDER_SETTINGS)
        .map((p) => p.dialect)
        .sort((a, b) => dialectLabel(a).localeCompare(dialectLabel(b))),
    []
  );

  // Stable object so ConnectionModal does not reset mid-edit when this parent
  // re-renders. `editing` itself is the wrong dependency — it takes a new
  // identity on every parent render, which is the reset this exists to prevent
  // — so the fields are pulled out and depended on individually. Destructured
  // rather than written as `editing?.host` in the array, because the rule
  // cannot statically check an optional chain and flagged the whole memo.
  const {
    id: editingId,
    host: editingHost,
    port: editingPort,
    database: editingDatabase,
    username: editingUsername,
    schema: editingSchema,
    authMethod: editingAuthMethod,
    domain: editingDomain,
    authSource: editingAuthSource,
  }: Partial<SavedConnectionSummary> = editing ?? {};
  const {
    enabled: editingSslEnabled,
    rejectUnauthorized: editingSslVerify,
    ca: editingSslCa,
  } = editing?.ssl ?? {};
  const editingInitialOptions = useMemo(
    () =>
      editingId === undefined
        ? undefined
        : {
            host: editingHost,
            port: editingPort,
            database: editingDatabase,
            username: editingUsername,
            schema: editingSchema,
            authMethod: editingAuthMethod as ConnectionOptions['authMethod'],
            domain: editingDomain,
            authSource: editingAuthSource,
            // Sent back as stored: an edit that drops them would turn TLS off.
            ssl: {
              enabled: editingSslEnabled === true,
              rejectUnauthorized: editingSslVerify,
              ca: editingSslCa,
            },
          },
    [
      editingId,
      editingHost,
      editingPort,
      editingDatabase,
      editingUsername,
      editingSchema,
      editingAuthMethod,
      editingDomain,
      editingAuthSource,
      editingSslEnabled,
      editingSslVerify,
      editingSslCa,
    ]
  );

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = connections.filter((c) => {
      if (dialectFilter !== 'all' && c.dialect.toLowerCase() !== dialectFilter) return false;
      if (!q) return true;
      return [c.name, c.host, c.database, c.username, c.port != null ? String(c.port) : '', dialectLabel(c.dialect)]
        .some((f) => f?.toLowerCase().includes(q));
    });
    const byRecent = (a: SavedConnectionSummary, b: SavedConnectionSummary) =>
      (b.createdAt || '').localeCompare(a.createdAt || '');
    const byName = (a: SavedConnectionSummary, b: SavedConnectionSummary) =>
      (a.name || '').localeCompare(b.name || '');
    const byProvider = (a: SavedConnectionSummary, b: SavedConnectionSummary) =>
      dialectLabel(a.dialect).localeCompare(dialectLabel(b.dialect)) || byName(a, b);
    // Default "recent" still clusters by dialect so a 500-credential wall is
    // scannable; within each dialect keep the chosen sort.
    const cmp =
      sortBy === 'name'
        ? byName
        : sortBy === 'provider'
          ? byProvider
          : (a: SavedConnectionSummary, b: SavedConnectionSummary) =>
              dialectLabel(a.dialect).localeCompare(dialectLabel(b.dialect)) || byRecent(a, b);
    return [...filtered].sort(cmp);
  }, [connections, search, dialectFilter, sortBy]);

  const visibleGroups = useMemo(() => {
    const groups: Array<{ dialect: string; label: string; items: SavedConnectionSummary[] }> = [];
    for (const c of visible) {
      const key = c.dialect.toLowerCase();
      const last = groups[groups.length - 1];
      if (last && last.dialect === key) last.items.push(c);
      else groups.push({ dialect: key, label: dialectLabel(c.dialect), items: [c] });
    }
    return groups;
  }, [visible]);

  const childFormOpen = adding || !!editing;

  // Escape closes the manager, but not while the credential form is open on top.
  useEscapeKey(onClose, open && !childFormOpen);

  if (!open) return null;

  return createPortal(
    <div
      data-testid="cred-manager"
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/85 backdrop-blur-md p-4"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-hidden={childFormOpen}
        aria-labelledby="cred-manager-title"
        className={`w-full max-w-[620px] bg-slate-900 border border-slate-700/80 rounded-xl shadow-2xl overflow-hidden ${
          childFormOpen ? 'invisible pointer-events-none' : ''
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800 bg-slate-950/40">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-cyan-950/50 border border-cyan-800/40 flex items-center justify-center shrink-0">
              <KeyRound className="w-4.5 h-4.5 text-cyan-400" />
            </div>
            <div>
              <h2 id="cred-manager-title" className="text-slate-100 font-bold text-base">Saved Credentials</h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {tab === 'database'
                  ? 'Encrypted DB connections · reusable from the connection dropdowns'
                  : 'Named cloud credentials · pick one in Secrets to Fetch'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {tab === 'database' && (
              <span className="text-xs text-slate-500 tabular-nums">
                {visible.length === connections.length
                  ? `${connections.length} saved`
                  : `${visible.length} of ${connections.length}`}
              </span>
            )}
            <button
              data-testid="cred-close-btn"
              type="button"
              aria-label="Close saved credentials"
              onClick={onClose}
              className="p-1.5 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-slate-200 transition"
            >
              <X className="w-4.5 h-4.5" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1 px-4 pt-3 border-b border-slate-800/80">
          <button
            type="button"
            data-testid="cred-tab-database"
            onClick={() => setTab('database')}
            className={`flex items-center gap-1.5 px-3 py-2 text-xs font-bold rounded-t-lg border-b-2 transition ${
              tab === 'database'
                ? 'text-cyan-300 border-cyan-500 bg-slate-950/40'
                : 'text-slate-500 border-transparent hover:text-slate-300'
            }`}
          >
            <Database className="w-3.5 h-3.5" /> Database
          </button>
          {(canWrite || canViewSecrets) && (
            <button
              type="button"
              data-testid="cred-tab-cloud"
              onClick={() => setTab('cloud')}
              className={`flex items-center gap-1.5 px-3 py-2 text-xs font-bold rounded-t-lg border-b-2 transition ${
                tab === 'cloud'
                  ? 'text-amber-300 border-amber-500 bg-slate-950/40'
                  : 'text-slate-500 border-transparent hover:text-slate-300'
              }`}
            >
              <Cloud className="w-3.5 h-3.5" /> Cloud providers
            </button>
          )}
        </div>

        {tab === 'cloud' && (canWrite || canViewSecrets) ? (
          <div
            className="p-4"
            style={{
              maxHeight: '60vh',
              overflowY: 'auto',
              scrollbarWidth: 'thin',
              scrollbarColor: '#334155 transparent',
            }}
          >
            <CloudProviderCredentialsSection />
          </div>
        ) : (
          <>
            {connections.length > 0 && (
              <div className="flex items-center gap-2 px-4 pt-3 pb-1">
                <div className="relative flex-1 min-w-0">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    data-testid="cred-search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search name, host, database, user, port…"
                    className="w-full bg-slate-950 border border-slate-800 accent-focus rounded-lg pl-8 pr-3 py-1.5 text-xs text-slate-200 placeholder:text-slate-600 outline-none"
                  />
                </div>
                <select
                  data-testid="cred-dialect-filter"
                  value={dialectFilter}
                  onChange={(e) => setDialectFilter(e.target.value)}
                  title="Filter by provider"
                  className="bg-slate-950 border border-slate-800 accent-focus rounded-lg px-2 py-1.5 text-xs text-slate-300 outline-none cursor-pointer"
                >
                  <option value="all">All providers</option>
                  {availableDialects.map((d) => (
                    <option key={d} value={d}>
                      {dialectLabel(d)}
                    </option>
                  ))}
                </select>
                <div className="relative">
                  <ArrowDownUp className="w-3.5 h-3.5 text-slate-500 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <select
                    data-testid="cred-sort"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as 'recent' | 'name' | 'provider')}
                    title="Sort"
                    className="bg-slate-950 border border-slate-800 accent-focus rounded-lg pl-7 pr-2 py-1.5 text-xs text-slate-300 outline-none cursor-pointer"
                  >
                    <option value="recent">Recent</option>
                    <option value="name">Name</option>
                    <option value="provider">Provider</option>
                  </select>
                </div>
              </div>
            )}

            <div
              className="p-4 space-y-2.5"
              style={{
                maxHeight: '60vh',
                overflowY: 'auto',
                scrollbarWidth: 'thin',
                scrollbarColor: '#334155 transparent',
              }}
            >
              {connections.length === 0 ? (
                <div className="text-center py-14 text-slate-500 text-sm">
                  <div className="w-14 h-14 rounded-full bg-slate-800/60 flex items-center justify-center mx-auto mb-3">
                    <Database className="w-6 h-6 text-slate-600" />
                  </div>
                  <p className="font-medium text-slate-400">No saved credentials yet</p>
                  <p className="text-xs text-slate-600 mt-1">
                    {canWrite
                      ? 'Add one to reuse connections across comparisons'
                      : 'Ask a workspace editor or admin to add saved connections.'}
                  </p>
                </div>
              ) : visible.length === 0 ? (
                <div className="text-center py-12 text-slate-500 text-sm">
                  <div className="w-12 h-12 rounded-full bg-slate-800/60 flex items-center justify-center mx-auto mb-3">
                    <Search className="w-5 h-5 text-slate-600" />
                  </div>
                  <p className="font-medium text-slate-400">No credentials match your filters</p>
                  <p className="text-xs text-slate-600 mt-1">
                    {canWrite
                      ? 'Pick a provider here only filters the list — use Add Credential to create one'
                      : 'Try clearing the search or provider filter'}
                  </p>
                  <button data-testid="cred-clear-filters"
                    onClick={() => {
                      setSearch('');
                      setDialectFilter('all');
                    }}
                    className="text-xs text-cyan-400 hover:text-cyan-300 mt-1.5 cursor-pointer"
                  >
                    Clear filters
                  </button>
                </div>
              ) : (
                visibleGroups.map((group) => (
                  <div key={group.dialect} data-testid={`cred-group-${group.dialect}`} className="space-y-2.5">
                    <h3 className="sticky top-0 z-[1] -mx-1 px-1 py-1 text-[10px] font-bold uppercase tracking-wide text-slate-500 bg-slate-900/95 backdrop-blur-sm">
                      {group.label}
                      <span className="ml-1.5 font-mono text-[10px] font-semibold normal-case tracking-normal text-slate-600">
                        {group.items.length}
                      </span>
                    </h3>
                    {group.items.map((c) => {
                  const styles = DIALECT_STYLES[c.dialect.toLowerCase()] ?? {
                    badge: 'bg-slate-800 text-slate-300 border-slate-700/50',
                    dot: 'bg-slate-400',
                  };
                  const isFileDialect = c.dialect === 'sqlite' || c.dialect === 'duckdb';
                  const hostLine = isFileDialect ? '' : [c.host, c.port ? `:${c.port}` : ''].join('').trim();
                  const dbLine = [c.database, c.schema ? `· ${c.schema}` : '']
                    .filter(Boolean)
                    .join('  ');
                  return (
                    <div
                      key={c.id}
                      className="rounded-xl bg-slate-950/60 border border-slate-800 hover:border-slate-700 transition group"
                    >
                      <div className="flex items-start justify-between gap-3 px-4 pt-4 pb-3">
                        {canWrite ? (
                          <button data-testid={`cred-edit-credential-${c.id}`}
                            onClick={() => setEditing(c)}
                            title="Edit credential"
                            className="flex items-start gap-3 min-w-0 flex-1 text-left cursor-pointer"
                          >
                            <div className="mt-0.5 shrink-0">
                              <span
                                className={`inline-flex items-center gap-1.5 text-[10px] font-bold px-2 py-1 rounded-md border ${styles.badge}`}
                              >
                                <span className={`w-1.5 h-1.5 rounded-full ${styles.dot}`} />
                                {dialectLabel(c.dialect)}
                              </span>
                            </div>
                            <div className="min-w-0">
                              <p className="text-sm font-semibold text-slate-100 truncate leading-tight">
                                {c.name || `${c.host ?? ''}/${c.database ?? ''}`}
                              </p>
                              {c.name && (hostLine || dbLine) && (
                                <p className="text-xs text-slate-500 font-mono truncate mt-0.5">
                                  {hostLine}
                                  {dbLine ? (hostLine ? ` / ${dbLine}` : dbLine) : ''}
                                </p>
                              )}
                            </div>
                          </button>
                        ) : (
                          <div className="flex items-start gap-3 min-w-0 flex-1 text-left">
                            <div className="mt-0.5 shrink-0">
                              <span
                                className={`inline-flex items-center gap-1.5 text-[10px] font-bold px-2 py-1 rounded-md border ${styles.badge}`}
                              >
                                <span className={`w-1.5 h-1.5 rounded-full ${styles.dot}`} />
                                {dialectLabel(c.dialect)}
                              </span>
                            </div>
                            <div className="min-w-0">
                              <p className="text-sm font-semibold text-slate-100 truncate leading-tight">
                                {c.name || `${c.host ?? ''}/${c.database ?? ''}`}
                              </p>
                              {c.name && (hostLine || dbLine) && (
                                <p className="text-xs text-slate-500 font-mono truncate mt-0.5">
                                  {hostLine}
                                  {dbLine ? (hostLine ? ` / ${dbLine}` : dbLine) : ''}
                                </p>
                              )}
                            </div>
                          </div>
                        )}
                        {canWrite && (
                          <div className="flex items-center gap-1 shrink-0 mt-0.5">
                            <button data-testid={`cred-edit-${c.id}`}
                              onClick={() => {
                                setConfirmDeleteId(null);
                                setEditing(c);
                              }}
                              title="Edit"
                              className="p-2 text-slate-500 hover:text-cyan-300 hover:bg-cyan-950/30 rounded-lg transition cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            {confirmDeleteId === c.id ? (
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  data-testid={`cred-delete-confirm-${c.id}`}
                                  onClick={async () => {
                                    setDeletingId(c.id);
                                    try {
                                      await removeConnection(c.id);
                                    } finally {
                                      setDeletingId(null);
                                      setConfirmDeleteId(null);
                                    }
                                  }}
                                  disabled={deletingId === c.id}
                                  className="rounded-md border border-rose-500/40 bg-rose-950/60 px-2 py-1 text-[11px] font-bold text-rose-200 hover:bg-rose-900/60 transition disabled:opacity-50 cursor-pointer"
                                >
                                  {deletingId === c.id ? 'Deleting…' : 'Confirm'}
                                </button>
                                <button
                                  type="button"
                                  data-testid={`cred-delete-cancel-${c.id}`}
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="rounded-md border border-slate-700 px-2 py-1 text-[11px] font-semibold text-slate-400 hover:text-slate-200 transition cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button data-testid={`cred-delete-${c.id}`}
                                onClick={() => setConfirmDeleteId(c.id)}
                                disabled={deletingId === c.id}
                                title="Delete"
                                className="p-2 text-slate-500 hover:text-rose-300 hover:bg-rose-950/30 rounded-lg transition disabled:opacity-50 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 px-4 pb-3.5 border-t border-slate-800/60 pt-3">
                        {(c.host || c.database) && c.dialect !== 'sqlite' && c.dialect !== 'duckdb' && (
                          <span className="flex items-center gap-1.5 text-[11px] text-slate-500">
                            <Server className="w-3 h-3 text-slate-600" />
                            <span className="font-mono">{hostLine || c.database}</span>
                          </span>
                        )}
                        {isCertificateUnchecked(c.dialect, c.ssl) && (
                          <span
                            data-testid={`cred-cert-unchecked-${c.id}`}
                            title="SSL is on, but Fox does not check that this is really your database. Edit the connection and turn on “Check the server's certificate”."
                            className="flex items-center gap-1.5 text-[11px] text-amber-400"
                          >
                            <ShieldAlert className="w-3 h-3" />
                            Certificate not checked
                          </span>
                        )}
                        {c.database && (
                          <span className="flex items-center gap-1.5 text-[11px] text-slate-500">
                            <Database className="w-3 h-3 text-slate-600" />
                            <span className="font-mono">
                              {c.database}
                              {c.schema ? ` / ${c.schema}` : ''}
                            </span>
                          </span>
                        )}
                        {c.username && (
                          <span className="flex items-center gap-1.5 text-[11px] text-slate-500">
                            <User className="w-3 h-3 text-slate-600" />
                            <span className="font-mono">
                              {c.authMethod === 'windows' && c.domain && !c.username.includes('\\')
                                ? `${c.domain}\\${c.username}`
                                : c.username}
                            </span>
                            {c.authMethod === 'windows' && (
                              <span className="text-slate-600">Windows</span>
                            )}
                            {c.authMethod === 'ldap' && (
                              <span className="text-slate-600">LDAP</span>
                            )}
                          </span>
                        )}
                        {c.createdAt && (
                          <span className="flex items-center gap-1.5 text-[11px] text-slate-600 ml-auto">
                            <Calendar className="w-3 h-3" />
                            {formatDate(c.createdAt)}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                    })}
                  </div>
                ))
              )}
            </div>

            <div className="px-4 py-4 bg-slate-950/60 border-t border-slate-800">
              {canWrite ? (
                <button
                  data-testid="cred-add-btn"
                  onClick={() => setAdding(true)}
                  className="w-full flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold accent-grad on-accent-fg rounded-lg transition cursor-pointer"
                >
                  <Plus className="w-4 h-4" /> Add Credential
                </button>
              ) : (
                <p
                  data-testid="cred-readonly-notice"
                  className="text-center text-xs text-slate-400"
                >
                  Read-only role — adding, editing, or deleting credentials is disabled.
                </p>
              )}
            </div>
          </>
        )}
      </div>

      <ConnectionModal
        open={canWrite && (adding || !!editing)}
        mode="credential"
        dialect={(editing?.dialect as Dialect) ?? 'postgres'}
        initialName={editing?.name}
        initialHasPassword={editing?.hasPassword}
        connectionId={editing?.id}
        initialOptions={editingInitialOptions}
        onClose={() => {
          setAdding(false);
          setEditing(null);
        }}
        onSaveCredential={async (input) => {
          if (editing) {
            await updateConnection(editing.id, input);
            // Editing with a typed password and Save password off → keep it for this session.
            if (input.savePassword === false && input.option.password) {
              setSessionPassword(editing.id, input.option.password);
              useSqlEditorStore.setState({ sessionPasswords: sessionPasswordMap() });
            }
          } else {
            const saved = await addConnection(input);
            if (!saved.hasPassword && input.option.password) {
              setSessionPassword(saved.id, input.option.password);
              useSqlEditorStore.setState({ sessionPasswords: sessionPasswordMap() });
            }
          }
        }}
      />
    </div>,
    document.body
  );
};
