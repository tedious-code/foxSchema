/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Hand the designer a workflow drafted elsewhere. It is not saved: the designer
 * shows it with unsaved changes, and asks first when there are others.
 */
export async function openWorkflowDraft(
  document: Record<string, unknown>,
  connections: ReadonlyArray<{ id: string; name: string }>,
): Promise<void> {
  const [{ workflowConnections }, { invalidateEngineQueries }, { useWorkflowUiStore }, { toast }] = await Promise.all([
    import('../api/workflowApi'),
    import('../api/engineQueries'),
    import('../store/workflowUiStore'),
    import('./notify'),
  ]);
  // The same link the person makes by picking a connection in a step.
  const linked = await Promise.allSettled(connections.map((c) => workflowConnections.grant(c.id)));
  invalidateEngineQueries('credentials');
  const missing = connections.filter((_, i) => linked[i]!.status === 'rejected');
  if (missing.length > 0) {
    const why = linked.find((r) => r.status === 'rejected')!.reason as Error;
    toast.error(`Workflows may not use ${missing.map((c) => c.name).join(', ')} yet`, {
      description: `${why.message} Pick the connection again in the step before you run it.`,
    });
  }
  useWorkflowUiStore.getState().setIncomingDraft(document);
}
