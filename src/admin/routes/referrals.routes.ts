import { Router, Request, Response, NextFunction } from 'express';
import { sendSuccessResponse } from '@/common/helpers';
import { adminReferralService } from '@/services/adminReferral.service';

/** Who invited whom with referral codes. Base path: /api/admin/referrals (any admin, like Users) */
const router = Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    return sendSuccessResponse(res, await adminReferralService.listReferrers());
  } catch (e) {
    next(e);
  }
});

router.get('/:referrerId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!UUID.test(req.params.referrerId)) return sendSuccessResponse(res, { referred: [] });
    return sendSuccessResponse(res, await adminReferralService.listReferredBy(req.params.referrerId));
  } catch (e) {
    next(e);
  }
});

export default router;
