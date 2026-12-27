/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { readReport } from './feedback.service';

const base = {
  kind: 'bug',
  title: 'Hang',
  description: 'It hangs.',
  details: '- Fox Schema: 1',
  replyTo: 'ann@example.com',
};

describe('readReport', () => {
  it('strips ASCII control characters while preserving multiline description and details', () => {
    const cleaned = readReport({
      kind: 'bug',
      title: 'Crash\u0000\u0007 on\u001b[31m save\u007f',
      description: 'Line 1\u0000\nLine 2\u0008\tindented\u007f',
      details: '- Version: 1\u0000\n- OS: mac\u001b',
      replyTo: 'ann\u0000@example.com\u0007',
    });
    expect(cleaned).toEqual({
      kind: 'bug',
      title: 'Crash on[31m save',
      description: 'Line 1\nLine 2\tindented',
      details: '- Version: 1\n- OS: mac',
      replyTo: 'ann@example.com',
    });
  });

  it('rejects a title or description made only of control characters', () => {
    expect(() => readReport({ ...base, title: '\u0000\u0007\u001b\u007f' })).toThrow();
    expect(() => readReport({ ...base, description: '\u0000\u0007\u001b\u007f' })).toThrow();
  });

  it('collapses newlines in title to spaces', () => {
    expect(readReport({ ...base, title: 'Hang\r\nBcc: x@example.com' }).title).toBe('Hang Bcc: x@example.com');
  });
});
