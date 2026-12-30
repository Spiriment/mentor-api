import { Router, Request, Response, NextFunction } from 'express';
import { authenticateToken } from '../middleware/auth.middleware';
import { prayerRequestService } from '@/services/prayerRequest.service';

/** Prayer requests between a mentor and their mentee. Base path: /api/prayer-requests */
const router = Router();

router.use(authenticateToken);

const send = (fn: (req: Request) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json({ success: true, data: await fn(req) });
  } catch (err) {
    next(err);
  }
};

/** ?with=<userId> for one person; without it, everything I shared or was asked to pray for */
router.get(
  '/',
  send((req) => prayerRequestService.list(req.user!.id, typeof req.query.with === 'string' ? req.query.with : undefined)),
);

router.post('/', send((req) => prayerRequestService.create(req.user!.id, req.body?.partnerId, req.body?.text)));

router.post('/:id/praying', send((req) => prayerRequestService.praying(req.user!.id, req.params.id)));

router.post('/:id/answered', send((req) => prayerRequestService.answer(req.user!.id, req.params.id, req.body?.note)));

router.delete('/:id', send((req) => prayerRequestService.remove(req.user!.id, req.params.id)));

export default router;
