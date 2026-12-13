import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { WriteConfirmDialog } from './WriteConfirmDialog';

describe('WriteConfirmDialog', () => {
  it('is announced as a modal dialog named by its title', () => {
    render(
      <WriteConfirmDialog
        writeStatements={['UPDATE products SET name = name WHERE id = 1']}
        credentialCount={1}
        onCancel={() => undefined}
        onConfirm={() => undefined}
      />
    );
    const dialog = screen.getByRole('dialog', { name: 'Safe mode: run UPDATE statements?' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
  });

  it('reads each statement as the destinations do: `#` is XOR on PostgreSQL, not a comment hiding the WHERE (review S2)', () => {
    const sql = 'UPDATE t SET flags = flags # 4 WHERE id = 1';
    const { unmount } = render(
      <WriteConfirmDialog writeStatements={[sql]} credentialCount={1} dialects={['postgres']} onCancel={() => undefined} onConfirm={() => undefined} />
    );
    expect(screen.queryByTestId('sql-safe-no-where-warn')).toBeNull();
    expect((screen.getByTestId('sql-write-confirm-btn') as HTMLButtonElement).disabled).toBe(false);
    unmount();
    // On MySQL `#` starts a comment, so the WHERE is gone.
    render(
      <WriteConfirmDialog writeStatements={[sql]} credentialCount={1} dialects={['mysql']} onCancel={() => undefined} onConfirm={() => undefined} />
    );
    expect(screen.getByTestId('sql-safe-no-where-warn')).toBeTruthy();
  });
});

