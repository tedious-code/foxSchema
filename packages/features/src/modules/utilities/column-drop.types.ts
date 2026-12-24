/**
 * Fox Schema (@foxschema/sql)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Types for Drop Column: the catalog scan that finds what depends on a
 * column, and the plan made from it. The scan runs on the server, one read-only
 * query at a time; the plan is made in the browser from what it found.
 */
import type { ColumnChangeStep, ColumnReferenceLine } from './column-change.types.js';

export type ColumnDropObjectKind =
  | 'primary-key'
  | 'unique'
  | 'check'
  | 'default'
  | 'foreign-key'
  /** A foreign key that points AT the column, from this table or another. */
  | 'inbound-foreign-key'
  | 'index'
  | 'generated-column'
  | 'sequence'
  | 'statistics'
  | 'view'
  | 'materialized-view'
  | 'trigger'
  | 'function'
  | 'procedure'
  | 'event'
  | 'policy'
  | 'other';

/** One thing the scan found, with the SQL that removes it and puts it back. */
export interface ColumnDropObject {
  kind: ColumnDropObjectKind;
  name: string;
  schema?: string;
  /** The table it sits on, when that is not the table being changed. */
  table?: string;
  /** True: the catalog records the dependency. False: Fox read a definition's text. */
  certain: boolean;
  /** The columns it covers, in order. For a check, every column its rule names. */
  columns?: string[];
  /** Index only: columns carried but not indexed (INCLUDE). */
  include?: string[];
  unique?: boolean;
  /** Index only: it has a WHERE. */
  partial?: boolean;
  /** Index only: a key is an expression. */
  expression?: boolean;
  /** It goes with the column: there is no statement to write. */
  implicit?: boolean;
  /** Removes it. A clause of one ALTER TABLE when the scan's `style` is 'one-alter'. */
  dropSql?: string;
  /** Puts it back as it was, for the rollback. */
  createSql?: string;
  /** Index only: creates it again without the column. */
  rebuildSql?: string;
  /** Why this engine cannot take it off as part of the drop. Always blocks. */
  refuse?: string;
  /** Extra context for the reader ("runs from trigger orders_audit"). */
  detail?: string;
  /** Text matches only: the lines that name the column, and the whole text. */
  references?: ColumnReferenceLine[];
  definition?: string;
}

export interface ColumnDropScan {
  dialect: string;
  schema: string;
  table: string;
  column: { name: string; type: string; nullable: boolean };
  objects: ColumnDropObject[];
  /** What Fox tried to read here and could not. Never empty-and-silent: a failed query lands here. */
  gaps: string[];
  /** What no scan of this engine can see. */
  limits: string[];
  /** Why the column cannot be dropped at all by this tool (a partitioned table, the only column). */
  refuse?: string;
  /**
   * 'statements': each `dropSql` is a statement, run in one transaction.
   * 'one-alter': each is a clause, joined into one ALTER TABLE, because the
   * engine commits DDL as it runs and only a single statement is all-or-nothing.
   */
  style: 'statements' | 'one-alter';
  /** The table, quoted and qualified. */
  target: string;
  dropColumnSql: string;
  /** Adds the column back, for the rollback. */
  addColumnSql: string[];
}

export interface ColumnDropTarget {
  schema: string;
  table: string;
  column: string;
}

export interface ColumnDropQuery {
  id: string;
  /** What the query reads, for the message when it fails: "Triggers could not be read: …". */
  label: string;
  sql: string;
  params: unknown[];
}

export type ColumnDropRow = Record<string, unknown>;
export type ColumnDropQueryResult = { rows: ColumnDropRow[] } | { error: string };

export interface ColumnDropDialect {
  queries(target: ColumnDropTarget): ColumnDropQuery[];
  /** Turns the answers into a scan. Throws with a reason when the column itself could not be read. */
  read(target: ColumnDropTarget, results: Record<string, ColumnDropQueryResult>): Omit<ColumnDropScan, 'dialect'>;
}

/**
 * - drop: removed first, or goes with the column.
 * - rebuild: an index taken off and created again without the column.
 * - block: needs a decision only a person can make; no script until it is gone.
 * - review: a text match. It may or may not use the column.
 */
export type ColumnDropAction = 'drop' | 'rebuild' | 'block' | 'review';

export interface ColumnDropItem extends ColumnDropObject {
  action: ColumnDropAction;
  /** What happens to it, or what has to happen first, in a sentence. */
  effect: string;
}

interface ColumnDropFindings {
  items: ColumnDropItem[];
  gaps: string[];
  limits: string[];
}

export type ColumnDropPlan =
  | (ColumnDropFindings & {
      ok: true;
      steps: ColumnChangeStep[];
      /** The steps as one script, all-or-nothing on its own. */
      script: string;
      /** The steps run as one transaction. */
      transaction: boolean;
      warnings: string[];
      /** There are text matches a person has to read before running. */
      needsReview: boolean;
      /** Puts the structure back. Never the data. */
      rollback: string;
    })
  | (ColumnDropFindings & { ok: false; error: string });
