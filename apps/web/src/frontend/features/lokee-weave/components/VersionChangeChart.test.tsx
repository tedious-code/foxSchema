/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { VersionChangeChart } from './VersionChangeChart';

describe('VersionChangeChart', () => {
  it('draws stacked bars from version + / ~ / − already on the DTO', () => {
    const { container } = render(
      <VersionChangeChart
        versions={[
          { id: 'v1', number: 1, added: 2, modified: 1, removed: 0, createdAt: '', rootHash: 'a' },
          { id: 'v2', number: 2, added: 0, modified: 3, removed: 1, createdAt: '', rootHash: 'b' },
        ]}
      />
    );
    expect(screen.getByTestId('lokee-change-chart')).toBeTruthy();
    expect(container.querySelectorAll('rect').length).toBeGreaterThanOrEqual(4);
  });

  // P2: the stack split a bar in thirds and wrote 12.333333333 into the DOM —
  // what an accessibility snapshot or a hover inspector shows. Every number in
  // the chart is a whole pixel, the segments still add up to the bar, and the
  // counts are said in words on hover.
  it('writes whole numbers only, and names the counts on hover', () => {
    const { container } = render(
      <VersionChangeChart
        versions={[
          { id: 'v1', number: 1, added: 1, modified: 1, removed: 1, createdAt: '', rootHash: 'a' },
          { id: 'v2', number: 2, added: 7, modified: 0, removed: 0, createdAt: '', rootHash: 'b' },
        ]}
      />
    );
    const rects = [...container.querySelectorAll('rect')];
    for (const r of rects) {
      for (const attr of ['x', 'y', 'width', 'height']) {
        expect(r.getAttribute(attr), `${attr}=${r.getAttribute(attr)}`).toMatch(/^-?\d+$/);
      }
    }
    // v1's three segments stack without a gap or overlap
    const v1Group = [...container.querySelectorAll('g')].find((g) => g.querySelector('title')?.textContent?.startsWith('v1:'))!;
    expect(v1Group.querySelector('title')?.textContent).toBe('v1: 1 added, 1 modified, 1 removed');
    const v1 = [...v1Group.querySelectorAll('rect')];
    expect(v1).toHaveLength(3);
    for (let i = 1; i < v1.length; i++) {
      expect(Number(v1[i].getAttribute('y'))).toBe(Number(v1[i - 1].getAttribute('y')) + Number(v1[i - 1].getAttribute('height')));
    }
  });
});
