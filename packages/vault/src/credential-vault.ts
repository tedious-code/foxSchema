/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * A place that keeps secrets by name, such as the system keychain.
 *
 * `get` answers null only when it is sure that there is none. A locked or
 * broken vault throws: taking "cannot read" for "nothing there" is how a new
 * key gets made over one that saved passwords still need.
 */
export interface CredentialVault {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
}
