/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * The feedback feature's public surface: the dialog the toolbar's bug button
 * and the profile menu open. The email and issue builders under lib/ are internal.
 */
/** Opens on a click, so nobody pays for it on first load. */
export const loadFeedbackDialog = () =>
  import('./components/FeedbackDialog').then((m) => ({ default: m.FeedbackDialog }));
