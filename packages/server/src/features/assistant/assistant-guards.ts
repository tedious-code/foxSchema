/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What stands between a person and the AI besides permission: how much a day,
 * how much at once, and a pause while an AI is down.
 *
 * The daily count comes from the activity record, so a restart does not reset
 * it. The rest is per process, like Fox's other limits.
 */
import { AiDown, AiError } from '@foxschema/ai';
import { ServiceError } from '../../platform/contracts/actor';
import type { WorkspaceScope } from '../../platform/http/scope';
import type { AssistantActivityStore } from './assistant-activity.store';
import type { AssistantSettingsStore } from './assistant-settings.service';

/** `@foxschema/ai` knows nothing of the server, so its errors become the API's here. */
export const asServiceError = (error: unknown): unknown =>
  error instanceof AiError ? new ServiceError(error.code, error.message, { retryAfterSec: error.retryAfterSec }) : error;

const AT_ONCE = { person: 2, all: 10, database: 2 };
/** Questions about something else before a person has to wait. */
export const OFF_TOPIC_MAX = 5;
export const OFF_TOPIC_MINUTES = 10;
const FAILURES_TO_OPEN = 3;
const PAUSE_MS = 30_000;
const LONGEST_PAUSE_MS = 10 * 60_000;

export class AssistantGuards {
  private readonly held = new Map<string, number>();
  private readonly providers = new Map<string, { failures: number; closedUntil: number; probing: boolean }>();

  constructor(
    private readonly deps: {
      activity: Pick<AssistantActivityStore, 'usage'>;
      settings: Pick<AssistantSettingsStore, 'limits'>;
    }
  ) {}

  /** Anything that makes an AI work, for one person. */
  async admit<T>(scope: WorkspaceScope, work: () => Promise<T>): Promise<T> {
    return this.hold(`person:${scope.userId}`, AT_ONCE.person, 'The AI is still working on your other messages.', () =>
      this.hold('all', AT_ONCE.all, 'Too many people are using the AI right now. Try again in a moment.', async () => {
        const [used, limits] = await Promise.all([this.deps.activity.usage(scope), this.deps.settings.limits()]);
        if (used.offTopic >= OFF_TOPIC_MAX) {
          throw new ServiceError('rate_limited', `The AI only helps with databases and SQL. Wait ${OFF_TOPIC_MINUTES} minutes, then ask about those.`);
        }
        if (used.mine >= limits.dailyPerPerson) {
          throw new ServiceError('rate_limited', `You have reached your AI limit of ${limits.dailyPerPerson} messages in 24 hours. An admin can change it.`);
        }
        if (used.all >= limits.dailyTotal) {
          throw new ServiceError('rate_limited', `Everyone together has reached the AI limit of ${limits.dailyTotal} messages in 24 hours. An admin can change it.`);
        }
        if (used.tokens >= limits.dailyTokens) {
          throw new ServiceError('rate_limited', 'Everyone together has used the AI tokens allowed in 24 hours. An admin can change the limit.');
        }
        return work();
      })
    );
  }

  /** Re-checked between tool rounds so one long chat cannot blow past the daily token cap. */
  async checkDailyTokens(scope: WorkspaceScope, pendingTokens = 0): Promise<void> {
    const [used, limits] = await Promise.all([this.deps.activity.usage(scope), this.deps.settings.limits()]);
    if (used.tokens + pendingTokens >= limits.dailyTokens) {
      throw new ServiceError('rate_limited', 'Everyone together has used the AI tokens allowed in 24 hours. An admin can change the limit.');
    }
  }

  /** Anything the AI feature makes one database do. */
  database<T>(target: string, work: () => Promise<T>): Promise<T> {
    return this.hold(`database:${target}`, AT_ONCE.database, 'This database is busy with other AI requests. Try again in a moment.', work);
  }

  /** A call to one AI. While it is down, answer at once instead of waiting it out. */
  async call<T>(provider: string, work: () => Promise<T>): Promise<T> {
    this.refuseWhileDown(provider);
    const state = this.providers.get(provider) ?? { failures: 0, closedUntil: 0, probing: false };
    this.providers.set(provider, state);
    // After a pause one call finds out; the others wait for its result.
    const probe = state.failures >= FAILURES_TO_OPEN;
    if (probe) state.probing = true;
    try {
      const result = await work();
      state.failures = 0;
      return result;
    } catch (error: unknown) {
      // Only an outage counts. A bad key, or a person pressing Stop, does not.
      if (error instanceof AiDown) {
        state.failures += 1;
        if (state.failures >= FAILURES_TO_OPEN) {
          const asked = (error.retryAfterSec ?? 0) * 1000;
          state.closedUntil = Date.now() + Math.min(Math.max(PAUSE_MS, asked), LONGEST_PAUSE_MS);
        }
      }
      throw asServiceError(error);
    } finally {
      if (probe) state.probing = false;
    }
  }

  /** Also asked before a message is counted: it would be spent for nothing. */
  refuseWhileDown(provider: string): void {
    const retryAfterSec = this.pausedFor(provider);
    if (!retryAfterSec) return;
    throw new ServiceError('unavailable', `${provider} is not answering, so Fox has paused it. Try again in ${retryAfterSec} seconds, or choose another AI.`, {
      retryAfterSec,
    });
  }

  /** Seconds until an AI that is down is tried again; 0 when it is not paused. */
  pausedFor(provider: string): number {
    const state = this.providers.get(provider);
    const wait = (state?.closedUntil ?? 0) - Date.now();
    return wait <= 0 && !state?.probing ? 0 : Math.max(1, Math.ceil(wait / 1000));
  }

  private async hold<T>(key: string, max: number, full: string, work: () => Promise<T>): Promise<T> {
    const now = this.held.get(key) ?? 0;
    if (now >= max) throw new ServiceError('rate_limited', full);
    this.held.set(key, now + 1);
    try {
      return await work();
    } finally {
      const left = this.held.get(key)! - 1;
      if (left > 0) this.held.set(key, left);
      else this.held.delete(key);
    }
  }
}
