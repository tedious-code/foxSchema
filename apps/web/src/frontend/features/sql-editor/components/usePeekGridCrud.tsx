/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shared add / edit / clone / delete wiring for Data Peek and SQL Editor
 * query-result grids. Safe mode confirms every write: Add / Clone / Edit in the
 * row editor's own preview step (inline, the SQL shown is the SQL that runs),
 * Delete — which has no form open — in WriteConfirmDialog.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CopyPlus, FileCode2, FileJson, Pencil, Plus, Trash2 } from 'lucide-react';
import { SQL_EXECUTE_BATCH_STATEMENTS, useSqlEditorStore } from '@/features/sql-editor/state/useSqlEditorStore';
import { useSyncStore } from '@/features/compare';
import { useAuthStore } from '@/platform/authStore';
import { toast } from '@/platform/toastStore';
import { writeClipboard } from '@/shared/utils/clipboard';
import {
  assessPeekEditability,
  buildPeekDelete,
  buildPeekInsert,
  buildPeekUpdate,
  draftToArray,
  draftToRowValues,
  originalRowForPeekEdit,
  peekRowToDraft,
  type PeekEditability,
  type PeekWritePlan,
} from '@/features/sql-editor/lib/rowDml';
import { executeSql } from '@/shared/api/sqlApi';
import { dialectFeatures } from '@/shared/lib/dialect-features';
import type { TableSchema } from '@/shared/lib/types';
import { PeekRowEditor, type PeekRowEditorMode, type PeekRowEditorSubmit } from './PeekRowEditor';
import { WriteConfirmDialog } from './WriteConfirmDialog';
import { PendingEditsBar } from './grid/PendingEditsBar';
import {
  buildStagedUpdatePlans,
  isCellInlineEditable,
  useInlineCellEdit,
  type PendingCellEdit,
  type StagedRowUpdate,
} from './grid/useInlineCellEdit';
import type { DataGridInlineEdit } from './DataGrid';
import { SQL_ICON_STROKE } from '@/shared/lib/iconStyle';

function recordPeekRun(args: {
  kind: string;
  tableName: string;
  connectionId: string;
  sql: string;
  failed?: boolean;
}) {
  const title = `${args.kind.toUpperCase()} ${args.tableName}${args.failed ? ' (failed)' : ''}`;
  useSqlEditorStore.setState((s) => ({
    recentQueries: [
      {
        id: `peek-${Date.now().toString(36)}`,
        sql: args.sql,
        title,
        selectedConnectionIds: [args.connectionId],
        ranAt: Date.now(),
      },
      ...s.recentQueries.filter((r) => r.sql !== args.sql),
    ].slice(0, 40),
  }));
}

export interface PeekGridCrudArgs {
  connectionId: string;
  dialect: string;
  tableName: string;
  table: TableSchema | undefined;
  columns: string[];
  rows: unknown[][];
  resultOk: boolean;
  /** Reset editor/selection when the grid identity changes (panel id, statement, …). */
  sessionKey: string;
  /** Soft reset selection when the result payload refreshes. */
  resultEpoch: unknown;
  onAfterWrite: () => void | Promise<void>;
  /** Build data-testid for crud / add / edit / clone / delete / copy-json / copy-insert / write-error. */
  testId: (
    action: 'crud' | 'add' | 'edit' | 'clone' | 'delete' | 'write-error' | 'tx-notice' | 'copy-json' | 'copy-insert'
  ) => string;
}

export interface PeekGridCrud {
  selectedRowIndex: number | null;
  onSelectRow: ((rowIdx: number) => void) | undefined;
  editability: PeekEditability;
  gridWritable: boolean;
  showCrud: boolean;
  crudButtons: React.ReactNode;
  writeErrorBanner: React.ReactNode;
  overlays: React.ReactNode;
  /** True while the row form or write confirm is open (Escape ownership). */
  overlayOpen: boolean;
  /** Staged inline cell editing handlers for DataGrid (undefined when read-only). */
  inlineEdit: DataGridInlineEdit | undefined;
  /** Amber staging bar rendered when there are pending inline cell edits. */
  pendingEditsBar: React.ReactNode;
}

export function usePeekGridCrud(args: PeekGridCrudArgs): PeekGridCrud {
  const {
    connectionId,
    dialect,
    tableName,
    table,
    columns,
    rows,
    resultOk,
    sessionKey,
    resultEpoch,
    onAfterWrite,
    testId,
  } = args;

  const safeMode = useSqlEditorStore((s) => s.safeMode);
  const sessionPasswords = useSqlEditorStore((s) => s.sessionPasswords);
  // A Save here runs on a connection of its own, never on an editor tab's
  // session: with a transaction open there, it commits on its own and waits
  // for the rows that transaction locked.
  const openTransactionHere = useSqlEditorStore((s) =>
    Object.values(s.tabSessions ?? {}).some((destinations) => destinations[connectionId]?.inTransaction)
  );
  const connections = useSyncStore((s) => s.connections);
  const conn = connections.find((c) => c.id === connectionId);
  const canInsert = useAuthStore((s) => s.can('editor.datagrid.insert'));
  const canUpdate = useAuthStore((s) => s.can('editor.datagrid.update'));
  const canDelete = useAuthStore((s) => s.can('editor.datagrid.delete'));
  const canWriteSql = useAuthStore((s) => s.can('editor.dml'));

  const [selectedRowIndex, setSelectedRowIndex] = useState<number | null>(null);
  const [editor, setEditor] = useState<{
    mode: PeekRowEditorMode;
    draft: Record<string, string>;
    rowIndex: number | null;
    originalRow?: unknown[];
  } | null>(null);
  const [pendingWrite, setPendingWrite] = useState<PeekWritePlan | null>(null);
  const [pendingStagedCommit, setPendingStagedCommit] = useState<StagedRowUpdate[] | null>(null);
  const [stagedError, setStagedError] = useState<string | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);

  // Token changes whenever either sessionKey or resultEpoch changes (supports
  // both primitive epochs and object references like SqlStatementResult).
  const inlineSessionToken = useMemo(
    () => ({ sessionKey, resultEpoch }),
    [sessionKey, resultEpoch]
  );
  const inlineState = useInlineCellEdit(inlineSessionToken);
  /**
   * A save that stopped partway: its error, and the edits not saved, by row
   * key. The refresh after it replaces the rows and drops every staged edit,
   * so these are put back on the new rows.
   */
  const unsaved = useRef<{ error: string; edits: { key: string; edit: PendingCellEdit }[] } | null>(null);

  useEffect(() => {
    if (!pendingWrite && !pendingStagedCommit) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setPendingWrite(null);
      setPendingStagedCommit(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [pendingWrite, pendingStagedCommit]);

  useEffect(() => {
    setSelectedRowIndex(null);
    setEditor(null);
    setPendingWrite(null);
    setPendingStagedCommit(null);
    setStagedError(null);
    setWriteError(null);
    unsaved.current = null;
  }, [sessionKey]);

  useEffect(() => {
    setPendingStagedCommit(null);
    setStagedError(null);
    if (editor || pendingWrite) return;
    setSelectedRowIndex(null);
  }, [resultEpoch, editor, pendingWrite]);

  const editability = useMemo(
    () => assessPeekEditability({ dialect, table, resultColumns: columns }),
    [dialect, table, columns]
  );

  const selectedRow =
    resultOk && selectedRowIndex != null ? rows[selectedRowIndex] : undefined;

  const gridWritable = editability.editable && canWriteSql;
  const canAnyRowAction = canInsert || canUpdate || canDelete;
  const showCrud = gridWritable && resultOk && !!table && canAnyRowAction;
  const canMutateRow = gridWritable && selectedRowIndex != null && Boolean(selectedRow);
  const canInlineEdit = gridWritable && canUpdate && canWriteSql && resultOk && Boolean(table);

  const stageInlineCell = useCallback(
    (edit: PendingCellEdit) => {
      setStagedError(null);
      inlineState.stageCell(edit);
    },
    [inlineState]
  );

  const revertInlineCell = useCallback(
    (rowIdx: number, colIdx: number) => {
      setStagedError(null);
      inlineState.revertCell(rowIdx, colIdx);
    },
    [inlineState]
  );

  const discardAllInline = useCallback(() => {
    setStagedError(null);
    setPendingStagedCommit(null);
    inlineState.discardAll();
  }, [inlineState]);

  const inlineEdit = useMemo<DataGridInlineEdit | undefined>(() => {
    if (!canInlineEdit) return undefined;
    return {
      canEditCell: (colName: string) =>
        isCellInlineEditable({ colName, editability, table }),
      getCellEdit: inlineState.getCellEdit,
      isDirty: inlineState.isDirty,
      stageCell: stageInlineCell,
      revertCell: revertInlineCell,
    };
  }, [
    canInlineEdit,
    editability,
    table,
    inlineState.getCellEdit,
    inlineState.isDirty,
    stageInlineCell,
    revertInlineCell,
  ]);

  const stagedPlans = useMemo(() => {
    if (!canInlineEdit || inlineState.pendingCount === 0) {
      return { updates: [] as StagedRowUpdate[], errors: [] as string[] };
    }
    return buildStagedUpdatePlans({
      edits: inlineState.editList,
      dialect,
      tableName,
      schema: conn?.schema,
      table,
      columns,
      rows,
      editability,
    });
  }, [
    canInlineEdit,
    inlineState.pendingCount,
    inlineState.editList,
    dialect,
    tableName,
    conn?.schema,
    table,
    columns,
    rows,
    editability,
  ]);

  const rowKeyOf = useCallback(
    (row: unknown[] | undefined) =>
      row ? JSON.stringify(editability.keyColumns.map((k) => String(row[k.resultIndex]))) : null,
    [editability.keyColumns]
  );

  // Put the edits a stopped save left behind back on the refreshed rows.
  useEffect(() => {
    const left = unsaved.current;
    if (!left) return;
    unsaved.current = null;
    const indexByKey = new Map(rows.map((row, i) => [rowKeyOf(row), i] as const));
    let gone = 0;
    for (const { key, edit } of left.edits) {
      const rowIdx = indexByKey.get(key);
      if (rowIdx === undefined) gone++;
      else inlineState.stageCell({ ...edit, rowIdx, originalValue: rows[rowIdx]![edit.colIdx] });
    }
    const message =
      gone > 0
        ? `${left.error} ${gone} unsaved ${gone === 1 ? 'edit was' : 'edits were'} dropped: the row is no longer on this page.`
        : left.error;
    // With no edit left to stage there is no pending bar to carry the message.
    if (gone === left.edits.length) setWriteError(message);
    else setStagedError(message);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per refreshed result
  }, [resultEpoch]);

  const runStagedUpdates = useCallback(
    async (updates: StagedRowUpdate[]) => {
      if (writing || updates.length === 0) return;
      setWriting(true);
      setStagedError(null);
      setPendingStagedCommit(null);
      // One transaction per request, so a failed row saves none of them. More
      // rows than one request takes, or an engine without transactions, can
      // still stop partway; what was not saved then stays staged.
      const atomic = dialectFeatures(dialect).transactions.supported;
      const size = atomic ? SQL_EXECUTE_BATCH_STATEMENTS : 1;
      const saved = new Set<number>();
      let failure: string | null = null;
      try {
        for (let at = 0; at < updates.length && failure === null; at += size) {
          const chunk = updates.slice(at, at + size);
          const record = (failed: boolean) =>
            chunk.forEach((u) =>
              recordPeekRun({
                kind: 'update',
                tableName,
                connectionId,
                sql: u.plan.displaySql || u.plan.sql,
                ...(failed ? { failed } : {}),
              })
            );
          try {
            const { results } = await executeSql(
              {
                connectionId,
                password: sessionPasswords[connectionId] || undefined,
                schema: conn?.schema?.trim() || undefined,
              },
              chunk.map((u) => u.plan.sql),
              undefined,
              undefined,
              chunk.map((u) => u.plan.params),
              {
                datagridAction: 'update',
                ...(atomic && chunk.length > 1 ? { transaction: true, stopOnError: true } : {}),
              }
            );
            const failedAt = results.findIndex((r) => !r.ok);
            const failed = results[failedAt];
            if (failed && !failed.ok) {
              failure = `Row ${chunk[failedAt]!.rowIdx + 1}: ${failed.error || 'Update failed'}`;
            }
          } catch (e) {
            failure = e instanceof Error ? e.message : String(e);
          }
          record(failure !== null);
          if (failure === null) chunk.forEach((u) => saved.add(u.rowIdx));
        }

        const rowsSaved = `${saved.size} ${saved.size === 1 ? 'row' : 'rows'}`;
        if (failure === null) {
          inlineState.discardAll();
          toast({ tone: 'success', title: `Updated ${rowsSaved}`, durationMs: 2_500 });
          await onAfterWrite();
          return;
        }
        if (saved.size === 0) {
          setStagedError(updates.length > 1 ? `Nothing was saved. ${failure}` : failure);
          return;
        }
        const error = `Saved ${rowsSaved}, then stopped. The rest is not saved. ${failure}`;
        const left = inlineState.editList.filter((edit) => !saved.has(edit.rowIdx));
        for (const edit of inlineState.editList) {
          if (saved.has(edit.rowIdx)) inlineState.revertCell(edit.rowIdx, edit.colIdx);
        }
        setStagedError(error);
        unsaved.current = {
          error,
          edits: left.flatMap((edit) => {
            const key = rowKeyOf(rows[edit.rowIdx]);
            return key === null ? [] : [{ key, edit }];
          }),
        };
        await onAfterWrite();
      } finally {
        setWriting(false);
      }
    },
    [
      writing,
      dialect,
      connectionId,
      sessionPasswords,
      conn?.schema,
      tableName,
      inlineState,
      onAfterWrite,
      rows,
      rowKeyOf,
    ]
  );

  const handleCommitStaged = useCallback(() => {
    if (!canInlineEdit || writing || openTransactionHere) return;
    setStagedError(null);
    const { updates, errors } = buildStagedUpdatePlans({
      edits: inlineState.editList,
      dialect,
      tableName,
      schema: conn?.schema,
      table,
      columns,
      rows,
      editability,
    });
    if (errors.length > 0) {
      setStagedError(errors.join('; '));
      return;
    }
    if (updates.length === 0) {
      inlineState.discardAll();
      return;
    }
    if (safeMode) {
      setPendingStagedCommit(updates);
      return;
    }
    void runStagedUpdates(updates);
  }, [
    canInlineEdit,
    writing,
    openTransactionHere,
    inlineState,
    dialect,
    tableName,
    conn?.schema,
    table,
    columns,
    rows,
    editability,
    safeMode,
    runStagedUpdates,
  ]);

  const runWrite = useCallback(
    async (plan: PeekWritePlan) => {
      if (writing) return;
      setWriting(true);
      setWriteError(null);
      setPendingWrite(null);
      try {
        const { results } = await executeSql(
          {
            connectionId,
            password: sessionPasswords[connectionId] || undefined,
            schema: conn?.schema?.trim() || undefined,
          },
          [plan.sql],
          undefined,
          undefined,
          plan.params.length ? [plan.params] : undefined,
          { datagridAction: plan.kind }
        );
        const failed = results.find((r) => !r.ok);
        if (failed && !failed.ok) {
          const err = failed.error || 'Write failed';
          setWriteError(err);
          recordPeekRun({
            kind: plan.kind,
            tableName,
            connectionId,
            sql: plan.displaySql || plan.sql,
            failed: true,
          });
          return;
        }
        recordPeekRun({
          kind: plan.kind,
          tableName,
          connectionId,
          sql: plan.displaySql || plan.sql,
        });
        setEditor(null);
        setSelectedRowIndex(null);
        await onAfterWrite();
      } catch (e) {
        const err = e instanceof Error ? e.message : String(e);
        setWriteError(err);
        recordPeekRun({
          kind: plan.kind,
          tableName,
          connectionId,
          sql: plan.displaySql || plan.sql,
          failed: true,
        });
      } finally {
        setWriting(false);
      }
    },
    [writing, connectionId, sessionPasswords, conn?.schema, onAfterWrite, tableName]
  );

  /**
   * Delete: Safe mode asks in WriteConfirmDialog. Writes from the row editor
   * pass `confirmed` — the editor's preview step is their Safe-mode confirm
   * (it says so when Safe mode is on), so no second modal is stacked on it.
   */
  const queueOrRun = useCallback(
    (plan: PeekWritePlan, confirmed = false) => {
      setWriteError(null);
      if (safeMode && !confirmed) {
        setPendingWrite(plan);
        return;
      }
      void runWrite(plan);
    },
    [safeMode, runWrite]
  );

  const openAdd = () => {
    if (!gridWritable || !canInsert || !table || !resultOk) return;
    setEditor({
      mode: 'add',
      draft: peekRowToDraft(columns, null, {
        clearIdentity: editability.identityColumns,
      }),
      rowIndex: null,
    });
  };

  const openEdit = () => {
    if (!gridWritable || !canUpdate || !table || !resultOk || selectedRowIndex == null) return;
    const row = rows[selectedRowIndex];
    if (!row) return;
    setEditor({
      mode: 'edit',
      draft: peekRowToDraft(columns, row),
      rowIndex: selectedRowIndex,
      originalRow: row.slice(),
    });
  };

  const openClone = () => {
    if (!gridWritable || !canInsert || !table || !resultOk || selectedRowIndex == null) return;
    const row = rows[selectedRowIndex];
    if (!row) return;
    setEditor({
      mode: 'clone',
      draft: peekRowToDraft(columns, row, {
        clearKeys: editability.keyColumns.map((k) => k.name),
        clearIdentity: editability.identityColumns,
      }),
      rowIndex: selectedRowIndex,
    });
  };

  const openDelete = () => {
    if (!gridWritable || !canDelete || !resultOk || selectedRowIndex == null) return;
    const row = rows[selectedRowIndex];
    if (!row) return;
    const plan = buildPeekDelete({
      tableName,
      dialect,
      schema: conn?.schema,
      columnTypes: table?.columns,
      columns,
      row,
      keyColumns: editability.keyColumns,
    });
    if ('error' in plan) {
      setWriteError(plan.error);
      return;
    }
    queueOrRun(plan);
  };

  const onEditorSubmit = (payload: PeekRowEditorSubmit) => {
    if (!gridWritable || !resultOk || !editor) return;
    const { draft, updateColumns } = payload;
    if (editor.mode === 'edit') {
      const original = originalRowForPeekEdit(editor, rows);
      if (!original) return;
      const plan = buildPeekUpdate({
        tableName,
        dialect,
        schema: conn?.schema,
        columnTypes: table?.columns,
        columns,
        originalRow: original,
        draftRow: draftToArray(columns, draft, original),
        keyColumns: editability.keyColumns,
        onlyColumns: updateColumns,
      });
      if ('error' in plan) {
        setWriteError(plan.error);
        return;
      }
      queueOrRun(plan, true);
      return;
    }
    const plan = buildPeekInsert({
      tableName,
      dialect,
      schema: conn?.schema,
      columnTypes: table?.columns,
      values: draftToRowValues(columns, draft),
      identityColumns: editability.identityColumns,
    });
    if ('error' in plan) {
      setWriteError(plan.error);
      return;
    }
    queueOrRun(plan, true);
  };

  const copyToClipboard = async (text: string, label: string) => {
    const ok = await writeClipboard(text);
    toast({
      tone: ok ? 'success' : 'warning',
      title: ok ? `${label} copied` : 'Copy failed',
      body: ok ? undefined : 'The browser blocked clipboard access. Click the grid and try again.',
    });
  };

  const copyRowJson = () => {
    if (selectedRowIndex == null || !rows[selectedRowIndex]) return;
    const row = rows[selectedRowIndex];
    const obj = Object.fromEntries(columns.map((c, i) => [c, row[i]]));
    void copyToClipboard(JSON.stringify(obj, null, 2), 'Row JSON');
  };

  const copyRowInsert = () => {
    if (selectedRowIndex == null || !rows[selectedRowIndex]) return;
    const row = rows[selectedRowIndex];
    const values = Object.fromEntries(columns.map((c, i) => [c, row[i]]));
    const plan = buildPeekInsert({
      tableName,
      dialect,
      schema: conn?.schema,
      columnTypes: table?.columns,
      values,
      identityColumns: editability.identityColumns,
    });
    const sql = 'error' in plan || !plan.literalSql ? '' : `${plan.literalSql};`;
    if (sql) {
      void copyToClipboard(sql, 'INSERT statement');
    }
  };

  const btn =
    'p-1 rounded text-slate-400 hover:bg-slate-800 disabled:opacity-40';

  const showRowCopy = resultOk && selectedRowIndex != null && Boolean(selectedRow);
  const showCrudBar = showCrud || showRowCopy;

  const crudButtons = showCrudBar ? (
    <div className="flex items-center gap-0.5 shrink-0" data-testid={testId('crud')}>
      {showCrud && canInsert && (
        <button
          type="button"
          data-testid={testId('add')}
          title="Add row"
          aria-label="Add row"
          disabled={writing}
          onClick={openAdd}
          className={`${btn} hover:text-emerald-300`}
        >
          <Plus className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} />
        </button>
      )}
      {showCrud && canUpdate && (
        <button
          type="button"
          data-testid={testId('edit')}
          title="Edit selected row"
          aria-label="Edit selected row"
          disabled={!canMutateRow || writing}
          onClick={openEdit}
          className={`${btn} hover:text-cyan-300`}
        >
          <Pencil className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} />
        </button>
      )}
      {showCrud && canInsert && (
        <button
          type="button"
          data-testid={testId('clone')}
          title="Clone selected row"
          aria-label="Clone selected row"
          disabled={!canMutateRow || writing}
          onClick={openClone}
          className={`${btn} hover:text-amber-300`}
        >
          {/* CopyPlus — not the plain Copy icon — so this is not confused with
              the grid toolbar's clipboard "Copy" control next to CSV. */}
          <CopyPlus className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} />
        </button>
      )}
      {showCrud && canDelete && (
        <button
          type="button"
          data-testid={testId('delete')}
          title="Delete selected row"
          aria-label="Delete selected row"
          disabled={!canMutateRow || writing}
          onClick={openDelete}
          className={`${btn} hover:text-rose-300`}
        >
          <Trash2 className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} />
        </button>
      )}
      {showRowCopy && (
        <>
          <button
            type="button"
            data-testid={testId('copy-json')}
            title="Copy selected row as JSON"
            aria-label="Copy selected row as JSON"
            onClick={copyRowJson}
            className={`${btn} hover:text-sky-300`}
          >
            <FileJson className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} />
          </button>
          <button
            type="button"
            data-testid={testId('copy-insert')}
            title="Copy selected row as SQL INSERT"
            aria-label="Copy selected row as SQL INSERT"
            onClick={copyRowInsert}
            className={`${btn} hover:text-indigo-300`}
          >
            <FileCode2 className="w-3.5 h-3.5" strokeWidth={SQL_ICON_STROKE} />
          </button>
        </>
      )}
    </div>
  ) : null;

  const transactionNotice =
    showCrud && openTransactionHere ? (
      <div
        data-testid={testId('tx-notice')}
        className="mx-0.5 mb-1 rounded border border-amber-500/40 bg-amber-950/30 px-3 py-1.5 text-xs text-amber-200"
      >
        A SQL editor tab has a transaction open on this connection. Saving a row here runs outside it, on a
        connection of its own: the change commits at once, and it waits for any row that transaction has locked
        until the tab commits or rolls back.
      </div>
    ) : null;

  const writeErrorBanner =
    writeError || transactionNotice ? (
      <>
        {transactionNotice}
        {writeError ? (
          <div
            data-testid={testId('write-error')}
            className="mx-0.5 mb-1 rounded border border-rose-500/40 bg-rose-950/30 px-3 py-1.5 text-sm font-semibold text-rose-300"
          >
            {writeError}
          </div>
        ) : null}
      </>
    ) : null;

  const pendingEditsBar =
    canInlineEdit && inlineState.pendingCount > 0 ? (
      <PendingEditsBar
        pendingCount={inlineState.pendingCount}
        dirtyRowCount={inlineState.dirtyRowCount}
        previewSqlStatements={stagedPlans.updates.map((u) => u.plan.displaySql)}
        committing={writing}
        disabledReason={
          openTransactionHere
            ? 'Commit or roll back the open SQL editor transaction on this connection before committing staged edits.'
            : null
        }
        error={stagedError ?? (stagedPlans.errors.length > 0 ? stagedPlans.errors.join('; ') : null)}
        onDiscardAll={discardAllInline}
        onCommit={handleCommitStaged}
      />
    ) : null;

  const overlays = (
    <>
      {editor && table && resultOk && (
        <PeekRowEditor
          open
          mode={editor.mode}
          tableName={tableName}
          table={table}
          columns={columns}
          dialect={dialect}
          draft={editor.draft}
          keyNames={editability.keyColumns.map((k) => k.name)}
          identityColumns={editability.identityColumns}
          originalRow={
            editor.mode === 'edit'
              ? originalRowForPeekEdit(editor, rows) ?? editor.originalRow
              : undefined
          }
          keyColumns={editability.keyColumns}
          schema={conn?.schema}
          safeMode={safeMode}
          onCancel={() => {
            setEditor(null);
            setWriteError(null);
          }}
          onSubmit={onEditorSubmit}
        />
      )}
      {pendingWrite && (
        <WriteConfirmDialog
          writeStatements={[pendingWrite.literalSql || pendingWrite.sql]}
          credentialCount={1}
          dialects={[dialect]}
          onCancel={() => setPendingWrite(null)}
          onConfirm={() => void runWrite(pendingWrite)}
        />
      )}
      {pendingStagedCommit && (
        <WriteConfirmDialog
          writeStatements={pendingStagedCommit.map((u) => u.plan.displaySql)}
          credentialCount={1}
          dialects={[dialect]}
          onCancel={() => setPendingStagedCommit(null)}
          onConfirm={() => void runStagedUpdates(pendingStagedCommit)}
        />
      )}
    </>
  );

  return {
    selectedRowIndex,
    onSelectRow: gridWritable && canAnyRowAction ? setSelectedRowIndex : undefined,
    editability,
    gridWritable,
    showCrud,
    crudButtons,
    writeErrorBanner,
    overlays,
    overlayOpen: Boolean(editor || pendingWrite || pendingStagedCommit),
    inlineEdit,
    pendingEditsBar,
  };
}
