/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What went wrong with an AI, in words a person can act on. Never quotes the
 * key, the question or what the AI's server said.
 */
export type AiErrorCode = 'invalid_input' | 'payload_too_large' | 'timeout' | 'unavailable';

export class AiError extends Error {
  readonly code: AiErrorCode;
  readonly retryAfterSec?: number;

  constructor(code: AiErrorCode, message: string, options?: { retryAfterSec?: number }) {
    super(message);
    this.name = 'AiError';
    this.code = code;
    this.retryAfterSec = options?.retryAfterSec;
  }
}

/** It did not answer or has no room: worth pausing for, unlike a bad key. */
export class AiDown extends AiError {}
