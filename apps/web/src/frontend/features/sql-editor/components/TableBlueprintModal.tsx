import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { TableSchema } from '@/shared/lib/types';
import { useSqlEditorStore } from '@/features/sql-editor/state/useSqlEditorStore';
import { useSyncStore } from '@/features/compare';
import { dialectIdentitySupport } from '../lib/tableBlueprintSql';
import { WriteConfirmDialog } from './WriteConfirmDialog';
import { BlueprintFooter } from './blueprint/BlueprintFooter';
import { BlueprintHeader } from './blueprint/BlueprintHeader';
import { ColumnsSection } from './blueprint/ColumnsSection';
import { ForeignKeysSection } from './blueprint/ForeignKeysSection';
import { IndexesSection } from './blueprint/IndexesSection';
import { PrimaryKeySection } from './blueprint/PrimaryKeySection';
import { TriggersSection } from './blueprint/TriggersSection';
import { useBlueprintApply } from './blueprint/useBlueprintApply';
import { useBlueprintSql } from './blueprint/useBlueprintSql';
import { useColumnDrafts, type BlueprintMode } from './blueprint/useColumnDrafts';
import { useForeignKeyDrafts } from './blueprint/useForeignKeyDrafts';
import { useIndexDrafts } from './blueprint/useIndexDrafts';
import { useIndexFragmentation } from './blueprint/useIndexFragmentation';
import { useTriggerDrafts } from './blueprint/useTriggerDrafts';

export type { BlueprintMode };

interface Props {
  connectionId: string;
  dialect: string;
  onClose: () => void;
  /** Existing table to edit; omit / null for create-new mode. */
  table: TableSchema | null;
  mode?: BlueprintMode;
}

/**
 * One-viewport vertical blueprint: columns (with dialect identity), composite PK,
 * FKs/triggers (edit), create / drop table with existence-safe SQL.
 *
 * State lives in one hook per section (`./blueprint/use*.ts`); this component
 * connects them and lays the sections out.
 */
export const TableBlueprintModal: React.FC<Props> = ({
  connectionId,
  table,
  dialect,
  onClose,
  mode: modeProp,
}) => {
  const mode: BlueprintMode = modeProp ?? (table ? 'edit' : 'create');
  const ensureSchema = useSqlEditorStore((s) => s.ensureSchema);
  const sessionPasswords = useSqlEditorStore((s) => s.sessionPasswords);
  const safeMode = useSqlEditorStore((s) => s.safeMode);
  const cachedTables = useSqlEditorStore((s) => s.schemaCache[connectionId]?.tables);
  const connectionSchema = useSyncStore(
    (s) => s.connections.find((c) => c.id === connectionId)?.schema?.trim() || ''
  );

  const liveTable =
    mode === 'edit' && table
      ? (cachedTables?.find(
          (t) => t.name === table.name && t.objectType === table.objectType
        ) ?? table)
      : null;

  const [createName, setCreateName] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Each section's hook starts over on the same three changes.
  useEffect(() => {
    if (mode !== 'create' && !liveTable) return;
    if (mode === 'create') setCreateName('');
    setError(null);
  }, [mode, liveTable, dialect]);

  const tableName = mode === 'create' ? createName.trim() : (liveTable?.name ?? '');
  const shared = { mode, liveTable, dialect };

  const columns = useColumnDrafts({ ...shared, setError });
  const { activeColumns } = columns;
  const fragmentation = useIndexFragmentation({
    ...shared,
    tableName,
    connectionId,
    connectionSchema,
    sessionPasswords,
  });
  const foreignKeys = useForeignKeyDrafts({ ...shared, tableName, cachedTables, setError });
  const triggers = useTriggerDrafts({ ...shared, tableName, setError });
  // Only one of the three add forms is open at a time.
  const indexes = useIndexDrafts({
    ...shared,
    tableName,
    activeColumns,
    setError,
    onEdit: () => {
      foreignKeys.close();
      triggers.close();
    },
  });

  const { statements, dropStatements, hasOps } = useBlueprintSql({
    ...shared,
    tableName,
    connectionSchema,
    columns,
    foreignKeys,
    indexes,
    triggers,
  });
  const apply = useBlueprintApply({
    connectionId,
    sessionPasswords,
    safeMode,
    ensureSchema,
    statements,
    dropStatements,
    hasOps,
    closeAfterApply: mode === 'create',
    onClose,
    setError,
  });

  const addIndex = () => {
    foreignKeys.close();
    triggers.close();
    indexes.openAdd();
  };
  const addForeignKey = () => {
    triggers.close();
    indexes.close();
    foreignKeys.open(activeColumns[0]?.name);
  };
  const addTrigger = () => {
    foreignKeys.close();
    indexes.close();
    triggers.open();
  };

  const identityHint = dialectIdentitySupport(dialect).hint;

  return createPortal(
    <>
      <div
        data-testid="table-blueprint-modal"
        className="modal-overlay modal-overlay-soft"
        onClick={onClose}
      >
        <div
          className="w-full max-w-3xl max-h-[90vh] flex flex-col rounded-2xl overflow-hidden border border-cyan-400/25 shadow-2xl shadow-cyan-950/30 bg-gradient-to-b from-slate-800 via-slate-800/95 to-slate-900"
          onClick={(e) => e.stopPropagation()}
        >
          <BlueprintHeader
            mode={mode}
            dialect={dialect}
            liveTable={liveTable}
            createName={createName}
            onCreateNameChange={setCreateName}
            toast={apply.toast}
            onClose={onClose}
          />

          <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-4">
            <ColumnsSection mode={mode} dialect={dialect} columns={columns} />
            <PrimaryKeySection columns={columns} />
            <IndexesSection
              mode={mode}
              dialect={dialect}
              tableName={tableName}
              connectionSchema={connectionSchema}
              liveTable={liveTable}
              indexes={indexes}
              fragmentation={fragmentation}
              activeColumns={activeColumns}
              onAddIndex={addIndex}
              onInsertDefrag={apply.insertDefragSql}
            />
            <ForeignKeysSection
              mode={mode}
              dialect={dialect}
              tableName={tableName}
              liveTable={liveTable}
              foreignKeys={foreignKeys}
              activeColumns={activeColumns}
              onAddForeignKey={addForeignKey}
            />
            <TriggersSection
              mode={mode}
              liveTable={liveTable}
              triggers={triggers}
              onAddTrigger={addTrigger}
            />

            {identityHint && <p className="text-[11px] text-slate-500">{identityHint}</p>}
          </div>

          <BlueprintFooter
            mode={mode}
            error={error}
            statements={statements}
            hasOps={hasOps}
            apply={apply}
            onClose={onClose}
          />
        </div>
      </div>

      {apply.confirmWrite && (
        <WriteConfirmDialog
          writeStatements={statements}
          credentialCount={1}
          dialects={[dialect]}
          onCancel={apply.cancelWrite}
          onConfirm={apply.confirmedWrite}
        />
      )}
      {apply.confirmDrop && (
        <WriteConfirmDialog
          writeStatements={dropStatements}
          credentialCount={1}
          dialects={[dialect]}
          onCancel={apply.cancelDrop}
          onConfirm={apply.confirmedDrop}
        />
      )}
    </>,
    document.body
  );
};
