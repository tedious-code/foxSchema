/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 * The SQL editor feature: running statements, code cells, data grid edits.
 */
import type { ConnectionOptions } from '@foxschema/db';
import type { ServerFeatureModule } from '../../platform/feature-module';
import { createEditorRoutes } from './editor.routes';
import { killCodeCellSandboxes } from './code-cell-sandbox.service';
import { isRunnableStatement, MAX_STATEMENTS, MAX_STATEMENT_LENGTH } from './sql-execute.service';
import { EditorSessionRegistry } from './editor-session.service';

/** The process's pinned editor sessions (editor-session.service). */
const editorSessions = new EditorSessionRegistry();

export { MAX_STATEMENT_LENGTH } from './sql-execute.service';
/** One read for a caller that must never write (the AI assistant). */
export { databaseKeepsReadOnly, runAgentQuery } from './agent-query.service';

export const sqlEditorFeature: ServerFeatureModule = {
  id: 'sql-editor',
  mounts: [
    {
      prefix: '/api',
      access: 'user',
      rateLimited: true,
      routes: (ctx) =>
        createEditorRoutes({
          resolveRef: ctx.resolver.resolveRef,
          MAX_STATEMENTS,
          MAX_STATEMENT_LENGTH,
          isRunnableStatement,
          testConnection: (dialect, option) => ctx.connectionModule.testConnection(dialect, option as ConnectionOptions),
          sqlActivity: ctx.sqlActivity,
          editorSessions,
        }),
    },
  ],
  // On close, before the server stops taking connections: a code-cell run
  // still in progress would otherwise hold its request (and the close) open
  // until its deadline. Its request is answered with the kill.
  registerFastify: (app) => {
    app.addHook('preClose', async () => {
      killCodeCellSandboxes();
      // Roll back and close every pinned editor session, so no transaction
      // outlives the server holding locks.
      await editorSessions.closeAll();
    });
  },
};
