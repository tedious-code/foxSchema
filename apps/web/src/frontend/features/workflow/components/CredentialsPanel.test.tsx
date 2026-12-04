/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DEFAULT_ROLE_PERMISSIONS } from '@foxschema/shared';
import { useAuthStore } from '@/platform/authStore';
import { api, type CredentialMeta } from '../api/engineClient';
import { workflowConnections } from '../api/workflowApi';
import { toast } from '../lib/notify';
import { CredentialsPanel } from './CredentialsPanel';

vi.mock('../api/engineClient', () => ({
  api: {
    createCredential: vi.fn(),
    deleteCredential: vi.fn(),
  },
}));

vi.mock('../api/workflowApi', () => ({
  workflowConnections: {
    list: vi.fn(),
    grant: vi.fn(),
    revoke: vi.fn(),
  },
}));

vi.mock('../api/engineQueries', () => ({
  invalidateEngineQueries: vi.fn(),
}));

vi.mock('../lib/notify', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

function seedRole(role: 'viewer' | 'owner') {
  useAuthStore.setState({
    user: {
      id: role,
      email: `${role}@example.com`,
      onboardingCompleted: true,
      role,
      permissions: [...DEFAULT_ROLE_PERMISSIONS[role]],
    },
    status: 'ready',
    error: null,
    busy: false,
    refreshMe: vi.fn(async () => {}),
  });
}

const SAMPLE_CREDS: CredentialMeta[] = [
  {
    id: 'cred-http-1',
    name: 'Stripe API',
    kind: 'http',
    source: 'local',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-02T00:00:00Z',
  },
  {
    id: 'foxschema-conn-42',
    name: 'Prod Postgres',
    kind: 'database',
    source: 'foxschema',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-03T00:00:00Z',
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  seedRole('owner');
  vi.mocked(api.createCredential).mockResolvedValue(SAMPLE_CREDS[0]!);
  vi.mocked(api.deleteCredential).mockResolvedValue(undefined);
  vi.mocked(workflowConnections.revoke).mockResolvedValue({ ok: true });
});

describe('CredentialsPanel', () => {
  it('splits workflow credentials from linked saved databases and hides truncated foxschem IDs', () => {
    render(<CredentialsPanel credentials={SAMPLE_CREDS} onChange={vi.fn()} />);

    const wfSection = screen.getByTestId('workflow-credentials-section');
    const dbSection = screen.getByTestId('workflow-linked-databases-section');

    expect(within(wfSection).getByText('Stripe API')).toBeTruthy();
    expect(within(wfSection).getByText('HTTP / API')).toBeTruthy();
    expect(within(wfSection).getByText('Encrypted in FoxSchema')).toBeTruthy();
    expect(within(wfSection).queryByText('Prod Postgres')).toBeNull();

    expect(within(dbSection).getByText('Prod Postgres')).toBeTruthy();
    expect(within(dbSection).getByText('Saved connection')).toBeTruthy();
    expect(screen.queryByText('foxschem')).toBeNull();
  });

  it('unlinks a linked saved database via workflowConnections.revoke using an accessible modal', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    const onChange = vi.fn();
    render(<CredentialsPanel credentials={SAMPLE_CREDS} onChange={onChange} />);

    fireEvent.click(screen.getByTestId('workflow-cred-unlink-foxschema-conn-42'));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('Unlink "Prod Postgres"');
    expect(confirmSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('workflow-cred-confirm-action'));
    await waitFor(() => expect(workflowConnections.revoke).toHaveBeenCalledWith('conn-42'));
    expect(api.deleteCredential).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith('Unlinked "Prod Postgres" from workflows');
    confirmSpy.mockRestore();
  });

  it('deletes a workflow credential via accessible confirmation modal and supports Escape cancel', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    const onChange = vi.fn();
    render(<CredentialsPanel credentials={SAMPLE_CREDS} onChange={onChange} />);

    fireEvent.click(screen.getByTestId('workflow-cred-delete-cred-http-1'));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(confirmSpy).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.deleteCredential).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('workflow-cred-delete-cred-http-1'));
    fireEvent.click(screen.getByTestId('workflow-cred-confirm-action'));
    await waitFor(() => expect(api.deleteCredential).toHaveBeenCalledWith('cred-http-1'));
    expect(onChange).toHaveBeenCalledTimes(1);
    confirmSpy.mockRestore();
  });

  it('provides focused sub-mode selectors for HTTP, Email, and SMS without dumping unrelated fields', async () => {
    const onChange = vi.fn();
    render(<CredentialsPanel credentials={[]} onChange={onChange} />);

    // Empty state has a direct CTA button.
    fireEvent.click(screen.getByTestId('workflow-cred-empty-new'));

    // Default HTTP mode is Bearer token — only bearerToken field is shown.
    expect(screen.getByTestId('workflow-cred-field-bearerToken')).toBeTruthy();
    expect(screen.queryByTestId('workflow-cred-field-apiKey')).toBeNull();
    expect(screen.queryByTestId('workflow-cred-field-username')).toBeNull();

    // Switch HTTP to API key sub-mode.
    fireEvent.click(screen.getByTestId('workflow-cred-submode-apiKey'));
    expect(screen.getByTestId('workflow-cred-field-apiKey')).toBeTruthy();
    expect(screen.queryByTestId('workflow-cred-field-bearerToken')).toBeNull();

    // Switch to Email -> SMTP uses a <select> for Security; switching to API hides SMTP fields.
    fireEvent.change(screen.getByTestId('workflow-cred-kind'), { target: { value: 'email' } });
    const securityField = screen.getByTestId('workflow-cred-field-security');
    expect(securityField.tagName).toBe('SELECT');
    expect(screen.queryByTestId('workflow-cred-field-apiKey')).toBeNull();

    fireEvent.click(screen.getByTestId('workflow-cred-submode-api'));
    expect(screen.getByTestId('workflow-cred-field-apiKey')).toBeTruthy();
    expect(screen.queryByTestId('workflow-cred-field-host')).toBeNull();

    // Switch to SMS -> Twilio vs Vonage.
    fireEvent.change(screen.getByTestId('workflow-cred-kind'), { target: { value: 'sms' } });
    expect(screen.getByTestId('workflow-cred-field-accountSid')).toBeTruthy();
    expect(screen.queryByTestId('workflow-cred-field-apiSecret')).toBeNull();

    fireEvent.click(screen.getByTestId('workflow-cred-submode-vonage'));
    expect(screen.getByTestId('workflow-cred-field-apiSecret')).toBeTruthy();
    expect(screen.queryByTestId('workflow-cred-field-accountSid')).toBeNull();

    // Submit a valid Vonage credential.
    fireEvent.change(screen.getByTestId('workflow-cred-name'), { target: { value: 'Vonage Alerts' } });
    fireEvent.change(screen.getByTestId('workflow-cred-field-apiKey'), { target: { value: 'vk_123' } });
    fireEvent.change(screen.getByTestId('workflow-cred-field-apiSecret'), { target: { value: 'vs_456' } });
    fireEvent.click(screen.getByTestId('workflow-cred-submit'));

    await waitFor(() => expect(api.createCredential).toHaveBeenCalledTimes(1));
    expect(api.createCredential).toHaveBeenCalledWith({
      name: 'Vonage Alerts',
      kind: 'sms',
      source: 'local',
      data: { apiKey: 'vk_123', apiSecret: 'vs_456' },
    });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('progressively discloses GCP manual JSON key and cloud Text value key', () => {
    render(<CredentialsPanel credentials={[]} onChange={vi.fn()} />);
    fireEvent.click(screen.getByTestId('workflow-cred-toggle-form'));

    fireEvent.change(screen.getByTestId('workflow-cred-source'), { target: { value: 'gcp' } });
    // Format defaults to json -> valueKey hidden; serviceAccountJson tucked under advanced toggle.
    expect(screen.queryByTestId('workflow-cred-field-valueKey')).toBeNull();
    expect(screen.queryByTestId('workflow-cred-field-serviceAccountJson')).toBeNull();

    fireEvent.change(screen.getByTestId('workflow-cred-field-format'), { target: { value: 'text' } });
    expect(screen.getByTestId('workflow-cred-field-valueKey')).toBeTruthy();

    fireEvent.click(screen.getByTestId('workflow-cred-gcp-advanced'));
    expect(screen.getByTestId('workflow-cred-field-serviceAccountJson')).toBeTruthy();
  });

  it('clears form inputs and secrets when cancelled and reopened', () => {
    render(<CredentialsPanel credentials={[]} onChange={vi.fn()} />);
    fireEvent.click(screen.getByTestId('workflow-cred-toggle-form'));

    fireEvent.change(screen.getByTestId('workflow-cred-name'), { target: { value: 'Secret API' } });
    fireEvent.change(screen.getByTestId('workflow-cred-field-bearerToken'), {
      target: { value: 'super-secret-token' },
    });

    // Cancel closes and clears state.
    fireEvent.click(screen.getByTestId('workflow-cred-toggle-form'));
    // Re-open: inputs must be empty.
    fireEvent.click(screen.getByTestId('workflow-cred-toggle-form'));
    expect((screen.getByTestId('workflow-cred-name') as HTMLInputElement).value).toBe('');
    expect(
      (screen.getByTestId('workflow-cred-field-bearerToken') as HTMLInputElement).value,
    ).toBe('');
  });

  it('validates port as an integer 1..65535 and announces errors with role="alert"', () => {
    render(<CredentialsPanel credentials={[]} onChange={vi.fn()} />);
    fireEvent.click(screen.getByTestId('workflow-cred-toggle-form'));
    fireEvent.change(screen.getByTestId('workflow-cred-kind'), { target: { value: 'email' } });
    fireEvent.change(screen.getByTestId('workflow-cred-name'), { target: { value: 'SMTP' } });
    fireEvent.change(screen.getByTestId('workflow-cred-field-host'), {
      target: { value: 'smtp.example.com' },
    });
    fireEvent.change(screen.getByTestId('workflow-cred-field-port'), { target: { value: '99999' } });
    fireEvent.click(screen.getByTestId('workflow-cred-submit'));

    expect(api.createCredential).not.toHaveBeenCalled();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Port must be a whole number between 1 and 65535');
  });

  it('disables create, delete, and unlink controls when user lacks workflow.admin', () => {
    seedRole('viewer');
    render(<CredentialsPanel credentials={SAMPLE_CREDS} onChange={vi.fn()} />);

    expect((screen.getByTestId('workflow-cred-toggle-form') as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(
      (screen.getByTestId('workflow-cred-delete-cred-http-1') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByTestId('workflow-cred-unlink-foxschema-conn-42') as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
