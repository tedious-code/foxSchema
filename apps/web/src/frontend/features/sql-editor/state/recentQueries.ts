/**
 * The SQL editor's recent queries, for the shell: Home and the command palette.
 *
 * The editor store owns and saves them, but it is a large module that only the
 * SQL editor needs, and the shell is on every first page. Until the editor
 * store loads, this reads the list from its saved snapshot; once it loads, it
 * keeps this copy in step. Opening a query or a connection loads the editor
 * store on the click.
 */
import { create } from 'zustand';
import { editorStorageKey, SQL_EDITOR_PERSIST_KEY } from '@/shared/lib/editorWorkspaceStorage';
import type { WorkflowSqlOrigin } from '@/shared/lib/sqlWorkflowBridge';
import type { RecentQuery } from './useSqlEditorStore';

export { SQL_EDITOR_PERSIST_KEY };

/** Where and in which shape the editor store saves itself (its `persist` options). */
export const SQL_EDITOR_PERSIST_VERSION = 9;

function savedRecentQueries(): RecentQuery[] {
  try {
    const raw = localStorage.getItem(editorStorageKey());
    const saved = raw ? (JSON.parse(raw) as { version?: number; state?: { recentQueries?: unknown } }) : null;
    // An older snapshot is migrated by the editor store when it loads.
    if (saved?.version !== SQL_EDITOR_PERSIST_VERSION) return [];
    const list = saved.state?.recentQueries;
    return Array.isArray(list) ? (list as RecentQuery[]) : [];
  } catch {
    return [];
  }
}

export const useRecentQueries = create<{ recentQueries: RecentQuery[] }>(() => ({
  recentQueries: savedRecentQueries(),
}));

const editorStore = async () => (await import('../state')).useSqlEditorStore.getState();

/** Reopen a recent query as a SQL editor tab. */
export async function openRecentQuery(id: string): Promise<void> {
  (await editorStore()).openRecentQuery(id);
}

/**
 * Point the active SQL editor tab at this saved connection, and only this one.
 * Adding it to the tab's destinations sent the next write to the databases
 * already checked as well, from a screen that never showed them.
 */
export async function selectEditorConnection(id: string): Promise<void> {
  (await editorStore()).selectOnlyConnection(id);
}

/**
 * Open a SQL script from another screen in a new editor tab, on `connectionId`
 * only. The reader's current tab keeps its SQL and its destinations.
 * When `origin` is provided, reuses an existing tab linked to the same
 * workflow step/trigger instead of creating duplicates.
 */
export async function openSqlInEditor(
  sql: string,
  connectionId?: string | null,
  origin?: WorkflowSqlOrigin,
): Promise<void> {
  (await editorStore()).openSqlInNewTab(sql, { connectionId, workflowOrigin: origin });
}
