import nodemailer from 'nodemailer';
import dotenv from 'dotenv';
import { Logger } from '../common';
import { Config } from '../common';
import * as fs from 'fs';
import * as path from 'path';
import * as handlebars from 'handlebars';
import { DynamicEmailOptions } from '../common/types/email.types';
import { QueueService } from './queue.service';
import { EmailJobData } from '../queue/types';
import { withDefaultEmailAttachments } from '../common/emailAttachments';
import { htmlToPlainText } from '../common/broadcastHtml.util';
import { getEmailTemplateIconContext } from '../common/emailSocialIcons';
import {
  APP_EMAIL_OPEN_BROWSE_MENTORS,
  APP_EMAIL_OPEN_CHAT,
  APP_EMAIL_OPEN_GROUP_SESSIONS,
  APP_EMAIL_OPEN_HOME,
  APP_EMAIL_OPEN_MENTORS,
  APP_EMAIL_OPEN_NOTIFICATIONS,
  APP_EMAIL_OPEN_ONBOARDING,
  APP_EMAIL_OPEN_PROFILE,
  APP_EMAIL_OPEN_REPORTS,
  APP_EMAIL_OPEN_SCHEDULE,
  APP_EMAIL_OPEN_SESSIONS,
  buildEmailOpenUrl,
} from '@/common/constants/appEmailLinks';

dotenv.config();

const OTP_SEND_ATTEMPTS = 3;

/** Network trouble or a temporary (4xx) SMTP reply; not bad credentials or a rejected address */
function isTransientSmtpError(error: any): boolean {
  if (['ETIMEDOUT', 'ECONNECTION', 'ESOCKET', 'ECONNRESET', 'EDNS'].includes(error?.code)) return true;
  const status = Number(error?.responseCode);
  return status >= 400 && status < 500;
}

export class EmailService {
  private transporter: nodemailer.Transporter;
  private logger: Logger;
  private baseLayout: string;
  private baseTemplate: handlebars.TemplateDelegate;
  private dynamicTemplate: handlebars.TemplateDelegate;
  private queueService: QueueService | null;

  constructor(queueService: QueueService | null) {
    this.queueService = queueService;

    // Initialize logger first for error logging
    this.logger = new Logger({
      service: 'email-service',
      level: process.env.LOG_LEVEL || 'info',
    });

    // Validate email configuration
    if (
      !Config.email.host ||
      Config.email.host.trim() === '' ||
      Config.email.host === 'mail'
    ) {
      const errorMsg = `Invalid SMTP_HOST configuration. Current value: "${
        Config.email.host || 'undefined'
      }". Please set SMTP_HOST in your .env file to a valid SMTP server (e.g., smtp.gmail.com, smtp.mailtrap.io, mail.yourdomain.com)`;
      this.logger.error(
        'Email service configuration error',
        new Error(errorMsg)
      );
      throw new Error(errorMsg);
    }

    if (!Config.email.user || !Config.email.password) {
      const errorMsg =
        'SMTP_USER and SMTP_PASSWORD must be configured in .env file';
      this.logger.error(
        'Email service configuration error',
        new Error(errorMsg)
      );
      throw new Error(errorMsg);
    }

    this.transporter = nodemailer.createTransport({
      host: Config.email.host,
      port: Config.email.port || 587,
      secure: Config.email.port === 465,
      auth: {
        user: Config.email.user,
        pass: Config.email.password,
      },
      tls: {
        // Disable certificate validation for shared hosting with mismatched certificates
        // This is safe when connecting to your own mail server
        rejectUnauthorized: false,
      },
      connectionTimeout: 10000, // 10 seconds connection timeout
      greetingTimeout: 10000, // 10 seconds greeting timeout
      socketTimeout: 10000, // 10 seconds socket timeout
    });

    this.logger.info('Email service initialized successfully', {
      host: Config.email.host,
      port: Config.email.port || 587,
      from: Config.email.from,
      user: Config.email.user?.substring(0, 3) + '***', // Log partial email for security
    });

    this.baseLayout = fs.readFileSync(
      path.join(__dirname, '../mails/partials/baseLayout.hbs'),
      'utf-8'
    );
    this.baseTemplate = handlebars.compile(this.baseLayout);

    const dynamicTemplatePath = path.join(
      __dirname,
      '../mails/partials/dynamic-template.hbs'
    );
    const dynamicTemplateContent = fs.readFileSync(
      dynamicTemplatePath,
      'utf-8'
    );
    this.dynamicTemplate = handlebars.compile(dynamicTemplateContent);

    this.loadPartials();
    this.registerHelpers();
  }

  private registerHelpers(): void {
    handlebars.registerHelper('eq', function (a, b) {
      return a === b;
    });

    handlebars.registerHelper('inc', function (value) {
      return parseInt(value) + 1;
    });

    /** Email CTA: {{openAppUrl "profile"}} or {{openAppUrl pathVariable}} */
    handlebars.registerHelper('openAppUrl', (path: unknown) => {
      const p = path != null && String(path).trim() ? String(path) : 'onboarding';
      return buildEmailOpenUrl(p);
    });
  }

  private loadPartials(): void {
    const partialsDir = path.join(__dirname, '../mails/partials');

    if (!fs.existsSync(partialsDir)) {
      this.logger.warn(`Partials directory not found: ${partialsDir}`);
      return;
    }

    const filenames = fs.readdirSync(partialsDir);

    filenames.forEach((filename: string) => {
      const matches = /^([^.]+)\.hbs$/.exec(filename);
      if (!matches) {
        return;
      }
      const name = matches[1];
      const filepath = path.join(partialsDir, filename);
      const template = fs.readFileSync(filepath, 'utf8');

      handlebars.registerPartial(name, handlebars.compile(template));
    });

    this.logger.info(`Loaded ${filenames.length} handlebars partials`);
  }

  public async sendEmail(options: EmailJobData): Promise<void> {
    const attachments = withDefaultEmailAttachments(options.attachments || [], options.compiledContent);

    const mailOptions = {
      from: options.from || process.env.SMTP_FROM,
      to: options.to,
      subject: options.subject,
      html: options.compiledContent,
      ...(options.text ? { text: options.text } : {}),
      attachments,
      ...(options.replyTo ? { replyTo: options.replyTo } : {}),
      ...(options.headers ? { headers: options.headers } : {}),
    };

    this.logger.info('📤 Attempting to send email', {
      to: options.to,
      subject: options.subject,
      from: mailOptions.from,
      hasAttachments: (mailOptions.attachments?.length || 0) > 0,
      timestamp: new Date().toISOString(),
    });

    try {
    await this.transporter.sendMail(mailOptions);

    this.logger.info('✅ Email sent successfully', {
      to: options.to,
      subject: options.subject,
      timestamp: new Date().toISOString(),
    });
    } catch (error: any) {
      const errorObj = error instanceof Error ? error : new Error(String(error));
      this.logger.error('❌ Failed to send email', errorObj, {
        to: options.to,
        subject: options.subject,
        errorCode: error.code,
        timestamp: new Date().toISOString(),
      });
      throw error; // Re-throw to let caller handle
    }
  }

  public generateEmailContent(data: any, partialName: string): string {
    const partial = handlebars.partials[partialName];
    if (!partial) {
      throw new Error(`Partial ${partialName} not found`);
    }

    const iconContext = getEmailTemplateIconContext();
    const enriched = { ...data, ...iconContext };
    const bodyContent = partial(enriched);
    
    // Check if the template is standalone HTML (starts with <!DOCTYPE html>)
    // If so, return it directly without wrapping in baseLayout
    if (bodyContent.trim().startsWith('<!DOCTYPE html>') || bodyContent.trim().startsWith('<!doctype html>')) {
      return bodyContent;
    }
    
    // Otherwise, wrap in baseLayout
    return this.baseTemplate({
      ...enriched,
      body: bodyContent,
      currentYear: new Date().getFullYear(),
    });
  }

  public async sendNotificationEmail(props: {
    to: string;
    subject: string;
    message: string;
    userName?: string;
    actionUrl?: string;
    actionText?: string;
  }): Promise<void> {
    const content = this.generateEmailContent(
      {
        userName: props.userName,
        message: props.message,
        actionUrl: props.actionUrl,
        actionText: props.actionText,
      },
      'notification'
    );
    if (this.queueService) {
      await this.queueService.sendEmail({
        to: props.to,
        subject: props.subject,
        compiledContent: content,
      });
    } else {
      // Send directly if no queue service
      await this.sendEmail({
        to: props.to,
        subject: props.subject,
        compiledContent: content,
      });
    }
  }

  public compileDynamicEmail(options: DynamicEmailOptions): string {
    const htmlContent = this.dynamicTemplate({
      title: options.data.title,
      sections: options.data.sections,
    });

    return htmlContent;
  }

  public async sendDynamicEmail(options: DynamicEmailOptions): Promise<void> {
    try {
      const compiledContent = this.compileDynamicEmail(options);

      const jobData = {
        to: options.to,
        subject: options.subject,
        compiledContent,
      };

      if (this.queueService) {
        await this.queueService.sendEmail(jobData);
      }

      this.logger.info('Dynamic email queued successfully', {
        to: options.to,
        subject: options.subject,
        sectionsCount: options.data.sections.length,
      });
    } catch (error) {
      this.logger.error(
        'Failed to queue dynamic email',
        error instanceof Error ? error : new Error(String(error)),
        {
          to: options.to,
          subject: options.subject,
        }
      );
      throw error;
    }
  }

  public async sendEmailWithTemplate(
    emailData: {
      to: string;
      subject: string;
      partialName: string;
      templateData: Record<string, any>;
      attachments?: { filename: string; path: string }[];
      headers?: Record<string, string>;
    },
    priority: number = 5
  ): Promise<void> {
    const content = this.generateEmailContent(
      emailData.templateData,
      emailData.partialName
    );

    const jobData: EmailJobData = {
      to: emailData.to,
      subject: emailData.subject,
      compiledContent: content,
      attachments: emailData.attachments,
      ...(emailData.headers ? { headers: emailData.headers } : {}),
    };

    if (this.queueService) {
      await this.queueService.sendEmail(jobData);
    } else {
      // Send directly if no queue service (for mentor app)
      await this.sendEmail(jobData);
    }
  }

  // New methods for specific email types
  public async sendPasswordResetEmail(
    to: string,
    userName: string,
    otp: string
  ): Promise<void> {
    await this.sendEmailWithTemplate({
      to,
      subject: 'Password Reset - Spiriment',
      partialName: 'password-reset',
      templateData: {
        title: 'Password Reset',
        userName,
        otp,
      },
    });
  }

  public async sendTransactionNotificationEmail(
    to: string,
    userName: string,
    message: string
  ): Promise<void> {
    await this.sendEmailWithTemplate({
      to,
      subject: 'Transaction Successful - Spiriment',
      partialName: 'transaction-notification',
      templateData: {
        title: 'Transaction Notification',
        userName,
        message,
      },
    });
  }

  public async sendWelcomeEmail(to: string, userName: string): Promise<void> {
    await this.sendEmailWithTemplate({
      to,
      subject: 'Welcome to Spiriment!',
      partialName: 'welcome-email',
      templateData: {
        title: 'Welcome to Spiriment',
        userName,
      },
    });
  }

  public async sendStationManagerInviteEmail(
    to: string,
    userName: string,
    message: string,
    password: string,
    email: string
  ): Promise<void> {
    await this.sendEmailWithTemplate({
      to,
      subject: 'Welcome to Spiriment',
      partialName: 'invite-station-manager',
      templateData: {
        title: 'Station Manager Invitation',
        userName,
        message,
        password,
        email,
      },
    });
  }

  public async sendGeneralNotificationEmail(
    to: string,
    userName: string,
    message: string,
    actionUrl?: string,
    actionText?: string
  ): Promise<void> {
    await this.sendEmailWithTemplate({
      to,
      subject: 'Notification - Spiriment',
      partialName: 'notification',
      templateData: {
        title: 'Notification',
        userName,
        message,
        actionUrl,
        actionText,
      },
    });
  }

  /** Mentor application outcomes (admin portal). Plain-text body in email. */
  public async sendMentorApplicationStatusEmail(props: {
    to: string;
    firstName: string;
    subject: string;
    message: string;
    actionUrl?: string;
    actionText?: string;
    attachments?: { filename: string; path: string }[];
  }): Promise<void> {
    await this.sendEmailWithTemplate({
      to: props.to,
      subject: props.subject,
      partialName: 'notification',
      templateData: {
        title: props.subject,
        userName: props.firstName || 'there',
        message: props.message,
        // HTTPS smart link for email clients — not spiriment://
        actionUrl: props.actionUrl || APP_EMAIL_OPEN_ONBOARDING,
        actionText: props.actionText || 'Open Spiriment',
      },
      attachments: props.attachments,
    });
  }

  public async sendEmailVerificationEmail(
    to: string,
    userName: string,
    verificationCode: string,
    isLogin: boolean = false
  ): Promise<void> {
    this.logger.info('📧 Sending email verification', {
      to,
      userName,
      isLogin,
      verificationCodeLength: verificationCode.length,
      timestamp: new Date().toISOString(),
    });

    try {
      const send = () =>
        this.sendEmailWithTemplate({
          to,
          // The code in the subject shows in the inbox preview and lock-screen banner, so
          // people can type it without opening (or finding) the email
          subject: `${verificationCode} is your Spiriment ${isLogin ? 'login' : 'verification'} code`,
          partialName: 'email-verification',
          templateData: {
            title: isLogin ? 'Login Verification' : 'Email Verification',
            userName,
            verificationCode,
            isLogin,
          },
        });
      // A sign-in code that never arrives locks the person out: retry the hiccups shared
      // mail servers have (timeouts, dropped connections, 4xx "try again later")
      for (let attempt = 1; ; attempt++) {
        try {
          await send();
          break;
        } catch (error: any) {
          if (attempt >= OTP_SEND_ATTEMPTS || !isTransientSmtpError(error)) throw error;
          this.logger.warn('Retrying verification email', {
            to,
            attempt,
            errorCode: error?.code,
            responseCode: error?.responseCode,
          });
          await new Promise((r) => setTimeout(r, attempt * 3000));
        }
      }

      this.logger.info('✅ Email verification sent successfully', {
        to,
        isLogin,
      });
    } catch (error) {
      this.logger.error(
        '❌ Failed to send email verification',
        error instanceof Error ? error : new Error(String(error)),
        {
          to,
          isLogin,
        }
      );
      throw error;
    }

    // Also log for development/testing
    this.logger.info(`🔐 OTP sent to ${to}: ${verificationCode}`, {
      purpose: isLogin ? 'login' : 'verification',
    });
  }

  public async sendAdminLoginCredentialsEmail(
    to: string,
    userName: string,
    message: string,
    password: string
  ): Promise<void> {
    await this.sendEmailWithTemplate({
      to,
      subject: 'Admin Login Credentials - Spiriment',
      partialName: 'admin-login-credentials',
      templateData: {
        title: 'Admin Login Credentials',
        userName,
        message,
        password,
      },
    });
  }

  public async sendAdminPasswordResetEmail(
    to: string,
    userName: string,
    token: string,
  ): Promise<void> {
    const adminUrl = process.env.FRONTEND_ADMIN_URL || 'http://localhost:3002';
    const actionUrl = `${adminUrl}/reset-password?token=${token}`;
    
    await this.sendEmailWithTemplate({
      to,
      subject: 'Password Reset Request - Spiriment Admin',
      partialName: 'notification-email',
      templateData: {
        title: 'Password Reset Request',
        greeting: `Hello ${userName},`,
        message: 'We received a request to reset your admin password. Click the button below to set up a new password. If you did not request this, you can safely ignore this email.',
        actionUrl,
        actionText: 'Reset Password',
      },
    });
  }

  public async sendAdminNewPasswordEmail(
    to: string,
    userName: string,
    password: string,
    url: string
  ): Promise<void> {
    await this.sendEmailWithTemplate({
      to,
      subject: 'Your New Admin Password - Spiriment',
      partialName: 'send-admin-new-password',
      templateData: {
        title: 'Your New Admin Password',
        userName,
        password,
        url,
        currentYear: new Date().getFullYear(),
      },
    });
  }

  public async sendSubUserLoginCredentialsEmail(
    to: string,
    userName: string,
    message: string,
    password: string
  ): Promise<void> {
    await this.sendEmailWithTemplate({
      to,
      subject: 'Welcome to Spiriment - Sub-User Account Created',
      partialName: 'send-user-login-credentials',
      templateData: {
        title: 'Welcome to Spiriment',
        userName,
        message,
        email: to,
        password,
        link: 'https://spiriment.com',
      },
    });
  }

  public async sendSessionRequestEmail(
    to: string,
    mentorName: string,
    menteeName: string,
    scheduledTime: string,
    duration: number,
    description?: string,
    sessionType?: string,
    appUrl?: string
  ): Promise<void> {
    await this.sendEmailWithTemplate({
      to,
      subject: `New Session Request from ${menteeName} - Spiriment`,
      partialName: 'session-request',
      templateData: {
        title: 'New Session Request',
        mentorName,
        menteeName,
        scheduledTime,
        duration,
        description,
        sessionType,
        appUrl: appUrl || APP_EMAIL_OPEN_SESSIONS,
      },
    });
  }

  public async sendSessionAcceptedEmail(
    to: string,
    menteeName: string,
    mentorName: string,
    scheduledTime: string,
    duration: number,
    sessionType?: string,
    appUrl?: string
  ): Promise<void> {
    await this.sendEmailWithTemplate({
      to,
      subject: `Session Accepted by ${mentorName} - Spiriment`,
      partialName: 'session-accepted',
      templateData: {
        title: 'Session Accepted',
        menteeName,
        mentorName,
        scheduledTime,
        duration,
        sessionType,
        appUrl: appUrl || APP_EMAIL_OPEN_SESSIONS,
      },
    });
  }

  public async sendSessionDeclinedEmail(
    to: string,
    menteeName: string,
    mentorName: string,
    scheduledTime: string,
    reason?: string,
    appUrl?: string
  ): Promise<void> {
    await this.sendEmailWithTemplate({
      to,
      subject: `Session Request Update - Spiriment`,
      partialName: 'session-declined',
      templateData: {
        title: 'Session Request Update',
        menteeName,
        mentorName,
        scheduledTime,
        reason,
        appUrl: appUrl || APP_EMAIL_OPEN_MENTORS,
      },
    });
  }

  public async sendSessionReminderEmail(
    to: string,
    userName: string,
    partnerName: string,
    scheduledTime: string,
    duration: number,
    timeUntil: string,
    role: 'mentor' | 'mentee',
    description?: string,
    sessionType?: string,
    location?: string,
    appUrl?: string
  ): Promise<void> {
    await this.sendEmailWithTemplate({
      to,
      subject: `⏰ Session Reminder: Your session starts ${timeUntil.toLowerCase() === 'now' ? '' : 'in '}${timeUntil} - Spiriment`,
      partialName: 'session-reminder',
      templateData: {
        title: `Session Reminder - ${timeUntil}`,
        userName,
        partnerName,
        scheduledTime,
        duration,
        timeUntil,
        isNow: timeUntil.toLowerCase() === 'now',
        role,
        description,
        sessionType,
        location,
        appUrl: appUrl || APP_EMAIL_OPEN_SESSIONS,
      },
    });
  }

  public async sendSessionRescheduleRequestEmail(
    to: string,
    mentorName: string,
    menteeName: string,
    currentScheduledTime: string,
    newScheduledTime: string,
    duration: number,
    reason?: string,
    message?: string,
    sessionType?: string,
    appUrl?: string
  ): Promise<void> {
    await this.sendEmailWithTemplate({
      to,
      subject: `📅 Session Reschedule Request from ${menteeName} - Spiriment`,
      partialName: 'session-reschedule-request',
      templateData: {
        title: 'Session Reschedule Request',
        mentorName,
        menteeName,
        currentScheduledTime,
        newScheduledTime,
        duration,
        reason,
        message,
        sessionType,
        appUrl: appUrl || APP_EMAIL_OPEN_SESSIONS,
      },
    });
  }

  public async sendSessionRescheduleAcceptedEmail(
    to: string,
    menteeName: string,
    mentorName: string,
    previousScheduledTime: string,
    newScheduledTime: string,
    duration: number,
    sessionType?: string,
    location?: string,
    appUrl?: string
  ): Promise<void> {
    await this.sendEmailWithTemplate({
      to,
      subject: `✅ Session Rescheduled - ${mentorName} Accepted - Spiriment`,
      partialName: 'session-reschedule-accepted',
      templateData: {
        title: 'Session Rescheduled',
        menteeName,
        mentorName,
        previousScheduledTime,
        newScheduledTime,
        duration,
        sessionType,
        location,
        appUrl: appUrl || APP_EMAIL_OPEN_SESSIONS,
      },
    });
  }

  public async sendSessionRescheduleDeclinedEmail(
    to: string,
    menteeName: string,
    mentorName: string,
    scheduledTime: string,
    duration: number,
    sessionType?: string,
    location?: string,
    reason?: string,
    appUrl?: string
  ): Promise<void> {
    await this.sendEmailWithTemplate({
      to,
      subject: `Session Time Confirmed - ${mentorName} - Spiriment`,
      partialName: 'session-reschedule-declined',
      templateData: {
        title: 'Session Time Confirmed',
        menteeName,
        mentorName,
        scheduledTime,
        duration,
        sessionType,
        location,
        reason,
        appUrl: appUrl || APP_EMAIL_OPEN_SESSIONS,
      },
    });
  }

  public async sendSessionAssignmentEmail(
    to: string,
    menteeName: string,
    mentorName: string,
    sessionDate: string,
    assignments: string[],
    appUrl?: string
  ): Promise<void> {
    await this.sendEmailWithTemplate({
      to,
      subject: `📝 New Assignments from ${mentorName} - Spiriment`,
      partialName: 'session-assignments',
      templateData: {
        title: 'New Session Assignments',
        menteeName,
        mentorName,
        sessionDate,
        assignments,
        assignmentCount: assignments.length,
        appUrl: appUrl || APP_EMAIL_OPEN_SESSIONS,
      },
    });
  }

  // Group Session Email Methods

  public async sendGroupSessionInvitation(props: {
    to: string;
    menteeName: string;
    mentorName: string;
    sessionTitle: string;
    sessionDescription: string;
    scheduledAt: Date;
    duration: number;
    groupSessionId: string;
    participantId: string;
  }): Promise<void> {
    const { format } = await import('date-fns');
    const scheduledTime = format(props.scheduledAt, "EEEE, MMMM d, yyyy 'at' h:mm a");

    await this.sendEmailWithTemplate({
      to: props.to,
      subject: `Group Session Invitation - ${props.sessionTitle} - Spiriment`,
      partialName: 'group-session-invitation',
      templateData: {
        title: 'Group Session Invitation',
        menteeName: props.menteeName,
        mentorName: props.mentorName,
        sessionTitle: props.sessionTitle,
        sessionDescription: props.sessionDescription,
        scheduledTime,
        duration: props.duration,
        groupSessionId: props.groupSessionId,
        participantId: props.participantId,
        acceptUrl: buildEmailOpenUrl(
          `group-sessions/${props.groupSessionId}/respond?accept=true`,
        ),
        declineUrl: buildEmailOpenUrl(
          `group-sessions/${props.groupSessionId}/respond?accept=false`,
        ),
        appUrl: APP_EMAIL_OPEN_GROUP_SESSIONS,
      },
    });
  }

  public async sendGroupSessionAcceptance(props: {
    to: string;
    mentorName: string;
    menteeName: string;
    sessionTitle: string;
    groupSessionId: string;
  }): Promise<void> {
    await this.sendEmailWithTemplate({
      to: props.to,
      subject: `${props.menteeName} Accepted Your Group Session - Spiriment`,
      partialName: 'group-session-acceptance',
      templateData: {
        title: 'Group Session Accepted',
        mentorName: props.mentorName,
        menteeName: props.menteeName,
        sessionTitle: props.sessionTitle,
        groupSessionId: props.groupSessionId,
        appUrl: buildEmailOpenUrl(`group-sessions/${props.groupSessionId}`),
      },
    });
  }

  public async sendGroupSessionDecline(props: {
    to: string;
    mentorName: string;
    menteeName: string;
    sessionTitle: string;
    groupSessionId: string;
    declineReason?: string;
  }): Promise<void> {
    await this.sendEmailWithTemplate({
      to: props.to,
      subject: `${props.menteeName} Declined Your Group Session - Spiriment`,
      partialName: 'group-session-decline',
      templateData: {
        title: 'Group Session Declined',
        mentorName: props.mentorName,
        menteeName: props.menteeName,
        sessionTitle: props.sessionTitle,
        declineReason: props.declineReason,
        groupSessionId: props.groupSessionId,
        appUrl: buildEmailOpenUrl(`group-sessions/${props.groupSessionId}`),
      },
    });
  }

  public async sendGroupSessionReminder(props: {
    to: string;
    userName: string;
    sessionTitle: string;
    scheduledAt: Date;
    duration: number;
    mentorName: string;
    timeUntilSession: string;
    groupSessionId: string;
  }): Promise<void> {
    const { format } = await import('date-fns');
    const scheduledTime = format(props.scheduledAt, "EEEE, MMMM d, yyyy 'at' h:mm a");

    await this.sendEmailWithTemplate({
      to: props.to,
      subject: `Reminder: Group Session "${props.sessionTitle}" ${props.timeUntilSession} - Spiriment`,
      partialName: 'group-session-reminder',
      templateData: {
        title: 'Group Session Reminder',
        userName: props.userName,
        sessionTitle: props.sessionTitle,
        scheduledTime,
        duration: props.duration,
        mentorName: props.mentorName,
        timeUntilSession: props.timeUntilSession,
        groupSessionId: props.groupSessionId,
        appUrl: buildEmailOpenUrl(`group-sessions/${props.groupSessionId}`),
      },
    });
  }

  public async sendGroupSessionCancellation(props: {
    to: string;
    menteeName: string;
    mentorName: string;
    sessionTitle: string;
    cancellationReason?: string;
  }): Promise<void> {
    await this.sendEmailWithTemplate({
      to: props.to,
      subject: `Group Session Cancelled - ${props.sessionTitle} - Spiriment`,
      partialName: 'group-session-cancellation',
      templateData: {
        title: 'Group Session Cancelled',
        menteeName: props.menteeName,
        mentorName: props.mentorName,
        sessionTitle: props.sessionTitle,
        cancellationReason: props.cancellationReason,
        appUrl: APP_EMAIL_OPEN_SCHEDULE,
      },
    });
  }

  /** Monthly report (data from MonthlyReportService.emailData) with one-click unsubscribe */
  public async sendMonthlyReportEmail(props: {
    to: string;
    subject: string;
    unsubscribeUrl: string;
    [key: string]: unknown;
  }): Promise<void> {
    await this.sendEmailWithTemplate({
      to: props.to,
      subject: props.subject,
      partialName: 'monthly-report',
      templateData: { ...props, title: props.subject, currentYear: new Date().getFullYear() },
      // Gmail and Yahoo expect one-click unsubscribe on regular mail like this
      headers: {
        'List-Unsubscribe': `<${props.unsubscribeUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    });
  }

  /** Family reading report, to the plan owner on the last day of the month */
  public async sendFamilyReportEmail(props: {
    to: string;
    subject: string;
    unsubscribeUrl: string;
    [key: string]: unknown;
  }): Promise<void> {
    await this.sendEmailWithTemplate({
      to: props.to,
      subject: props.subject,
      partialName: 'family-report',
      templateData: { ...props, title: props.subject, currentYear: new Date().getFullYear() },
      headers: {
        'List-Unsubscribe': `<${props.unsubscribeUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    });
  }

  public async sendAssignmentReminderEmail(props: {
    to: string;
    mentorName: string;
    menteeName: string;
    sessionDate: string;
    sessionId: string;
  }): Promise<void> {
    await this.sendEmailWithTemplate({
      to: props.to,
      subject: `Reminder: Add assignments for your session with ${props.menteeName} - Spiriment`,
      partialName: 'assignment-reminder',
      templateData: {
        title: 'Assignment Reminder',
        ...props,
        sessionOpenUrl: buildEmailOpenUrl(`sessions/${props.sessionId}/notes`),
        currentYear: new Date().getFullYear(),
      },
    });
  }

  public async sendMissedSessionEmail(props: {
    to: string;
    userName: string;
    sessionTitle: string;
    scheduledTime: string;
    sessionId: string;
  }): Promise<void> {
    await this.sendEmailWithTemplate({
      to: props.to,
      subject: `Missed Session: ${props.sessionTitle} - Spiriment`,
      partialName: 'missed-session',
      templateData: {
        ...props,
        rescheduleOpenUrl: buildEmailOpenUrl(
          `sessions/reschedule/${props.sessionId}`,
        ),
        currentYear: new Date().getFullYear(),
      },
    });
  }

  public async sendFamilyPlanWelcomeEmail(props: {
    to: string;
    memberName: string;
    ownerName: string;
    planName: string;
    tierLabel: string;
    ageDiscountPercent?: number;
  }): Promise<void> {
    await this.sendEmailWithTemplate({
      to: props.to,
      subject: `You've been added to ${props.planName} on Spiriment`,
      partialName: 'family-plan-welcome',
      templateData: {
        title: 'Family Plan Welcome',
        ...props,
        ageDiscountPercent: props.ageDiscountPercent && props.ageDiscountPercent > 0
          ? props.ageDiscountPercent
          : undefined,
      },
    });
  }

  public async sendFamilyPlanActivatedEmail(props: {
    to: string;
    memberName: string;
    ownerName: string;
    planName: string;
    tierLabel: string;
  }): Promise<void> {
    await this.sendEmailWithTemplate({
      to: props.to,
      subject: `You're all set — your ${props.tierLabel} plan is active`,
      partialName: 'family-plan-activated',
      templateData: {
        title: "You're All Set",
        ...props,
      },
    });
  }

  public async sendSubscriptionCancelledEmail(props: {
    to: string;
    firstName: string;
    tierLabel: string;
    accessUntilLabel: string;
  }): Promise<void> {
    await this.sendEmailWithTemplate({
      to: props.to,
      subject: 'Your Spiriment subscription cancellation is confirmed',
      partialName: 'subscription-cancelled',
      templateData: {
        title: 'Subscription Cancelled',
        ...props,
      },
    });
  }

  public async sendSubscriptionEndedEmail(props: {
    to: string;
    firstName: string;
    tierLabel: string;
  }): Promise<void> {
    await this.sendEmailWithTemplate({
      to: props.to,
      subject: 'Your Spiriment paid plan has ended',
      partialName: 'subscription-ended',
      templateData: {
        title: 'Subscription Ended',
        ...props,
      },
    });
  }

  /**
   * Admin campaign broadcast.
   * - layout 'branded' (default): logo + footer template.
   * - layout 'plain': a simple letter with no logo or colours; Gmail puts these in Primary more often.
   * From: props.from (a BROADCAST_SENDERS mailbox) or SMTP_FROM.
   */
  public async sendBroadcastCampaignEmail(props: {
    to: string;
    subject: string;
    htmlContent: string;
    firstName?: string;
    unsubscribeUrl?: string;
    replyTo?: string;
    from?: string;
    layout?: 'branded' | 'plain';
  }): Promise<void> {
    const spirimentInfo = 'info@spiriment.com';
    const content = this.generateEmailContent(
      {
        title: props.subject,
        htmlContent: props.htmlContent,
        firstName: props.firstName,
        unsubscribeUrl: props.unsubscribeUrl,
      },
      props.layout === 'plain' ? 'broadcast-plain' : 'broadcast'
    );

    const fromAddress = props.from?.trim() || process.env.SMTP_FROM || spirimentInfo;
    const from = props.from?.trim() ? `"Spiriment" <${fromAddress}>` : fromAddress;

    await this.sendEmail({
      to: props.to,
      subject: props.subject,
      compiledContent: content,
      text: htmlToPlainText(content),
      from,
      replyTo: props.replyTo?.trim() || spirimentInfo,
      ...(props.unsubscribeUrl
        ? {
            headers: {
              'List-Unsubscribe': `<${props.unsubscribeUrl}>`,
              'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
            },
          }
        : {}),
    });
  }
}
