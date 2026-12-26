/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { buildFeedbackMailto, MAX_MAILTO_URL } from './feedbackEmail';

describe('buildFeedbackMailto', () => {
  it('shortens a long description to a link mail apps accept, never through a character, and keeps the details', () => {
    for (const unit of ['x', 'é', '🦊']) {
      const { url, shortened } = buildFeedbackMailto({
        kind: 'bug',
        title: 'Long',
        description: unit.repeat(5_000),
        diagnostics: { version: '1', browser: 'b', workspace: 'w', engines: ['db2'] },
      });
      expect(shortened).toBe(true);
      expect(url.length).toBeLessThanOrEqual(MAX_MAILTO_URL);
      expect(url.length).toBeGreaterThan(MAX_MAILTO_URL - 40);
      const body = decodeURIComponent(url.split('&body=')[1]!);
      expect(body).toContain('Shortened to fit');
      expect(body).toContain('- Engines in use: db2');
      expect(body).not.toContain('\uFFFD');
    }
  });
});
