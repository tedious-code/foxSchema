/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What the table blueprint does with its statements: insert them into the
 * editor, or run them, asking first where it must.
 */
import { useEffect, useState } from 'react';
import { executeSql } from '@/shared/api/sqlApi';
import { insertAtCursor } from '../../lib/sqlEditorBridge';
import { executableSqlStatements } from '../../lib/tableBlueprintSql';

interface Options {
  connectionId: string;
  sessionPasswords: Record<string, string | undefined>;
  safeMode: boolean;
  ensureSchema: (connectionId: string, opts: { force: boolean }) => Promise<unknown>;
  statements: string[];
  dropStatements: string[];
  hasOps: boolean;
  /** A created table has nothing left to edit, so the modal closes. */
  closeAfterApply: boolean;
  onClose: () => void;
  setError: (error: string | null) => void;
}

export function useBlueprintApply({
  connectionId,
  sessionPasswords,
  safeMode,
  ensureSchema,
  statements,
  dropStatements,
  hasOps,
  closeAfterApply,
  onClose,
  setError,
}: Options) {
  const [applying, setApplying] = useState(false);
  const [confirmWrite, setConfirmWrite] = useState(false);
  const [confirmDrop, setConfirmDrop] = useState(false);
  const [toast, setToast] = useState<{ message: string; ms: number } | null>(null);

  // The timer belongs to the message, so closing the modal or showing another
  // message stops it.
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.ms);
    return () => clearTimeout(timer);
  }, [toast]);

  const flashToast = (message: string, ms: number) => setToast({ message, ms });

  const insertSql = () => {
    if (statements.length === 0) return;
    const text = statements.join('\n');
    insertAtCursor(text.endsWith('\n') ? text : `${text}\n`);
    flashToast('SQL inserted at cursor', 2000);
  };

  const insertDefragSql = (stmts: string[]) => {
    insertAtCursor(stmts.join('\n') + '\n');
    flashToast('Defragment SQL inserted into editor', 2000);
  };

  const runApply = async (stmts: string[] = statements, closeOnSuccess = closeAfterApply) => {
    if (stmts.length === 0 || applying) return;
    const toRun = executableSqlStatements(stmts);
    if (toRun.length === 0) {
      setError(
        'Nothing executable to apply — only review comments (e.g. unsupported FK on this dialect). Use Insert SQL to copy them.'
      );
      return;
    }
    // A mixed batch runs the executable part and drops the rest. Saying only
    // "Applied" would hide that (e.g. on SQLite the column lands but the FK
    // never does), so carry the count through to the success message.
    const skipped = stmts.length - toRun.length;
    setApplying(true);
    setError(null);
    setConfirmWrite(false);
    setConfirmDrop(false);
    try {
      const { results } = await executeSql(
        { connectionId, password: sessionPasswords[connectionId] || undefined },
        toRun
      );
      const failed = results.find((r) => !r.ok);
      if (failed && !failed.ok) {
        setError(failed.error);
        return;
      }
      await ensureSchema(connectionId, { force: true });
      flashToast(
        skipped > 0
          ? `Applied ${toRun.length} statement${toRun.length === 1 ? '' : 's'} — ${skipped} skipped, not supported on this dialect (use Insert SQL to review)`
          : 'Applied — schema refreshed',
        skipped > 0 ? 6000 : 2500
      );
      if (closeOnSuccess) onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setApplying(false);
    }
  };

  const onApplyClick = () => {
    if (!hasOps) return;
    if (safeMode) {
      setConfirmWrite(true);
      return;
    }
    void runApply();
  };

  const onDropTableClick = () => {
    if (dropStatements.length === 0) return;
    setConfirmDrop(true);
  };

  return {
    applying,
    toast: toast?.message ?? null,
    confirmWrite,
    confirmDrop,
    cancelWrite: () => setConfirmWrite(false),
    cancelDrop: () => setConfirmDrop(false),
    confirmedWrite: () => void runApply(),
    confirmedDrop: () => void runApply(dropStatements, true),
    onApplyClick,
    onDropTableClick,
    insertSql,
    insertDefragSql,
  };
}

export type BlueprintApply = ReturnType<typeof useBlueprintApply>;
