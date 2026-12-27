import { afterEach, describe, expect, it } from 'vitest';
import {
  clearSessionPassword,
  getSessionPassword,
  forgetPasswordlessSession,
  isPasswordlessSession,
  noteConnectionError,
  markPasswordlessSession,
  resetSessionPasswordsForTests,
  sessionPasswordMap,
  setSessionPassword,
} from './sessionPasswords';
import { needsSessionPassword } from './passwordPrompt';

afterEach(() => {
  resetSessionPasswordsForTests();
});

describe('sessionPasswords', () => {
  it('stores and returns a session password', () => {
    setSessionPassword('c1', 'secret');
    expect(getSessionPassword('c1')).toBe('secret');
    expect(sessionPasswordMap()).toEqual({ c1: 'secret' });
  });

  it('clears on empty set or explicit clear', () => {
    setSessionPassword('c1', 'secret');
    setSessionPassword('c1', '');
    expect(getSessionPassword('c1')).toBeUndefined();
    setSessionPassword('c1', 'again');
    clearSessionPassword('c1');
    expect(getSessionPassword('c1')).toBeUndefined();
  });

  it('tracks explicit passwordless sessions and clears them on password set or clear', () => {
    markPasswordlessSession('crdb');
    expect(isPasswordlessSession('crdb')).toBe(true);
    expect(getSessionPassword('crdb')).toBeUndefined();

    setSessionPassword('crdb', 'pw');
    expect(isPasswordlessSession('crdb')).toBe(false);
    expect(getSessionPassword('crdb')).toBe('pw');

    markPasswordlessSession('crdb');
    expect(getSessionPassword('crdb')).toBeUndefined();
    clearSessionPassword('crdb');
    expect(isPasswordlessSession('crdb')).toBe(false);
  });

  it('asks again once the database refuses a confirmed blank password, and not for other errors', () => {
    const conn = { id: 'pg', dialect: 'postgres', username: 'app', hasPassword: false };
    markPasswordlessSession('pg');
    expect(needsSessionPassword(conn)).toBe(false);
    noteConnectionError('pg', 'relation "orders" does not exist');
    expect(needsSessionPassword(conn)).toBe(false);
    for (const refusal of [
      'password authentication failed for user "app"',
      "Access denied for user 'app'@'%' (using password: NO)",
      "Login failed for user 'app'.",
      'ORA-01017: invalid username/password; logon denied',
      'NOAUTH Authentication required.',
    ]) {
      markPasswordlessSession('pg');
      noteConnectionError('pg', refusal);
      expect(needsSessionPassword(conn), refusal).toBe(true);
    }
  });

  it('asks again after the connection is edited', () => {
    markPasswordlessSession('pg');
    forgetPasswordlessSession('pg');
    expect(isPasswordlessSession('pg')).toBe(false);
  });
});
