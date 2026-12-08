import express, { Router } from 'express';
import { familyReportController } from '../controllers/familyReport.controller';

const router = Router();

router.get('/unsubscribe', familyReportController.unsubscribePage);
router.post('/unsubscribe', express.urlencoded({ extended: false }), familyReportController.unsubscribe);

export { router as familyReportRoutes };
