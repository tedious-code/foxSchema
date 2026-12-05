/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Server Configuration Inspector API client (POST /api/schema/server-config).
 */
import { api } from '@/shared/api/client';
import type { ConnectionRef } from '@/shared/api/schemaApi';

export const SERVER_CONFIG_CATEGORIES = [
  'Memory',
  'Connections',
  'WAL & Replication',
  'Security & TLS',
  'Autovacuum & Maintenance',
  'Logging & Audit',
  'Query & Planner',
  'Other',
] as const;

export type ServerConfigCategory = (typeof SERVER_CONFIG_CATEGORIES)[number];

export interface ServerConfigParameter {
  name: string;
  value: string;
  defaultValue: string | null;
  unit: string | null;
  category: ServerConfigCategory;
  source: string | null;
  description: string | null;
  nonDefault: boolean;
  pendingRestart: boolean;
  redacted: boolean;
}

export interface ServerConfigResponse {
  dialect: string;
  supported: boolean;
  available: boolean;
  hint?: string;
  parameters: ServerConfigParameter[];
}

export async function fetchServerConfig(
  ref: ConnectionRef,
  opts?: { signal?: AbortSignal },
): Promise<ServerConfigResponse> {
  return api.post<ServerConfigResponse>('/schema/server-config', ref, {
    signal: opts?.signal,
    noStore: true,
  });
}
