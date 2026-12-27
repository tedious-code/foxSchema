/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * What tokens cost, by the prices an admin typed in. An estimate: the bill is
 * the AI company's.
 */
import type { Tokens } from '../core/types';

/** For a million tokens. */
export interface Price {
  input: number;
  /** For the part read from the AI's cache; the full input price when left out. */
  cached?: number;
  output: number;
}

export const costOf = ({ input, cached, output }: Tokens, price: Price): number =>
  ((input - cached) * price.input + cached * (price.cached ?? price.input) + output * price.output) / 1_000_000;
