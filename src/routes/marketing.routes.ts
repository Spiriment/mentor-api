import { Router } from 'express';
import { MarketingController } from '@/controllers/marketing.controller';

const router = Router();

router.get('/unsubscribe', MarketingController.unsubscribe);
// Gmail/Yahoo one-click unsubscribe (List-Unsubscribe-Post) POSTs to the same URL.
router.post('/unsubscribe', MarketingController.unsubscribe);

export default router;
