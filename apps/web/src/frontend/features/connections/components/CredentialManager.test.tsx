// @vitest-environment jsdom
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@foxschema/shared';

// The editor store loads the theme store, which reads the colour scheme.
window.matchMedia ??= ((media: string) => ({
  matches: false,
  media,
  onchange: null,
  addEventListener: () => {},
  removeEventListener: () => {},
  addListener: () => {},
  removeListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

// The credential form is its own layer; a stand-in is enough to open it, and
// it remembers what it was opened with.
const form = vi.hoisted(() => ({ props: undefined as undefined | Record<string, any> }));
vi.mock('./ConnectionModal', () => ({
  ConnectionModal: (props: { open: boolean }) => {
    if (props.open) form.props = props;
    return props.open ? <div data-testid="connection-form" /> : null;
  },
}));

import { useSyncStore } from '@/features/compare';
import { useAuthStore } from '@/platform/authStore';
import { CredentialManager } from './CredentialManager';

describe('CredentialManager', () => {
  beforeEach(() => {
    useAuthStore.setState({
      user: {
        id: 'u-editor',
        email: 'editor@example.com',
        role: 'editor',
        permissions: [...DEFAULT_ROLE_PERMISSIONS.editor],
        onboardingCompleted: true,
      },
    });
  });
  it('is a modal dialog named Saved Credentials, with a named close button', () => {
    render(<CredentialManager open onClose={() => undefined} />);
    const dialog = screen.getByRole('dialog', { name: 'Saved Credentials' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(screen.getByRole('button', { name: 'Close saved credentials' })).toBeTruthy();
  });

  it('closes on Escape', () => {
    const onClose = vi.fn();
    render(<CredentialManager open onClose={onClose} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('leaves Escape to the credential form while it is open on top', () => {
    const onClose = vi.fn();
    render(<CredentialManager open onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: /Add Credential/ }));
    expect(screen.getByTestId('connection-form')).toBeTruthy();
    const underlying = screen.getByTestId('cred-manager').querySelector('[role="dialog"]');
    expect(underlying?.getAttribute('aria-hidden')).toBe('true');
    expect(underlying?.className).toContain('invisible');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('asks for inline confirmation before deleting a saved credential', () => {
    const removeConnection = vi.fn().mockResolvedValue(undefined);
    useSyncStore.setState({
      connections: [
        { id: 'c-1', name: 'Prod PG', dialect: 'postgres', host: 'db.local', port: 5432, database: 'app', hasPassword: true, createdAt: '' },
      ],
      removeConnection,
    });
    render(<CredentialManager open onClose={() => undefined} />);
    fireEvent.click(screen.getByTestId('cred-delete-c-1'));
    expect(removeConnection).not.toHaveBeenCalled();
    expect(screen.getByTestId('cred-delete-confirm-c-1')).toBeTruthy();
    fireEvent.click(screen.getByTestId('cred-delete-cancel-c-1'));
    expect(screen.queryByTestId('cred-delete-confirm-c-1')).toBeNull();
    fireEvent.click(screen.getByTestId('cred-delete-c-1'));
    fireEvent.click(screen.getByTestId('cred-delete-confirm-c-1'));
    expect(removeConnection).toHaveBeenCalledWith('c-1');
  });

  it('opens the edit form with the stored TLS settings, so saving an edit keeps them', () => {
    const ssl = { enabled: true, rejectUnauthorized: true, ca: 'PINNED-CA' };
    useSyncStore.setState({
      connections: [
        { id: 'c-2', name: 'TLS PG', dialect: 'postgres', host: 'db.local', port: 5432, database: 'app', hasPassword: true, ssl, createdAt: '' },
      ],
    });
    render(<CredentialManager open onClose={() => undefined} />);
    fireEvent.click(screen.getByTestId('cred-edit-c-2'));
    expect(form.props?.initialOptions?.ssl).toEqual(ssl);
  });

  it('marks a saved connection whose SSL does not check the server', () => {
    const base = { host: 'db.local', port: 3306, database: 'app', hasPassword: true, createdAt: '' };
    useSyncStore.setState({
      connections: [
        { ...base, id: 'old', name: 'Old', dialect: 'mysql', ssl: { enabled: true } },
        { ...base, id: 'safe', name: 'Safe', dialect: 'mysql', ssl: { enabled: true, rejectUnauthorized: true } },
        { ...base, id: 'plain', name: 'Plain', dialect: 'mysql', ssl: { enabled: false } },
        { ...base, id: 'pg', name: 'PG', dialect: 'postgres', ssl: { enabled: true } },
      ],
    });
    render(<CredentialManager open onClose={() => undefined} />);
    expect(screen.getByTestId('cred-cert-unchecked-old')).toBeTruthy();
    for (const id of ['safe', 'plain', 'pg']) expect(screen.queryByTestId(`cred-cert-unchecked-${id}`)).toBeNull();
  });

  it('hides Add, Edit, Delete, and Cloud providers for the Demo role', () => {
    useAuthStore.setState({
      user: {
        id: 'u-demo',
        email: 'demo@example.com',
        role: 'demo',
        permissions: [...DEFAULT_ROLE_PERMISSIONS.demo],
        onboardingCompleted: true,
      },
    });
    useSyncStore.setState({
      connections: [
        { id: 'c-demo', name: 'Demo PG', dialect: 'postgres', host: 'db.local', port: 5432, database: 'app', hasPassword: true, createdAt: '' },
      ],
    });
    render(<CredentialManager open onClose={() => undefined} />);
    expect(screen.queryByTestId('cred-add-btn')).toBeNull();
    expect(screen.queryByTestId('cred-edit-c-demo')).toBeNull();
    expect(screen.queryByTestId('cred-edit-credential-c-demo')).toBeNull();
    expect(screen.queryByTestId('cred-delete-c-demo')).toBeNull();
    expect(screen.queryByTestId('cred-tab-cloud')).toBeNull();
    expect(screen.getByTestId('cred-readonly-notice')).toBeTruthy();
  });
});
