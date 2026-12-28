import React, { useState, useMemo, Suspense, lazy } from 'react';
import { useSyncStore } from '@/features/compare/state/useSyncStore';
import { useShallow } from 'zustand/react/shallow';
import { useAuthStore } from '@/platform/authStore';
import { useUiStore } from '@/platform/uiStore';
import { Play, RefreshCw, FileText, FileCode2, CheckCircle2, Copy, Download, AlertTriangle, GitCommitHorizontal } from 'lucide-react';
import { CommitMigrationDialog, commitRequirement, useGitStore } from '@/features/git';
import { executeClick, executeGate } from '../lib/executeGate';
import { SqlGeneratorModule } from '@/shared/lib/sql-generator';
import { omittedIndexChanges } from '../lib/omittedIndexes';
import { dialectFamily, findDropDependencies, isSubsetDialect } from '@foxschema/ui-shared';
import { findMissingFkTargets, findNarrowingTypeChanges, extractReviewNotices, resolveDialect, sqliteAddColumnIssues } from '@/shared/lib/migration-validation';
import { buildIncludedDiffs, applySelectionsForScan, invertTableDiff } from '@/features/compare/state/syncHelpers';
import { useSqlFormat, type SqlFormat } from '@/shared/utils/useSqlFormat';
import { SchemaBlueprint, DiffBriefingPanel } from '@/features/schema-diff/ui';
import { DetailTabs, type DetailTab } from '@/features/schema-diff/ui';
import { buildTableDdlDiffLines, DdlDiffLines, stripSchemaQualifiers } from '@/features/schema-diff/ui';
import { writeClipboard } from '@/shared/utils/clipboard';
import { MigrationProgressPanel } from '@/features/compare/components/MigrationProgressPanel';
import { DeployConfirmDialog } from '@/features/compare/components/DeployConfirmDialog';
import { DependencyWarningDialog } from '@/features/compare/components/DependencyWarningDialog';
import { ValidationWarningsDialog } from '@/features/compare/components/ValidationWarningsDialog';
import { CrossDialectReadinessDialog } from '@/features/compare/components/CrossDialectReadinessDialog';
import { AskAiButton } from '@/features/assistant';
import { EXPLAIN_MIGRATION, EXPLAIN_ROLLBACK, hasStatement, otherSchema } from '@/features/compare/lib/targetQuestion';
import { loadSqlDiffEditor, loadSqlEditor, openSqlInEditor } from '@/features/sql-editor';
// Monaco is heavy — load it only when a SQL surface is actually shown
const SqlEditor = lazy(loadSqlEditor);
const SqlDiffEditor = lazy(loadSqlDiffEditor);

const EditorFallback: React.FC = () => (
  <div className="flex-1 flex items-center justify-center text-slate-500 text-xs gap-2">
    <RefreshCw className="w-4 h-4 animate-spin" /> Loading editor...
  </div>
);

const ddlGenerator = new SqlGeneratorModule();

/** Skip synchronous format on huge DDL (same gate as Migration SQL tab). */
const FORMAT_SQL_MAX = 50_000;

function formatSqlBounded(format: SqlFormat, sql: string, dialect: string): string {
  if (!sql || sql.length > FORMAT_SQL_MAX) return sql;
  return format(sql, dialect);
}

// Persisted "skip the deploy confirmation" preference.
const SKIP_DEPLOY_CONFIRM_KEY = 'foxschema-skip-deploy-confirm';

export const ObjectDetailPanel: React.FC = () => {
  const canMigrate = useAuthStore((s) => s.can('schema.migrate'));
  const setActiveView = useUiStore((s) => s.setActiveView);
  // Migrations in Git: committing needs to see repositories and to migrate.
  const canUseGit = useAuthStore((s) => s.can('git.view')) && canMigrate;
  const gitRepos = useGitStore((s) => s.repos);
  const loadGitRepos = useGitStore((s) => s.load);
  const requirement = useGitStore(commitRequirement);
  const gitLoadError = useGitStore((s) => s.error);
  const commitRequired = requirement === 'required';
  const gitSettingsPending = canUseGit && requirement === 'unknown';
  const committedMigration = useSyncStore((s) => s.committedMigration);
  const commitMatchesPlan = useSyncStore((s) => s.commitMatchesPlan);
  const currentMigrationPlan = useSyncStore((s) => s.currentMigrationPlan);
  const [showCommit, setShowCommit] = useState(false);
  // sql-formatter loads on demand; the memos below re-run when it arrives.
  const format = useSqlFormat();
  React.useEffect(() => {
    if (canUseGit) void loadGitRepos();
  }, [canUseGit, loadGitRepos]);
  // Only these fields: a whole-store subscription re-rendered this on every
  // store write (migration progress events included).
  const {
    selectedTable,
    generatedSql,
    applyMigration,
    migrationExecuted,
    isComparing,
    sourceConfig,
    targetConfig,
    targetConnected,
    compareResult,
    browseMode,
    browseSide,
    syncSelection,
    toggleSyncSelection,
    nonDestructive,
    isMigrating,
    searchTerm,
    memberSelection,
    toggleMemberSelection,
    setAllMemberSelection,
    indexSelection,
    toggleIndexSelection,
    setAllIndexSelection,
    includeIndexChanges,
    columnSelection,
    toggleColumnSelection,
    setAllColumnSelection,
    triggerSelection,
    toggleTriggerSelection,
    setAllTriggerSelection,
    targetServerVersion,
    selectedTargetConnectionId,
    connections,
  } = useSyncStore(
    useShallow((s) => ({
      selectedTable: s.selectedTable,
      generatedSql: s.generatedSql,
      applyMigration: s.applyMigration,
      migrationExecuted: s.migrationExecuted,
      isComparing: s.isComparing,
      sourceConfig: s.sourceConfig,
      targetConfig: s.targetConfig,
      targetConnected: s.targetConnected,
      compareResult: s.compareResult,
      browseMode: s.browseMode,
      browseSide: s.browseSide,
      syncSelection: s.syncSelection,
      toggleSyncSelection: s.toggleSyncSelection,
      nonDestructive: s.nonDestructive,
      isMigrating: s.isMigrating,
      searchTerm: s.searchTerm,
      memberSelection: s.memberSelection,
      toggleMemberSelection: s.toggleMemberSelection,
      setAllMemberSelection: s.setAllMemberSelection,
      indexSelection: s.indexSelection,
      toggleIndexSelection: s.toggleIndexSelection,
      setAllIndexSelection: s.setAllIndexSelection,
      includeIndexChanges: s.includeIndexChanges,
      columnSelection: s.columnSelection,
      toggleColumnSelection: s.toggleColumnSelection,
      setAllColumnSelection: s.setAllColumnSelection,
      triggerSelection: s.triggerSelection,
      toggleTriggerSelection: s.toggleTriggerSelection,
      setAllTriggerSelection: s.setAllTriggerSelection,
      targetServerVersion: s.targetServerVersion,
      selectedTargetConnectionId: s.selectedTargetConnectionId,
      connections: s.connections,
    }))
  );

  const includedCount = Object.values(syncSelection).filter(Boolean).length;

  const [activeTab, setActiveTab] = useState<DetailTab>('DIFF');
  const [sqlDirection, setSqlDirection] = useState<'up' | 'down'>('up');
  const [copied, setCopied] = useState(false);
  const [copiedBlueprintDdl, setCopiedBlueprintDdl] = useState(false);
  const [expandedTriggers, setExpandedTriggers] = useState<Record<string, boolean>>({});
  // Matches the case-insensitive schema compare; toggle off to inspect raw identifier casing
  const [ignoreCase, setIgnoreCase] = useState(true);
  const [inlineDiff, setInlineDiff] = useState(false);
  // Schema Blueprint: off = only changed items, on = include unchanged too
  const [showUnchangedDetail, setShowUnchangedDetail] = useState(false);
  // Deploy confirmation dialog
  const [showConfirm, setShowConfirm] = useState(false);
  const [dontAskAgain, setDontAskAgain] = useState(false);
  // Pre-deploy warning: dropped tables/columns still referenced by views/functions/procedures.
  // The dialog always renders the live scan (below) — this only tracks open/closed.
  const [showDepsDialog, setShowDepsDialog] = useState(false);
  // Explicit acknowledgment for destructive drops / MySQL binlog risk — keyed to the
  // exact generatedSql that was acknowledged, so any change to the plan (new selection,
  // toggling non-destructive, etc.) silently invalidates a stale checkbox instead of
  // carrying forward consent for a plan the user never actually saw.
  const [destructiveAckSql, setDestructiveAckSql] = useState<string | null>(null);
  const [mysqlAckSql, setMysqlAckSql] = useState<string | null>(null);
  const [narrowingAckSql, setNarrowingAckSql] = useState<string | null>(null);
  const [showFkDialog, setShowFkDialog] = useState(false);
  const [showNarrowingDialog, setShowNarrowingDialog] = useState(false);
  const [showReviewDialog, setShowReviewDialog] = useState(false);
  const [showAddColumnDialog, setShowAddColumnDialog] = useState(false);
  const [showReadinessDialog, setShowReadinessDialog] = useState(false);

  /**
   * The diffs the script is actually built from.
   *
   * The scans below used to read the raw compare, so unticking a dropped or
   * narrowing column left its warning standing — and could keep Execute
   * disabled over a statement the preview no longer contained.
   */
  const selections = useMemo(
    () => ({
      selection: syncSelection,
      memberSelection,
      indexSelection,
      columnSelection,
      triggerSelection,
    }),
    [syncSelection, memberSelection, indexSelection, columnSelection, triggerSelection]
  );
  /**
   * The whole compare, with opt-outs applied to what is being migrated.
   *
   * Passing only the included diffs starved the validators of the objects they
   * reason *about* rather than deploy — an added key whose parent was an
   * existing unticked table read as a missing target, and drop warnings for
   * unselected dependents vanished. The object selection still comes from
   * `syncSelection`, unchanged.
   */
  const scannedDiffs = useMemo(
    () => (compareResult ? applySelectionsForScan(compareResult.tables, selections) : []),
    [compareResult, selections]
  );
  /** Only the objects actually going into the script, for the plan. */
  const includedDiffs = useMemo(
    () => (compareResult ? buildIncludedDiffs(compareResult.tables, selections) : []),
    [compareResult, selections]
  );

  // Live dependency scan — recomputed on every selection/nonDestructive change, not just
  // on Execute click, so the button can stay disabled until conflicts are resolved.
  const liveDropDeps = useMemo(
    () => (compareResult ? findDropDependencies(scannedDiffs, syncSelection, { nonDestructive }) : []),
    [compareResult, scannedDiffs, syncSelection, nonDestructive]
  );
  const hasUnresolvedDropDeps = liveDropDeps.length > 0;

  // Live pre-flight validation — missing FK targets, narrowing type changes, and the
  // generator's own "-- review:" / "MANUAL REVIEW REQUIRED" notices surfaced up front
  // instead of only inside the scrolled SQL preview.
  const missingFkIssues = useMemo(
    () => (compareResult ? findMissingFkTargets(scannedDiffs, syncSelection) : []),
    [compareResult, scannedDiffs, syncSelection]
  );
  const narrowingIssues = useMemo(
    () =>
      compareResult
        ? findNarrowingTypeChanges(scannedDiffs, syncSelection, resolveDialect(targetConfig.dialect))
        : [],
    [compareResult, scannedDiffs, syncSelection, targetConfig.dialect]
  );
  // The store's plan, the one Execute runs: built once per change, not again here.
  const reviewIssues = useMemo(() => {
    if (!compareResult) return [];
    return extractReviewNotices(currentMigrationPlan());
    // The plan changes exactly when these do; the store caches it on them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compareResult, includedDiffs, sourceConfig, targetConfig, nonDestructive, targetServerVersion]);
  // Columns SQLite refuses once the table has rows. Fox does not know whether
  // it has, so this warns rather than blocks; a refusal rolls back.
  const addColumnIssues = useMemo(() => {
    if (!compareResult || dialectFamily(targetConfig.dialect) !== 'sqlite') return [];
    return sqliteAddColumnIssues(currentMigrationPlan());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compareResult, includedDiffs, sourceConfig, targetConfig, nonDestructive, targetServerVersion]);
  const omittedIndexes = useMemo(
    () => omittedIndexChanges(compareResult?.tables ?? [], syncSelection, indexSelection),
    [compareResult, syncSelection, indexSelection]
  );
  const omittedIndexCount = omittedIndexes.reduce((n, t) => n + t.indexes.length, 0);
  const hasMissingFkTargets = missingFkIssues.length > 0;
  const hasNarrowingChanges = narrowingIssues.length > 0;
  const narrowingAcked = narrowingAckSql !== null && narrowingAckSql === generatedSql;

  // Destructive drops (DROP TABLE/COLUMN/INDEX) in the generated plan while non-destructive
  // mode is off — require an explicit checkbox acknowledgment before Execute unlocks.
  const hasDestructiveDrops = !nonDestructive && !!generatedSql && /\bDROP\s+(TABLE|COLUMN|INDEX)\b/i.test(generatedSql);
  const destructiveDropsAcked = destructiveAckSql !== null && destructiveAckSql === generatedSql;

  const toggleTriggerDdl = (name: string) =>
    setExpandedTriggers((prev) => ({ ...prev, [name]: !prev[name] }));

  // Pretty-print the migration script — but only when the SQL tab is actually
  // shown, and skip very large scripts: formatting the whole thing (with routine
  // bodies) is synchronous and can freeze the UI on big schemas.
  // NOTE: must stay above any early return — hooks run unconditionally every render.
  const formattedSql = useMemo(() => {
    if (activeTab !== 'SQL' || !generatedSql) return generatedSql ?? '';
    return formatSqlBounded(format, generatedSql, targetConfig.dialect);
  }, [format, activeTab, generatedSql, targetConfig.dialect]);

  // Rollback (Down) SQL preview — synthesized by inverting the selected TableDiffs
  // against the target dialect so DBAs can inspect or download both up.sql and down.sql.
  const rollbackSql = useMemo(() => {
    if (activeTab !== 'SQL' || sqlDirection !== 'down' || includedDiffs.length === 0) return '';
    const invertedIncluded = includedDiffs.map(invertTableDiff);
    const invertedAll = (compareResult?.tables ?? []).map(invertTableDiff);
    const raw = ddlGenerator.generateMigrationSql(
      invertedIncluded,
      targetConfig.dialect,
      {
        sourceDialect: targetConfig.dialect,
        sourceSchema: targetConfig.schema,
        targetSchema: targetConfig.schema,
        nonDestructive: false,
        targetServerVersion,
      },
      invertedAll,
    );
    return formatSqlBounded(format, raw, targetConfig.dialect);
  }, [
    activeTab,
    sqlDirection,
    includedDiffs,
    compareResult?.tables,
    targetConfig.dialect,
    targetConfig.schema,
    targetServerVersion,
    format,
  ]);

  const activeMigrationSql = sqlDirection === 'down' ? rollbackSql : formattedSql;

  // Blueprint definition viewer — memoize so re-renders (search, checkboxes) don't reformat.
  // In Browse mode, synthesize CREATE TABLE DDL for tables as well so the reader can inspect
  // and copy the table's CREATE statement right below the column/index blueprint.
  // Browsing Redis or MongoDB: the "tables" are a sampled keyspace or
  // collection, not a schema. Nothing is compared, there is no target, and no
  // CREATE script exists to show (resolveDialect would write Db2 DDL for one).
  const browsedDialect = browseSide === 'target' ? targetConfig.dialect : sourceConfig.dialect;
  const browsingStore = browseMode && isSubsetDialect(browsedDialect);

  const blueprintDefinitionSql = useMemo(() => {
    if (!selectedTable) return '';
    if (browsingStore) return '';
    if (selectedTable.objectType === 'TABLE') {
      if (!browseMode) return '';
      const tableObj = selectedTable.sourceTable ?? selectedTable.targetTable;
      const dialect = selectedTable.sourceTable ? sourceConfig.dialect : targetConfig.dialect;
      if (!tableObj) return '';
      return formatSqlBounded(format, ddlGenerator.generateObjectDdl(tableObj, dialect), dialect);
    }
    const src = selectedTable.sourceTable?.definition;
    const tgt = selectedTable.targetTable?.definition;
    if (src) return formatSqlBounded(format, src, sourceConfig.dialect);
    if (tgt) return formatSqlBounded(format, tgt ?? '', targetConfig.dialect);
    return '';
  }, [format, selectedTable, browseMode, browsingStore, sourceConfig.dialect, targetConfig.dialect]);

  // Non-table DDL Diff sides — only when that tab is open.
  const ddlDiffSides = useMemo(() => {
    if (!selectedTable || selectedTable.objectType === 'TABLE' || activeTab !== 'DDL_DIFF') {
      return { sourceDdl: '', targetDdl: '' };
    }
    const stripSchemas = (ddl: string) =>
      stripSchemaQualifiers(ddl, [sourceConfig.schema, targetConfig.schema]);
    const rawSource = selectedTable.sourceTable
      ? ddlGenerator.generateObjectDdl(selectedTable.sourceTable, sourceConfig.dialect)
      : '';
    const rawTarget = selectedTable.targetTable
      ? ddlGenerator.generateObjectDdl(selectedTable.targetTable, targetConfig.dialect)
      : '';
    return {
      sourceDdl: stripSchemas(formatSqlBounded(format, rawSource, sourceConfig.dialect)),
      targetDdl: stripSchemas(formatSqlBounded(format, rawTarget, targetConfig.dialect)),
    };
  }, [format, selectedTable, activeTab, sourceConfig.dialect, sourceConfig.schema, targetConfig.dialect, targetConfig.schema]);

  // Expanded trigger DDL diffs — format only when a row is open.
  const formattedTriggerDdls = useMemo(() => {
    if (!selectedTable) return {} as Record<string, { oldDdl: string; newDdl: string }>;
    const out: Record<string, { oldDdl: string; newDdl: string }> = {};
    for (const trg of selectedTable.triggerDiffs ?? []) {
      if (!expandedTriggers[trg.name]) continue;
      out[trg.name] = {
        oldDdl: trg.target?.definition
          ? formatSqlBounded(format, trg.target.definition, targetConfig.dialect).trim()
          : '',
        newDdl: trg.source?.definition
          ? formatSqlBounded(format, trg.source.definition, sourceConfig.dialect).trim()
          : '',
      };
    }
    return out;
  }, [format, selectedTable, expandedTriggers, sourceConfig.dialect, targetConfig.dialect]);

  if (!selectedTable) {
    if (compareResult && !browseMode) {
      return <DiffBriefingPanel />;
    }
    // In Browse the left pane filters one database's objects, so this side
    // should say *which* database that is. Comparing has two connections named
    // in the toolbar already; browsing has one, and it was nowhere on screen.
    const browsed = browseSide === 'target' ? targetConfig : sourceConfig;
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-slate-400 bg-slate-950/20 p-6">
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl border border-slate-800 bg-slate-900/60">
          <FileText className="w-6 h-6 text-slate-400" />
        </div>
        <p className="text-sm font-semibold text-slate-200">Select an object to inspect</p>
        <p className="text-xs text-slate-400 max-w-sm text-center mt-1.5 leading-relaxed">
          Choose any table, view, index, or routine from the left tree to inspect columns, definitions,
          {browseMode ? ' and its CREATE script.' : ' diffs, and generated migration SQL.'}
        </p>
        {browseMode && (
          <dl
            data-testid="browse-connection-card"
            className="mt-5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-lg border border-slate-800 bg-slate-950/50 px-4 py-3 text-xs"
          >
            <dt className="text-slate-500">Dialect</dt>
            <dd className="font-mono text-cyan-300">{browsed.dialect.toUpperCase()}</dd>
            {browsed.option.host && (
              <>
                <dt className="text-slate-500">Host</dt>
                <dd className="font-mono text-slate-300">{browsed.option.host}</dd>
              </>
            )}
            {browsed.option.database && (
              <>
                <dt className="text-slate-500">Database</dt>
                <dd className="font-mono text-slate-300">{browsed.option.database}</dd>
              </>
            )}
            {browsed.schema && (
              <>
                <dt className="text-slate-500">Schema</dt>
                <dd className="font-mono text-slate-300">{browsed.schema}</dd>
              </>
            )}
            <dt className="text-slate-500">Objects</dt>
            <dd className="font-mono text-slate-300">{compareResult?.tables.length ?? 0}</dd>
          </dl>
        )}
      </div>
    );
  }

  // Proceed to the normal confirm step (or deploy directly if the user opted out).
  const proceedToConfirm = () => {
    if (localStorage.getItem(SKIP_DEPLOY_CONFIRM_KEY) === 'true') {
      applyMigration();
    } else {
      setDontAskAgain(false);
      setShowConfirm(true);
    }
  };

  // A conflict that blocks the run but keeps the button clickable opens its
  // review instead of deploying (see executeGate). Dependencies disable the
  // button, so that branch is a defensive re-check.
  const handleExecuteClick = () => {
    const next = executeClick({
      missingFkTargets: missingFkIssues.length,
      unresolvedDropDeps: liveDropDeps.length,
      narrowingUnacked: hasNarrowingChanges && !narrowingAcked,
    });
    if (next === 'review-foreign-keys') setShowFkDialog(true);
    else if (next === 'review-dependencies') setShowDepsDialog(true);
    else if (next === 'review-narrowing') setShowNarrowingDialog(true);
    else proceedToConfirm();
  };

  const confirmExecute = () => {
    if (dontAskAgain) localStorage.setItem(SKIP_DEPLOY_CONFIRM_KEY, 'true');
    setShowConfirm(false);
    applyMigration();
  };

  const handleCopySql = async () => {
    if (!activeMigrationSql) return;
    // Only claim "Copied!" when it was: writeText rejects without focus/permission.
    if (!(await writeClipboard(activeMigrationSql))) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownloadSql = () => {
    if (!activeMigrationSql) return;
    const blob = new Blob([activeMigrationSql], { type: 'text/sql;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 10);
    const prefix = sqlDirection === 'down' ? 'rollback' : 'migration';
    a.href = url;
    a.download = `${prefix}-${targetConfig.dialect}-${stamp}.sql`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleOpenInSqlEditor = () => {
    if (!activeMigrationSql) return;
    void openSqlInEditor(activeMigrationSql, selectedTargetConnectionId);
    setActiveView('sqlEditor');
  };

  const handleCopyBlueprintDdl = async () => {
    if (!blueprintDefinitionSql) return;
    if (!(await writeClipboard(blueprintDefinitionSql))) return;
    setCopiedBlueprintDdl(true);
    setTimeout(() => setCopiedBlueprintDdl(false), 2000);
  };

  const renderDdlDiff = () => {
    // Catalog definitions are often a single unreadable line — format non-table
    // DDL on both sides so the diff compares structure, not whitespace.
    // Schema qualifiers are stripped in `ddlDiffSides` (false positives across dialects).
    const isTable = selectedTable.objectType === 'TABLE';

    // Tables: status-driven colouring from columnDiffs (aligns by column name, colours
    // by what the migration DOES — see buildTableDdlDiffLines). Everything else
    // (views/functions/triggers/sequences) keeps the Monaco text diff.
    const stripSchemas = (ddl: string) =>
      stripSchemaQualifiers(ddl, [sourceConfig.schema, targetConfig.schema]);
    const tableLines = isTable
      ? buildTableDdlDiffLines(selectedTable, sourceConfig.dialect, targetConfig.dialect, stripSchemas)
      : [];
    const q = searchTerm.trim().toLowerCase();
    const { sourceDdl, targetDdl } = ddlDiffSides;
    return (
      <div className="flex-1 flex flex-col min-h-0 bg-slate-950/90 border-t border-slate-850">
        {/* Diff header */}
        <div className="flex items-center justify-between px-4 py-2 border-b border-slate-800 bg-slate-900/60">
          <span className="text-xs font-mono text-slate-400 flex items-center gap-2">
            <span className="text-slate-300">{selectedTable.tableName}</span>
            <span className="text-slate-600">—</span>
            {isTable ? (
              /* Tables show a single canonical view (source column order = the desired
                 end state) with each line coloured by its ColumnDiff status. Colour =
                 what the migration DOES to the target: green add, amber change, red drop. */
              <span className="text-slate-500 text-[10px] italic">how the target will look after sync</span>
            ) : (
              <>
                {/* Non-table objects (view/function/procedure/trigger) are replaced
                    wholesale, so we diff in MIGRATION direction: current target (left)
                    → desired source (right). Standard diff colours then read correctly —
                    red = removed by the migration, green = added to reach the source
                    definition — instead of being inverted. */}
                <span className="text-slate-500 text-[10px] italic">Target (current)</span>
                <span className="text-slate-600">→</span>
                <span className="text-slate-500 text-[10px] italic">Source (desired)</span>
              </>
            )}
            <span className="ml-1 flex items-center gap-2 text-[10px]">
              {selectedTable.status === 'ADDED' && (
                <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-emerald-500/70"></span><span className="text-emerald-300/80">new object</span></span>
              )}
              {selectedTable.status === 'REMOVED' && (
                <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-red-500/70"></span><span className="text-red-300/80">dropped</span></span>
              )}
              {(selectedTable.status === 'MODIFIED' || selectedTable.status === 'UNCHANGED') && (
                <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-amber-500/70"></span><span className="text-amber-300/80">modified</span></span>
              )}
            </span>
          </span>
          <div className="flex items-center gap-3">
            {isTable ? (
              <span className="flex items-center gap-2 text-[10px] text-slate-500">
                <span className="flex items-center gap-1"><span className="text-emerald-400 font-bold">+</span>add</span>
                <span className="flex items-center gap-1"><span className="text-amber-400 font-bold">~</span>change</span>
                <span className="flex items-center gap-1"><span className="text-rose-400 font-bold">−</span>drop</span>
              </span>
            ) : (
              <>
                <label className="text-[10px] text-slate-400 flex items-center gap-1.5 cursor-pointer" title="Ignore identifier letter-case, matching how columns are compared">
                  <input data-testid="migrate-ignore-case"
                    type="checkbox"
                    checked={ignoreCase}
                    onChange={(e) => setIgnoreCase(e.target.checked)}
                    className="w-3 h-3 accent-cyan-500 cursor-pointer"
                  />
                  Ignore case
                </label>
                <button data-testid="migrate-inline-diff"
                  onClick={() => setInlineDiff((v) => !v)}
                  className="text-[10px] text-slate-300 border border-slate-700 hover:border-slate-500 rounded px-2 py-0.5 transition"
                >
                  {inlineDiff ? 'Side-by-side' : 'Inline'}
                </button>
              </>
            )}
          </div>
        </div>

        <div className="flex-1 min-h-0 relative">
          {isTable ? (
            <div className="absolute inset-0 overflow-auto bg-slate-950/90">
              <DdlDiffLines lines={tableLines} query={q} />
            </div>
          ) : (
            <div className="absolute inset-0">
              <Suspense fallback={<EditorFallback />}>
                <SqlDiffEditor
                  original={targetDdl}
                  modified={sourceDdl}
                  dialect={targetConfig.dialect}
                  inline={inlineDiff}
                  ignoreCase={ignoreCase}
                  highlight={searchTerm}
                  status={selectedTable.status === 'ADDED' || selectedTable.status === 'REMOVED' ? selectedTable.status : 'MODIFIED'}
                />
              </Suspense>
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderSchemaObjectDiff = () => {
    // Highlight the object-browser search keyword in the blueprint (e.g. a
    // matched column name), mirroring the SQL panels.
    const query = searchTerm.trim().toLowerCase();

    return (
      <div className="flex-1 flex flex-col min-h-0 text-xs overflow-y-auto p-6 space-y-6">
        {/* Table Overview Header */}
        <div className="flex items-center justify-between border-b border-slate-800 pb-4">
          <div>
            <div className="flex items-center gap-2.5">
              {browsingStore ? (
                <span
                  data-testid="browse-store-type"
                  className="text-[10px] font-bold px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700/50 tracking-wider"
                >
                  {(browsedDialect === 'redis' ? 'Redis ' : '') +
                    (selectedTable.sourceTable?.storeType ?? selectedTable.targetTable?.storeType ?? 'collection')}
                </span>
              ) : (
                <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700/50 tracking-wider">
                  {selectedTable.objectType}
                </span>
              )}
              <h3 className="text-xl font-extrabold text-slate-50 tracking-tight">{selectedTable.tableName}</h3>
            </div>
            {browsingStore ? (
              <p className="text-xs text-slate-500 mt-2 max-w-xl leading-relaxed">
                {browsedDialect === 'redis'
                  ? 'Read from a sample of the keyspace. Redis has no schema: these fields are what the sampled keys hold, nothing here is compared, and there is no CREATE script.'
                  : 'Read from a sample of the collection. This store has no schema: these fields are what the sampled documents hold, nothing here is compared, and there is no CREATE script.'}
              </p>
            ) : (
            <p className="text-xs text-slate-500 mt-2 flex items-center gap-1.5">
              Status:
              <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${
                selectedTable.status === 'ADDED'    ? 'text-emerald-400 bg-emerald-950/40 border-emerald-500/25' :
                selectedTable.status === 'REMOVED'  ? 'text-rose-400 bg-rose-950/40 border-rose-500/25' :
                selectedTable.status === 'MODIFIED' ? 'text-amber-400 bg-amber-950/40 border-amber-500/25' :
                                                      'text-slate-400 bg-slate-800/60 border-slate-700/40'
              }`}>
                {selectedTable.status}
              </span>
            </p>
            )}
          </div>
          <div className="flex items-center gap-3">
            {!browseMode && (
            <label
              className="flex items-center gap-2 cursor-pointer text-xs font-semibold text-slate-300 bg-slate-900 border border-slate-800 px-3 py-1.5 rounded hover:border-cyan-500/40 transition"
              title="Show unchanged columns, indexes, foreign keys and triggers (off = only changes)"
            >
              <input data-testid="migrate-show-unchanged-detail"
                type="checkbox"
                checked={showUnchangedDetail}
                onChange={(e) => setShowUnchangedDetail(e.target.checked)}
                className="w-3.5 h-3.5 accent-cyan-500 cursor-pointer"
              />
              Show unchanged
            </label>
            )}
            {selectedTable.status !== 'UNCHANGED' && (
              <label className="flex items-center gap-2 cursor-pointer text-xs font-semibold text-slate-300 bg-slate-900 border border-slate-800 px-3 py-1.5 rounded hover:border-cyan-500/40 transition">
                <input data-testid="migrate-toggle-sync-selection"
                  type="checkbox"
                  checked={!!syncSelection[selectedTable.tableName]}
                  onChange={() => toggleSyncSelection(selectedTable.tableName)}
                  className="w-3.5 h-3.5 accent-cyan-500 cursor-pointer"
                />
                Deploy to Target
              </label>
            )}
            {(() => {
              const ts = selectedTable.sourceTable?.tablespace ?? selectedTable.targetTable?.tablespace;
              return ts ? (
                <div className="text-[10px] text-slate-400 font-mono bg-slate-900 border border-slate-800 px-3 py-1 rounded" title="Storage tablespace">
                  Tablespace: <span className="text-cyan-300">{ts}</span>
                </div>
              ) : null;
            })()}
            {!browsingStore && (
            <div className="text-[10px] text-slate-500 font-mono bg-slate-900 border border-slate-800 px-3 py-1 rounded">
              Target Dialect: {targetConfig.dialect.toUpperCase()}
            </div>
            )}
            {!browsingStore && sourceConfig.dialect !== targetConfig.dialect && (
              <button data-testid="migrate-cross-dialect-migration"
                onClick={() => setShowReadinessDialog(true)}
                className="text-[10px] text-amber-300 font-mono bg-amber-950/40 border border-amber-500/30 px-3 py-1 rounded hover:bg-amber-900/40 transition cursor-pointer"
                title="Cross-dialect migration — click for a per-object-type breakdown of what's translated vs. flagged for manual review"
              >
                Cross-dialect: {sourceConfig.dialect.toUpperCase()} → {targetConfig.dialect.toUpperCase()} · view readiness
              </button>
            )}
          </div>
        </div>

        {/* The blueprint tables — the same component the version-history compare
            renders, so a stored diff and a live diff never look different. */}
        <SchemaBlueprint
          diff={selectedTable}
          query={query}
          // Browse mode synthesizes every field as UNCHANGED (nothing is being
          // compared), so hiding them would leave the blueprint empty.
          showUnchanged={browseMode || showUnchangedDetail}
          memberSelection={memberSelection[selectedTable.tableName]}
          onToggleMember={(name) => toggleMemberSelection(selectedTable.tableName, name)}
          onSelectAllMembers={(checked) => setAllMemberSelection(selectedTable.tableName, checked)}
          indexSelection={indexSelection[selectedTable.tableName]}
          onToggleIndex={(name) => toggleIndexSelection(selectedTable.tableName, name)}
          onSelectAllIndexes={(checked) => setAllIndexSelection(selectedTable.tableName, checked)}
          siblingDiffs={includedDiffs}
          columnSelection={columnSelection[selectedTable.tableName]}
          onToggleColumn={(name) => toggleColumnSelection(selectedTable.tableName, name)}
          onSelectAllColumns={(checked) => setAllColumnSelection(selectedTable.tableName, checked)}
          triggerSelection={triggerSelection[selectedTable.tableName]}
          onToggleTriggerSelection={(name) => toggleTriggerSelection(selectedTable.tableName, name)}
          onSelectAllTriggers={(checked) => setAllTriggerSelection(selectedTable.tableName, checked)}
          expandedTriggers={expandedTriggers}
          onToggleTrigger={toggleTriggerDdl}
          triggerDdls={formattedTriggerDdls}
          ignoreCase={ignoreCase}
          definitionSlot={
            blueprintDefinitionSql ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-2">
                    <span className="w-1.5 h-1.5 bg-indigo-500 rounded-full"></span>
                    {selectedTable.objectType === 'TABLE' ? 'CREATE TABLE DDL' : 'Source DDL Definition'}
                  </h4>
                  <button
                    type="button"
                    data-testid="migrate-copy-blueprint-ddl"
                    onClick={handleCopyBlueprintDdl}
                    className="flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold text-slate-300 hover:text-slate-100 border border-slate-800 rounded bg-slate-950/60 hover:bg-slate-900 transition"
                  >
                    <Copy className="w-3 h-3" /> {copiedBlueprintDdl ? 'Copied!' : 'Copy DDL'}
                  </button>
                </div>
                <div className="bg-slate-950 border border-slate-850 rounded-lg overflow-hidden h-64">
                  <Suspense fallback={<EditorFallback />}>
                    <SqlEditor
                      highlight={searchTerm}
                      dialect={selectedTable.sourceTable ? sourceConfig.dialect : targetConfig.dialect}
                      value={blueprintDefinitionSql}
                    />
                  </Suspense>
                </div>
              </div>
            ) : null
          }
        />
      </div>
    );
  };

  // MySQL/MariaDB refuse CREATE FUNCTION/PROCEDURE/TRIGGER when binary logging is on
  // and the connecting user lacks SUPER (error 1419), unless
  // log_bin_trust_function_creators=1. Warn when the migration deploys (creates or
  // recreates) any routine or trigger to a MySQL target. Triggers ride inside a
  // table's ALTER step, so check triggerDiffs as well as top-level routine objects.
  const targetIsMySql = ['mysql', 'mariadb'].includes(targetConfig.dialect.toLowerCase());
  const deploysRoutineToMySql =
    targetIsMySql &&
    (compareResult?.tables ?? []).some((t) => {
      if (!syncSelection[t.tableName]) return false;
      if (
        (t.objectType === 'FUNCTION' || t.objectType === 'PROCEDURE' || t.objectType === 'TRIGGER') &&
        (t.status === 'ADDED' || t.status === 'MODIFIED')
      ) {
        return true;
      }
      return (t.triggerDiffs ?? []).some((d) => d.status === 'ADDED' || d.status === 'MODIFIED');
    });
  const mysqlRiskAcked = mysqlAckSql !== null && mysqlAckSql === generatedSql;

  // Display priority for the blocked reason + greyed styling, most severe /
  // least self-service first. `null` means nothing is blocking. Some of these
  // states stay clickable on purpose: the click opens their review
  // (`handleExecuteClick`).
  // Committed, and the plan unchanged since: Execute runs it from that commit.
  const planIsCommitted = !!committedMigration && commitMatchesPlan();

  const { reason: executeBlockReason, disabled: executeDisabled } = executeGate({
    canMigrate,
    busy: isComparing || isMigrating || migrationExecuted,
    includedCount,
    targetConnected,
    missingFkTargets: missingFkIssues.length,
    unresolvedDropDeps: liveDropDeps.length,
    narrowingUnacked: hasNarrowingChanges && !narrowingAcked,
    destructiveDropsUnacked: hasDestructiveDrops && !destructiveDropsAcked,
    mysqlRoutineRiskUnacked: deploysRoutineToMySql && !mysqlRiskAcked,
    gitPending: gitSettingsPending,
    gitLoadFailed: !!gitLoadError,
    commitRequired,
    planIsCommitted,
  });

  return (
    <div className="flex-1 flex flex-col min-w-0 bg-slate-900 h-full">
      {/* Detail Panel Toolbar */}
      <div className="flex flex-wrap justify-between items-center gap-2 px-6 py-3 border-b border-slate-800 bg-slate-950/40">
        <DetailTabs
          active={activeTab}
          onSelect={setActiveTab}
          // DDL Diff and Migration SQL are comparison-only — hidden when browsing
          // one schema, where there is no other side to compare against.
          tabs={browseMode ? ['DIFF'] : ['DIFF', 'DDL_DIFF', 'SQL']}
        />

        {/* Action Panel Actions */}
        <div className="flex flex-wrap items-center gap-2 whitespace-nowrap">
          {activeTab === 'SQL' && (generatedSql || rollbackSql) && (
            <>
              <div className="inline-flex rounded border border-slate-800 bg-slate-950/60 p-0.5 text-[11px] font-semibold">
                <button
                  type="button"
                  data-testid="migrate-sql-direction-up"
                  onClick={() => setSqlDirection('up')}
                  className={`rounded px-2 py-1 transition ${
                    sqlDirection === 'up'
                      ? 'bg-slate-800 text-cyan-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Up (Migrate)
                </button>
                <button
                  type="button"
                  data-testid="migrate-sql-direction-down"
                  onClick={() => setSqlDirection('down')}
                  title="Preview the inverse rollback DDL that reverts Target back to its previous schema"
                  className={`rounded px-2 py-1 transition ${
                    sqlDirection === 'down'
                      ? 'bg-slate-800 text-amber-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Down (Rollback)
                </button>
              </div>
              <button data-testid="migrate-copy-sql"
                onClick={handleCopySql}
                className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-slate-350 hover:text-slate-150 border border-slate-800 rounded bg-slate-950/40 hover:bg-slate-900 transition"
              >
                <Copy className="w-3.5 h-3.5" /> {copied ? 'Copied!' : 'Copy SQL'}
              </button>
              <button
                type="button"
                data-testid="migrate-download-sql"
                onClick={handleDownloadSql}
                title="Download the active migration or rollback SQL as a .sql file"
                className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-slate-350 hover:text-slate-150 border border-slate-800 rounded bg-slate-950/40 hover:bg-slate-900 transition"
              >
                <Download className="w-3.5 h-3.5" /> Download .sql
              </button>
              <button
                type="button"
                data-testid="migrate-open-in-sql-editor"
                onClick={handleOpenInSqlEditor}
                title="Open this SQL script in the SQL Editor bound to the Target connection"
                className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-cyan-300 hover:text-cyan-100 border border-cyan-500/30 rounded bg-cyan-950/30 hover:bg-cyan-900/40 transition"
              >
                <FileCode2 className="w-3.5 h-3.5" /> Open in SQL Editor
              </button>
              {hasStatement(activeMigrationSql) && (
                <AskAiButton
                  data-testid="migrate-explain-ai"
                  connectionId={selectedTargetConnectionId}
                  question={() => ({
                    sql: activeMigrationSql,
                    text: sqlDirection === 'down' ? EXPLAIN_ROLLBACK : EXPLAIN_MIGRATION,
                    ...otherSchema(useSyncStore.getState().connections, selectedTargetConnectionId, targetConfig.schema),
                  })}
                />
              )}
            </>
          )}

          {!browseMode && canUseGit && gitRepos.length > 0 && (
            <button
              type="button"
              data-testid="git-commit-btn"
              onClick={() => setShowCommit(true)}
              disabled={includedCount === 0 || isComparing || isMigrating || migrationExecuted}
              title={planIsCommitted ? `Committed as ${committedMigration!.commit.slice(0, 7)} on ${committedMigration!.branch}` : 'Review and commit this migration to Git'}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold border border-slate-700 bg-slate-950/40 text-slate-200 hover:border-slate-500 disabled:opacity-40"
            >
              <GitCommitHorizontal className="w-3.5 h-3.5" />
              {planIsCommitted ? 'Committed' : 'Commit to Git'}
            </button>
          )}
          <CommitMigrationDialog open={showCommit} onClose={() => setShowCommit(false)} />

          {!browseMode && (
          <button
            data-testid="execute-btn"
            onClick={handleExecuteClick}
            disabled={executeDisabled}
            title={executeBlockReason ?? `Deploy ${includedCount} object(s) to target`}
            className={`flex items-center gap-1.5 px-4 py-1.5 rounded text-xs font-bold transition shadow ${
              migrationExecuted
                ? 'bg-emerald-950/40 text-emerald-400 border border-emerald-500/25 cursor-default'
                : executeBlockReason
                ? 'bg-slate-800 text-slate-500 border border-slate-700/50 cursor-not-allowed'
                : 'accent-grad on-accent-fg cursor-pointer shadow-emerald-500/5'
            }`}
          >
            {isMigrating ? (
              <>
                <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Migrating...
              </>
            ) : migrationExecuted ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5" /> Migration Implemented
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5 fill-current" />
                {planIsCommitted
                  ? `Execute committed ${committedMigration!.commit.slice(0, 7)} (${includedCount})`
                  : `Execute Sync Script (${includedCount})`}
              </>
            )}
          </button>
          )}

          <DependencyWarningDialog
            deps={showDepsDialog ? liveDropDeps : []}
            syncSelection={syncSelection}
            toggleSyncSelection={toggleSyncSelection}
            onCancel={() => setShowDepsDialog(false)}
          />

          <ValidationWarningsDialog
            title="Foreign keys reference a missing table"
            description="These foreign keys point at a table that won't exist in the target once this migration runs. Include the referenced table in the deploy, or deselect the foreign key change."
            issues={showFkDialog ? missingFkIssues : []}
            onCancel={() => setShowFkDialog(false)}
          />

          <ValidationWarningsDialog
            title="Narrowing column type changes"
            description="These columns are changing to a type that can hold less data than before — existing values may be truncated or rejected."
            issues={showNarrowingDialog ? narrowingIssues : []}
            onCancel={() => setShowNarrowingDialog(false)}
          />

          <ValidationWarningsDialog
            title="Columns SQLite may refuse to add"
            description="These work on an empty table. If the table already has rows, SQLite stops at the first one and the whole migration is rolled back."
            issues={showAddColumnDialog ? addColumnIssues : []}
            onCancel={() => setShowAddColumnDialog(false)}
          />

          <ValidationWarningsDialog
            title="Manual review notes"
            description="The generator flagged these — usually a cross-dialect type mapping with no exact equivalent, or a procedural body it couldn't auto-translate. The migration is still runnable; review these before deploying."
            issues={showReviewDialog ? reviewIssues : []}
            onCancel={() => setShowReviewDialog(false)}
          />

          <CrossDialectReadinessDialog
            open={showReadinessDialog}
            sourceDialect={sourceConfig.dialect}
            targetDialect={targetConfig.dialect}
            onClose={() => setShowReadinessDialog(false)}
          />

          <DeployConfirmDialog
            open={showConfirm}
            dialect={targetConfig.dialect}
            targetLabel={
              connections.find((c) => c.id === selectedTargetConnectionId)?.name ||
              targetConfig.option.database ||
              undefined
            }
            count={includedCount}
            omittedIndexCount={omittedIndexCount}
            dontAskAgain={dontAskAgain}
            onToggleDontAsk={setDontAskAgain}
            onCancel={() => setShowConfirm(false)}
            onConfirm={confirmExecute}
          />
        </div>
      </div>

      {/* Safety gate banner — anything that currently blocks Execute, with the
          action needed to clear it. Visible on every tab, not just Migration SQL,
          since Execute lives in the toolbar above regardless of active tab. */}
      {!browseMode && (!targetConnected || hasMissingFkTargets || hasUnresolvedDropDeps || hasNarrowingChanges || (hasDestructiveDrops && !destructiveDropsAcked) || (deploysRoutineToMySql && !mysqlRiskAcked) || reviewIssues.length > 0 || addColumnIssues.length > 0 || omittedIndexCount > 0) && (
        <div className="border-b border-slate-800 bg-slate-950/60 divide-y divide-slate-800/60">
          {!targetConnected && (
            <div className="flex items-center gap-2.5 px-4 py-2 text-[11px] text-rose-300">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-400" />
              Target connection is not healthy — reconnect the target before deploying.
            </div>
          )}
          {hasMissingFkTargets && (
            <div className="flex items-center justify-between gap-2.5 px-4 py-2 text-[11px] text-rose-200">
              <span className="flex items-center gap-2.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-400" />
                {missingFkIssues.length} foreign key{missingFkIssues.length === 1 ? '' : 's'} would reference a table missing from the target.
              </span>
              <button data-testid="migrate-review-conflicts"
                onClick={() => setShowFkDialog(true)}
                className="shrink-0 text-[10px] font-semibold rounded px-2 py-1 text-rose-200 bg-rose-950/50 border border-rose-500/40 hover:bg-rose-900/50 transition"
              >
                Review conflicts
              </button>
            </div>
          )}
          {hasUnresolvedDropDeps && (
            <div className="flex items-center justify-between gap-2.5 px-4 py-2 text-[11px] text-amber-200">
              <span className="flex items-center gap-2.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
                {liveDropDeps.length} dependent object{liveDropDeps.length === 1 ? '' : 's'} would break from a drop in this deploy.
              </span>
              <button data-testid="migrate-review-dependencies"
                onClick={() => setShowDepsDialog(true)}
                className="shrink-0 text-[10px] font-semibold rounded px-2 py-1 text-amber-200 bg-amber-950/50 border border-amber-500/40 hover:bg-amber-900/50 transition"
              >
                Review conflicts
              </button>
            </div>
          )}
          {hasNarrowingChanges && (
            <label className="flex items-center gap-2.5 px-4 py-2 text-[11px] text-amber-200 cursor-pointer">
              <input
                data-testid="ack-narrowing-types"
                type="checkbox"
                checked={narrowingAcked}
                onChange={(e) => setNarrowingAckSql(e.target.checked ? generatedSql : null)}
                className="w-3 h-3 accent-amber-500 cursor-pointer shrink-0"
              />
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
              {narrowingIssues.length} column type change{narrowingIssues.length === 1 ? '' : 's'} may truncate or reject existing data —{' '}
              <button data-testid="migrate-view-details"
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  setShowNarrowingDialog(true);
                }}
                className="underline hover:text-amber-100"
              >
                view details
              </button>
              . I understand and want to proceed.
            </label>
          )}
          {addColumnIssues.length > 0 && (
            <div data-testid="migrate-add-column-warning" className="flex items-center justify-between gap-2.5 px-4 py-2 text-[11px] text-amber-200">
              <span className="flex items-center gap-2.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
                SQLite will refuse {addColumnIssues.length} new column{addColumnIssues.length === 1 ? '' : 's'} if the table already has rows.
              </span>
              <button data-testid="migrate-review-add-columns"
                onClick={() => setShowAddColumnDialog(true)}
                className="shrink-0 text-[10px] font-semibold rounded px-2 py-1 text-amber-200 bg-amber-950/50 border border-amber-500/40 hover:bg-amber-900/50 transition"
              >
                View columns
              </button>
            </div>
          )}
          {omittedIndexCount > 0 && (
            <div
              data-testid="migrate-omitted-indexes"
              title={omittedIndexes.map((t) => `${t.tableName}: ${t.indexes.join(', ')}`).join('\n')}
              className="flex items-center justify-between gap-2.5 px-4 py-2 text-[11px] text-amber-200"
            >
              <span className="flex items-center gap-2.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
                {omittedIndexCount} index change{omittedIndexCount === 1 ? ' is' : 's are'} not in this deploy ({omittedIndexes.map((t) => t.tableName).join(', ')}). Indexes are ticked separately.
              </span>
              <button data-testid="migrate-include-indexes"
                onClick={() => includeIndexChanges(omittedIndexes.map((t) => t.tableName))}
                className="shrink-0 text-[10px] font-semibold rounded px-2 py-1 text-amber-200 bg-amber-950/50 border border-amber-500/40 hover:bg-amber-900/50 transition"
              >
                Include them
              </button>
            </div>
          )}
          {reviewIssues.length > 0 && (
            <div className="flex items-center justify-between gap-2.5 px-4 py-2 text-[11px] text-slate-400">
              <span className="flex items-center gap-2.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-slate-500" />
                {reviewIssues.length} note{reviewIssues.length === 1 ? '' : 's'} in the generated SQL {reviewIssues.length === 1 ? 'needs' : 'need'} manual review.
              </span>
              <button data-testid="migrate-view-notes"
                onClick={() => setShowReviewDialog(true)}
                className="shrink-0 text-[10px] font-semibold rounded px-2 py-1 text-slate-300 bg-slate-800/50 border border-slate-700/40 hover:bg-slate-800 transition"
              >
                View notes
              </button>
            </div>
          )}
          {hasDestructiveDrops && (
            <label className="flex items-center gap-2.5 px-4 py-2 text-[11px] text-amber-200 cursor-pointer">
              <input
                data-testid="ack-destructive-drops"
                type="checkbox"
                checked={destructiveDropsAcked}
                onChange={(e) => setDestructiveAckSql(e.target.checked ? generatedSql : null)}
                className="w-3 h-3 accent-amber-500 cursor-pointer shrink-0"
              />
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
              This migration drops table(s), column(s), or index(es) that cannot be recovered — I understand and want to proceed.
            </label>
          )}
          {deploysRoutineToMySql && (
            <label className="flex items-center gap-2.5 px-4 py-2 text-[11px] text-amber-200 cursor-pointer">
              <input
                data-testid="ack-mysql-binlog-risk"
                type="checkbox"
                checked={mysqlRiskAcked}
                onChange={(e) => setMysqlAckSql(e.target.checked ? generatedSql : null)}
                className="w-3 h-3 accent-amber-500 cursor-pointer shrink-0"
              />
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
              This deploy creates/updates a {targetConfig.dialect.toLowerCase() === 'mariadb' ? 'MariaDB' : 'MySQL'} function, procedure, or trigger — the connecting user needs SUPER or{' '}
              <code className="text-amber-100">log_bin_trust_function_creators = 1</code> or it will fail. I've confirmed this.
            </label>
          )}
        </div>
      )}

      {/* Main Panel Content Panel */}
      <div className="flex-1 flex flex-col min-h-0">
        {browseMode || activeTab === 'DIFF' ? (
          renderSchemaObjectDiff()
        ) : activeTab === 'DDL_DIFF' ? (
          renderDdlDiff()
        ) : (
          <div className="flex-1 flex flex-col min-h-0 bg-slate-950/90 border-t border-slate-850">
            {deploysRoutineToMySql && (
              <div className="flex items-start gap-2 px-4 py-2.5 bg-amber-950/40 border-b border-amber-500/30 text-[11px] text-amber-200">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
                <div className="leading-relaxed">
                  <span className="font-bold text-amber-300">{targetConfig.dialect.toLowerCase() === 'mariadb' ? 'MariaDB' : 'MySQL'} routine/trigger deploy:</span> with binary
                  logging enabled, <code className="text-amber-100">CREATE FUNCTION/PROCEDURE/TRIGGER</code>{' '}
                  requires the <code className="text-amber-100">SUPER</code> privilege (error 1419). If the
                  connecting user lacks it, have a DBA run{' '}
                  <code className="text-amber-100">SET GLOBAL log_bin_trust_function_creators = 1;</code> once
                  (or set it in <code className="text-amber-100">my.cnf</code>) before deploying — or use{' '}
                  <span className="font-semibold text-amber-100">Skip &amp; retry</span> in the progress panel
                  to deploy everything else.
                </div>
              </div>
            )}
            <div className="flex-1 min-h-0 relative">
              <div className="absolute inset-0">
                <Suspense fallback={<EditorFallback />}>
                  <SqlEditor
                    dialect={targetConfig.dialect}
                    value={
                      activeMigrationSql ||
                      (sqlDirection === 'down'
                        ? '-- No rollback script generated.'
                        : '-- No migration script generated.')
                    }
                    highlight={searchTerm}
                  />
                </Suspense>
              </div>
            </div>
          </div>
        )}
      </div>

      <MigrationProgressPanel />
    </div>
  );
};
