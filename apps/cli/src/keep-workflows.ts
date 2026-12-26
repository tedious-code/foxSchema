/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The published package's `postinstall`: keeps workflows that Fox 0.3.89 and
 * older saved in the package folder (runtime/workflowData.ts). It must never
 * stop an install. Can go once updates from those versions no longer matter.
 */
import { findInstallRoot, rescueWorkflowData } from './runtime/workflowData';

try {
  const root = findInstallRoot();
  if (root.kind === 'package' && rescueWorkflowData(root.dir)) console.log('Fox Schema: kept your saved workflows.');
} catch (error) {
  console.warn(`Fox Schema: could not carry over saved workflows: ${(error as Error).message}`);
}
