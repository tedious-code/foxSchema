import { describe, expect, it } from 'vitest';
import {
  isCellDoneMessage,
  isCellQueryRequest,
  MAX_CELL_QUERY_TEXT_CHARS,
} from './code-cell-bridge.service';
import { MAX_STATEMENT_LENGTH } from './sql-execute.service';

describe('code-cell-bridge message guards', () => {
  it('accepts a minimal cell-query and optional Server Beam fields', () => {
    expect(
      isCellQueryRequest({
        type: 'cell-query',
        id: 1,
        text: 'SELECT 1',
        params: [],
        token: 'tok',
      })
    ).toBe(true);
    expect(
      isCellQueryRequest({
        type: 'cell-query',
        id: 2,
        text: 'SELECT 1',
        params: [1],
        token: 'tok',
        alias: 'source',
        viaOn: true,
      })
    ).toBe(true);
  });

  it('rejects malformed cell-query messages', () => {
    expect(isCellQueryRequest(null)).toBe(false);
    expect(isCellQueryRequest({ type: 'cell-done', result: [] })).toBe(false);
    expect(
      isCellQueryRequest({ type: 'cell-query', id: '1', text: 'SELECT 1', token: 'tok' })
    ).toBe(false);
    expect(isCellQueryRequest({ type: 'cell-query', id: 1, text: 1, token: 'tok' })).toBe(false);
    expect(
      isCellQueryRequest({ type: 'cell-query', id: 1, text: 'SELECT 1', token: 'tok', alias: 3 })
    ).toBe(false);
    expect(
      isCellQueryRequest({
        type: 'cell-query',
        id: 1,
        text: 'SELECT 1',
        token: 'tok',
        viaOn: 'yes',
      })
    ).toBe(false);
    // Missing / empty bridge token — forged parentPort posts must not validate.
    expect(isCellQueryRequest({ type: 'cell-query', id: 1, text: 'SELECT 1', params: [] })).toBe(
      false
    );
    expect(
      isCellQueryRequest({ type: 'cell-query', id: 1, text: 'SELECT 1', params: [], token: '' })
    ).toBe(false);
  });

  it('rejects a cell-query whose params are not an array', () => {
    // The child is untrusted: `params` reaches the driver as-is, so anything
    // but an array (a string, an object with a getter, nothing at all) is
    // refused before a connection is opened.
    for (const params of [undefined, 'x', { 0: 1, length: 1 }, 7, null]) {
      expect(
        isCellQueryRequest({ type: 'cell-query', id: 1, text: 'SELECT 1', params, token: 'tok' }),
        JSON.stringify(params)
      ).toBe(false);
    }
  });

  it('caps bridged statement text at the SQL editor\'s statement length', () => {
    expect(MAX_CELL_QUERY_TEXT_CHARS).toBe(MAX_STATEMENT_LENGTH);
  });

  it('accepts cell-done and rejects non-objects', () => {
    expect(isCellDoneMessage({ type: 'cell-done', result: [{ n: 1 }] })).toBe(true);
    expect(isCellDoneMessage({ type: 'cell-query', id: 1, text: 'x' })).toBe(false);
    expect(isCellDoneMessage(null)).toBe(false);
  });
});
