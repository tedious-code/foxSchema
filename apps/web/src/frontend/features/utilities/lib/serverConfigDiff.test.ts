/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import type { ServerConfigParameter } from '../api/serverConfigApi';
import {
  diffServerConfigs,
  exportConfigDiffJson,
  exportConfigDiffMarkdown,
} from './serverConfigDiff';

function makeParam(overrides: Partial<ServerConfigParameter> & { name: string }): ServerConfigParameter {
  return {
    value: '100',
    defaultValue: null,
    unit: null,
    category: 'Other',
    source: null,
    description: null,
    nonDefault: false,
    pendingRestart: false,
    redacted: false,
    ...overrides,
  };
}

describe('serverConfigDiff', () => {
  it('computes different, same, only-a, and only-b rows and accurate summary counts', () => {
    const paramsA: ServerConfigParameter[] = [
      makeParam({ name: 'max_connections', value: '200', category: 'Connections' }),
      makeParam({ name: 'work_mem', value: '4096', unit: 'kB', category: 'Memory' }),
      makeParam({ name: 'shared_buffers', value: '262144', unit: '8kB', category: 'Memory' }),
      makeParam({ name: 'only_in_prod', value: 'on', category: 'Other' }),
    ];
    const paramsB: ServerConfigParameter[] = [
      makeParam({ name: 'max_connections', value: '100', category: 'Connections' }),
      makeParam({ name: 'work_mem', value: '4096', unit: 'kB', category: 'Memory' }),
      makeParam({ name: 'shared_buffers', value: '16384', unit: '8kB', category: 'Memory' }),
      makeParam({ name: 'only_in_staging', value: 'off', category: 'Other' }),
    ];

    const result = diffServerConfigs(paramsA, paramsB);
    expect(result.summary).toEqual({
      total: 5,
      different: 2,
      same: 1,
      onlyInA: 1,
      onlyInB: 1,
    });

    const byName = new Map(result.rows.map((r) => [r.name, r]));
    expect(byName.get('max_connections')).toMatchObject({
      status: 'different',
      valueA: '200',
      valueB: '100',
    });
    expect(byName.get('work_mem')).toMatchObject({
      status: 'same',
      valueA: '4096',
      valueB: '4096',
      unitA: 'kB',
      unitB: 'kB',
    });
    expect(byName.get('only_in_prod')).toMatchObject({
      status: 'only-a',
      valueA: 'on',
      valueB: null,
    });
    expect(byName.get('only_in_staging')).toMatchObject({
      status: 'only-b',
      valueA: null,
      valueB: 'off',
    });
  });

  it('keeps redacted parameters masked as [REDACTED] and does not leak secret differences', () => {
    const paramsA: ServerConfigParameter[] = [
      makeParam({
        name: 'ssl_key_file',
        value: '[REDACTED]',
        category: 'Security & TLS',
        redacted: true,
      }),
      makeParam({
        name: 'archive_command',
        value: '[REDACTED]',
        category: 'WAL & Replication',
        redacted: true,
      }),
    ];
    const paramsB: ServerConfigParameter[] = [
      makeParam({
        name: 'ssl_key_file',
        value: '[REDACTED]',
        category: 'Security & TLS',
        redacted: true,
      }),
    ];

    const result = diffServerConfigs(paramsA, paramsB);
    const byName = new Map(result.rows.map((r) => [r.name, r]));
    expect(byName.get('ssl_key_file')).toMatchObject({
      status: 'same',
      valueA: '[REDACTED]',
      valueB: '[REDACTED]',
      redacted: true,
    });
    expect(byName.get('archive_command')).toMatchObject({
      status: 'only-a',
      valueA: '[REDACTED]',
      valueB: null,
      redacted: true,
    });
  });

  it('exports secret-free Markdown and JSON drift reports', () => {
    const diff = diffServerConfigs(
      [
        makeParam({ name: 'max_connections', value: '200', category: 'Connections' }),
        makeParam({
          name: 'ssl_passphrase_command',
          value: 'should-never-appear',
          category: 'Security & TLS',
          redacted: true,
        }),
      ],
      [
        makeParam({ name: 'max_connections', value: '100', category: 'Connections' }),
        makeParam({
          name: 'ssl_passphrase_command',
          value: 'also-never-appear',
          category: 'Security & TLS',
          redacted: true,
        }),
      ],
    );

    const report = {
      generatedAt: '2026-12-05T00:00:00.000Z',
      labelA: 'Prod Postgres',
      labelB: 'Staging Postgres',
      dialectA: 'postgres',
      dialectB: 'postgres',
      summary: diff.summary,
      rows: diff.rows,
    };

    const md = exportConfigDiffMarkdown(report);
    expect(md).toContain('# Server Configuration Drift Report');
    expect(md).toContain('Prod Postgres');
    expect(md).toContain('Staging Postgres');
    expect(md).toContain('`max_connections`');
    expect(md).toContain('`[REDACTED]`');
    expect(md).not.toContain('should-never-appear');
    expect(md).not.toContain('also-never-appear');

    const jsonStr = exportConfigDiffJson(report);
    expect(jsonStr).not.toContain('should-never-appear');
    expect(jsonStr).not.toContain('also-never-appear');
    const parsed = JSON.parse(jsonStr) as typeof report;
    expect(parsed.summary.different).toBe(1);
    const redactedRow = parsed.rows.find((r) => r.name === 'ssl_passphrase_command');
    expect(redactedRow).toMatchObject({
      valueA: '[REDACTED]',
      valueB: '[REDACTED]',
      redacted: true,
    });
  });

  it('escapes backticks and pipes in Markdown export cells', () => {
    const diff = diffServerConfigs(
      [makeParam({ name: 'custom_fmt', value: 'a`b|c', category: 'Other' })],
      [makeParam({ name: 'custom_fmt', value: 'x`y', category: 'Other' })],
    );
    const md = exportConfigDiffMarkdown({
      generatedAt: '2026-12-05T00:00:00.000Z',
      labelA: 'Env `A`',
      labelB: 'Env | B',
      dialectA: 'postgres',
      dialectB: 'postgres',
      summary: diff.summary,
      rows: diff.rows,
    });
    expect(md).toContain('Env \\`A\\`');
    expect(md).toContain('Env \\| B');
    expect(md).toContain('`a\\`b\\|c`');
    expect(md).toContain('`x\\`y`');
  });
});
