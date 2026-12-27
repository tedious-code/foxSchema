/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Fill `${{name}}` in a statement for Explain, from the same places a Run does:
 * the editor's variables for this connection, then App Secrets.
 */
import { resolveAppSecrets } from '@/shared/api/appSecretsApi';
import {
  prepareStatement,
  resolveVariablesForConnection,
  type SqlVariable,
} from '@/shared/lib/sql-variables';
import { mergeVaultSecretsIntoVariables } from './mergeVaultSecrets';

export async function fillVariablesForExplain(args: {
  statement: string;
  connectionId: string;
  variables: SqlVariable[];
  /** False for a role without `secrets.view`: asking would only be refused. */
  canReadSecrets: boolean;
}): Promise<{ sql: string } | { error: string }> {
  const { statement, connectionId, variables, canReadSecrets } = args;
  const fill = (vars: SqlVariable[]) =>
    prepareStatement(statement, resolveVariablesForConnection(vars, connectionId));

  let prepared = fill(variables);
  if (!prepared.ok && canReadSecrets) {
    // Only when something is missing, so most plans need no secrets request.
    const vault = await resolveAppSecrets().catch(() => null);
    if (vault) prepared = fill(mergeVaultSecretsIntoVariables(variables, vault.secrets));
  }
  return prepared.ok ? { sql: prepared.sql } : { error: prepared.error };
}
