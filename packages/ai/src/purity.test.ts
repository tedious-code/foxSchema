/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * This package holds keys for a moment and talks to the outside. It depends on
 * nothing: no Fox package, no npm package.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const PACKAGE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

it('imports only its own files and Node', () => {
  const files = fs
    .readdirSync(path.join(PACKAGE, 'src'), { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  expect(files.length).toBeGreaterThan(7);
  const outside = files.flatMap((file) =>
    [...fs.readFileSync(path.join(PACKAGE, 'src', file), 'utf8').matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)]
      .map((m) => m[1]!)
      .filter((spec) => !spec.startsWith('.') && !spec.startsWith('node:'))
      .map((spec) => `${file} → ${spec}`)
  );
  expect(outside).toEqual([]);
  const { dependencies = {} } = JSON.parse(fs.readFileSync(path.join(PACKAGE, 'package.json'), 'utf8')) as { dependencies?: object };
  expect(dependencies).toEqual({});
});
