/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, describe, expect, it } from 'vitest';
import { assertListenPosture, defaultListenHost, isLocalSingleUser, isLoopbackHost, withoutDriverInstall } from './deployment';

const saved = { ...process.env };

afterEach(() => {
  for (const name of [
    'LOCAL_SINGLE_USER',
    'NODE_ENV',
    'FOXSCHEMA_MANAGED_DRIVERS',
    'FOX_INSECURE_DEV',
    'SSO_GOOGLE_CLIENT_ID',
    'SSO_MICROSOFT_CLIENT_ID',
    'SSO_GITHUB_CLIENT_ID',
    'SSO_CLERK_CLIENT_ID',
  ]) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

describe('isLocalSingleUser', () => {
  it('defaults to true outside production and is read per call, not captured at import', () => {
    delete process.env.LOCAL_SINGLE_USER;
    process.env.NODE_ENV = 'development';
    expect(isLocalSingleUser()).toBe(true);
    // A module-load snapshot would keep returning true here, and the routes
    // that gate on it would stay open on a multi-user deployment.
    process.env.LOCAL_SINGLE_USER = 'false';
    expect(isLocalSingleUser()).toBe(false);
    process.env.LOCAL_SINGLE_USER = 'true';
    expect(isLocalSingleUser()).toBe(true);
  });

  it('only the exact string "false" opts out outside production', () => {
    process.env.NODE_ENV = 'development';
    process.env.LOCAL_SINGLE_USER = '0';
    expect(isLocalSingleUser()).toBe(true);
  });

  it('defaults to false in production unless LOCAL_SINGLE_USER=true is explicitly set', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.LOCAL_SINGLE_USER;
    expect(isLocalSingleUser()).toBe(false);
    process.env.LOCAL_SINGLE_USER = '0';
    expect(isLocalSingleUser()).toBe(false);
    process.env.LOCAL_SINGLE_USER = 'false';
    expect(isLocalSingleUser()).toBe(false);
    process.env.LOCAL_SINGLE_USER = 'true';
    expect(isLocalSingleUser()).toBe(true);
  });

  it.each([
    'SSO_GOOGLE_CLIENT_ID',
    'SSO_MICROSOFT_CLIENT_ID',
    'SSO_GITHUB_CLIENT_ID',
    'SSO_CLERK_CLIENT_ID',
  ] as const)('defaults to false when %s is configured unless LOCAL_SINGLE_USER=true', (envKey) => {
    process.env.NODE_ENV = 'development';
    delete process.env.LOCAL_SINGLE_USER;
    process.env[envKey] = 'configured-value';
    expect(isLocalSingleUser()).toBe(false);
    process.env.LOCAL_SINGLE_USER = 'true';
    expect(isLocalSingleUser()).toBe(true);
  });
});

describe('listening on the network', () => {
  it('knows which addresses only this machine can reach', () => {
    for (const host of ['127.0.0.1', '127.0.1.1', 'localhost', '::1', '[::1]']) expect(isLoopbackHost(host), host).toBe(true);
    for (const host of ['0.0.0.0', '::', '192.168.1.20', '10.0.0.5', 'fox.example.com']) expect(isLoopbackHost(host), host).toBe(false);
  });

  it('listens on this machine by default outside production, on the network in production', () => {
    process.env.NODE_ENV = 'development';
    expect(defaultListenHost()).toBe('127.0.0.1');
    process.env.NODE_ENV = 'production';
    expect(defaultListenHost()).toBe('0.0.0.0');
  });

  it('refuses a network address outside production, unless deliberately allowed', () => {
    process.env.NODE_ENV = 'development';
    delete process.env.FOX_INSECURE_DEV;
    expect(() => assertListenPosture('0.0.0.0')).toThrow(/will not listen on 0\.0\.0\.0 outside production/);
    expect(() => assertListenPosture('192.168.1.20')).toThrow(/development key/);
    expect(() => assertListenPosture('127.0.0.1')).not.toThrow();
    process.env.FOX_INSECURE_DEV = '1';
    expect(() => assertListenPosture('0.0.0.0')).not.toThrow();
    delete process.env.FOX_INSECURE_DEV;
    process.env.NODE_ENV = 'production';
    expect(() => assertListenPosture('0.0.0.0')).not.toThrow();
  });
});

describe('a missing driver in the desktop app', () => {
  const thrown =
    'Database driver "ibm_db" is not installed for db2. Install it with: npm install ibm_db@4.0.1 --foreground-scripts — Cannot find module';

  it('gives no npm command there, and keeps the package name', () => {
    process.env.FOXSCHEMA_MANAGED_DRIVERS = 'true';
    const said = withoutDriverInstall(thrown);
    expect(said).toMatch(/^Database driver "ibm_db" is not installed for db2\. This app does not include it\./);
    expect(said).not.toMatch(/npm install|Cannot find/);
    expect(withoutDriverInstall('ORA-00942: table or view does not exist')).toBe('ORA-00942: table or view does not exist');
  });

  it('keeps the command everywhere else', () => {
    delete process.env.FOXSCHEMA_MANAGED_DRIVERS;
    expect(withoutDriverInstall(thrown)).toBe(thrown);
  });
});
