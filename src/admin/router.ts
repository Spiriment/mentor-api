import { ADMIN_ROLE } from '@/common/constants/adminRoles';
import { requireAdminRole } from './middleware/requireAdminRole.middleware';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { jwt } from '@/config/int-services';
import { validate } from '@/common';
import { adminController } from '../controllers/admin.controller';
import { adminMentorApplicationController } from '@/controllers/adminMentorApplication.controller';
import { adminAuditLogController } from '@/controllers/adminAuditLog.controller';
import { createAdminAuthMiddleware } from './middleware/adminAuth.middleware';
import { adminAuditLogQuerySchema } from '@/validation/adminPhase5.validation';
import authRoutes from './routes/auth.routes';
import dashboardRoutes from './routes/dashboard.routes';
import mentorApplicationsRoutes from './routes/mentorApplications.routes';
import mentorsRoutes from './routes/mentors.routes';
import usersRoutes from './routes/users.routes';
import subscriptionsRoutes from './routes/subscriptions.routes';
import plansRoutes from './routes/plans.routes';
import settingsRoutes from './routes/settings.routes';
import exportsRoutes from './routes/exports.routes';
import reportsRoutes from './routes/reports.routes';
import safetyRoutes from './routes/safety.routes';
import adminUsersRoutes from './routes/adminUsers.routes';
import profileRoutes from './routes/profile.routes';
import notificationsRoutes from './routes/notifications.routes';
import searchRoutes from './routes/search.routes';
import churchPortalsRoutes from './routes/churchPortals.routes';
import sessionsRoutes from './routes/sessions.routes';
import quizzesRoutes from './routes/quizzes.routes';
import { blogRoutes } from '@/routes/blog.routes';
import { faqRoutes } from '@/routes/faq.routes';
import { contactRoutes } from '@/routes/contact.routes';
import supportRoutes from './routes/support.routes';
import broadcastsRoutes from './routes/broadcasts.routes';
import invoicesRoutes from './routes/invoices.routes';
import receiptsRoutes from './routes/receipts.routes';
import demoVisitorsRoutes from './routes/demoVisitors.routes';
import referralsRoutes from './routes/referrals.routes';

const adminAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: { message: 'Too many requests to admin auth' },
  },
});

const adminProtectedLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 2000,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: { message: 'Too many admin API requests' },
  },
});

/**
 * Admin API — base path `/api/admin`.
 * Part D: ADMIN_PORTAL_SPECIFICATION.md
 */
export function createAdminRouter(): Router {
  const router = Router();

  router.use('/auth', adminAuthLimiter, authRoutes);

  const protectedAdmin = Router();
  protectedAdmin.use(adminProtectedLimiter);
  protectedAdmin.use(createAdminAuthMiddleware(jwt));

  protectedAdmin.use('/dashboard', dashboardRoutes);
  protectedAdmin.use('/mentor-applications', mentorApplicationsRoutes);
  protectedAdmin.use('/mentors', mentorsRoutes);
  protectedAdmin.use('/users', usersRoutes);
  protectedAdmin.use('/subscriptions', subscriptionsRoutes);
  protectedAdmin.use('/plans', plansRoutes);
  protectedAdmin.use('/settings', settingsRoutes);
  protectedAdmin.use('/exports', exportsRoutes);
  protectedAdmin.use('/reports', reportsRoutes);
  protectedAdmin.use('/safety', safetyRoutes);
  protectedAdmin.use('/admin-users', adminUsersRoutes);
  protectedAdmin.use('/profile', profileRoutes);
  protectedAdmin.use('/notifications', notificationsRoutes);
  protectedAdmin.use('/search', searchRoutes);
  protectedAdmin.use('/church-portals', churchPortalsRoutes);
  protectedAdmin.use('/sessions', sessionsRoutes);
  protectedAdmin.use('/quizzes', quizzesRoutes);
  protectedAdmin.use('/blog', blogRoutes);
  protectedAdmin.use('/faq', faqRoutes);
  protectedAdmin.use('/contact', contactRoutes);
  protectedAdmin.use('/support', supportRoutes);
  protectedAdmin.use('/broadcasts', broadcastsRoutes);
  protectedAdmin.use('/invoices', invoicesRoutes);
  protectedAdmin.use('/receipts', receiptsRoutes);
  protectedAdmin.use('/demo-visitors', demoVisitorsRoutes);
  protectedAdmin.use('/referrals', referralsRoutes);

  protectedAdmin.get(
    '/message-templates/:templateId',
    adminMentorApplicationController.getTemplatePreview
  );
  protectedAdmin.get(
    '/audit-log',
    validate(adminAuditLogQuerySchema, 'query'),
    adminAuditLogController.list
  );

  // Pushes to every user — super admin only, like Broadcasts (was open to any admin role)
  protectedAdmin.post(
    '/broadcast-push',
    requireAdminRole(ADMIN_ROLE.SUPER_ADMIN),
    adminController.broadcastPushNotification
  );

  router.use(protectedAdmin);

  return router;
}
