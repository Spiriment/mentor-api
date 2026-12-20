import { Router, Request, Response, NextFunction } from 'express';
import { z, ZodError } from 'zod';
import { sendSuccessResponse } from '@/common/helpers';
import { ValidationError } from '@/common/errors';
import {
  MAX_PUSH_BODY,
  MAX_PUSH_TITLE,
  MAX_TEST_RECIPIENTS,
  PUSH_AUDIENCES,
  PUSH_DESTINATIONS,
  PushDestination,
} from '@/common/pushBroadcast';
import { adminPushBroadcastService } from '@/services/adminPushBroadcast.service';

/**
 * Push messages to app users, each with their own first name. Base path: /api/admin/broadcast-push
 * (super admin only, mounted with requireAdminRole in the admin router).
 */
const router = Router();

const message = z.object({
  title: z.string().trim().min(1, 'Title is required').max(MAX_PUSH_TITLE, `Title: at most ${MAX_PUSH_TITLE} characters`),
  body: z.string().trim().min(1, 'Message is required').max(MAX_PUSH_BODY, `Message: at most ${MAX_PUSH_BODY} characters`),
  audience: z.enum(PUSH_AUDIENCES).default('all'),
  destination: z
    .enum(Object.keys(PUSH_DESTINATIONS) as [PushDestination, ...PushDestination[]])
    .default('notifications'),
  nameFallback: z.string().trim().max(30).optional(),
  preferenceCategory: z.string().trim().max(50).nullish(),
});

const testMessage = message.extend({
  emails: z
    .array(z.string().trim().email('Not an email address'))
    .min(1, 'Add at least one email')
    .max(MAX_TEST_RECIPIENTS, `At most ${MAX_TEST_RECIPIENTS} test accounts`),
});

const parse = <T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> => {
  try {
    return schema.parse(body);
  } catch (error) {
    if (error instanceof ZodError) {
      throw new ValidationError(
        'Validation failed',
        error.errors.map((e) => ({ path: e.path.join('.'), message: e.message })),
      );
    }
    throw error;
  }
};

router.get('/history', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const page = Number(req.query.page) || 1;
    const pageSize = Number(req.query.pageSize) || undefined;
    return sendSuccessResponse(res, await adminPushBroadcastService.history(page, pageSize));
  } catch (e) {
    next(e);
  }
});

router.get('/history/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    return sendSuccessResponse(res, await adminPushBroadcastService.details(req.params.id));
  } catch (e) {
    next(e);
  }
});

router.post('/preview', async (req: Request, res: Response, next: NextFunction) => {
  try {
    return sendSuccessResponse(res, await adminPushBroadcastService.preview(parse(message, req.body)));
  } catch (e) {
    next(e);
  }
});

router.post('/test', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { emails, ...input } = parse(testMessage, req.body);
    return sendSuccessResponse(res, await adminPushBroadcastService.sendTest(input, emails, req.admin!.id, req.ip));
  } catch (e) {
    next(e);
  }
});

router.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    return sendSuccessResponse(res, await adminPushBroadcastService.send(parse(message, req.body), req.admin!.id, req.ip));
  } catch (e) {
    next(e);
  }
});

export default router;
