import { monthlyReportService } from '@/services/monthlyReport.service';
import { familyReportService } from '@/services/familyReport.service';
import { sessionCallTimeService } from '@/services/sessionCallTime.service';
import * as cron from "node-cron";
import { DataSource } from "typeorm";
import { logger, redis } from "@/config/int-services";
import { RedisClient } from "@/common";
import { SessionReminderService } from "@/services/sessionReminder.service";
import { StreakNotificationService } from "@/services/streakNotification.service";
import { ReengagementService } from "@/services/reengagement.service";
import { OnboardingReminderService } from "@/services/onboardingReminder.service";
import { notificationSchedulerService } from "@/services/notificationScheduler.service";
import { MonthlySummaryService } from "@/services/monthlySummary.service";
import { sessionAutoUpdateService } from "@/services/sessionAutoUpdate.service";
import { AssignmentReminderService } from "@/services/assignmentReminder.service";
import { EmailService } from "./email.service";
import { pruneCronRuns, runCronOnce } from "@/common/cronRuns";
import { SubscriptionService } from "@/services/subscription.service";
import { adminOrgPlanService } from "@/services/adminOrgPlan.service";
import { mrrSnapshotService } from "@/services/mrrSnapshot.service";
import { webhookIdempotencyService } from "@/services/webhookIdempotency.service";
import { quizNotificationService } from "@/services/quizNotification.service";
import { adminBroadcastService } from "@/services/adminBroadcast.service";
import { birthdayService } from "@/services/birthday.service";

export class CronService {
  private dataSource: DataSource;
  private tasks: Map<string, cron.ScheduledTask> = new Map();
  private sessionReminderService: SessionReminderService | null = null;
  private streakNotificationService: StreakNotificationService | null = null;
  private reengagementService: ReengagementService | null = null;
  private onboardingReminderService: OnboardingReminderService | null = null;
  private monthlySummaryService: MonthlySummaryService | null = null;
  private assignmentReminderService: AssignmentReminderService | null = null;

  constructor(dataSource: DataSource) {
    this.dataSource = dataSource;
  }

  /**
   * cron.schedule, but each run is claimed in cron_runs first, so when several backend
   * processes are up only one of them runs the job (see common/cronRuns.ts).
   */
  private scheduleOnce(
    name: string,
    expression: string,
    job: () => Promise<unknown>,
    options: { timezone: string }
  ): cron.ScheduledTask {
    return cron.schedule(
      expression,
      async () => {
        try {
          await runCronOnce(name, job, { log: logger });
        } catch (error) {
          logger.error(
            `Error in cron job ${name}:`,
            error instanceof Error ? error : new Error(String(error))
          );
        }
      },
      options
    );
  }

  /**
   * Initialize and start all cron jobs
   */
  startAllCronJobs(): void {
    logger.info("Starting all cron jobs...");

    // Initialize email service and session reminder service
    try {
      // Pass null for queueService - EmailService will send emails directly
      const emailService = new EmailService(null);
      this.sessionReminderService = new SessionReminderService(emailService);

      // Schedule session reminder job - runs every minute
      // This checks for sessions starting in 1 hour and 15 minutes
      const sessionReminderTask = this.scheduleOnce(
        "session-15min-reminder",
        "* * * * *", // Every minute
        async () => {
          // Run 1-hour reminders
          try {
            await this.sessionReminderService?.send1HourReminders();
          } catch (error) {
            logger.error(
              "Error in 1-hour session reminder cron job:",
              error instanceof Error ? error : new Error(String(error))
            );
          }

          // Run 24-hour reminders
          try {
            await this.sessionReminderService?.send24HourReminders();
          } catch (error) {
            logger.error(
              "Error in 24-hour session reminder cron job:",
              error instanceof Error ? error : new Error(String(error))
            );
          }

          // Run 15-minute reminders
          try {
            await this.sessionReminderService?.send15MinuteReminders();
          } catch (error) {
            logger.error(
              "Error in 15-minute session reminder cron job:",
              error instanceof Error ? error : new Error(String(error))
            );
          }

          // Run "Starting Now" reminders
          try {
            await this.sessionReminderService?.sendStartReminders();
          } catch (error) {
            logger.error(
              'Error in "Starting Now" session reminder cron job:',
              error instanceof Error ? error : new Error(String(error))
            );
          }
        },
        {
          timezone: "UTC",
        }
      );

      this.tasks.set("session-15min-reminder", sessionReminderTask);
      logger.info("Session 15-minute reminder cron job scheduled");

      // Initialize streak notification service
      this.streakNotificationService = new StreakNotificationService();

      // Schedule streak reminder job - runs twice daily at 8 PM user time (approximately)
      // We run at 12:00 PM UTC and 8:00 PM UTC to cover most timezones
      const streakReminderTask = this.scheduleOnce("streak-reminder", "0 12,20 * * *", // At 12:00 PM and 8:00 PM UTC daily
        async () => {
          try {
            await this.streakNotificationService?.sendStreakReminders();
          } catch (error) {
            logger.error(
              "Error in streak reminder cron job:",
              error instanceof Error ? error : new Error(String(error))
            );
          }
        },
        {
          timezone: "UTC",
        }
      );

      this.tasks.set("streak-reminder", streakReminderTask);
      logger.info("Streak reminder cron job scheduled (twice daily)");

      // Initialize re-engagement service
      this.reengagementService = new ReengagementService(emailService);

      // Schedule re-engagement job - runs once daily at 10:00 AM UTC
      const reengagementTask = this.scheduleOnce("reengagement", "0 10 * * *", // At 10:00 AM UTC daily
        async () => {
          try {
            await this.reengagementService?.sendReengagementNotifications();
          } catch (error) {
            logger.error(
              "Error in re-engagement cron job:",
              error instanceof Error ? error : new Error(String(error))
            );
          }
        },
        {
          timezone: "UTC",
        }
      );

      this.tasks.set("reengagement", reengagementTask);
      logger.info("Re-engagement cron job scheduled (daily at 10 AM UTC)");

      // Incomplete onboarding reminders — day 1 / 3 / 7 after signup
      this.onboardingReminderService = new OnboardingReminderService(emailService);
      const onboardingReminderTask = this.scheduleOnce("onboarding-reminder", "30 11 * * *", // 11:30 AM UTC daily
        async () => {
          try {
            await this.onboardingReminderService?.sendOnboardingReminders();
          } catch (error) {
            logger.error(
              "Error in onboarding reminder cron job:",
              error instanceof Error ? error : new Error(String(error))
            );
          }
        },
        {
          timezone: "UTC",
        }
      );
      this.tasks.set("onboarding-reminder", onboardingReminderTask);
      logger.info("Onboarding reminder cron job scheduled (daily at 11:30 AM UTC)");

      // Schedule notification processing job - runs every minute
      const notificationProcessingTask = this.scheduleOnce("notification-processing", "* * * * *", // Every minute
        async () => {
          try {
            await notificationSchedulerService.processPendingNotifications();
          } catch (error) {
            logger.error(
              "Error in notification processing cron job:",
              error instanceof Error ? error : new Error(String(error))
            );
          }
        },
        {
          timezone: "UTC",
        }
      );

      this.tasks.set("notification-processing", notificationProcessingTask);
      logger.info("Notification processing cron job scheduled (every minute)");

      // Initialize monthly summary service
      this.monthlySummaryService = new MonthlySummaryService();

      // Schedule monthly report job - runs at 00:00 on the 1st of every month
      // Hourly: each member gets last month's report at about 8 AM their time on the 1st
      // (the old midnight-UTC run used server time, which reported the month before last)
      const monthlyReportTask = this.scheduleOnce("monthly-report", "5 * * * *",
        async () => {
          try {
            await monthlyReportService.sendDueReports(emailService);
          } catch (error) {
            logger.error(
              "Error in monthly report cron job:",
              error instanceof Error ? error : new Error(String(error))
            );
          }
        },
        {
          timezone: "UTC",
        }
      );

      this.tasks.set("monthly-report", monthlyReportTask);
      logger.info("Monthly report cron job scheduled (hourly; 8 AM local on the 1st)");

      // Hourly: each family plan owner gets the family reading report from 6 PM their time
      // on the last day of the month (or the next morning if that was missed)
      const familyReportTask = this.scheduleOnce("family-report", "10 * * * *",
        async () => {
          try {
            await familyReportService.sendDueReports(emailService);
          } catch (error) {
            logger.error(
              "Error in family report cron job:",
              error instanceof Error ? error : new Error(String(error))
            );
          }
        },
        {
          timezone: "UTC",
        }
      );

      this.tasks.set("family-report", familyReportTask);

      // Every 30 minutes: save how long each closed session's call really lasted (from Stream)
      const sessionCallTimeTask = this.scheduleOnce("session-call-time", "20,50 * * * *",
        async () => {
          try {
            await sessionCallTimeService.recordDue();
          } catch (error) {
            logger.error(
              "Error in session call time cron job:",
              error instanceof Error ? error : new Error(String(error))
            );
          }
        },
        {
          timezone: "UTC",
        }
      );
      this.tasks.set("session-call-time", sessionCallTimeTask);
      logger.info("Family report cron job scheduled (hourly; 6 PM local on the last day of the month)");

      // Schedule missed session check job - runs every 30 minutes
      const missedSessionCheckTask = this.scheduleOnce("missed-session-check", "*/30 * * * *",
        async () => {
          try {
            await sessionAutoUpdateService.checkMissedSessions();
          } catch (error) {
            logger.error(
              "Error in missed session check cron job:",
              error instanceof Error ? error : new Error(String(error))
            );
          }
        },
        {
          timezone: "UTC",
        }
      );

      this.tasks.set("missed-session-check", missedSessionCheckTask);
      logger.info("Missed session check cron job scheduled (every 30 minutes)");

      // Initialize assignment reminder service
      this.assignmentReminderService = new AssignmentReminderService(
        this.dataSource,
        emailService
      );

      // Schedule assignment reminder job - runs every hour
      // Sends reminder to mentors who completed a session ~24hrs ago but haven't added assignments
      const assignmentReminderTask = this.scheduleOnce("assignment-reminder", "0 * * * *", // Every hour
        async () => {
          try {
            await this.assignmentReminderService?.sendAssignmentReminders();
          } catch (error) {
            logger.error(
              "Error in assignment reminder cron job:",
              error instanceof Error ? error : new Error(String(error))
            );
          }
        },
        {
          timezone: "UTC",
        }
      );

      this.tasks.set("assignment-reminder", assignmentReminderTask);
      logger.info("Assignment reminder cron job scheduled (every hour)");

      // Every hour at :20: one reminder to mentees whose assignments are still open a few days on
      const assignmentNudgeTask = this.scheduleOnce("assignment-nudge", "20 * * * *",
        async () => {
          try {
            const { sessionAssignmentService } = await import("../services/sessionAssignment.service");
            const sent = await sessionAssignmentService.sendNudges();
            if (sent) logger.info(`Assignment nudge: reminded ${sent} mentee(s)`);
          } catch (error) {
            logger.error(
              "Error in assignment nudge cron job:",
              error instanceof Error ? error : new Error(String(error))
            );
          }
        },
        {
          timezone: "UTC",
        }
      );

      this.tasks.set("assignment-nudge", assignmentNudgeTask);
      logger.info("Assignment nudge cron job scheduled (every hour)");

      // ── Subscription cron jobs ──────────────────────────────────────────────
      const subEmailService = new EmailService(null);
      const subscriptionService = new SubscriptionService(subEmailService);

      // Daily at 09:00 UTC — trial reminders (3 days out and 1 day out)
      const trialReminderTask = this.scheduleOnce("trial-reminder", "0 9 * * *",
        async () => {
          try {
            const threeDay = await subscriptionService.getExpiringTrials(3);
            for (const sub of threeDay) {
              if (sub.user?.email) {
                await subscriptionService.sendTrialReminderEmail(sub.user, 3);
              }
            }
            const oneDay = await subscriptionService.getExpiringTrials(1);
            for (const sub of oneDay) {
              if (sub.user?.email) {
                await subscriptionService.sendTrialReminderEmail(sub.user, 1);
              }
            }
            logger.info(`Trial reminder emails sent: 3-day=${threeDay.length}, 1-day=${oneDay.length}`);
          } catch (err) {
            logger.error("Error in trial reminder cron", err instanceof Error ? err : new Error(String(err)));
          }
        },
        { timezone: "UTC" }
      );
      this.tasks.set("trial-reminder", trialReminderTask);
      logger.info("Trial reminder cron job scheduled (daily 09:00 UTC)");

      // Daily at 10:00 UTC — convert expired trials to Free
      const trialConvertTask = this.scheduleOnce("trial-convert", "0 10 * * *",
        async () => {
          try {
            const converted = await subscriptionService.convertExpiredTrials();
            if (converted > 0) {
              logger.info(`Converted ${converted} expired trials to Free`);
            }
          } catch (err) {
            logger.error("Error in trial conversion cron", err instanceof Error ? err : new Error(String(err)));
          }
        },
        { timezone: "UTC" }
      );
      this.tasks.set("trial-convert", trialConvertTask);
      logger.info("Trial conversion cron job scheduled (daily 10:00 UTC)");

      // Hourly at :05 — Premium granted from the admin ends on its end date (e.g. mentors' free access)
      const adminGrantEndTask = this.scheduleOnce("admin-grant-end", "5 * * * *",
        async () => {
          try {
            const userIds = await subscriptionService.endExpiredAdminGrants();
            if (userIds.length > 0) {
              logger.info(`Ended ${userIds.length} admin-granted subscription(s) past their end date`, { userIds });
            }
          } catch (err) {
            logger.error("Error ending admin-granted subscriptions", err instanceof Error ? err : new Error(String(err)));
          }
        },
        { timezone: "UTC" }
      );
      this.tasks.set("admin-grant-end", adminGrantEndTask);
      logger.info("Admin grant end cron job scheduled (hourly at :05)");

      // Daily at 11:00 UTC — downgrade past_due accounts after 1-day grace period
      const gracePeriodTask = this.scheduleOnce("grace-period-downgrade", "0 11 * * *",
        async () => {
          try {
            const overdue = await subscriptionService.getPastDueSubscriptions();
            let downgraded = 0;
            for (const sub of overdue) {
              if (!sub.user) continue;
              try {
                await subscriptionService.downgradeToFree(sub.user.id);
                await adminOrgPlanService.releaseChurchMembership(sub.user.id);
                await subscriptionService.sendGracePeriodDowngradeEmail(sub.user);
                downgraded += 1;
              } catch (err) {
                logger.error(
                  'Grace period downgrade failed for user',
                  err instanceof Error ? err : new Error(String(err)),
                  { userId: sub.user.id },
                );
              }
            }
            if (downgraded > 0) {
              logger.info(`Downgraded ${downgraded} past_due accounts to Free after grace period`);
            }
          } catch (err) {
            logger.error("Error in grace period downgrade cron", err instanceof Error ? err : new Error(String(err)));
          }
        },
        { timezone: "UTC" }
      );
      this.tasks.set("grace-period-downgrade", gracePeriodTask);
      logger.info("Grace period downgrade cron job scheduled (daily 11:00 UTC)");

      // Daily at 07:30 UTC — the 30% youth discount ends when a member turns 19
      const youthDiscountTask = this.scheduleOnce("youth-discount-expiry", "30 7 * * *",
        async () => {
          try {
            const { runYouthDiscountExpiry } = await import("@/services/youthDiscountExpiry.service");
            const { family, personal, failed } = await runYouthDiscountExpiry();
            if (family || personal || failed) {
              logger.info(`Youth discount ended: ${family} family seats, ${personal} personal, ${failed} failed`);
            }
          } catch (err) {
            logger.error("Error in youth discount expiry cron", err instanceof Error ? err : new Error(String(err)));
          }
        },
        { timezone: "UTC" }
      );
      this.tasks.set("youth-discount-expiry", youthDiscountTask);
      logger.info("Youth discount expiry cron job scheduled (daily 07:30 UTC)");

      // Daily at 08:00 UTC — this month's invoice for churches with automatic invoicing on
      const churchAutoInvoiceTask = this.scheduleOnce("church-auto-invoice", "0 8 * * *",
        async () => {
          try {
            const { churchBillingService } = await import("@/services/churchBilling.service");
            const { sent, failed } = await churchBillingService.runAutoInvoices();
            if (sent || failed) {
              logger.info(`Automatic church invoices: ${sent} sent, ${failed} failed`);
            }
          } catch (err) {
            logger.error("Error in church auto-invoice cron", err instanceof Error ? err : new Error(String(err)));
          }
        },
        { timezone: "UTC" }
      );
      this.tasks.set("church-auto-invoice", churchAutoInvoiceTask);
      logger.info("Church auto-invoice cron job scheduled (daily 08:00 UTC)");

      // Daily at 09:30 UTC — refresh open church invoices from Stripe, alert on overdue ones
      const churchInvoiceTask = this.scheduleOnce("church-invoice-reconcile", "30 9 * * *",
        async () => {
          try {
            const { checked, overdueAlerts } = await adminOrgPlanService.reconcileChurchInvoices();
            if (checked > 0) {
              logger.info(`Church invoices reconciled: ${checked} open, ${overdueAlerts} newly overdue`);
            }
          } catch (err) {
            logger.error("Error in church invoice reconcile cron", err instanceof Error ? err : new Error(String(err)));
          }
        },
        { timezone: "UTC" }
      );
      this.tasks.set("church-invoice-reconcile", churchInvoiceTask);
      logger.info("Church invoice reconcile cron job scheduled (daily 09:30 UTC)");

      // Daily at 00:15 UTC — persist MRR snapshot for admin revenue history
      const mrrSnapshotTask = this.scheduleOnce("mrr-snapshot", "15 0 * * *",
        async () => {
          try {
            await mrrSnapshotService.captureCurrentMonthSnapshot();
          } catch (err) {
            logger.error(
              "Error in MRR snapshot cron",
              err instanceof Error ? err : new Error(String(err)),
            );
          }
        },
        { timezone: "UTC" },
      );
      this.tasks.set("mrr-snapshot", mrrSnapshotTask);
      logger.info("MRR snapshot cron job scheduled (daily 00:15 UTC)");

      const webhookPruneTask = this.scheduleOnce("webhook-idempotency-prune", "45 0 * * *",
        async () => {
          try {
            const deleted = await webhookIdempotencyService.pruneOlderThanDays(90);
            if (deleted > 0) {
              logger.info(`Pruned ${deleted} processed webhook events older than 90 days`);
            }
          } catch (err) {
            logger.error(
              "Error in webhook idempotency prune cron",
              err instanceof Error ? err : new Error(String(err)),
            );
          }
        },
        { timezone: "UTC" },
      );
      this.tasks.set("webhook-idempotency-prune", webhookPruneTask);
      logger.info("Webhook idempotency prune cron scheduled (daily 00:45 UTC)");

      const churchHistoryPruneTask = this.scheduleOnce("church-history-prune", "50 0 * * *",
        async () => {
          try {
            const { churchPortalHistory } = await import("@/church-portal/services/churchPortalHistory.service");
            const deleted = await churchPortalHistory.pruneExpired();
            if (deleted > 0) {
              logger.info(`Pruned ${deleted} church portal history entries older than a year`);
            }
          } catch (err) {
            logger.error(
              "Error in church portal history prune cron",
              err instanceof Error ? err : new Error(String(err)),
            );
          }
        },
        { timezone: "UTC" },
      );
      this.tasks.set("church-history-prune", churchHistoryPruneTask);
      logger.info("Church portal history prune cron scheduled (daily 00:50 UTC)");

      // Weekly quiz reminder — every Monday at 9:00 AM UTC
      const weeklyQuizTask = this.scheduleOnce("weekly-quiz-reminder", "0 9 * * 1",
        async () => {
          try {
            await quizNotificationService.sendWeeklyQuizReminder();
          } catch (err) {
            logger.error(
              "Error in weekly quiz notification cron",
              err instanceof Error ? err : new Error(String(err)),
            );
          }
        },
        { timezone: "UTC" },
      );
      this.tasks.set("weekly-quiz-reminder", weeklyQuizTask);
      logger.info("Weekly quiz reminder cron scheduled (every Monday 09:00 UTC)");

      const broadcastScheduleTask = this.scheduleOnce("broadcast-schedule", "* * * * *",
        async () => {
          try {
            await adminBroadcastService.processScheduledCampaigns();
          } catch (err) {
            logger.error(
              "Error in broadcast schedule cron",
              err instanceof Error ? err : new Error(String(err)),
            );
          }
        },
        { timezone: "UTC" },
      );
      this.tasks.set("broadcast-schedule", broadcastScheduleTask);
      logger.info("Broadcast schedule cron scheduled (every minute UTC)");

      // Birthday blessings — every hour; greets people at 8 AM on their own clock
      const birthdayTask = this.scheduleOnce("birthday-greetings", "0 * * * *",
        async () => {
          try {
            await birthdayService.sendBirthdayGreetings();
          } catch (err) {
            logger.error(
              "Error in birthday greetings cron",
              err instanceof Error ? err : new Error(String(err)),
            );
          }
        },
        { timezone: "UTC" },
      );
      this.tasks.set("birthday-greetings", birthdayTask);
      logger.info("Birthday greetings cron scheduled (hourly, 8 AM local per user)");

      const cronRunsPruneTask = this.scheduleOnce(
        "cron-runs-prune",
        "55 0 * * *",
        async () => {
          const deleted = await pruneCronRuns(14);
          if (deleted > 0) logger.info(`Pruned ${deleted} cron run records older than 14 days`);
        },
        { timezone: "UTC" }
      );
      this.tasks.set("cron-runs-prune", cronRunsPruneTask);
      logger.info("Cron runs prune cron scheduled (daily 00:55 UTC — retains 14 days)");

    } catch (error) {
      logger.error(
        "Error initializing cron jobs:",
        error instanceof Error ? error : new Error(String(error))
      );
    }

    logger.info(`Started ${this.tasks.size} cron jobs`);
  }

  /**
   * Stop all cron jobs
   */
  stopAllCronJobs(): void {
    logger.info("Stopping all cron jobs...");

    for (const [name, task] of this.tasks) {
      task.stop();
      logger.info(`Stopped cron job: ${name}`);
    }

    this.tasks.clear();
    logger.info("All cron jobs stopped");
  }

  /**
   * Get status of all cron jobs
   */
  getCronJobsStatus(): Record<
    string,
    { running: boolean; name: string; schedule: string }
  > {
    const status: Record<
      string,
      { running: boolean; name: string; schedule: string }
    > = {};

    for (const [name, task] of this.tasks) {
      status[name] = {
        running: task.getStatus() === "scheduled",
        name,
        schedule: this.getScheduleForTask(name),
      };
    }

    return status;
  }

  /**
   * Get schedule for a specific task
   */
  private getScheduleForTask(taskName: string): string {
    switch (taskName) {
      case "leaderboard-update":
        return "0 * * * * (Every hour)";
      case "session-15min-reminder":
        return "* * * * * (Every minute)";
      case "streak-reminder":
        return "0 12,20 * * * (Twice daily at 12 PM and 8 PM UTC)";
      case "reengagement":
        return "0 10 * * * (Daily at 10 AM UTC)";
      case "onboarding-reminder":
        return "30 11 * * * (Daily at 11:30 AM UTC)";
      case "notification-processing":
        return "* * * * * (Every minute)";
      case "monthly-report":
        return "5 * * * * (Hourly; 8 AM local on the 1st)";
      case "session-call-time":
        return "20,50 * * * * (Every 30 minutes)";
      case "family-report":
        return "10 * * * * (Hourly; 6 PM local on the last day of the month)";
      case "missed-session-check":
        return "*/30 * * * * (Every 30 minutes)";
      case "assignment-reminder":
        return "0 * * * * (Every hour)";
      case "trial-reminder":
        return "0 9 * * * (Daily at 9 AM UTC)";
      case "trial-convert":
        return "0 10 * * * (Daily at 10 AM UTC)";
      case "grace-period-downgrade":
        return "0 11 * * * (Daily at 11 AM UTC)";
      case "mrr-snapshot":
        return "15 0 * * * (Daily at 00:15 UTC)";
      case "webhook-idempotency-prune":
        return "45 0 * * * (Daily at 00:45 UTC — retains 90 days)";
      case "church-history-prune":
        return "50 0 * * * (Daily at 00:50 UTC — retains 1 year)";
      case "broadcast-schedule":
        return "* * * * * (Every minute)";
      case "weekly-quiz-reminder":
        return "0 9 * * 1 (Every Monday 09:00 UTC)";
      case "cron-runs-prune":
        return "55 0 * * * (Daily at 00:55 UTC — retains 14 days)";
      default:
        return "Unknown";
    }
  }

  /**
   * Start a specific cron job
   */
  startCronJob(name: string): boolean {
    const task = this.tasks.get(name);
    if (!task) {
      logger.error(`Cron job not found: ${name}`);
      return false;
    }

    try {
      task.start();
      logger.info(`Started cron job: ${name}`);
      return true;
    } catch (error) {
      logger.error(`Failed to start cron job ${name}:`, error as Error);
      return false;
    }
  }

  /**
   * Stop a specific cron job
   */
  stopCronJob(name: string): boolean {
    const task = this.tasks.get(name);
    if (!task) {
      logger.error(`Cron job not found: ${name}`);
      return false;
    }

    try {
      task.stop();
      logger.info(`Stopped cron job: ${name}`);
      return true;
    } catch (error) {
      logger.error(`Failed to stop cron job ${name}:`, error as Error);
      return false;
    }
  }

  /**
   * Get the number of registered cron jobs
   */
  getCronJobsCount(): number {
    return this.tasks.size;
  }

  /**
   * Check if any cron jobs are running
   */
  hasRunningCronJobs(): boolean {
    for (const task of this.tasks.values()) {
      if (task.getStatus() === "scheduled") {
        return true;
      }
    }
    return false;
  }

  /**
   * Force run a specific task
   */
  async forceRunTask(taskName: string): Promise<boolean> {
    try {
      switch (taskName) {
        case "session-15min-reminder":
          if (this.sessionReminderService) {
            await this.sessionReminderService.send15MinuteReminders();
            logger.info(`Force run completed for task: ${taskName}`);
            return true;
          } else {
            logger.error(`Session reminder service not initialized`);
            return false;
          }
        case "streak-reminder":
          if (this.streakNotificationService) {
            await this.streakNotificationService.sendStreakReminders();
            logger.info(`Force run completed for task: ${taskName}`);
            return true;
          } else {
            logger.error(`Streak notification service not initialized`);
            return false;
          }
        case "reengagement":
          if (this.reengagementService) {
            await this.reengagementService.sendReengagementNotifications();
            logger.info(`Force run completed for task: ${taskName}`);
            return true;
          } else {
            logger.error(`Re-engagement service not initialized`);
            return false;
          }
        case "onboarding-reminder":
          if (this.onboardingReminderService) {
            await this.onboardingReminderService.sendOnboardingReminders();
            logger.info(`Force run completed for task: ${taskName}`);
            return true;
          } else {
            logger.error(`Onboarding reminder service not initialized`);
            return false;
          }
        default:
          logger.error(`Unknown task: ${taskName}`);
          return false;
      }
    } catch (error) {
      logger.error(`Error force running task ${taskName}:`, error as Error);
      return false;
    }
  }
}
