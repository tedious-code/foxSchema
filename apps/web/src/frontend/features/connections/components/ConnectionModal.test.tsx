import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/api/servicesApi', () => ({
  fetchDriverInventory: vi.fn().mockResolvedValue({
    managed: true,
    drivers: [
      { packageName: 'ibm_db', dialects: ['db2'], installed: false },
      { packageName: 'pg', dialects: ['postgres'], installed: true },
    ],
  }),
}));
vi.mock('@/shared/api/schemaApi', () => ({
  checkDriver: vi.fn().mockResolvedValue({ installed: true }),
  fetchSchemaList: vi.fn().mockResolvedValue([]),
  testConnection: vi.fn().mockResolvedValue({ version: 'test' }),
  installDriver: vi.fn().mockResolvedValue(undefined),
  invalidateCache: vi.fn(),
}));

import { checkDriver, fetchSchemaList, installDriver, testConnection } from '@/shared/api/schemaApi';
import { useAuthStore } from '@/platform/authStore';
import { clearDriverStatus } from '@/shared/lib/driverStatus';
import { ConnectionModal } from './ConnectionModal';

const signIn = (role: 'admin' | 'editor') =>
  useAuthStore.setState({
    user: { id: 'u1', email: 'u1@example.test', onboardingCompleted: true, role, permissions: [] },
    status: 'ready',
  });

beforeEach(() => {
  clearDriverStatus();
  signIn('admin');
});

describe('ConnectionModal', () => {
  it('verifies Azure SQL server certificates by default', () => {
    const onSave = vi.fn();

    render(
      <ConnectionModal
        open
        dialect="postgres"
        onClose={() => undefined}
        onSave={onSave}
      />,
    );

    fireEvent.change(screen.getByTestId('conn-dialect-select'), {
      target: { value: 'azuresql' },
    });
    fireEvent.click(screen.getByTestId('conn-save-btn'));

    expect(onSave).toHaveBeenCalledOnce();
    const [options, dialect] = onSave.mock.calls[0];
    expect(dialect).toBe('azuresql');
    expect(options.ssl).toMatchObject({
      enabled: true,
      rejectUnauthorized: true,
    });
    expect(options.connectionString).not.toContain('TrustServerCertificate=True');
  });

  it('Redis offers No password: no password field, and none is saved', () => {
    const onSave = vi.fn();
    render(<ConnectionModal open dialect="redis" onClose={() => undefined} onSave={onSave} />);
    // A new Redis with no username starts on No password.
    expect((screen.getByTestId('conn-auth-method') as HTMLSelectElement).value).toBe('none');
    expect(screen.queryByTestId('conn-password-input')).toBeNull();
    fireEvent.click(screen.getByTestId('conn-save-btn'));
    expect(onSave.mock.calls[0][0]).toMatchObject({ authMethod: 'none', password: undefined });

    // Password is a choice of its own, saved as such (Redis requirepass has no username).
    fireEvent.change(screen.getByTestId('conn-auth-method'), { target: { value: 'password' } });
    fireEvent.change(screen.getByTestId('conn-password-input'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByTestId('conn-save-btn'));
    expect(onSave.mock.calls[1][0]).toMatchObject({ authMethod: 'password', password: 'pw' });
  });

  describe('a missing driver', () => {
    const missing = { provider: 'redis', packageName: 'redis', installed: false, installCommand: 'npm install redis' };
    const modal = () => <ConnectionModal open dialect="redis" onClose={() => undefined} onSave={() => undefined} />;

    it('offers Install to an admin', async () => {
      vi.mocked(checkDriver).mockResolvedValue(missing);
      render(modal());
      fireEvent.click(await screen.findByTestId('conn-install-driver-package'));
      await waitFor(() => expect(installDriver).toHaveBeenCalledWith('redis'));
    });

    it('does not offer a database whose driver the desktop app leaves out', async () => {
      vi.mocked(checkDriver).mockResolvedValue({ provider: 'postgres', packageName: 'pg', installed: true, managed: true });
      render(<ConnectionModal open dialect="postgres" onClose={() => undefined} onSave={() => undefined} />);
      const option = (dialect: string) =>
        [...(screen.getByTestId('conn-dialect-select') as HTMLSelectElement).options].find((o) => o.value === dialect)!;
      await waitFor(() => expect(option('db2').disabled).toBe(true));
      expect(option('db2').textContent).toContain('not in this app');
      expect(option('postgres').disabled).toBe(false);
    });

    it('offers no Install without the Install drivers permission, and gives the command instead', async () => {
      signIn('editor');
      vi.mocked(checkDriver).mockResolvedValue(missing);
      render(modal());
      expect((await screen.findByTestId('driver-install-needs-admin')).textContent).toMatch(/npm install redis/);
      expect(screen.queryByTestId('conn-install-driver-package')).toBeNull();
    });
  });

  it('keeps a stored name it would not have let you type before, instead of rewriting it on save', async () => {
    const onSaveCredential = vi.fn().mockResolvedValue(undefined);
    render(
      <ConnectionModal
        open
        mode="credential"
        dialect="postgres"
        initialName="127.0.0.1/foxdb (staging)"
        initialOptions={{ host: '127.0.0.1', port: 5432, database: 'foxdb', username: 'fox' }}
        onClose={() => undefined}
        onSaveCredential={onSaveCredential}
      />
    );
    expect((screen.getByTestId('conn-name-input') as HTMLInputElement).value).toBe('127.0.0.1/foxdb (staging)');
  });

  it('saves an edited connection with the TLS settings it was opened with', async () => {
    const onSaveCredential = vi.fn().mockResolvedValue(undefined);
    const ssl = { enabled: true, rejectUnauthorized: true, ca: 'PINNED-CA' };
    render(
      <ConnectionModal
        open
        mode="credential"
        dialect="postgres"
        initialName="TLS PG"
        initialHasPassword
        initialOptions={{ host: 'db.local', port: 5432, database: 'app', username: 'fox', schema: 'public', ssl }}
        onClose={() => undefined}
        onSaveCredential={onSaveCredential}
      />
    );
    fireEvent.click(screen.getByTestId('conn-save-btn'));
    await waitFor(() => expect(onSaveCredential).toHaveBeenCalledOnce());
    expect(onSaveCredential.mock.calls[0][0].option.ssl).toMatchObject(ssl);
  });

  it('provides quick-fill paths for SQLite and DuckDB file dialects', () => {
    render(<ConnectionModal open dialect="sqlite" onClose={() => undefined} onSave={() => undefined} />);
    fireEvent.click(screen.getByTestId('conn-quick-path-demo-a'));
    expect((screen.getByTestId('conn-database-input') as HTMLInputElement).value).toBe(
      '/tmp/foxschema-sqlite/demo_a.db',
    );
    fireEvent.click(screen.getByTestId('conn-quick-path-demo-b'));
    expect((screen.getByTestId('conn-database-input') as HTMLInputElement).value).toBe(
      '/tmp/foxschema-sqlite/demo_b.db',
    );
    fireEvent.click(screen.getByTestId('conn-quick-path-memory'));
    expect((screen.getByTestId('conn-database-input') as HTMLInputElement).value).toBe(':memory:');
  });

  it('does not offer the seeded demo files outside development', () => {
    vi.stubEnv('DEV', false);
    try {
      render(<ConnectionModal open dialect="sqlite" onClose={() => undefined} onSave={() => undefined} />);
      expect(screen.getByTestId('conn-quick-path-memory')).toBeTruthy();
      expect(screen.queryByTestId('conn-quick-path-demo-a')).toBeNull();
      expect(screen.queryByTestId('conn-quick-path-demo-b')).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('fills dialect, host, port, database, user, password, and SSL from a pasted connection URL', () => {
    render(<ConnectionModal open mode="credential" dialect="sqlite" onClose={() => undefined} onSaveCredential={vi.fn()} />);
    fireEvent.change(screen.getByTestId('conn-url-input'), {
      target: { value: 'postgresql://alice:secret@db.example.com:5433/analytics?sslmode=require' },
    });
    fireEvent.click(screen.getByTestId('conn-url-apply'));
    expect((screen.getByTestId('conn-dialect-select') as HTMLSelectElement).value).toBe('postgres');
    expect((screen.getByTestId('conn-host-input') as HTMLInputElement).value).toBe('db.example.com');
    expect((screen.getByTestId('conn-port-input') as HTMLInputElement).value).toBe('5433');
    expect((screen.getByTestId('conn-database-input') as HTMLInputElement).value).toBe('analytics');
    expect((screen.getByTestId('conn-username-input') as HTMLInputElement).value).toBe('alice');
    expect((screen.getByTestId('conn-ssl-enabled') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByTestId('conn-url-hint').textContent).toMatch(/PostgreSQL/);
  });

  const verifyBox = () => screen.queryByTestId('conn-ssl-verify') as HTMLInputElement | null;

  it('checks the server certificate by default once SSL is on, where that can be turned off', () => {
    for (const [dialect, offered] of [
      ['mysql', true], ['mariadb', true], ['tidb', true], ['redshift', true], ['sqlserver', true],
      ['postgres', false], ['cockroachdb', false], ['redis', false],
    ] as const) {
      const { unmount } = render(<ConnectionModal open mode="credential" dialect={dialect} onClose={() => undefined} onSaveCredential={vi.fn()} />);
      expect(verifyBox(), dialect).toBeNull();
      fireEvent.click(screen.getByTestId('conn-ssl-enabled'));
      expect(verifyBox()?.checked, dialect).toBe(offered ? true : undefined);
      unmount();
    }
  });

  it('keeps a saved connection made before the check working, says it is unchecked, and lets the check be turned on', async () => {
    const onSaveCredential = vi.fn();
    const edit = () =>
      render(
        <ConnectionModal
          open
          mode="credential"
          dialect="mysql"
          initialName="Old MySQL"
          initialHasPassword
          initialOptions={{ host: 'db.local', port: 3306, database: 'app', username: 'fox', schema: 'app', ssl: { enabled: true } }}
          onClose={() => undefined}
          onSaveCredential={onSaveCredential}
        />
      );
    const { unmount } = edit();
    expect(verifyBox()?.checked).toBe(false);
    expect(screen.getByTestId('conn-ssl-verify-hint').textContent).toMatch(/Not checked/);
    fireEvent.click(screen.getByTestId('conn-save-btn'));
    await waitFor(() => expect(onSaveCredential).toHaveBeenCalledTimes(1));
    // Not `false`: a changed setting would make the server ask for the password again.
    expect(onSaveCredential.mock.calls[0]![0].option.ssl.rejectUnauthorized).toBeUndefined();
    unmount();

    edit();
    fireEvent.click(verifyBox()!);
    fireEvent.click(screen.getByTestId('conn-save-btn'));
    await waitFor(() => expect(onSaveCredential).toHaveBeenCalledTimes(2));
    expect(onSaveCredential.mock.calls[1]![0].option.ssl.rejectUnauthorized).toBe(true);
  });

  it('does not carry a turned-off check to another engine', () => {
    render(<ConnectionModal open mode="credential" dialect="mysql" onClose={() => undefined} onSaveCredential={vi.fn()} />);
    fireEvent.click(screen.getByTestId('conn-ssl-enabled'));
    fireEvent.click(verifyBox()!);
    expect(verifyBox()?.checked).toBe(false);
    fireEvent.change(screen.getByTestId('conn-dialect-select'), { target: { value: 'redshift' } });
    expect(verifyBox()?.checked).toBe(true);
  });

  it.each([
    ['redshift', 'postgresql://a:b@h/d?sslmode=verify-full', true],
    ['redshift', 'postgresql://a:b@h/d?sslmode=verify-ca', true],
    ['mysql', 'mysql://a:b@h/d?ssl-mode=VERIFY_IDENTITY', true],
    ['mysql', 'mysql://a:b@h/d?ssl-mode=REQUIRED', false],
  ] as const)('Quick fill on %s: %s turns SSL on and the check to %s when it was off', (dialect, url, checked) => {
    render(<ConnectionModal open mode="credential" dialect={dialect} onClose={() => undefined} onSaveCredential={vi.fn()} />);
    fireEvent.click(screen.getByTestId('conn-ssl-enabled'));
    fireEvent.click(verifyBox()!);
    fireEvent.change(screen.getByTestId('conn-url-input'), { target: { value: url } });
    fireEvent.click(screen.getByTestId('conn-url-apply'));
    expect((screen.getByTestId('conn-ssl-enabled') as HTMLInputElement).checked).toBe(true);
    expect(verifyBox()?.checked).toBe(checked);
  });

  it('Quick fill keeps CockroachDB, YugabyteDB or Redshift for a postgresql:// URL, with its own default port', () => {
    for (const [dialect, port] of [['cockroachdb', '26257'], ['yugabytedb', '5433'], ['redshift', '5439']] as const) {
      const { unmount } = render(<ConnectionModal open mode="credential" dialect={dialect} onClose={() => undefined} onSaveCredential={vi.fn()} />);
      fireEvent.change(screen.getByTestId('conn-url-input'), { target: { value: 'postgresql://root:pw@crdb.local/defaultdb' } });
      fireEvent.click(screen.getByTestId('conn-url-apply'));
      expect((screen.getByTestId('conn-dialect-select') as HTMLSelectElement).value, dialect).toBe(dialect);
      expect((screen.getByTestId('conn-port-input') as HTMLInputElement).value, dialect).toBe(port);
      expect((screen.getByTestId('conn-host-input') as HTMLInputElement).value).toBe('crdb.local');
      unmount();
    }
    // An explicit port is kept, and MariaDB stays MariaDB for a mysql:// URL.
    render(<ConnectionModal open mode="credential" dialect="mariadb" onClose={() => undefined} onSaveCredential={vi.fn()} />);
    fireEvent.change(screen.getByTestId('conn-url-input'), { target: { value: 'mysql://app:pw@maria.local:3307/shop' } });
    fireEvent.click(screen.getByTestId('conn-url-apply'));
    expect((screen.getByTestId('conn-dialect-select') as HTMLSelectElement).value).toBe('mariadb');
    expect((screen.getByTestId('conn-port-input') as HTMLInputElement).value).toBe('3307');
  });

  it('Quick fill still switches dialect when the URL is for another engine', () => {
    render(<ConnectionModal open mode="credential" dialect="cockroachdb" onClose={() => undefined} onSaveCredential={vi.fn()} />);
    fireEvent.change(screen.getByTestId('conn-url-input'), { target: { value: 'mysql://app:pw@db.local/shop' } });
    fireEvent.click(screen.getByTestId('conn-url-apply'));
    expect((screen.getByTestId('conn-dialect-select') as HTMLSelectElement).value).toBe('mysql');
    expect((screen.getByTestId('conn-port-input') as HTMLInputElement).value).toBe('3306');
  });

  it('Redis: one Database number field (where the engine reads it), no Database Name, validated as a number', async () => {
    const onSave = vi.fn();
    render(<ConnectionModal open dialect="redis" onClose={() => undefined} onSave={onSave} />);
    // Redis has no named database or schema: the db index is the only namespace.
    expect(screen.queryByTestId('conn-database-input')).toBeNull();
    expect(screen.getByText(/Database number/i)).toBeTruthy();
    expect((screen.getByTestId('conn-schema-input') as HTMLInputElement).value).toBe('0');

    fireEvent.change(screen.getByTestId('conn-url-input'), { target: { value: 'redis://cache.local:6380/3' } });
    fireEvent.click(screen.getByTestId('conn-url-apply'));
    expect((screen.getByTestId('conn-schema-input') as HTMLInputElement).value).toBe('3');
    fireEvent.click(screen.getByTestId('conn-save-btn'));
    expect(onSave.mock.calls[0][0]).toMatchObject({ schema: '3' });
    expect(onSave.mock.calls[0][0].connectionString).toMatch(/:6380\/3$/);

    fireEvent.change(screen.getByTestId('conn-schema-input'), { target: { value: 'sessions' } });
    fireEvent.click(screen.getByTestId('conn-save-btn'));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('conn-test-failed').textContent).toMatch(/database number/i);
  });

  it('MongoDB: Auth source is a field — filled from a pasted URL, saved, and shown again on edit', async () => {
    const onSaveCredential = vi.fn().mockResolvedValue(undefined);
    const { unmount } = render(<ConnectionModal open mode="credential" dialect="mongodb" onClose={() => undefined} onSaveCredential={onSaveCredential} />);
    fireEvent.change(screen.getByTestId('conn-url-input'), {
      target: { value: 'mongodb://app:pw@mongo.local:27017/orders?authSource=users' },
    });
    fireEvent.click(screen.getByTestId('conn-url-apply'));
    expect((screen.getByTestId('conn-auth-source-input') as HTMLInputElement).value).toBe('users');
    fireEvent.change(screen.getByTestId('conn-auth-source-input'), { target: { value: 'tenants' } });
    fireEvent.click(screen.getByTestId('conn-save-btn'));
    await waitFor(() => expect(onSaveCredential).toHaveBeenCalledOnce());
    expect(onSaveCredential.mock.calls[0][0].option).toMatchObject({ authSource: 'tenants', database: 'orders' });
    unmount();

    render(
      <ConnectionModal
        open
        mode="credential"
        dialect="mongodb"
        initialName="orders"
        initialOptions={{ host: 'mongo.local', port: 27017, database: 'orders', username: 'app', authSource: 'tenants' }}
        onClose={() => undefined}
        onSaveCredential={vi.fn()}
      />
    );
    expect((screen.getByTestId('conn-auth-source-input') as HTMLInputElement).value).toBe('tenants');
  });

  it('only MongoDB shows Auth source', () => {
    render(<ConnectionModal open dialect="postgres" onClose={() => undefined} onSave={() => undefined} />);
    expect(screen.queryByTestId('conn-auth-source-input')).toBeNull();
  });

  it('exposes a dedicated Test Connection button that verifies connectivity', async () => {
    vi.mocked(fetchSchemaList).mockResolvedValueOnce(['public', 'billing']);
    render(<ConnectionModal open dialect="postgres" onClose={() => undefined} onSave={() => undefined} />);
    fireEvent.click(screen.getByTestId('conn-test-btn'));
    await waitFor(() => expect(screen.getByTestId('conn-test-success')).toBeTruthy());
    expect(screen.getByTestId('conn-test-success').textContent).toContain('Connection verified');
    expect(screen.getByTestId('conn-test-success').textContent).toContain('2 schemas loaded');
  });

  it('Edit Credential: Test Connection without retyping the password asks the server to use the stored one', async () => {
    vi.mocked(testConnection).mockClear();
    vi.mocked(fetchSchemaList).mockClear();
    render(
      <ConnectionModal
        open
        mode="credential"
        dialect="sqlserver"
        connectionId="saved-1"
        initialName="mssql"
        initialHasPassword
        initialOptions={{ host: 'db.local', port: 1433, database: 'app', username: 'sa' }}
        onClose={() => undefined}
        onSaveCredential={vi.fn()}
      />
    );
    fireEvent.click(screen.getByTestId('conn-test-btn'));
    await waitFor(() => expect(screen.getByTestId('conn-test-success')).toBeTruthy());
    const ref = vi.mocked(testConnection).mock.calls[0]![0];
    expect(ref).toMatchObject({ dialect: 'sqlserver', baseConnectionId: 'saved-1' });
    // The browser never has the stored password, so it sends none.
    expect(ref.option?.password || undefined).toBeUndefined();
    expect(vi.mocked(fetchSchemaList).mock.calls[0]![0]).toMatchObject({ baseConnectionId: 'saved-1' });
  });

  it('shows a failed test as Connection Failed with the server message', async () => {
    vi.mocked(testConnection).mockRejectedValueOnce(new Error("Login failed for user 'sa'."));
    render(<ConnectionModal open dialect="sqlserver" onClose={() => undefined} onSave={() => undefined} />);
    fireEvent.click(screen.getByTestId('conn-test-btn'));
    await waitFor(() => expect(screen.getByTestId('conn-test-failed')).toBeTruthy());
    expect(screen.getByTestId('conn-test-failed').textContent).toContain('Connection Failed');
    expect(screen.getByTestId('conn-test-failed').textContent).toContain("Login failed for user 'sa'.");
    expect(vi.mocked(testConnection).mock.calls.at(-1)![0]).not.toHaveProperty('baseConnectionId');
  });

  it('SQL Server: offers Check the server certificate when SSL is on, warns when unchecked, and wires rejectUnauthorized', () => {
    const onSave = vi.fn();
    render(<ConnectionModal open dialect="sqlserver" onClose={() => undefined} onSave={onSave} />);
    expect(verifyBox()).toBeNull();
    fireEvent.click(screen.getByTestId('conn-ssl-enabled'));
    expect(verifyBox()?.checked).toBe(true);
    expect(screen.getByTestId('conn-ssl-verify-hint').textContent).not.toMatch(/Not checked/);

    fireEvent.click(verifyBox()!);
    expect(verifyBox()?.checked).toBe(false);
    expect(screen.getByTestId('conn-ssl-verify-hint').textContent).toMatch(/Not checked/);

    fireEvent.click(screen.getByTestId('conn-save-btn'));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0].ssl).toMatchObject({ enabled: true, rejectUnauthorized: false });
    expect(onSave.mock.calls[0][0].connectionString).toContain('Encrypt=True;TrustServerCertificate=True;');
  });

  it('shows Check the form (not Connection Failed) for client-side validation errors', () => {
    const onSave = vi.fn();
    render(<ConnectionModal open dialect="sqlite" onClose={() => undefined} onSave={onSave} />);
    fireEvent.click(screen.getByTestId('conn-save-btn'));
    expect(onSave).not.toHaveBeenCalled();
    const banner = screen.getByTestId('conn-test-failed');
    expect(banner.textContent).toContain('Check the form');
    expect(banner.textContent).not.toContain('Connection Failed');
    expect(banner.textContent).toMatch(/database file path/i);
  });

  it('allows saving passwordless CockroachDB credentials without unchecking Save password', async () => {
    const onSaveCredential = vi.fn().mockResolvedValue(undefined);
    render(
      <ConnectionModal
        open
        mode="credential"
        dialect="cockroachdb"
        onClose={() => undefined}
        onSaveCredential={onSaveCredential}
      />,
    );
    fireEvent.change(screen.getByTestId('conn-username-input'), { target: { value: 'root' } });
    fireEvent.change(screen.getByTestId('conn-database-input'), { target: { value: 'defaultdb' } });
    fireEvent.click(screen.getByTestId('conn-save-btn'));
    await waitFor(() => expect(onSaveCredential).toHaveBeenCalledOnce());
    expect(onSaveCredential.mock.calls[0][0]).toMatchObject({
      dialect: 'cockroachdb',
      savePassword: false,
    });
    expect(onSaveCredential.mock.calls[0][0].option.password).toBeUndefined();
  });

  it('allows saving a blank-password credential after Test Connection succeeds, and shows Check the form otherwise', async () => {
    const onSaveCredential = vi.fn().mockResolvedValue(undefined);
    const { unmount } = render(
      <ConnectionModal
        open
        mode="credential"
        dialect="postgres"
        onClose={() => undefined}
        onSaveCredential={onSaveCredential}
      />,
    );
    // Without testing, blank password with Save password checked shows a form validation error.
    fireEvent.click(screen.getByTestId('conn-save-btn'));
    expect(onSaveCredential).not.toHaveBeenCalled();
    expect(screen.getByTestId('conn-test-failed').textContent).toContain('Check the form');
    expect(screen.getByTestId('conn-test-failed').textContent).not.toContain('Connection Failed');

    // Once Test Connection succeeds with a blank password, saving works cleanly with savePassword: false.
    vi.mocked(fetchSchemaList).mockResolvedValueOnce(['public']);
    fireEvent.click(screen.getByTestId('conn-test-btn'));
    await waitFor(() => expect(screen.getByTestId('conn-test-success')).toBeTruthy());
    fireEvent.click(screen.getByTestId('conn-save-btn'));
    await waitFor(() => expect(onSaveCredential).toHaveBeenCalledOnce());
    expect(onSaveCredential.mock.calls[0][0]).toMatchObject({
      dialect: 'postgres',
      savePassword: false,
    });
    unmount();
  });
});

