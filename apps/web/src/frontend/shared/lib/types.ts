// Single source of truth for engine types: re-exported from @foxschema/sql,
// which is pure by construction (no Node built-ins, no deps), so the frontend
// bundle stays clean — no need to maintain a hand-kept duplicate here.
import type { DriverInfo } from '@foxschema/ui-shared';

export type {
  DbObjectType,
  DiffType,
  RoutineParameterMode,
  RoutineParameter,
  ColumnInfo,
  IndexInfo,
  ForeignKeyInfo,
  PrimaryKeyInfo,
  TriggerInfo,
  SequenceInfo,
  UserTypeInfo,
  TableSchema,
  ColumnDiff,
  IndexDiff,
  ForeignKeyDiff,
  TriggerDiff,
  TableDiff,
  SchemaCompareResult,
  MigrationStep,
  MigrationEvent,
  DriverInfo,
  SavedConnection,
} from '@foxschema/ui-shared';

/** `/driver/check`'s answer. `managed`: the drivers ship with the app, so none can be installed. */
export type DriverCheck = DriverInfo & { managed?: boolean };
