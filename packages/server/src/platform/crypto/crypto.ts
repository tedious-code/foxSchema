import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { decryptWith, encryptWith, parseKey, type KeyScheme, type VaultKey } from '@foxschema/vault';

/**
 * Password hashing (scrypt, built into Node — no native dep), and stored
 * secrets encrypted with the install's key from the environment. What starts
 * the server finds that key: the CLI in the system keychain or its key file,
 * Docker on its volume. `packages/vault` holds those rules and the encryption.
 */

const SCRYPT_KEYLEN = 64;

/**
 * scrypt on libuv's thread pool. The synchronous form held the event loop for
 * each hash, so a burst of sign-in attempts stalled every other request,
 * migration streams included.
 */
function scryptAsync(password: string, salt: Buffer, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, SCRYPT_KEYLEN);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltHex, hashHex] = stored.split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scryptAsync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

let warnedInsecureKey = false;

/** Raw 32-byte key material from APP_ENCRYPTION_KEY (see `packages/vault` for where that comes from). */
function getDek(): Buffer {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (raw) {
    try {
      return parseKey(raw);
    } catch {
      throw new Error('APP_ENCRYPTION_KEY must be 32 bytes (64 hex chars or base64-encoded).');
    }
  }

  // Strict in production; in dev fall back to an INSECURE fixed key so the app
  // runs out of the box. (Matches the all-zero default in the dev:api script,
  // so credentials saved either way stay mutually decryptable.)
  if (process.env.NODE_ENV === 'production') {
    throw new Error('APP_ENCRYPTION_KEY is not set — required to encrypt stored database credentials in production.');
  }
  if (!warnedInsecureKey) {
    console.warn('[crypto] APP_ENCRYPTION_KEY not set — using an INSECURE development key. Set a real 32-byte key before production.');
    warnedInsecureKey = true;
  }
  return Buffer.alloc(32, 0);
}

/** Normalized email the key is bound to (v2), or '' if none. */
function boundEmail(): string {
  return (process.env.APP_USER_EMAIL || '').trim().toLowerCase();
}

/** The scheme used for NEW encryptions: v2 (email-bound) when an email is set. */
function activeScheme(): KeyScheme {
  const forced = process.env.APP_KEY_SCHEME;
  if (forced === 'v1' || forced === 'v2') return forced;
  return boundEmail() ? 'v2' : 'v1';
}

function vaultKey(): VaultKey {
  return { bytes: getDek(), email: boundEmail() };
}

/** Non-secret info about the active key scheme, for display in the UI. */
export function keySchemeInfo(): { scheme: KeyScheme; emailBound: boolean; boundEmail: string } {
  const scheme = activeScheme();
  const email = boundEmail();
  return { scheme, emailBound: scheme === 'v2' && !!email, boundEmail: scheme === 'v2' ? email : '' };
}

/** Encrypts a secret with the install's key. The format is `packages/vault`'s. */
export function encryptSecret(plaintext: string): string {
  return encryptWith(vaultKey(), activeScheme(), plaintext);
}

export function decryptSecret(payload: string): string {
  return decryptWith(vaultKey(), payload);
}

/** Opaque session token. */
export function newToken(): string {
  return randomBytes(32).toString('base64url');
}
