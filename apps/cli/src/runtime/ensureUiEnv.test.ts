import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makePrivateDir } from './ensureUiEnv';

describe('makePrivateDir', () => {
  it.skipIf(process.platform === 'win32')('keeps other accounts out of a new folder and of one that was open', () => {
    const root = mkdtempSync(join(tmpdir(), 'fox-private-'));
    try {
      const mode = (dir: string) => statSync(dir).mode & 0o777;
      makePrivateDir(join(root, 'a', 'new'));
      expect(mode(join(root, 'a', 'new'))).toBe(0o700);
      const old = join(root, 'old');
      mkdirSync(old);
      chmodSync(old, 0o755);
      makePrivateDir(old);
      expect(mode(old)).toBe(0o700);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
