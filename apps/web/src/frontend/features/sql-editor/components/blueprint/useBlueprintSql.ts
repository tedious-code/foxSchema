/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The statements the table blueprint's pending changes amount to.
 */
import { useMemo } from 'react';
import type { TableSchema } from '@/shared/lib/types';
import {
  appendFkTriggerSql,
  dialectFkConstraintSupport,
  generateCreateTableSql,
  generateDropTableSql,
  generateTableBlueprintSql,
} from '../../lib/tableBlueprintSql';
import type { BlueprintMode, ColumnDrafts } from './useColumnDrafts';
import type { ForeignKeyDrafts } from './useForeignKeyDrafts';
import type { IndexDrafts } from './useIndexDrafts';
import type { TriggerDrafts } from './useTriggerDrafts';

interface Options {
  mode: BlueprintMode;
  liveTable: TableSchema | null;
  dialect: string;
  tableName: string;
  connectionSchema: string;
  columns: ColumnDrafts;
  foreignKeys: ForeignKeyDrafts;
  indexes: IndexDrafts;
  triggers: TriggerDrafts;
}

export function useBlueprintSql({
  mode,
  liveTable,
  dialect,
  tableName,
  connectionSchema,
  columns,
  foreignKeys,
  indexes,
  triggers,
}: Options) {
  const { activeColumns, columnOps, originalPk, draftPk } = columns;
  const { pending: pendingFks, droppedNames: droppedFkNames } = foreignKeys;
  const { pending: pendingIndexes, droppedNames: droppedIndexNames } = indexes;
  const { pending: pendingTriggers, droppedNames: droppedTriggerNames } = triggers;

  const statements = useMemo(() => {
    const fkSupport = dialectFkConstraintSupport(dialect);
    // SQLite (and similar): fold FKs into CREATE TABLE; everyone else uses ALTER ADD after.
    const inlineOnCreate = mode === 'create' && !fkSupport.alterAdd && fkSupport.createInline;
    const base =
      mode === 'create'
        ? generateCreateTableSql(
            tableName,
            activeColumns,
            draftPk,
            dialect,
            undefined,
            inlineOnCreate ? pendingFks : undefined,
            connectionSchema
          )
        : generateTableBlueprintSql({
            tableName,
            dialect,
            columnOps,
            previousPk: originalPk,
            nextPk: draftPk.filter((n) => activeColumns.some((c) => c.name === n)),
            pkName: liveTable?.primaryKey?.name,
            schema: connectionSchema,
          });
    return appendFkTriggerSql(base, {
      tableName,
      dialect,
      schema: connectionSchema,
      addFks: inlineOnCreate ? [] : pendingFks,
      dropFkNames: [...droppedFkNames],
      addTriggers: pendingTriggers,
      dropTriggerNames: [...droppedTriggerNames],
      addIndexes: pendingIndexes,
      dropIndexes: [...droppedIndexNames].map((n) => {
        const live = (liveTable?.indices ?? []).find((i) => i.name === n);
        return { name: n, constraint: live?.constraint };
      }),
    });
  }, [
    mode,
    tableName,
    activeColumns,
    draftPk,
    dialect,
    columnOps,
    originalPk,
    liveTable?.primaryKey?.name,
    liveTable?.indices,
    pendingFks,
    droppedFkNames,
    pendingTriggers,
    droppedTriggerNames,
    pendingIndexes,
    droppedIndexNames,
    connectionSchema,
  ]);

  const dropStatements = useMemo(
    () =>
      mode === 'edit' && tableName
        ? generateDropTableSql(tableName, dialect, connectionSchema)
        : [],
    [mode, tableName, dialect, connectionSchema]
  );

  const hasOps =
    mode === 'create'
      ? !!tableName &&
        activeColumns.length > 0 &&
        (statements.length > 0 ||
          pendingFks.length > 0 ||
          pendingIndexes.length > 0 ||
          pendingTriggers.length > 0)
      : statements.length > 0;

  return { statements, dropStatements, hasOps };
}
