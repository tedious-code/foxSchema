/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Calls to /api/drift. No business rules here.
 */
import { api } from '@/shared/api/client';
import type { DriftAlertDetail, DriftAlertSummary, DriftMonitor, DriftMonitorInput, DriftOverview } from '@foxschema/shared';

const monitorPath = (id: string, action = ''): string => `/drift/monitors/${encodeURIComponent(id)}${action}`;
const monitorOf = async (call: Promise<{ monitor: DriftMonitor }>): Promise<DriftMonitor> => (await call).monitor;

export const fetchDrift = (): Promise<DriftOverview> => api.get<DriftOverview>('/drift');

export const createMonitor = (input: DriftMonitorInput): Promise<DriftMonitor> =>
  monitorOf(api.post('/drift/monitors', input));
export const updateMonitor = (id: string, input: DriftMonitorInput): Promise<DriftMonitor> =>
  monitorOf(api.put(monitorPath(id), input));
export const setMonitorEnabled = (id: string, enabled: boolean): Promise<DriftMonitor> =>
  monitorOf(api.put(monitorPath(id, '/enabled'), { enabled }));
export const checkMonitor = (id: string): Promise<DriftMonitor> => monitorOf(api.post(monitorPath(id, '/check'), {}));
export const acceptMonitor = (id: string): Promise<DriftMonitor> => monitorOf(api.post(monitorPath(id, '/accept'), {}));
export async function deleteMonitor(id: string): Promise<void> {
  await api.delete(monitorPath(id));
}

export async function fetchAlerts(monitorId: string): Promise<DriftAlertSummary[]> {
  return (await api.get<{ alerts: DriftAlertSummary[] }>(monitorPath(monitorId, '/alerts'))).alerts;
}
export async function fetchAlert(id: string): Promise<DriftAlertDetail> {
  return (await api.get<{ alert: DriftAlertDetail }>(`/drift/alerts/${encodeURIComponent(id)}`)).alert;
}
