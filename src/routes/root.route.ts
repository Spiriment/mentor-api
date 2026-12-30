import { Router } from 'express';
import { pushTokenController } from '../controllers/pushToken.controller';
import { authenticateToken } from '../middleware/auth.middleware';
import { appReleaseService } from '@/services/appRelease.service';
import { logger, jwt } from '../config/int-services';
import path from 'path';
import { QueueBoard, QueueManager } from '../queue';
import { QueueService } from '../core/queue.service';
import { AppDataSource } from '../config/data-source';
import { EmailService } from '../core/email.service';
import { createAuthRoutes } from './auth.routes';
import { menteeProfileRoutes } from './menteeProfile.routes';
import { mentorProfileRoutes } from './mentorProfile.routes';
import { mentorsRoutes } from './mentors.routes';
import { mentorRoutes } from './mentor.routes';
import { uploadRoutes } from './upload.routes';
import { streakRoutes } from './streak.routes';
import { sessionRoutes } from './session.routes';
import { sessionAssignmentRoutes } from './sessionAssignment.routes';
import { bibleRoutes } from './bible.routes';
import { bibleUserRoutes } from './bibleUser.routes';
import studyRoutes from '@/controllers/study.controller';
import chatRoutes from '@/routes/chat.routes';
import appNotificationRoutes from './appNotification.routes';
import sessionReviewRoutes from './sessionReview.routes';
import groupSessionRoutes from './groupSession.routes';
import mentorshipRequestRoutes from './mentorshipRequest.routes';
import pushTokenRoutes from './pushToken.routes';
import { monthlySummaryRoutes } from './monthlySummary.routes';
import { familyReportRoutes } from './familyReport.routes';
import { streamRoutes } from './stream.routes';
import { contactRoutes } from './contact.routes';
import { demoVisitorRoutes } from './demoVisitor.routes';
import { supportRoutes } from './support.routes';
import { blogRoutes } from './blog.routes';
import { faqRoutes } from './faq.routes';
import { SystemConfigService } from '@/core/systemConfig.service';
import { Config } from '@/config';
import { EncryptionServiceImpl } from '@/common';
import { createChurchPortalRouter } from '@/church-portal/router';
import { openAppHandler } from '@/controllers/openApp.controller';
import subscriptionRoutes from './subscription.routes';
import revenueCatWebhookRoutes from './revenueCatWebhook.routes';
import familyPlanRoutes from './familyPlan.routes';
import aiRoutes from './ai.routes';
import quizRoutes from './quiz.routes';
import referralRoutes from './referral.routes';
import marketingRoutes from './marketing.routes';
import safetyRoutes from './safety.routes';
import activityRoutes from './activity.routes';
import wordChallengeRoutes from './wordChallenge.routes';
import prayerRequestRoutes from './prayerRequest.routes';
import { mentorshipEndingSupported } from '@/services/mentorCapacity.service';
import { prayerRequestsSupported } from '@/services/prayerRequest.service';

let queueManager: QueueManager | null = null;
let queueService: QueueService | null = null;
let emailService: EmailService | null = null;
let systemConfigService: SystemConfigService | null = null;
let encryptService: EncryptionServiceImpl | null = null;

const initializeServices = () => {
  if (!emailService) {
    // For mentor app, we don't need queue services - create email service directly
    emailService = new EmailService(null); // Pass null for queueService
    encryptService = new EncryptionServiceImpl(Config.encryption);

    logger.info('Mentor app services initialized (no queue system)');
  }
  return {
    queueManager: null,
    queueService: null,
    emailService,
    systemConfigService: null,
    encryptService,
  };
};

const getQueueBoard = () => {
  const services = initializeServices();
  return QueueBoard.getInstance(services.queueManager!);
};

const createRootRoutes = () => {
  const rootRouter = Router();

  rootRouter.get('/health', async (req, res) => {
    const healthCheck = {
      status: 'ok',
      service: process.env.SERVICE_NAME || 'mentor-app-api',
      version: process.env.SERVICE_VERSION || '1.0.0',
      environment: process.env.NODE_ENV || 'development',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      checks: {
        database: 'unknown',
        server: 'ok',
      },
    };

    // Check database connection
    try {
      if (AppDataSource.isInitialized) {
        // Try a simple query to verify connection
        await AppDataSource.query('SELECT 1');
        healthCheck.checks.database = 'connected';
      } else {
        healthCheck.checks.database = 'not_initialized';
      }
    } catch (error) {
      healthCheck.checks.database = 'error';
      healthCheck.status = 'degraded';
    }

    // Return appropriate status code
    const statusCode = healthCheck.status === 'ok' ? 200 : 503;
    res.status(statusCode).json(healthCheck);
  });

  /** Public smart link for email CTAs — opens spiriment:// with store fallback. */
  rootRouter.get('/open-app', openAppHandler);

  /** Public (no auth — must work before login): latest/minimum app versions + store links. */
  rootRouter.get('/api/app/version', async (_req, res, next) => {
    try {
      const [info, endMentorship, prayerRequests] = await Promise.all([
        appReleaseService.getPublicVersionInfo(),
        mentorshipEndingSupported(),
        prayerRequestsSupported(),
      ]);
      // features: what this server can do, so a newer app hides buttons an older server can't handle
      res.json({ success: true, data: { ...info, features: { endMentorship, prayerRequests } } });
    } catch (error) {
      next(error);
    }
  });

  rootRouter.use('/api/auth', (req, res, next) => {
    const services = initializeServices();
    if (!services.encryptService) {
      throw new Error('Encryption service not initialized');
    }
    if (!services.emailService) {
      throw new Error('Email service not initialized');
    }
    const authRoutes = createAuthRoutes(
      jwt,
      services.encryptService,
      null,
      AppDataSource,
      services.emailService
    );
    authRoutes(req, res, next);
  });

  // Mentee profile routes
  rootRouter.use('/api/mentee-profiles', menteeProfileRoutes);

  // Mentor profile routes
  rootRouter.use('/api/mentor-profiles', mentorProfileRoutes);

  // Mentors routes (for mentees to browse)
  rootRouter.use('/api/mentors', mentorsRoutes);

  // Mentor routes (for mentors to access dashboard and mentees)
  rootRouter.use('/api/mentor', mentorRoutes);

  // Upload routes
  rootRouter.use('/api/upload', uploadRoutes);

  // Streak routes
  rootRouter.use('/api/auth/streak', streakRoutes);

  // Session routes
  rootRouter.use('/api/sessions', sessionRoutes);

  // Assignments mentees check off
  rootRouter.use('/api/assignments', sessionAssignmentRoutes);

  // Bible routes - register user routes FIRST to avoid matching /:book/:chapter
  rootRouter.use('/api/bible/user', bibleUserRoutes);
  rootRouter.use('/api/bible', bibleRoutes);

  // Study routes
  rootRouter.use('/api/study', studyRoutes);

  // Chat routes
  rootRouter.use('/api/chat', chatRoutes);

  // Notification routes
  rootRouter.use('/api/notifications', appNotificationRoutes);

  // Session review routes
  rootRouter.use('/api/session-reviews', sessionReviewRoutes);

  // Group session routes
  rootRouter.use('/api/sessions/group', groupSessionRoutes);

  // Mentorship request routes
  rootRouter.use('/api/mentorship-requests', mentorshipRequestRoutes);

  // Report routes
  rootRouter.use('/api/reports/monthly', monthlySummaryRoutes);
  rootRouter.use('/api/reports/family', familyReportRoutes);

  // Push token routes
  rootRouter.use('/api/users/push-token', pushTokenRoutes);
  rootRouter.post('/api/users/app-info', authenticateToken, pushTokenController.saveAppInfo);


  // Stream video call routes
  rootRouter.use('/api/stream', streamRoutes);

  // Website interaction routes
  rootRouter.use('/api/contact', contactRoutes);
  rootRouter.use('/api/demo-visitors', demoVisitorRoutes);
  rootRouter.use('/api/support', supportRoutes);
  rootRouter.use('/api/blog', blogRoutes);
  rootRouter.use('/api/faq', faqRoutes);

  // Subscription routes
  rootRouter.use('/api/subscription', subscriptionRoutes);

  // Family plan routes
  rootRouter.use('/api/family', familyPlanRoutes);

  // AI routes (Pro+ gated)
  rootRouter.use('/api/ai', aiRoutes);
  rootRouter.use('/api/quiz', quizRoutes);

  // RevenueCat webhook (Apple IAP events)
  rootRouter.use('/api/revenuecat/webhook', revenueCatWebhookRoutes);

  // Referral routes
  rootRouter.use('/api/referral', referralRoutes);

  // Marketing (public unsubscribe, etc.)
  rootRouter.use('/api/marketing', marketingRoutes);

  // Report & block
  rootRouter.use('/api/safety', safetyRoutes);

  // Activity calendar
  rootRouter.use('/api/activity', activityRoutes);
  rootRouter.use('/api/challenges', wordChallengeRoutes);
  rootRouter.use('/api/prayer-requests', prayerRequestRoutes);

  // Public email icons (store buttons in broadcasts)
  rootRouter.use(
    '/email-icons',
    require('express').static(
      path.join(__dirname, '../mails/assets/email-icons'),
      { maxAge: '7d' }
    )
  );

  // Church portal routes
  rootRouter.use('/api/church-portal', (req, res, next) => {
    const services = initializeServices();
    createChurchPortalRouter(services.emailService!)(req, res, next);
  });

  // Admin routes
  const adminRoutes = require('./admin.routes').default;
  rootRouter.use('/api/admin', adminRoutes);

  // Serve uploaded files statically
  rootRouter.use('/uploads', (req, res, next) => {
    const uploadsPath = path.join(process.cwd(), 'uploads');
    require('express').static(uploadsPath)(req, res, next);
  });

  rootRouter.use('/bullboard', (req, res, next) => {
    const board = getQueueBoard();
    board.getRouter()(req, res, next);
  });

  rootRouter.get('/*', (req, res) => {
    res.json({
      status: 'error',
      message: 'Route not found',
    });
  });

  return rootRouter;
};

export { createRootRoutes };
