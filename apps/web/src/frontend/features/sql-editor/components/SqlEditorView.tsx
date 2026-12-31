import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Loader2,
  Play,
  Square,
  GitBranch,
  AlignLeft,
  RefreshCw,
  BookmarkPlus,
  Database,
  Bookmark,
  Network,
  Shield,
  Braces,
  KeyRound,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  History,
  Sparkles,
  CalendarClock,
  Workflow,
  Unlink,
  ArrowUpRight,
} from 'lucide-react';
import { loadAssistantPanel, useAssistant } from '@/features/assistant';
import { useSyncStore } from '@/features/compare';
import { applySqlToWorkflowDraft, openWorkflowDraft } from '@/features/workflow';
import { SCHEMA_ROUTINE_SCOPE, useSqlEditorStore } from '@/features/sql-editor/state/useSqlEditorStore';
import { useAuthStore } from '@/platform/authStore';
import { toast } from '@/platform/toastStore';
import { useUiStore } from '@/platform/uiStore';
import { executeSql, explainSql } from '@/shared/api/sqlApi';
import { getSessionPassword } from '@/shared/lib/sessionPasswords';
import { splitSqlStatements } from '@/shared/lib/sql-splitter';
import { writeClipboard } from '@/shared/utils/clipboard';
import { formatEditorSql } from '@/shared/utils/formatSql';
import {
  effectiveConnectionIds,
  canExecuteWithoutDestination,
  destinationDialects,
  indicesToRun,
  resolveRunStatements,
} from '@/features/sql-editor/state/sqlEditorTabLogic';
import { getSelectedSql, insertAtCursor, setCompletionContextGetter, setSqlMutator } from '../lib/sqlEditorBridge';
import { fillVariablesForExplain } from '../lib/explainVariables';
import { replaceStatement } from '../lib/failedStatementSource';
import {
  buildExplainSql,
  findSqlHighlightRanges,
  parseExplainResult,
  supportsExplainAnalyze,
  usesServerExplainEndpoint,
  type ParsedExplainPlan,
} from '../lib/explainPlan';
import { ConnectionChecklist } from './ConnectionChecklist';
import { EditorTabBar } from './EditorTabBar';
import { ResultsPanel } from './ResultsPanel';
import { DataPeekPanel } from './DataPeekPanel';
import { ExplainPlanModal } from './grid/ExplainPlanModal';
import { SqlBookmarksPanel } from './SqlBookmarksPanel';
import { SqlVariablesPanel } from './SqlVariablesPanel';
import { SqlSecretsPanel, type SqlSecretsPanelHandle } from './SqlSecretsPanel';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';
import {
  SqlSchemaExplorer,
  schemaExplorerConnectionId,
  type SqlSchemaExplorerHandle,
} from './SqlSchemaExplorer';
import {
  SqlSidebarSection,
  useSidebarSectionHeights,
  useSidebarSectionOrder,
  useSidebarSectionsOpen,
  type SidebarSectionId,
} from './SqlSidebarSection';
import { WriteConfirmDialog } from './WriteConfirmDialog';
import { SqlRunsDrawer } from './SqlRunsDrawer';
import { ScheduleQueryModal, type ScheduleQueryModalSubmit } from './ScheduleQueryModal';
import { buildScheduledSqlWorkflowDraft } from '../lib/scheduleWorkflowDraft';
import { TransactionModeLabel } from './TransactionModeLabel';
import { TabSessionBadge, rollbackConfirmText } from './TabSessionBadge';

// One empty list each, so an empty result keeps the same props between renders.
const NO_RUNS: never[] = [];
const NO_STATEMENTS: string[] = [];

const SqlEditorPane = lazy(() => import('../viewPane'));
const AssistantPanel = lazy(loadAssistantPanel);

const EditorFallback: React.FC = () => (
  <div
    className="flex-1 flex items-center justify-center text-slate-600"
    data-testid="sql-editor-loading"
  >
    <Loader2 className="w-5 h-5 animate-spin text-cyan-400" strokeWidth={SQL_ICON_STROKE} />
  </div>
);

const EDITOR_PCT_MIN = 15;
const EDITOR_PCT_MAX = 80;
const EDITOR_PCT_DEFAULT = 48;

const SIDEBAR_WIDTH_KEY = 'foxschema-sql-sidebar-width';
const SIDEBAR_COLLAPSED_KEY = 'foxschema-sql-sidebar-collapsed';
const SIDEBAR_MIN = 200;
const SIDEBAR_MAX = 480;
const SIDEBAR_DEFAULT = 288;

function loadSidebarWidth(): number {
  try {
    const n = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
    if (Number.isFinite(n)) return Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, n));
  } catch {
    /* ignore */
  }
  return SIDEBAR_DEFAULT;
}

function loadSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * SQL Editor workspace: multi-tab buffers, destination servers, schema explorer,
 * run rail, layout toggle, Format/CSV. Results are per-tab and not persisted.
 */
export const SqlEditorView: React.FC = () => {
  const canEditorDestinations = useAuthStore((s) => s.can('editor.sidebar.destinations'));
  const canEditorBookmarks = useAuthStore((s) => s.can('editor.sidebar.bookmarks'));
  const canEditorVariables = useAuthStore((s) => s.can('editor.sidebar.variables'));
  const canEditorSecrets = useAuthStore((s) => s.can('editor.sidebar.secrets'));
  const canEditorSchema = useAuthStore((s) => s.can('editor.sidebar.schema'));
  const canSecretsView = useAuthStore((s) => s.can('secrets.view'));
  const canVariablesRead = useAuthStore((s) => s.can('editor.variables.read'));
  const canWorkflowDesign = useAuthStore((s) => s.can('workflow.design'));

  const connections = useSyncStore((s) => s.connections);
  const tabs = useSqlEditorStore((s) => s.tabs);
  const activeTabId = useSqlEditorStore((s) => s.activeTabId);
  const resultsByTab = useSqlEditorStore((s) => s.resultsByTab);
  const runningTabId = useSqlEditorStore((s) => s.runningTabId);
  const pendingWriteConfirm = useSqlEditorStore((s) => s.pendingWriteConfirm);
  const setSql = useSqlEditorStore((s) => s.setSql);
  const execute = useSqlEditorStore((s) => s.execute);
  const cancelRun = useSqlEditorStore((s) => s.cancelRun);
  // Stable, so the memoised results panel does not re-render on every keystroke.
  const onResultsPage = useCallback(
    (args: Parameters<ReturnType<typeof useSqlEditorStore.getState>['loadResultPage']>[0]) =>
      void useSqlEditorStore.getState().loadResultPage(args),
    []
  );
  const onResultsRefresh = useCallback(
    (connectionId?: string) => execute(connectionId ? { connectionIds: [connectionId] } : undefined),
    [execute]
  );
  const cancelWriteConfirm = useSqlEditorStore((s) => s.cancelWriteConfirm);
  const clearResults = useSqlEditorStore((s) => s.clearResults);
  const toggleStatement = useSqlEditorStore((s) => s.toggleStatement);
  const setLayout = useSqlEditorStore((s) => s.setLayout);
  const addTab = useSqlEditorStore((s) => s.addTab);
  const closeTabNow = useSqlEditorStore((s) => s.closeTab);
  const resetTabSession = useSqlEditorStore((s) => s.resetTabSession);
  // Closing a tab releases its server session, which rolls back an open
  // transaction there: say so first.
  const closeTab = useCallback(
    (id: string) => {
      const open = useSqlEditorStore.getState().openTransactionNames(id);
      if (open.length > 0 && !window.confirm(rollbackConfirmText('close', open))) return;
      closeTabNow(id);
    },
    [closeTabNow]
  );
  const setActiveTab = useSqlEditorStore((s) => s.setActiveTab);
  const renameTab = useSqlEditorStore((s) => s.renameTab);
  const moveTab = useSqlEditorStore((s) => s.moveTab);
  const setTabWorkflowOrigin = useSqlEditorStore((s) => s.setTabWorkflowOrigin);
  const setMaxRows = useSqlEditorStore((s) => s.setMaxRows);
  const maxRows = useSqlEditorStore((s) => s.maxRows);
  const saveBookmark = useSqlEditorStore((s) => s.saveBookmark);
  const bookmarks = useSqlEditorStore((s) => s.bookmarks);
  const shareDestinations = useSqlEditorStore((s) => s.shareDestinations);
  const sharedConnectionIds = useSqlEditorStore((s) => s.sharedConnectionIds);
  const safeMode = useSqlEditorStore((s) => s.safeMode);
  const setSafeMode = useSqlEditorStore((s) => s.setSafeMode);
  const oneTransaction = useSqlEditorStore((s) => s.oneTransaction);
  const setOneTransaction = useSqlEditorStore((s) => s.setOneTransaction);
  const multiTableConfirmThreshold = useSqlEditorStore((s) => s.multiTableConfirmThreshold);
  const setMultiTableConfirmThreshold = useSqlEditorStore((s) => s.setMultiTableConfirmThreshold);

  const tab = tabs.find((t) => t.id === activeTabId) ?? tabs[0]!;
  const tabSession = useSqlEditorStore((s) => s.tabSessions[tab.id]);
  const connectionName = useCallback(
    (id: string) => {
      const c = connections.find((conn) => conn.id === id);
      return c?.name || c?.dialect || id;
    },
    [connections]
  );
  // Drop connection ids that no longer exist in the saved list (persist-safe).
  const liveSelectedIds = effectiveConnectionIds(
    tab,
    shareDestinations,
    sharedConnectionIds
  ).filter((id) => connections.some((c) => c.id === id));

  // Split for the destinations' engines (executable comments run on the MySQL
  // family only); the store splits with the same list, so run checks line up.
  const splitDialectsKey = destinationDialects(liveSelectedIds, connections).join('\n');
  const splitDialects = useMemo(() => (splitDialectsKey ? splitDialectsKey.split('\n') : []), [splitDialectsKey]);
  const statements = useMemo(() => splitSqlStatements(tab.sql, splitDialects), [tab.sql, splitDialects]);
  const results = resultsByTab[tab.id];
  const running = runningTabId === tab.id;

  const [editorPct, setEditorPct] = useState(EDITOR_PCT_DEFAULT);
  const [hasSelection, setHasSelection] = useState(false);
  const [caretOffset, setCaretOffset] = useState<number | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(loadSidebarWidth);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(loadSidebarCollapsed);
  const splitRef = useRef<HTMLDivElement>(null);
  const [sidebarOpen, , selectSidebar] = useSidebarSectionsOpen();
  const [sectionHeights, setSectionHeight] = useSidebarSectionHeights();
  const [sectionOrder, moveSection] = useSidebarSectionOrder();
  const prevDestCount = useRef(liveSelectedIds.length);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);
  const secretsPanelRef = useRef<SqlSecretsPanelHandle>(null);
  const schemaExplorerRef = useRef<SqlSchemaExplorerHandle>(null);
  /** Whether the browsed connection has tables to create (not Redis or MongoDB). */
  const [explorerCanCreateTable, setExplorerCanCreateTable] = useState(true);
  const [secretsRefreshing, setSecretsRefreshing] = useState(false);
  const [runsOpen, setRunsOpen] = useState(false);
  const [scheduleModal, setScheduleModal] = useState<{ sql: string; isSelection: boolean } | null>(null);
  const canUseAi = useAuthStore(
    (s) => s.can('admin.users') || (s.can('editor.run') && s.can('schema.browse') && s.can('app.write'))
  );
  const aiEnabled = useAssistant((s) => s.status.enabled);
  const aiOpen = useAssistant((s) => s.open);
  const toggleAi = useAssistant((s) => s.toggle);
  useEffect(() => {
    void useAssistant.getState().load();
  }, []);

  const cursorPosition = useMemo(() => {
    if (caretOffset == null || caretOffset < 0) return { line: 1, col: 1 };
    const textBefore = tab.sql.slice(0, caretOffset);
    const lines = textBefore.split('\n');
    const line = lines.length;
    const col = (lines[lines.length - 1]?.length ?? 0) + 1;
    return { line, col };
  }, [caretOffset, tab.sql]);

  const onSecretsRefresh = useCallback(async () => {
    setSecretsRefreshing(true);
    try {
      await secretsPanelRef.current?.refresh();
    } finally {
      setSecretsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarWidth));
    } catch {
      /* ignore */
    }
  }, [sidebarWidth]);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, sidebarCollapsed ? '1' : '0');
    } catch {
      /* ignore */
    }
  }, [sidebarCollapsed]);

  useEffect(() => {
    const n = liveSelectedIds.length;
    if (n >= 2 && prevDestCount.current < 2 && tab.layout !== 'sideBySide') {
      setLayout('sideBySide');
    }
    prevDestCount.current = n;
  }, [liveSelectedIds.length, setLayout, tab.layout]);

  // Completion provider reads active SQL + checked schemas + variables via this getter.
  // Cold destinations warm lazily on first completion — not N+1 on every mount.
  useEffect(() => {
    setCompletionContextGetter(() => {
      const state = useSqlEditorStore.getState();
      const active = state.tabs.find((t) => t.id === state.activeTabId) ?? state.tabs[0]!;
      const destIds = state.activeConnectionIds();
      const explorerId = schemaExplorerConnectionId();
      const explorerEntry = explorerId ? state.schemaCache[explorerId] : undefined;
      const explorerReady = explorerEntry?.status === 'ready' && !!explorerEntry.tables;
      if (explorerId && !explorerReady && explorerEntry?.status !== 'loading') {
        void state.ensureSchema(explorerId);
      }
      // Select schema is the catalog the query is written against. Other
      // destinations are only a fallback until that catalog has loaded.
      const sourceIds = explorerReady ? [explorerId] : destIds;
      const connections = useSyncStore.getState().connections;
      const schemas = sourceIds
        .map((id) => {
          const entry = state.schemaCache[id];
          if (entry?.status !== 'ready' || !entry.tables) {
            if (entry?.status !== 'loading') void state.ensureSchema(id);
            return null;
          }
          const loaded = new Set(entry.scope ?? []);
          if (!SCHEMA_ROUTINE_SCOPE.every((type) => loaded.has(type))) {
            void state.ensureSchema(id, { scope: SCHEMA_ROUTINE_SCOPE });
          }
          return {
            connectionId: id,
            tables: entry.tables,
            schema: connections.find((c) => c.id === id)?.schema,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x != null);
      return { sql: active.sql, schemas, variables: state.variables };
    });
    setSqlMutator((fn) => {
      const state = useSqlEditorStore.getState();
      const active = state.tabs.find((t) => t.id === state.activeTabId);
      if (!active) return;
      state.setSql(fn(active.sql));
    });
    return () => setSqlMutator(null);
  }, []);

  const startEditorResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const root = splitRef.current;
    if (!root) return;
    const rect = root.getBoundingClientRect();
    const onMove = (ev: MouseEvent) => {
      const pct = ((ev.clientY - rect.top) / rect.height) * 100;
      setEditorPct(Math.min(EDITOR_PCT_MAX, Math.max(EDITOR_PCT_MIN, pct)));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, []);

  const startSidebarResize = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      if (sidebarCollapsed) return;
      const startX = e.clientX;
      const startW = sidebarWidth;
      const onMove = (ev: MouseEvent) => {
        setSidebarWidth(
          Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, startW + ev.clientX - startX))
        );
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      };
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [sidebarCollapsed, sidebarWidth]
  );

  const firstSelected = connections.find((c) => liveSelectedIds.includes(c.id));
  const dialect = firstSelected?.dialect ?? 'sql';

  const selectedSqlForRun = hasSelection ? getSelectedSql() : null;
  // The caret decides which statement Run defaults to, so the button's count and
  // title have to follow it — otherwise the label disagrees with what runs.
  const runStatements = useMemo(
    () =>
      resolveRunStatements(tab.sql, tab.checkedStatements, selectedSqlForRun, caretOffset, statements, splitDialects),
    [tab.sql, tab.checkedStatements, selectedSqlForRun, caretOffset, statements, splitDialects]
  );
  const canRunLocal = useMemo(
    () => canExecuteWithoutDestination(runStatements),
    [runStatements]
  );
  const runCount = runStatements.length;
  // Keyed by content: liveSelectedIds is a new array every render.
  const runDialectsKey = connections
    .filter((c) => liveSelectedIds.includes(c.id))
    .map((c) => c.dialect)
    .join('\n');
  const runDialects = useMemo(
    () => [...new Set(runDialectsKey ? runDialectsKey.split('\n') : [])],
    [runDialectsKey]
  );
  // Which cell(s) Run will send. With nothing checked or selected that is the
  // one under the caret, and saying so is the difference between "Run" doing
  // something invisible and the user knowing their UPDATE is the one going out.
  const runIndices = useMemo(
    () =>
      hasSelection ? [] : indicesToRun(tab.sql, tab.checkedStatements, caretOffset, statements),
    [hasSelection, tab.sql, tab.checkedStatements, caretOffset, statements]
  );
  const runWhich =
    tab.checkedStatements.length === 0 && runIndices.length === 1
      ? ` — In [${runIndices[0]! + 1}] at the caret`
      : '';
  const canRun = !runningTabId && (liveSelectedIds.length > 0 || canRunLocal);
  const runTitle = liveSelectedIds.length
    ? hasSelection
      ? 'Run the selected SQL  (⌘/Ctrl+Enter)'
      : !runCount
        ? `Run with empty editor against ${liveSelectedIds.length} server(s)  (⌘/Ctrl+Enter)`
        : `Run ${runCount} statement(s)${runWhich} against ${liveSelectedIds.length} server(s)  (⌘/Ctrl+Enter)`
    : canRunLocal
      ? `Run ${runCount} code cell(s) locally — no destination needed  (⌘/Ctrl+Enter)`
      : 'Check at least one destination server to run SQL, or use a JS/TS/Node code cell';

  const [formatNote, setFormatNote] = useState<string | null>(null);
  const formatNoteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const explainAbortRef = useRef<AbortController | null>(null);
  const [explainState, setExplainState] = useState<{
    open: boolean;
    loading: boolean;
    analyzing: boolean;
    error: string | null;
    plan: ParsedExplainPlan | null;
    sql: string;
  }>({ open: false, loading: false, analyzing: false, error: null, plan: null, sql: '' });

  const explainSqlHighlights = useMemo(
    () => (explainState.plan && explainState.sql ? findSqlHighlightRanges(explainState.sql, explainState.plan.hotspots) : []),
    [explainState.plan, explainState.sql]
  );

  const canExplainAnalyze = Boolean(firstSelected && supportsExplainAnalyze(firstSelected.dialect));

  const closeExplainModal = useCallback(() => {
    if (explainAbortRef.current) {
      explainAbortRef.current.abort();
      explainAbortRef.current = null;
    }
    setExplainState((prev) => ({ ...prev, open: false, loading: false, analyzing: false }));
  }, []);

  const onCopyExplainRaw = useCallback((text: string) => {
    void writeClipboard(text).then((ok) => {
      toast({
        tone: ok ? 'success' : 'warning',
        title: ok ? 'Copied execution plan' : 'Copy failed',
        durationMs: 2_000,
      });
    });
  }, []);

  const onCopyExplainIndexSql = useCallback((sql: string) => {
    void writeClipboard(sql).then((ok) => {
      toast({
        tone: ok ? 'success' : 'warning',
        title: ok ? 'Copied CREATE INDEX SQL' : 'Copy failed',
        durationMs: 2_000,
      });
    });
  }, []);

  const runExplain = useCallback(
    (analyze: boolean, overrideSql?: string) => {
      const primaryConn = firstSelected;
      if (!primaryConn) return;
      const stmt = (overrideSql ?? runStatements[0] ?? statements[0] ?? tab.sql).trim();
      if (explainAbortRef.current) {
        explainAbortRef.current.abort();
      }
      const controller = new AbortController();
      explainAbortRef.current = controller;

      setExplainState((prev) => ({
        open: true,
        loading: !analyze,
        analyzing: analyze,
        error: null,
        plan: analyze ? prev.plan : null,
        sql: stmt,
      }));

      const password =
        getSessionPassword(primaryConn.id) ||
        useSqlEditorStore.getState().sessionPasswords[primaryConn.id] ||
        undefined;

      void (async () => {
        try {
          const filled = await fillVariablesForExplain({
            statement: stmt,
            connectionId: primaryConn.id,
            variables: useSqlEditorStore.getState().variables,
            canReadSecrets: useAuthStore.getState().can('secrets.view'),
          });
          if (controller.signal.aborted) return;
          const built =
            'error' in filled ? filled : buildExplainSql(filled.sql, primaryConn.dialect, { analyze });
          if ('error' in built) {
            setExplainState({
              open: true,
              loading: false,
              analyzing: false,
              error: built.error,
              plan: null,
              sql: stmt,
            });
            return;
          }
          const execRes = usesServerExplainEndpoint(primaryConn.dialect)
            ? await explainSql(
                { connectionId: primaryConn.id, password },
                built.sql,
                { analyze, signal: controller.signal }
              )
            : await executeSql(
                { connectionId: primaryConn.id, password },
                [built.sql],
                500,
                0,
                undefined,
                { signal: controller.signal }
              );
          if (controller.signal.aborted) return;
          const firstRes = execRes.results[0];
          if (!firstRes) {
            setExplainState({
              open: true,
              loading: false,
              analyzing: false,
              error: 'No execution plan was returned by the database.',
              plan: null,
              sql: stmt,
            });
            return;
          }
          if (!firstRes.ok) {
            setExplainState({
              open: true,
              loading: false,
              analyzing: false,
              error: firstRes.error,
              plan: null,
              sql: stmt,
            });
            return;
          }
          const parsed = parseExplainResult(primaryConn.dialect, firstRes, stmt);
          setExplainState({
            open: true,
            loading: false,
            analyzing: false,
            error: null,
            plan: parsed,
            sql: stmt,
          });
        } catch (err: unknown) {
          if (controller.signal.aborted) return;
          setExplainState({
            open: true,
            loading: false,
            analyzing: false,
            error: err instanceof Error ? err.message : String(err),
            plan: null,
            sql: stmt,
          });
        } finally {
          if (explainAbortRef.current === controller) {
            explainAbortRef.current = null;
          }
        }
      })();
    },
    [firstSelected, runStatements, statements, tab.sql]
  );

  const onExplain = useCallback(() => runExplain(false), [runExplain]);
  const onRunExplainAnalyze = useCallback(
    () => runExplain(true, explainState.sql || undefined),
    [runExplain, explainState.sql]
  );

  const onFormat = () => {
    void (async () => {
      const before = tab.sql;
      // The formatter is fetched on first use; a failed fetch says so rather
      // than leaving the button looking like it did nothing.
      const formatted = await formatEditorSql(before, dialect).catch(() => null);
      if (formatted !== null && formatted !== before) setSql(formatted);
      const fences = (before.match(/^\s*--\s*@(?:js|ts|node|nodets)\b/gim) ?? []).length;
      const note =
        formatted === null
          ? 'Could not load the formatter. Check the connection and try again.'
          : formatted === before
          ? fences > 0
            ? 'Already formatted (SQL + Prettier JS/TS)'
            : 'Already formatted'
          : fences > 0
            ? `Formatted SQL + ${fences} JS/TS cell${fences === 1 ? '' : 's'} (Prettier)`
            : 'Formatted SQL';
      setFormatNote(note);
      if (formatNoteTimer.current) clearTimeout(formatNoteTimer.current);
      formatNoteTimer.current = setTimeout(() => setFormatNote(null), 2800);
    })();
  };

  useEffect(() => {
    return () => {
      if (formatNoteTimer.current) clearTimeout(formatNoteTimer.current);
      if (explainAbortRef.current) {
        explainAbortRef.current.abort();
        explainAbortRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (key === '.' && !event.shiftKey && running) {
        event.preventDefault();
        cancelRun();
        return;
      }
      const target = event.target as HTMLElement | null;
      const inMonaco = Boolean(target?.closest('.monaco-editor'));
      if (key === 's' && !event.shiftKey) {
        event.preventDefault();
        if (!inMonaco && tab.sql.trim()) {
          saveBookmark();
        }
        return;
      }
      if (key === 's' && event.shiftKey && !inMonaco) {
        event.preventDefault();
        setSafeMode(!safeMode);
        return;
      }
      if (key === 'f' && event.shiftKey && !inMonaco) {
        event.preventDefault();
        if (tab.sql.trim()) onFormat();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const sidebarDragProps = useCallback(
    (orderIndex: number) => ({
      draggable: true as const,
      isDragging: dragFrom === orderIndex,
      isDragOver: dragOver === orderIndex && dragFrom !== orderIndex,
      onDragStart: (e: React.DragEvent) => {
        setDragFrom(orderIndex);
        e.dataTransfer.effectAllowed = 'move';
      },
      onDragOver: (e: React.DragEvent) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setDragOver(orderIndex);
      },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        if (dragFrom !== null && dragFrom !== orderIndex) {
          moveSection(dragFrom, orderIndex);
        }
        setDragFrom(null);
        setDragOver(null);
      },
      onDragEnd: () => {
        setDragFrom(null);
        setDragOver(null);
      },
    }),
    [dragFrom, dragOver, moveSection]
  );

  const renderSidebarSection = useCallback(
    (id: SidebarSectionId, orderIndex: number): React.ReactNode => {
      const drag = sidebarDragProps(orderIndex);
      switch (id) {
        case 'destinations':
          if (!canEditorDestinations) return null;
          return (
            <SqlSidebarSection
              railPanel
              id="destinations"
              title="Destinations"
              icon={<Database className="text-[#0284c7]" strokeWidth={SQL_ICON_STROKE} />}
              open={sidebarOpen.destinations}
              onToggle={() => selectSidebar('destinations')}
              height={sectionHeights.destinations}
              onResizeHeight={(h) => setSectionHeight('destinations', h)}
              {...drag}
            >
              <ConnectionChecklist />
            </SqlSidebarSection>
          );
        case 'bookmarks':
          if (!canEditorBookmarks) return null;
          return (
            <SqlSidebarSection
              railPanel
              id="bookmarks"
              title="Scripts"
              icon={<Bookmark className="text-[#f59e0b]" strokeWidth={SQL_ICON_STROKE} />}
              open={sidebarOpen.bookmarks}
              onToggle={() => selectSidebar('bookmarks')}
              height={sectionHeights.bookmarks}
              onResizeHeight={(h) => setSectionHeight('bookmarks', h)}
              actions={
                <button
                  type="button"
                  data-testid="sql-bookmark-save"
                  title="Save current query as a bookmark (uses the tab title)"
                  disabled={!tab.sql.trim()}
                  onClick={() => saveBookmark()}
                  className="flex items-center gap-0.5 text-[12px] font-bold text-[#d97706] hover:text-[#b45309] transition disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <BookmarkPlus className="w-3.5 h-3.5 text-[#f59e0b]" strokeWidth={SQL_ICON_STROKE} /> Save
                </button>
              }
              {...drag}
            >
              <SqlBookmarksPanel />
            </SqlSidebarSection>
          );
        case 'variables':
          if (!canEditorVariables || !canVariablesRead) return null;
          return (
            <SqlSidebarSection
              railPanel
              id="variables"
              title="Variables"
              icon={<Braces className="text-[#7c3aed]" strokeWidth={SQL_ICON_STROKE} />}
              open={sidebarOpen.variables}
              onToggle={() => selectSidebar('variables')}
              height={sectionHeights.variables}
              onResizeHeight={(h) => setSectionHeight('variables', h)}
              {...drag}
            >
              <SqlVariablesPanel />
            </SqlSidebarSection>
          );
        case 'vault':
          if (!canEditorSecrets || !canSecretsView) return null;
          return (
            <SqlSidebarSection
              railPanel
              id="vault"
              title="Secrets"
              icon={<KeyRound className="text-[#d97706]" strokeWidth={SQL_ICON_STROKE} />}
              open={sidebarOpen.vault}
              onToggle={() => selectSidebar('vault')}
              height={sectionHeights.vault}
              onResizeHeight={(h) => setSectionHeight('vault', h)}
              actions={
                <button
                  type="button"
                  data-testid="sql-secrets-refresh"
                  title="Re-fetch cloud secrets into Variables"
                  disabled={secretsRefreshing}
                  onClick={() => void onSecretsRefresh()}
                  className="flex items-center gap-0.5 text-[12px] font-bold text-[#0284c7] hover:text-[#0369a1] transition disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 text-[#0284c7] ${secretsRefreshing ? 'animate-spin' : ''}`}
                    strokeWidth={SQL_ICON_STROKE}
                  />
                  Refresh
                </button>
              }
              {...drag}
            >
              <SqlSecretsPanel ref={secretsPanelRef} />
            </SqlSidebarSection>
          );
        case 'utilities':
        case 'files':
          return null;
        case 'schema':
          if (!canEditorSchema) return null;
          return (
            <SqlSidebarSection
              railPanel
              id="schema"
              title="Schema"
              icon={<Network className="text-[#059669]" strokeWidth={SQL_ICON_STROKE} />}
              open={sidebarOpen.schema}
              onToggle={() => selectSidebar('schema')}
              grow
              height={sectionHeights.schema}
              onResizeHeight={(h) => setSectionHeight('schema', h)}
              actions={
                !explorerCanCreateTable ? undefined : (
                  <button
                    type="button"
                    data-testid="sql-schema-new-table"
                    title="Create table — opens blueprint to add columns"
                    onClick={() => schemaExplorerRef.current?.openCreateTable()}
                    className="flex items-center gap-0.5 text-[12px] font-bold text-[#059669] hover:text-[#047857] transition"
                  >
                    <Plus className="w-3.5 h-3.5 text-[#059669]" strokeWidth={SQL_ICON_STROKE} />
                    New table
                  </button>
                )
              }
              {...drag}
            >
              <SqlSchemaExplorer ref={schemaExplorerRef} onCanCreateTableChange={setExplorerCanCreateTable} />
            </SqlSidebarSection>
          );
        default:
          return null;
      }
    },
    [
      canEditorDestinations,
      canEditorBookmarks,
      canEditorVariables,
      canVariablesRead,
      explorerCanCreateTable,
      canEditorSecrets,
      canSecretsView,
      canEditorSchema,
      sidebarOpen,
      selectSidebar,
      sectionHeights,
      setSectionHeight,
      tab.sql,
      saveBookmark,
      secretsRefreshing,
      onSecretsRefresh,
      sidebarDragProps,
    ]
  );

  const railIcons: {
    id: SidebarSectionId;
    title: string;
    visible: boolean;
    icon: React.ReactNode;
  }[] = [
    {
      id: 'schema',
      title: 'Schema',
      visible: canEditorSchema,
      icon: <Network className="text-[#059669]" strokeWidth={SQL_ICON_STROKE} />,
    },
    {
      id: 'destinations',
      title: 'Destinations',
      visible: canEditorDestinations,
      icon: <Database className="text-[#0284c7]" strokeWidth={SQL_ICON_STROKE} />,
    },
    {
      id: 'bookmarks',
      title: 'Scripts',
      visible: canEditorBookmarks,
      icon: <Bookmark className="text-[#f59e0b]" strokeWidth={SQL_ICON_STROKE} />,
    },
    {
      id: 'variables',
      title: 'Variables',
      visible: canEditorVariables && canVariablesRead,
      icon: <Braces className="text-[#7c3aed]" strokeWidth={SQL_ICON_STROKE} />,
    },
    {
      id: 'vault',
      title: 'Secrets',
      // Editor rail: secrets stay on Credentials + Variables (secret checkbox).
      visible: false,
      icon: <KeyRound className="text-[#d97706]" strokeWidth={SQL_ICON_STROKE} />,
    },
  ];
  const orderedRail = sectionOrder
    .map((id) => railIcons.find((r) => r.id === id))
    .filter((r): r is NonNullable<typeof r> => Boolean(r?.visible));
  const openRailId = orderedRail.find((r) => sidebarOpen[r.id])?.id ?? orderedRail[0]?.id ?? null;

  return (
    <div className="flex-1 flex min-h-0 overflow-hidden" data-testid="sql-editor-view">
      <aside
        className="relative shrink-0 border-r border-slate-800 bg-slate-950 overflow-hidden flex min-h-0"
        style={{ width: sidebarCollapsed ? 48 : 48 + sidebarWidth }}
        data-testid={sidebarCollapsed ? 'sql-sidebar-collapsed' : 'sql-sidebar'}
      >
        <nav
          className="flex w-12 shrink-0 flex-col items-center gap-0.5 border-r border-slate-800 py-1"
          aria-label="SQL sections"
        >
          {sidebarCollapsed ? (
            <button
              type="button"
              data-testid="sql-sidebar-expand"
              title="Show sidebar"
              aria-label="Show sidebar"
              onClick={() => setSidebarCollapsed(false)}
              className="rounded p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            >
              <PanelLeftOpen className="h-4 w-4 text-sky-500" strokeWidth={SQL_ICON_STROKE} />
            </button>
          ) : (
            <button
              type="button"
              data-testid="sql-sidebar-collapse"
              title="Hide sidebar"
              aria-label="Hide sidebar"
              onClick={() => setSidebarCollapsed(true)}
              className="rounded p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            >
              <PanelLeftClose className="h-3.5 w-3.5 text-sky-500" strokeWidth={SQL_ICON_STROKE} />
            </button>
          )}
          {orderedRail.map((item) => {
            const on = item.id === openRailId && !sidebarCollapsed;
            // Only DOM-safe drag fields on the <div>; isDragging / isDragOver
            // are React-only and must not land as unknown attributes.
            const {
              isDragging,
              isDragOver,
              draggable,
              onDragStart,
              onDragOver,
              onDrop,
              onDragEnd,
            } = sidebarDragProps(sectionOrder.indexOf(item.id));
            return (
              <div
                key={item.id}
                data-testid={!on ? `sql-sidebar-${item.id}` : undefined}
                className={`flex w-full justify-center ${isDragging ? 'opacity-50' : ''} ${
                  isDragOver ? 'ring-1 ring-inset ring-cyan-500/40' : ''
                }`}
                draggable={draggable}
                onDragStart={onDragStart}
                onDragOver={onDragOver}
                onDrop={onDrop}
                onDragEnd={onDragEnd}
              >
                <button
                  type="button"
                  data-testid={`sql-sidebar-toggle-${item.id}`}
                  title={item.title}
                  aria-label={item.title}
                  aria-expanded={on}
                  onClick={() => {
                    selectSidebar(item.id);
                    setSidebarCollapsed(false);
                  }}
                  className={`flex h-10 w-10 items-center justify-center rounded-md transition ${
                    on
                      ? 'bg-slate-800 text-slate-100 ring-1 ring-slate-600'
                      : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-100'
                  }`}
                >
                  <span className="flex items-center [&_svg]:h-4 [&_svg]:w-4">{item.icon}</span>
                </button>
              </div>
            );
          })}
        </nav>
        {!sidebarCollapsed && (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-slate-950">
            {sectionOrder.map((id, index) =>
              id === openRailId ? (
                <React.Fragment key={id}>{renderSidebarSection(id, index)}</React.Fragment>
              ) : null
            )}
          </div>
        )}
        {!sidebarCollapsed && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize sidebar"
            data-testid="sql-sidebar-resize"
            title="Drag to resize sidebar"
            onMouseDown={startSidebarResize}
            className="absolute top-0 right-0 z-10 h-full w-1.5 cursor-col-resize hover:bg-cyan-500/40 active:bg-cyan-500/60"
          />
        )}
      </aside>

      <section className="flex-1 flex flex-col min-w-0 min-h-0">
        <EditorTabBar
          tabs={tabs}
          activeTabId={tab.id}
          shareDestinations={shareDestinations}
          sharedConnectionIds={sharedConnectionIds}
          bookmarks={bookmarks}
          onSelect={setActiveTab}
          onClose={closeTab}
          onAdd={addTab}
          onRename={renameTab}
          onMove={moveTab}
        />

        {/* Every control below is `whitespace-nowrap shrink-0`. Without both,
            a narrow window squeezed the flex items until their labels wrapped
            *inside* the buttons — "Run · 3" over two lines, "Format SQL+JS"
            over two, "Safe mode" over two.
            One row that scrolls, not a wrapping row: letting it wrap keeps the
            labels intact but grows the toolbar to three stacked rows (87px) even
            at 1440, and toolbar height is the thing that was already too big. */}
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1.5 px-3 py-1.5 border-b border-slate-800 bg-slate-900/60 shrink-0">
          {canEditorDestinations && (
            <div className="min-w-[8.5rem] max-w-[min(100%,24rem)] shrink">
              <ConnectionChecklist variant="chips" />
            </div>
          )}
          <button
            data-testid="sql-run-btn"
            onClick={() => execute()}
            disabled={!canRun}
            title={runTitle}
            /* Hover was missing entirely: the primary action of the workspace
               gave no feedback under the cursor. `brightness`, not a colour
               swap — the enabled state is the themed accent gradient, and a
               filter lifts it without re-stating any `--color-*` var. */
            className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap px-3 py-1.5 rounded text-xs font-bold transition shadow ${
              canRun
                ? 'accent-grad on-accent-fg cursor-pointer hover:brightness-110 hover:shadow-lg active:brightness-95'
                : 'bg-slate-800 text-slate-500 border border-slate-700/50 cursor-not-allowed'
            }`}
          >
            {running ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-200" strokeWidth={SQL_ICON_STROKE} />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current text-emerald-50" strokeWidth={SQL_ICON_STROKE} />
            )}
            {hasSelection
              ? 'Run selection'
              : runCount > 1
                ? liveSelectedIds.length > 1
                  ? `Run (${runCount}) · ${liveSelectedIds.length}`
                  : `Run (${runCount})`
                : liveSelectedIds.length > 1
                  ? `Run · ${liveSelectedIds.length}`
                  : 'Run'}
          </button>
          {running && (
            <button
              type="button"
              data-testid="sql-stop-btn"
              onClick={() => cancelRun()}
              title="Cancel running query (Cmd/Ctrl+.)"
              className="flex shrink-0 items-center gap-1.5 whitespace-nowrap px-3 py-1.5 rounded text-xs font-bold bg-rose-600 text-white border border-rose-500/70 hover:bg-rose-500 active:bg-rose-700 transition shadow cursor-pointer"
            >
              <Square className="w-3 h-3 fill-current" strokeWidth={SQL_ICON_STROKE} />
              Stop
            </button>
          )}
          <button
            type="button"
            data-testid="sql-explain-btn"
            onClick={onExplain}
            disabled={!canRun || liveSelectedIds.length === 0 || running}
            title={
              liveSelectedIds.length === 0
                ? 'Check at least one destination server to inspect the execution plan'
                : 'Inspect execution plan (EXPLAIN)'
            }
            className="flex shrink-0 items-center gap-1 whitespace-nowrap px-2 py-1.5 rounded text-[11px] font-semibold text-slate-300 border border-slate-700/70 bg-slate-900/70 hover:text-cyan-300 hover:border-cyan-500/50 hover:bg-slate-800/70 transition disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <GitBranch className="w-3.5 h-3.5 text-cyan-400" strokeWidth={SQL_ICON_STROKE} /> Explain
          </button>
          <button
            type="button"
            data-testid="sql-refresh-btn"
            onClick={() => execute()}
            disabled={!canRun || !results}
            title={results ? 'Refresh results (re-run on all checked servers)' : 'Run a query first'}
            className="flex shrink-0 items-center gap-1 whitespace-nowrap px-2 py-1.5 rounded text-[11px] font-semibold text-slate-400 hover:text-slate-200 hover:bg-slate-800/60 transition disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 text-cyan-400 ${running ? 'animate-spin' : ''}`}
              strokeWidth={SQL_ICON_STROKE}
            />{' '}
            Refresh
          </button>
          <button
            type="button"
            data-testid="sql-format-btn"
            onClick={onFormat}
            disabled={!tab.sql.trim()}
            title="Pretty-print SQL and JS/TS/Node cells (Cmd/Ctrl+Shift+F)"
            className="flex shrink-0 items-center gap-1 whitespace-nowrap px-2 py-1.5 rounded text-[11px] font-semibold text-slate-400 hover:text-slate-200 hover:bg-slate-800/60 transition disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <AlignLeft className="w-3.5 h-3.5 text-teal-400" strokeWidth={SQL_ICON_STROKE} /> Format
          </button>
          {formatNote && (
            <span
              data-testid="sql-format-note"
              className="text-[10px] font-semibold text-teal-300/90 animate-pulse max-w-[14rem] truncate"
              title={formatNote}
            >
              {formatNote}
            </span>
          )}
          <button
            type="button"
            data-testid="sql-bookmark-save-toolbar"
            onClick={() => saveBookmark()}
            disabled={!tab.sql.trim()}
            title="Bookmark this query (uses the tab title) (Cmd/Ctrl+S)"
            className="flex shrink-0 items-center gap-1 whitespace-nowrap px-2 py-1.5 rounded text-[11px] font-semibold text-slate-400 hover:text-slate-200 hover:bg-slate-800/60 transition disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <BookmarkPlus className="w-3.5 h-3.5 text-amber-400" strokeWidth={SQL_ICON_STROKE} /> Bookmark
          </button>
          <button
            type="button"
            data-testid="sql-runs-drawer-btn"
            aria-pressed={runsOpen}
            onClick={() => setRunsOpen((v) => !v)}
            title="Recent runs"
            className={`flex shrink-0 items-center gap-1 whitespace-nowrap px-2 py-1.5 rounded text-[11px] font-semibold transition ${
              runsOpen
                ? 'bg-slate-800 text-cyan-300'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
            }`}
          >
            <History className="w-3.5 h-3.5 text-cyan-400" strokeWidth={SQL_ICON_STROKE} /> Runs
          </button>
          {canWorkflowDesign && (
            <button
              type="button"
              data-testid="sql-schedule-workflow-btn"
              onClick={() => {
                const selected = getSelectedSql()?.trim() ?? '';
                setScheduleModal({
                  sql: selected || tab.sql,
                  isSelection: selected.length > 0,
                });
              }}
              disabled={!tab.sql.trim() || !firstSelected}
              title={
                !firstSelected
                  ? 'Select a saved connection to schedule this query in Workflow'
                  : !tab.sql.trim()
                    ? 'Write a SQL query to schedule'
                    : 'Schedule this query in Workflow (opens as a paused draft)'
              }
              className="flex shrink-0 items-center gap-1 whitespace-nowrap px-2 py-1.5 rounded text-[11px] font-semibold text-slate-300 border border-slate-700/70 bg-slate-900/70 hover:text-cyan-300 hover:border-cyan-500/50 hover:bg-slate-800/70 transition disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              <CalendarClock className="w-3.5 h-3.5 text-cyan-400" strokeWidth={SQL_ICON_STROKE} /> Schedule
            </button>
          )}
          {canUseAi && (
            <button
              type="button"
              data-testid="sql-ai-btn"
              aria-pressed={aiEnabled ? aiOpen : undefined}
              onClick={toggleAi}
              title={
                aiEnabled
                  ? 'Chat with AI about your SQL and tables. It drafts; you run.'
                  : 'Set up Ask AI (API key or local Ollama / LM Studio)'
              }
              className={`flex shrink-0 items-center gap-1 whitespace-nowrap px-2.5 py-1.5 rounded text-[11px] font-semibold transition ${
                aiEnabled && aiOpen
                  ? 'bg-slate-800 text-violet-300'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 text-violet-400" strokeWidth={SQL_ICON_STROKE} /> Ask AI
            </button>
          )}

          {/* Inline Safety & Transaction policy group */}
          <div
            data-testid="sql-safety-policy-group"
            className="flex items-center gap-2 px-2 py-1 rounded border border-slate-800 bg-slate-900/40 text-[11px] shrink-0"
          >
            <label
              className="flex items-center gap-1.5 cursor-pointer select-none text-slate-300 hover:text-slate-100"
              title="When on, UPDATE / DELETE / MERGE (and other writes) require confirmation before Run (Cmd/Ctrl+Shift+S)"
            >
              <input
                type="checkbox"
                data-testid="sql-safe-mode"
                checked={safeMode}
                onChange={(e) => setSafeMode(e.target.checked)}
                className="w-3.5 h-3.5 accent-rose-500 cursor-pointer rounded"
              />
              <Shield
                className={`w-3.5 h-3.5 shrink-0 ${safeMode ? 'text-rose-400' : 'text-slate-500'}`}
                strokeWidth={SQL_ICON_STROKE}
              />
              <span className={safeMode ? 'text-rose-300 font-semibold' : 'text-slate-400 font-medium'}>
                Safe mode
              </span>
            </label>

            <span className="w-px h-3.5 bg-slate-800 shrink-0" />

            <label
              className="flex items-center gap-1.5 cursor-pointer select-none text-slate-300 hover:text-slate-100"
              title="Run every SQL statement in one transaction per destination. A failure rolls the batch back. Code cells and @set stay statement by statement."
            >
              <input
                type="checkbox"
                data-testid="sql-one-transaction"
                checked={oneTransaction}
                onChange={(e) => setOneTransaction(e.target.checked)}
                className="w-3.5 h-3.5 accent-cyan-500 cursor-pointer rounded"
              />
              <span
                className={
                  oneTransaction ? 'text-cyan-300 font-semibold' : 'text-slate-400 font-medium'
                }
              >
                Single Tx
              </span>
            </label>

            <span className="w-px h-3.5 bg-slate-800 shrink-0" />

            <label
              className="flex items-center gap-1 cursor-pointer select-none text-slate-400 hover:text-slate-200"
              title="When Safe mode is on, confirm writes that reference this many tables in one statement (0 = off). SELECT / JOIN reads skip this check. Suggests wrapping related writes in a transaction."
            >
              <span className="text-[10px] font-medium text-slate-400 whitespace-nowrap">Tables≥</span>
              <input
                data-testid="sql-multi-table-threshold"
                type="number"
                min={0}
                max={50}
                value={multiTableConfirmThreshold}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (!Number.isFinite(n)) return;
                  setMultiTableConfirmThreshold(n);
                }}
                className="w-8 bg-slate-950 border border-slate-700 rounded px-1 py-0.5 text-[11px] text-slate-200 font-mono outline-none accent-focus text-center"
              />
            </label>
          </div>
        </div>

        {tab.workflowOrigin && (
          <div
            data-testid="sql-workflow-link-banner"
            className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b border-cyan-500/30 bg-cyan-950/30 text-xs shrink-0"
          >
            <div className="flex items-center gap-2 min-w-0 text-cyan-100">
              <Workflow className="w-3.5 h-3.5 text-cyan-400 shrink-0" strokeWidth={SQL_ICON_STROKE} />
              <span className="truncate">
                Linked to workflow{' '}
                <strong className="font-semibold text-white">
                  {tab.workflowOrigin.workflowName || tab.workflowOrigin.workflowId}
                </strong>
                <span className="text-cyan-300/80"> · {tab.workflowOrigin.label}</span>
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {canWorkflowDesign && (
                <button
                  type="button"
                  data-testid="sql-apply-to-workflow-btn"
                  onClick={() => {
                    const origin = tab.workflowOrigin;
                    if (!origin) return;
                    void applySqlToWorkflowDraft({
                      origin,
                      sql: tab.sql,
                      connectionId: firstSelected?.id ?? null,
                      connectionName: firstSelected?.name ?? null,
                    }).then(() => {
                      useUiStore.getState().setActiveView('workflow');
                    });
                  }}
                  className="flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold bg-cyan-600/80 hover:bg-cyan-500 text-white transition cursor-pointer"
                  title="Update the Workflow Designer draft in-place and switch back to review before saving"
                >
                  <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} />
                  Apply back to Workflow
                </button>
              )}
              <button
                type="button"
                data-testid="sql-unlink-workflow-btn"
                onClick={() => setTabWorkflowOrigin(tab.id, null)}
                className="flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium text-slate-300 hover:text-white hover:bg-slate-800/80 transition cursor-pointer"
                title="Disconnect this tab from the workflow step"
              >
                <Unlink className="w-3 h-3" strokeWidth={SQL_ICON_STROKE} />
                Unlink
              </button>
            </div>
          </div>
        )}

        <div ref={splitRef} className="flex-1 flex flex-col min-h-0 overflow-hidden">
          <div className="min-h-[6rem] overflow-hidden border-b border-slate-800" style={{ height: `${editorPct}%` }}>
            <Suspense fallback={<EditorFallback />}>
              <SqlEditorPane
                key={tab.id}
                value={tab.sql}
                statements={statements}
                checkedStatements={tab.checkedStatements}
                onToggleStatement={toggleStatement}
                onRunCell={(index) => void execute({ statementIndices: [index] })}
                cellRunning={running}
                sqlNeedsDestination={liveSelectedIds.length === 0}
                dialect={dialect}
                onChange={setSql}
                onRun={() => execute()}
                onSelectionChange={setHasSelection}
                onCaretChange={setCaretOffset}
              />
            </Suspense>
          </div>

          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize editor and results"
            data-testid="sql-editor-resize"
            onMouseDown={startEditorResize}
            onDoubleClick={() => setEditorPct(EDITOR_PCT_DEFAULT)}
            title="Drag to resize editor / results · Double-click to reset (48%)"
            className="h-1.5 shrink-0 cursor-row-resize bg-slate-900 hover:bg-cyan-500/40 active:bg-cyan-500/60 transition-colors border-y border-slate-800/80"
          />

          <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
            <ResultsPanel
              runs={results?.runs ?? NO_RUNS}
              statements={results?.ranStatements ?? NO_STATEMENTS}
              statementIndices={results?.ranStatementIndices}
              layout={tab.layout}
              onChangeLayout={setLayout}
              maxRows={maxRows}
              onChangeMaxRows={setMaxRows}
              onClearResults={clearResults}
              refreshing={running}
              warnings={results?.warnings}
              pageState={results?.pageMeta}
              onPage={onResultsPage}
              onRefresh={onResultsRefresh}
            />
          </div>
        </div>

        <div
          data-testid="sql-editor-status-bar"
          className="h-6 px-3 bg-slate-950 border-t border-slate-800 flex items-center justify-between text-[11px] text-slate-400 select-none shrink-0"
        >
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1.5 font-semibold text-slate-300">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  running
                    ? 'bg-amber-400 animate-pulse'
                    : liveSelectedIds.length > 0
                      ? 'bg-emerald-400'
                      : 'bg-slate-500'
                }`}
              />
              <span>
                {dialect || 'SQL'}
                {liveSelectedIds.length === 1
                  ? ` · ${connections.find((c) => c.id === liveSelectedIds[0])?.name ?? '1 server'}`
                  : liveSelectedIds.length === 0
                    ? ' · No destination'
                    : ''}
              </span>
            </span>
            <span className="text-slate-700">|</span>
            <TransactionModeLabel
              oneTransaction={oneTransaction}
              statements={runStatements}
              dialects={runDialects}
              inTransaction={Object.values(tabSession ?? {}).some((st) => st.inTransaction)}
            />
            <TabSessionBadge
              states={tabSession}
              nameOf={connectionName}
              onReset={() => resetTabSession(tab.id)}
            />
            <span className="text-slate-700">|</span>
            <span className={safeMode ? 'text-rose-400 font-semibold' : 'text-slate-500'}>
              {safeMode ? 'Safe Mode ON' : 'Safe Mode OFF'}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <span>
              {running ? `Running ${runCount}` : `${runCount}`} statement{runCount === 1 ? '' : 's'}
              {liveSelectedIds.length > 0
                ? ` · ${liveSelectedIds.length} server${liveSelectedIds.length === 1 ? '' : 's'}`
                : ''}
            </span>
            <span className="text-slate-700">|</span>
            <div className="flex items-center gap-1" role="group" aria-label="Editor and results split ratio">
              <button
                type="button"
                data-testid="sql-split-editor-max"
                onClick={() => setEditorPct(75)}
                title="Expand SQL editor pane (75%)"
                className={`px-1.5 py-0.5 rounded text-[10px] font-semibold transition ${
                  editorPct >= 65 ? 'bg-slate-800 text-cyan-300' : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                Editor 75%
              </button>
              <button
                type="button"
                data-testid="sql-split-equal"
                onClick={() => setEditorPct(EDITOR_PCT_DEFAULT)}
                title="Balanced split (48% / 52%)"
                className={`px-1.5 py-0.5 rounded text-[10px] font-semibold transition ${
                  editorPct > 30 && editorPct < 65 ? 'bg-slate-800 text-cyan-300' : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                50:50
              </button>
              <button
                type="button"
                data-testid="sql-split-results-max"
                onClick={() => setEditorPct(22)}
                title="Expand results grid pane (78%)"
                className={`px-1.5 py-0.5 rounded text-[10px] font-semibold transition ${
                  editorPct <= 30 ? 'bg-slate-800 text-cyan-300' : 'text-slate-500 hover:text-slate-300'
                }`}
              >
                Results 78%
              </button>
            </div>
            <span className="text-slate-700">|</span>
            <span className="font-mono text-slate-300">
              Ln {cursorPosition.line}, Col {cursorPosition.col}
            </span>
          </div>
        </div>
      </section>
      <SqlRunsDrawer open={runsOpen} onClose={() => setRunsOpen(false)} />
      {aiEnabled && aiOpen && (
        <Suspense fallback={null}>
          <AssistantPanel
            connection={firstSelected ?? null}
            connectionName={connectionName}
            passwordFor={(id) => getSessionPassword(id) || useSqlEditorStore.getState().sessionPasswords[id] || undefined}
            sql={runStatements.join('\n\n')}
            layOut={(sql, id) => formatEditorSql(sql, connections.find((c) => c.id === id)?.dialect ?? 'sql')}
            onInsert={(sql) => void insertAtCursor(sql)}
            replaceIn={(original) =>
              replaceStatement(tab.sql, original, '') === null
                ? null
                : (sql) => setSql(replaceStatement(tab.sql, original, sql) ?? tab.sql)
            }
            onNewTab={(sql, connectionId) => useSqlEditorStore.getState().openSqlInNewTab(sql, { connectionId })}
            onCopy={(text) => {
              void writeClipboard(text).then((ok) =>
                toast({ tone: ok ? 'success' : 'warning', title: ok ? 'Copied SQL' : 'Copy failed', durationMs: 2_000 })
              );
            }}
          />
        </Suspense>
      )}

      {pendingWriteConfirm && pendingWriteConfirm.tabId === tab.id && (
        <WriteConfirmDialog
          writeStatements={pendingWriteConfirm.writeStatements}
          credentialCount={pendingWriteConfirm.credentialCount}
          multiTableStatements={pendingWriteConfirm.multiTableStatements}
          dialects={pendingWriteConfirm.dialects}
          requireMissingWhereAck
          onCancel={cancelWriteConfirm}
          onConfirm={() =>
            execute({
              confirmedWrites: true,
              connectionIds: pendingWriteConfirm.connectionIds,
              statementIndices: pendingWriteConfirm.statementIndices,
            })
          }
        />
      )}
      {/* Always mounted so FK clicks from results work even when Schema is collapsed. */}
      <DataPeekPanel />
      <ExplainPlanModal
        open={explainState.open}
        loading={explainState.loading}
        analyzing={explainState.analyzing}
        canAnalyze={canExplainAnalyze}
        error={explainState.error}
        plan={explainState.plan}
        sql={explainState.sql}
        sqlHighlights={explainSqlHighlights}
        onClose={closeExplainModal}
        onCopyRaw={onCopyExplainRaw}
        onCopyIndexSql={onCopyExplainIndexSql}
        onRunAnalyze={onRunExplainAnalyze}
      />
      {scheduleModal && firstSelected && (
        <ScheduleQueryModal
          open
          initialName={tab.title}
          sql={scheduleModal.sql}
          isSelection={scheduleModal.isSelection}
          connection={{
            id: firstSelected.id,
            name: firstSelected.name || firstSelected.dialect,
            dialect: firstSelected.dialect,
            schema: firstSelected.schema,
          }}
          onCancel={() => setScheduleModal(null)}
          onSubmit={(values: ScheduleQueryModalSubmit) => {
            const { document, connections: draftConnections, origin } = buildScheduledSqlWorkflowDraft({
              name: values.name,
              sql: scheduleModal.sql,
              connection: {
                id: firstSelected.id,
                name: firstSelected.name || firstSelected.dialect,
                dialect: firstSelected.dialect,
                schema: firstSelected.schema,
              },
              cron: values.cron,
              timezone: values.timezone,
              pipeKind: values.pipeKind,
            });
            setScheduleModal(null);
            setTabWorkflowOrigin(tab.id, origin);
            void openWorkflowDraft(document, draftConnections).then(() => {
              useUiStore.getState().setActiveView('workflow');
            });
          }}
        />
      )}
    </div>
  );
};
