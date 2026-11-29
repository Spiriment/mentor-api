import { Router, Request, Response, NextFunction } from 'express';
import { authenticateToken } from '../middleware/auth.middleware';
import { activityService } from '@/services/activity.service';

/** Activity calendar (free for everyone). Base path: /api/activity */
const router = Router();

router.use(authenticateToken);

router.get('/:year/:month', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await activityService.getMonth(req.user!.id, Number(req.params.year), Number(req.params.month));
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

export default router;
