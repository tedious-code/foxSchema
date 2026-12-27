/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { connectionOfRun } from './runConnection';

const c = (id: string, over: object = {}) => ({ id, dialect: 'postgres', host: 'db.local', database: 'shop', port: 5432, ...over });
const run = { dialect: 'postgres', host: 'DB.local', database: 'shop' };

describe('connectionOfRun', () => {
  it('finds the connection by its address', () => {
    expect(connectionOfRun(run, [c('a', { host: 'other' }), c('b'), c('d', { dialect: 'mysql' })])?.id).toBe('b');
    expect(connectionOfRun(run, [c('b', { database: 'Shop' })])).toBeNull();
    expect(connectionOfRun(run, [])).toBeNull();
  });
  it('gives none when two servers fit, as a run does not keep its port', () => {
    expect(connectionOfRun(run, [c('a'), c('b', { port: 5433 })])).toBeNull();
    expect(connectionOfRun(run, [c('a'), c('b')])?.id).toBe('a');
  });
});
