/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { defaultDataComparePair } from './dataComparePair';

// Grid order is the saved-connection list's: newest first.
const grids = ['newest', 'older', 'oldest'];

describe('defaultDataComparePair', () => {
  it("uses Compare Schema's Source and Target", () => {
    expect(
      defaultDataComparePair(grids, { compareSourceId: 'oldest', compareTargetId: 'newest' })
    ).toEqual({ sourceId: 'oldest', destId: 'newest' });
  });

  it('takes the Source alone and the first other grid as Destination', () => {
    expect(defaultDataComparePair(grids, { compareSourceId: 'older' })).toEqual({
      sourceId: 'older',
      destId: 'newest',
    });
  });

  it('takes the Target alone as the Destination', () => {
    expect(defaultDataComparePair(grids, { compareTargetId: 'newest' })).toEqual({
      sourceId: 'older',
      destId: 'newest',
    });
  });

  it('falls back to the order the Destinations were ticked in', () => {
    expect(
      defaultDataComparePair(grids, {
        compareSourceId: 'not-a-grid',
        pickOrder: ['gone', 'oldest', 'older'],
      })
    ).toEqual({ sourceId: 'oldest', destId: 'older' });
  });

  it('keeps the grid order with no hint, and handles one or no grids', () => {
    expect(defaultDataComparePair(grids)).toEqual({ sourceId: 'newest', destId: 'older' });
    expect(defaultDataComparePair(['only'], { pickOrder: ['only'] })).toEqual({
      sourceId: 'only',
      destId: '',
    });
    expect(defaultDataComparePair([])).toBeNull();
  });
});
