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
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CopyPlus, FileCode2, FileJson, Pencil, Plus, Trash2 } from 'lucide-react';
import { useSqlEditorStore } from '@/features/sql-editor/state/useSqlEditorStore';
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
import type { TableSchema } from '@/shared/lib/types';
import { PeekRowEditor, type PeekRowEditorMode, type PeekRowEditorSubmit } from './PeekRowEditor';
import { WriteConfirmDialog } from './WriteConfirmDialog';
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
  const [writeError, setWriteError] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);

  useEffect(() => {
    if (!pendingWrite) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setPendingWrite(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [pendingWrite]);

  useEffect(() => {
    setSelectedRowIndex(null);
    setEditor(null);
    setPendingWrite(null);
    setWriteError(null);
  }, [sessionKey]);

  useEffect(() => {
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
    overlayOpen: Boolean(editor || pendingWrite),
  };
}
