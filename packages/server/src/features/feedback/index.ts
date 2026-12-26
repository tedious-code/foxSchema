/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 * The feedback feature: bug reports and ideas, emailed to the Fox team.
 */
import type { ServerFeatureModule } from '../../platform/feature-module';
import { createFeedbackRoutes } from './feedback.routes';

export const feedbackFeature: ServerFeatureModule = {
  id: 'feedback',
  mounts: [{ prefix: '/api/feedback', access: 'user', routes: () => createFeedbackRoutes() }],
};
