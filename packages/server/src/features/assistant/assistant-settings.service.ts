/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The assistant's settings: whether it is on, whose key it uses, which model,
 * and the connections it may be asked about.
 *
 * The key is encrypted with the install key and never returned. On, key and
 * model belong to the install; the allowed connections to their workspace.
 */
import {
  ASSISTANT_MODELS,
  type AssistantSettings,
  type AssistantSettingsInput,
  type AssistantStatus,
} from '@foxschema/shared';
import { hasSqlDialect } from '@foxschema/sql';
import type { ConnectionStore } from '../../platform/connections/connection-store.service';
import { ServiceError } from '../../platform/contracts/actor';
import { decryptSecret, encryptSecret } from '../../platform/crypto/crypto';
import type { WorkspaceScope } from '../../platform/http/scope';
import { AppSettingsStore } from '../../platform/settings/app-settings.service';

const CONFIG_KEY = 'assistant.config';
const connectionsKey = (workspaceId: string): string => `assistant.connections.${workspaceId}`;

interface StoredConfig {
  enabled?: boolean;
  model?: string;
  /** Encrypted. */
  apiKey?: string;
}

const invalid = (message: string): ServiceError => new ServiceError('invalid_input', message);

function readJson(value: string | undefined): unknown {
  try {
    return value ? JSON.parse(value) : undefined;
  } catch {
    return undefined;
  }
}

/** Checked input: only what the caller sent, each part of the right kind. */
export function parseSettingsInput(body: unknown): AssistantSettingsInput {
  const { enabled, apiKey, model, connectionIds } = (body ?? {}) as Record<string, unknown>;
  if (enabled !== undefined && typeof enabled !== 'boolean') throw invalid('enabled must be true or false.');
  if (model !== undefined && !ASSISTANT_MODELS.some((m) => m.id === model)) throw invalid('Choose one of the listed models.');
  if (apiKey !== undefined && (typeof apiKey !== 'string' || !/^[\x21-\x7e]{0,500}$/.test(apiKey.trim()))) {
    throw invalid('That does not look like an API key.');
  }
  if (connectionIds !== undefined && (!Array.isArray(connectionIds) || connectionIds.some((id) => typeof id !== 'string'))) {
    throw invalid('connectionIds must be a list of connections.');
  }
  return {
    ...(enabled === undefined ? {} : { enabled }),
    ...(model === undefined ? {} : { model: model as string }),
    ...(apiKey === undefined ? {} : { apiKey: apiKey.trim() }),
    ...(connectionIds === undefined ? {} : { connectionIds: [...new Set(connectionIds as string[])] }),
  };
}

export class AssistantSettingsStore {
  constructor(
    private readonly connections: Pick<ConnectionStore, 'list'>,
    private readonly settings = new AppSettingsStore()
  ) {}

  private async config(): Promise<StoredConfig> {
    return (readJson(await this.settings.get(CONFIG_KEY)) as StoredConfig | undefined) ?? {};
  }

  private async allowed(scope: WorkspaceScope): Promise<Set<string>> {
    const ids = readJson(await this.settings.get(connectionsKey(scope.workspaceId)));
    return new Set(Array.isArray(ids) ? (ids as string[]) : []);
  }

  private key(config: StoredConfig): string | null {
    if (!config.apiKey) return null;
    try {
      return decryptSecret(config.apiKey);
    } catch {
      return null; // encrypted under another install's key
    }
  }

  private model(config: StoredConfig): string {
    return ASSISTANT_MODELS.some((m) => m.id === config.model) ? config.model! : ASSISTANT_MODELS[0]!.id;
  }

  async read(scope: WorkspaceScope): Promise<AssistantSettings> {
    const [config, allowed, connections] = await Promise.all([this.config(), this.allowed(scope), this.connections.list(scope)]);
    return {
      enabled: config.enabled === true,
      hasKey: this.key(config) !== null,
      model: this.model(config),
      connections: connections
        .filter((c) => hasSqlDialect(c.dialect))
        .map((c) => ({ id: c.id, name: c.name, dialect: c.dialect, allowed: allowed.has(c.id) })),
    };
  }

  async write(scope: WorkspaceScope, input: AssistantSettingsInput): Promise<void> {
    const config = await this.config();
    const next: StoredConfig = {
      ...config,
      ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
      ...(input.model === undefined ? {} : { model: input.model }),
      ...(input.apiKey ? { apiKey: encryptSecret(input.apiKey) } : {}),
    };
    if (input.apiKey === '') delete next.apiKey;
    if (input.enabled && !this.key(next)) throw invalid('Add an API key before turning the assistant on.');
    if (input.connectionIds) {
      const mine = new Set((await this.connections.list(scope)).map((c) => c.id));
      if (input.connectionIds.some((id) => !mine.has(id))) throw new ServiceError('not_found', 'One of these connections is not in this workspace.');
      await this.settings.set(connectionsKey(scope.workspaceId), JSON.stringify(input.connectionIds));
    }
    // Nothing works without a key, so removing it turns the assistant off.
    if (!next.apiKey) next.enabled = false;
    await this.settings.set(CONFIG_KEY, JSON.stringify(next));
  }

  async status(scope: WorkspaceScope): Promise<AssistantStatus> {
    const config = await this.config();
    if (config.enabled !== true || !this.key(config)) return { enabled: false, connectionIds: [] };
    return { enabled: true, connectionIds: [...(await this.allowed(scope))] };
  }

  /** The key and model to ask with, on or off: the admin tests before turning it on. */
  async access(): Promise<{ apiKey: string; model: string }> {
    const config = await this.config();
    const apiKey = this.key(config);
    if (!apiKey) throw invalid('There is no API key yet.');
    return { apiKey, model: this.model(config) };
  }
}
