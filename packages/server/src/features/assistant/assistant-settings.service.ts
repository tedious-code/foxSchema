/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The assistant's settings: whether it is on, which AIs it may ask with whose
 * keys, which model each mode uses, and the connections it may be asked about.
 *
 * A key is encrypted with the install key, never returned, and never sent to
 * another address than the one it was saved with. Everything belongs to the
 * install, except the allowed connections: those to their workspace.
 */
import { randomUUID } from 'node:crypto';
import { isModelName, parseBaseUrl, SERVICES, type AiTarget, type Price } from '@foxschema/ai';
import {
  ASSISTANT_DAILY_MAX,
  ASSISTANT_DAILY_PER_PERSON,
  ASSISTANT_DAILY_TOKENS,
  ASSISTANT_DAILY_TOKENS_MAX,
  ASSISTANT_DAILY_TOTAL,
  ASSISTANT_MODELS,
  ASSISTANT_PRICE_MAX,
  CLAUDE_PROVIDER,
  type AssistantKeyState,
  type AssistantModelChoice,
  type AssistantModes,
  type AssistantPrice,
  type AssistantProvider,
  type AssistantProviderInput,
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
  mayAskForRows?: boolean;
  workflowsMaySend?: boolean;
  dailyPerPerson?: number;
  dailyTotal?: number;
  dailyTokens?: number;
  modes?: Partial<AssistantModes>;
  /** Claude's key, encrypted. */
  apiKey?: string;
  others?: Array<AssistantProvider & { apiKey: string }>;
  /** By the model's name on record, so the usage of an AI since removed keeps its cost. */
  prices?: Record<string, Price>;
}

/** How the activity record names a model. */
const recordName = (m: { label: string; provider: string }): string => `${m.label} (${m.provider})`;

const MAX_OTHERS = 10;
const MODES = ['fast', 'save', 'deep'] as const;
const HAIKU = 'claude-haiku-5-5';

const invalid = (message: string): ServiceError => new ServiceError('invalid_input', message);

function readJson(value: string | undefined): unknown {
  try {
    return value ? JSON.parse(value) : undefined;
  } catch {
    return undefined;
  }
}

function parseKey(value: unknown): string {
  const key = typeof value === 'string' ? value.trim() : null;
  if (key === null || !/^[\x21-\x7e]{0,500}$/.test(key)) throw invalid('That does not look like an API key.');
  return key;
}

/** Where to ask, before anything is saved. */
export function parseTarget(body: unknown): Pick<AssistantProviderInput, 'baseUrl' | 'apiKey'> {
  const { baseUrl, apiKey } = (body ?? {}) as Record<string, unknown>;
  return { baseUrl: parseBaseUrl(baseUrl), apiKey: parseKey(apiKey ?? '') };
}

export function parseProviderInput(body: unknown): AssistantProviderInput {
  const { name, models } = (body ?? {}) as Record<string, unknown>;
  const label = typeof name === 'string' ? name.trim() : '';
  // People go by this name when they decide where their data goes.
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,39}$/u.test(label)) throw invalid('Give this AI a name of up to 40 letters, digits and spaces.');
  if (!Array.isArray(models) || models.length === 0 || models.length > 50 || models.some((m) => typeof m !== 'string' || !isModelName(m))) {
    throw invalid('Choose from 1 to 50 models.');
  }
  return { name: label, ...parseTarget(body), models: [...new Set(models as string[])] };
}

function parsePrices(value: unknown): Record<string, AssistantPrice | null> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalid('prices must be given by model.');
  const amount = (n: unknown): number => {
    if (typeof n !== 'number' || !(n >= 0 && n <= ASSISTANT_PRICE_MAX)) throw invalid(`A price must be from 0 to ${ASSISTANT_PRICE_MAX.toLocaleString('en-US')} dollars.`);
    return n;
  };
  return Object.fromEntries(
    Object.entries(value as Record<string, Partial<AssistantPrice> | null>).map(([id, price]) => [
      id,
      price && { input: amount(price.input), ...(price.cached === undefined ? {} : { cached: amount(price.cached) }), output: amount(price.output) },
    ])
  );
}

/** Checked input: only what the caller sent, each part of the right kind. */
export function parseSettingsInput(body: unknown): AssistantSettingsInput {
  const { enabled, apiKey, model, modes, mayAskForRows, workflowsMaySend, dailyPerPerson, dailyTotal, dailyTokens, prices, connectionIds } = (body ?? {}) as Record<string, unknown>;
  if (enabled !== undefined && typeof enabled !== 'boolean') throw invalid('enabled must be true or false.');
  if (mayAskForRows !== undefined && typeof mayAskForRows !== 'boolean') throw invalid('mayAskForRows must be true or false.');
  if (workflowsMaySend !== undefined && typeof workflowsMaySend !== 'boolean') throw invalid('workflowsMaySend must be true or false.');
  if (model !== undefined && typeof model !== 'string') throw invalid('Choose one of the listed models.');
  const chosen = (modes ?? {}) as Record<string, unknown>;
  if (typeof chosen !== 'object' || Object.entries(chosen).some(([k, v]) => !MODES.includes(k as 'fast') || typeof v !== 'string')) {
    throw invalid('Choose one of the listed models for each mode.');
  }
  const key = apiKey === undefined ? undefined : parseKey(apiKey);
  const limits = [
    [dailyPerPerson, ASSISTANT_DAILY_MAX],
    [dailyTotal, ASSISTANT_DAILY_MAX],
    [dailyTokens, ASSISTANT_DAILY_TOKENS_MAX],
  ] as const;
  for (const [limit, max] of limits) {
    if (limit !== undefined && (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > max)) {
      throw invalid(`This limit must be a whole number from 1 to ${max.toLocaleString('en-US')}.`);
    }
  }
  if (connectionIds !== undefined && (!Array.isArray(connectionIds) || connectionIds.some((id) => typeof id !== 'string'))) {
    throw invalid('connectionIds must be a list of connections.');
  }
  return {
    ...(enabled === undefined ? {} : { enabled }),
    ...(model === undefined ? {} : { model: model as string }),
    ...(mayAskForRows === undefined ? {} : { mayAskForRows }),
    ...(workflowsMaySend === undefined ? {} : { workflowsMaySend }),
    ...(dailyPerPerson === undefined ? {} : { dailyPerPerson: dailyPerPerson as number }),
    ...(dailyTotal === undefined ? {} : { dailyTotal: dailyTotal as number }),
    ...(dailyTokens === undefined ? {} : { dailyTokens: dailyTokens as number }),
    ...(modes === undefined ? {} : { modes: chosen as Partial<AssistantModes> }),
    ...(prices === undefined ? {} : { prices: parsePrices(prices) }),
    ...(key === undefined ? {} : { apiKey: key }),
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

  private decrypt(stored: string | undefined): string | null {
    if (stored === undefined) return null;
    try {
      return stored === '' ? '' : decryptSecret(stored);
    } catch {
      return null; // encrypted under another install's key
    }
  }

  private others(config: StoredConfig): Array<Omit<AssistantProvider, 'key'> & { key: string }> {
    return (config.others ?? []).flatMap(({ id, name, baseUrl, models, apiKey }) => {
      const key = this.decrypt(apiKey);
      return key === null ? [] : [{ id, name, baseUrl, models, key }];
    });
  }

  private keyState(stored: string | undefined): AssistantKeyState {
    if (!stored) return 'none';
    return this.decrypt(stored) === null ? 'unreadable' : 'saved';
  }

  private models(config: StoredConfig): AssistantModelChoice[] {
    const claude = this.decrypt(config.apiKey) ? ASSISTANT_MODELS.map(({ id, label }) => ({ id, label, provider: CLAUDE_PROVIDER })) : [];
    return [...claude, ...this.others(config).flatMap((o) => o.models.map((m) => ({ id: `${o.id}/${m}`, label: m, provider: o.name })))];
  }

  /** The model behind each mode. One that is gone falls back to the standard one. */
  private modes(config: StoredConfig, models: AssistantModelChoice[]): AssistantModes & { standard: string } {
    const known = (id: string | undefined) => models.some((m) => m.id === id);
    const standard = known(config.model) ? config.model! : (models[0]?.id ?? ASSISTANT_MODELS[0]!.id);
    const low = known(HAIKU) ? HAIKU : standard;
    const { fast = low, save = low, deep = standard } = config.modes ?? {};
    const or = (id: string) => (known(id) ? id : standard);
    return { fast: or(fast), save: or(save), deep: or(deep), standard };
  }

  async limits(): Promise<Pick<AssistantSettings, 'dailyPerPerson' | 'dailyTotal' | 'dailyTokens'>> {
    const {
      dailyPerPerson = ASSISTANT_DAILY_PER_PERSON,
      dailyTotal = ASSISTANT_DAILY_TOTAL,
      dailyTokens = ASSISTANT_DAILY_TOKENS,
    } = await this.config();
    return { dailyPerPerson, dailyTotal, dailyTokens };
  }

  async read(scope: WorkspaceScope): Promise<Omit<AssistantSettings, 'usedToday' | 'tokensToday'>> {
    const [config, limits, allowed, connections] = await Promise.all([
      this.config(),
      this.limits(),
      this.allowed(scope),
      this.connections.list(scope),
    ]);
    const models = this.models(config);
    const { standard, ...modes } = this.modes(config, models);
    const prices = this.pricesOf(config);
    return {
      enabled: config.enabled === true,
      hasKey: !!this.decrypt(config.apiKey),
      model: standard,
      modes,
      models,
      claude: { key: this.keyState(config.apiKey) },
      others: (config.others ?? []).map(({ id, name, baseUrl, models: chosen, apiKey }) => ({ id, name, baseUrl, models: chosen, key: this.keyState(apiKey) })),
      services: SERVICES.map(({ name, baseUrl, keyPage }) => ({ name, baseUrl, ...(keyPage ? { keyPage } : {}) })),
      prices: Object.fromEntries(models.flatMap((m) => (prices.has(recordName(m)) ? [[m.id, prices.get(recordName(m))!]] : []))),
      mayAskForRows: config.mayAskForRows === true,
      workflowsMaySend: config.workflowsMaySend === true,
      ...limits,
      connections: connections
        .filter((c) => hasSqlDialect(c.dialect))
        .map((c) => ({ id: c.id, name: c.name, dialect: c.dialect, allowed: allowed.has(c.id) })),
    };
  }

  async write(scope: WorkspaceScope, input: AssistantSettingsInput): Promise<void> {
    const { apiKey, connectionIds, modes, prices, ...plain } = input;
    const config = await this.config();
    const next: StoredConfig = {
      ...config,
      ...plain,
      ...(modes ? { modes: { ...config.modes, ...modes } } : {}),
      ...(apiKey ? { apiKey: encryptSecret(apiKey) } : {}),
    };
    if (apiKey === '') delete next.apiKey;
    const models = this.models(next);
    if (input.enabled && models.length === 0) throw invalid('Add an API key before turning the assistant on.');
    if ([input.model, ...Object.values(modes ?? {})].some((id) => id !== undefined && !models.some((m) => m.id === id))) {
      throw invalid('Choose one of the listed models.');
    }
    if (prices) {
      const kept = this.pricesOf(config);
      for (const [id, price] of Object.entries(prices)) {
        const model = models.find((m) => m.id === id);
        if (!model) throw invalid('Set a price for one of the listed models.');
        if (price) kept.set(recordName(model), price);
        else kept.delete(recordName(model));
      }
      next.prices = Object.fromEntries(kept);
    }
    if (connectionIds) {
      const mine = new Set((await this.connections.list(scope)).map((c) => c.id));
      if (connectionIds.some((id) => !mine.has(id))) throw new ServiceError('not_found', 'One of these connections is not in this workspace.');
      await this.settings.set(connectionsKey(scope.workspaceId), JSON.stringify(connectionIds));
    }
    await this.save(next);
  }

  async addProvider({ apiKey, ...provider }: AssistantProviderInput): Promise<void> {
    const config = await this.config();
    const others = config.others ?? [];
    if (others.length >= MAX_OTHERS) throw invalid(`At most ${MAX_OTHERS} AIs can be added.`);
    if ([CLAUDE_PROVIDER, ...others.map((o) => o.name)].some((n) => n.toLowerCase() === provider.name.toLowerCase())) {
      throw invalid('There is already an AI with this name.');
    }
    await this.save({ ...config, others: [...others, { ...provider, id: randomUUID().slice(0, 8), apiKey: apiKey && encryptSecret(apiKey) }] });
  }

  async removeProvider(id: string): Promise<void> {
    const config = await this.config();
    const others = config.others ?? [];
    if (!others.some((o) => o.id === id)) throw new ServiceError('not_found', 'This AI was already removed.');
    await this.save({ ...config, others: others.filter((o) => o.id !== id) });
  }

  /** Nothing works without an AI, so removing the last one turns the assistant off. */
  private async save(config: StoredConfig): Promise<void> {
    await this.settings.set(CONFIG_KEY, JSON.stringify(this.models(config).length === 0 ? { ...config, enabled: false } : config));
  }

  private pricesOf(config: StoredConfig): Map<string, Price> {
    return new Map(Object.entries(config.prices ?? {}));
  }

  async prices(): Promise<Map<string, Price>> {
    return this.pricesOf(await this.config());
  }

  async status(scope: WorkspaceScope): Promise<AssistantStatus> {
    const config = await this.config();
    const models = this.models(config);
    const modes = this.modes(config, models);
    if (config.enabled !== true || models.length === 0) return { enabled: false, connectionIds: [], models: [], modes };
    return { enabled: true, connectionIds: [...(await this.allowed(scope))], models, modes };
  }

  async mayAskForRows(): Promise<boolean> {
    return (await this.config()).mayAskForRows === true;
  }

  async workflowsMaySend(): Promise<boolean> {
    return (await this.config()).workflowsMaySend === true;
  }

  /** Where a model is asked, and with which key. */
  async access(id: string): Promise<AiTarget & { model: string; label: string }> {
    const config = await this.config();
    const found = this.models(config).find((m) => m.id === id);
    if (!found) throw new ServiceError('conflict', 'This AI model is no longer available. Choose another one.');
    const { label, provider } = found;
    if (provider === CLAUDE_PROVIDER) return { adapter: 'anthropic', provider, label, model: id, apiKey: this.decrypt(config.apiKey)! };
    const other = this.others(config).find((o) => id.startsWith(`${o.id}/`))!;
    return { adapter: 'openai', provider, label, model: label, baseUrl: other.baseUrl, apiKey: other.key };
  }

  /** One AI and the models chosen for it, whether or not the assistant is on. Without an id it is Claude. */
  async provider(id?: string): Promise<{ target: AiTarget; models: string[] }> {
    const config = await this.config();
    if (id === undefined) {
      const apiKey = this.decrypt(config.apiKey);
      if (!apiKey) throw invalid('There is no API key yet.');
      return { target: { adapter: 'anthropic', provider: CLAUDE_PROVIDER, apiKey }, models: ASSISTANT_MODELS.map((m) => m.id) };
    }
    const other = config.others?.find((o) => o.id === id);
    if (!other) throw new ServiceError('not_found', 'This AI was already removed.');
    const apiKey = this.decrypt(other.apiKey);
    if (apiKey === null) throw invalid('Fox cannot read the key of this AI. Remove the AI and add it again.');
    return { target: { adapter: 'openai', provider: other.name, baseUrl: other.baseUrl, apiKey }, models: other.models };
  }
}
