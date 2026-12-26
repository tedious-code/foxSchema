/**
 * Fox Schema (foxschema)
 * Copyright 2024-2026 Huy Phan <huyplb@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 *
 * `POST /api/feedback`: any signed-in person may report a problem. The Demo
 * role may not: its login is public, so anyone could send mail through it.
 */
import type { FastifyReply } from 'fastify';
import { rateLimit } from '../../platform/guards/rate-limit';
import { sendThrown } from '../../platform/http/respond';
import { Router } from '../../platform/http/router';
import type { AuthedRequest } from '../../platform/http/types';
import { readReport, sendReport } from './feedback.service';

export function createFeedbackRoutes(): Router {
  const router = Router();
  const limit = rateLimit({
    name: 'feedback',
    windowMs: 60 * 60 * 1000,
    max: 10,
    message: 'You have sent several reports in the last hour. Try again later.',
  });

  router.post('/', limit, async (req: AuthedRequest, res: FastifyReply) => {
    try {
      await sendReport(readReport(req.body));
      res.send({ ok: true });
    } catch (error: unknown) {
      sendThrown(res, error, 'The report could not be sent.');
    }
  });

  return router;
}
