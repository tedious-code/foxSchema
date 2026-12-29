/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The workflow feature's public API. The shell loads the workspace through the
 * lazy `view.ts`; re-exporting the view here would pull all of it into whatever
 * imports this file, so what is here loads its own parts when called.
 */
export { applySqlToWorkflowDraft, openWorkflowDraft } from './lib/openDraft';
