/**
 * Fox Schema (@foxschema/features)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shared by the engines' queries and the code that reads them. Its own file so a
 * provider does not import the module that imports the providers.
 */
/** One more than is shown, so a full read is recognised as cut short. */
export const EARLY_WARNING_ROW_LIMIT = 501;
