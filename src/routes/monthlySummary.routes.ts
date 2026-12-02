import express, { Router } from 'express';
import { monthlyReportController } from '../controllers/monthlyReport.controller';
import { MonthlySummaryController } from '../controllers/monthlySummary.controller';
import { authenticateToken } from '../middleware/auth.middleware';
import { requireSubscription } from '../middleware/requireSubscription.middleware';

const monthlySummaryController = new MonthlySummaryController();
const router = Router();

// Unsubscribe link in the monthly email: works without signing in (signed per user)
router.get('/unsubscribe', monthlyReportController.unsubscribePage);
router.post('/unsubscribe', express.urlencoded({ extended: false }), monthlyReportController.unsubscribe);

router.use(authenticateToken);

// The member's "monthly report email" switch (no plan needed: it only turns an email off/on)
router.get('/email-preference', monthlyReportController.getEmailPreference);
router.put('/email-preference', monthlyReportController.setEmailPreference);

router.get('/:year/:month', requireSubscription('basic'), monthlySummaryController.getMonthlySummary);
router.post('/generate/:year/:month', requireSubscription('basic'), monthlySummaryController.generateSummary);

export { router as monthlySummaryRoutes };
