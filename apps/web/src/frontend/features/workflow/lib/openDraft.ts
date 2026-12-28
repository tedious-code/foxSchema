/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Hand the designer a workflow drafted elsewhere. It is not saved, and no
 * workspace connection is granted to workflows until the person saves or runs
 * the workflow in the designer.
 */
export async function openWorkflowDraft(
  document: Record<string, unknown>,
  connections: ReadonlyArray<{ id: string; name: string }>,
): Promise<void> {
  const { useWorkflowUiStore } = await import('../store/workflowUiStore');
  useWorkflowUiStore.getState().setIncomingDraft(document, connections);
}
