import { AsyncEntry } from '@napi-rs/keyring';
import { MasterKey, type CredentialVault } from '@foxschema/vault';
import { LOCAL_KEY_FILE } from './paths';

const SERVICE = 'com.foxschema.cli';

/** Long enough for a person to answer the system's "allow access?" question. */
const ANSWER_MS = 60_000;

function inTime<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('no answer within a minute')), ANSWER_MS);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

const keychain: CredentialVault = {
  // `undefined` is what some platforms answer for "no such entry".
  get: async (name) => (await inTime(new AsyncEntry(SERVICE, name).getPassword())) ?? null,
  set: (name, value) => inTime(new AsyncEntry(SERVICE, name).setPassword(value)),
  delete: async (name) => void (await inTime(new AsyncEntry(SERVICE, name).deleteCredential())),
};

/**
 * The system keychain (macOS Keychain, Windows Credential Manager, Linux Secret
 * Service). `FOXSCHEMA_KEYCHAIN=off` leaves it alone, for a script or a machine
 * where nobody can answer its questions.
 */
export function systemKeychain(): CredentialVault | null {
  return process.env.FOXSCHEMA_KEYCHAIN === 'off' ? null : keychain;
}

/** The key Fox makes for an install that never ran `fox setup`. */
export function installKey(): MasterKey {
  return new MasterKey(LOCAL_KEY_FILE, systemKeychain());
}
