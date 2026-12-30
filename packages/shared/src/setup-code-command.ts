/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * A shell line that works the first-run setup code out from
 * `APP_ENCRYPTION_KEY`, shown where Fox asks for the code. The server derives
 * the same one (`setupCode()` in platform/identity/setup-code.ts), and
 * `setup-code.test.ts` runs this line against it.
 */
export const SETUP_CODE_COMMAND =
  `printf '%s' 'foxschema-first-run-setup-code:v1:0' | openssl dgst -sha256 -hmac "$APP_ENCRYPTION_KEY"` +
  ` | sed -E 's/.*= *//' | tr a-f A-F | sed -E 's/^(.{4})(.{4}).*/\\1-\\2/'`;
