import { Request, Response, NextFunction } from 'express';
import {
  SessionService,
  CreateSessionDTO,
  UpdateSessionDTO,
  CreateAvailabilityDTO,
} from '../services/session.service';
import { sendSuccessResponse } from '@/common/helpers';
import { AppDataSource } from '@/config/data-source';
import { assignmentNotificationText, newAssignments } from '@/common/sessionAssignments';
import { Logger } from '@/common';
import { AppError } from '@/common/errors';
import { StatusCodes } from 'http-status-codes';
import {
  Session,
  SESSION_STATUS,
  SESSION_TYPE,
  SESSION_DURATION,
} from '@/database/entities/session.entity';

export class SessionController {
  private sessionService: SessionService;
  private logger: Logger;

  constructor() {
    this.sessionService = new SessionService();
    this.logger = new Logger({
      service: 'session-controller',
      level: process.env.LOG_LEVEL || 'info',
    });
  }

  /**
   * Create a new session
   * POST /api/sessions
   */
  createSession = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user; // Set by auth middleware

      if (!user) {
        throw new AppError('User not authenticated', StatusCodes.UNAUTHORIZED);
      }

      if (user.role !== 'mentee') {
        throw new AppError(
          'Only mentees can create sessions',
          StatusCodes.FORBIDDEN
        );
      }

      const sessionData: CreateSessionDTO = {
        mentorId: req.body.mentorId,
        menteeId: user.id,
        scheduledAt: new Date(req.body.scheduledAt),
        type: req.body.type,
        duration: req.body.duration,
        title: req.body.title,
        description: req.body.description,
        meetingLink: req.body.meetingLink,
        meetingId: req.body.meetingId,
        meetingPassword: req.body.meetingPassword,
        location: req.body.location,
        isRecurring: req.body.isRecurring,
        recurringPattern: req.body.recurringPattern,
      };

      const session = await this.sessionService.createSession(sessionData);

      this.logger.info('Session created successfully', {
        sessionId: session.id,
        mentorId: sessionData.mentorId,
        menteeId: sessionData.menteeId,
      });

      return sendSuccessResponse(
        res,
        {
          session,
          message: 'Session created successfully',
        },
        StatusCodes.CREATED
      );
    } catch (error: any) {
      this.logger.error('Error creating session', error);
      next(error);
    }
  };

  /**
   * Update session details
   * PUT /api/sessions/:sessionId
   */
  updateSession = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;

      if (!user) {
        throw new AppError('User not authenticated', StatusCodes.UNAUTHORIZED);
      }

      const { sessionId } = req.params;
      const updateData: UpdateSessionDTO = req.body;

      const session = await this.sessionService.updateSession(
        sessionId,
        updateData,
        user.id
      );

      this.logger.info('Session updated successfully', {
        sessionId,
        userId: user.id,
      });

      return sendSuccessResponse(res, {
        session,
        message: 'Session updated successfully',
      });
    } catch (error: any) {
      this.logger.error('Error updating session', error);
      next(error);
    }
  };

  /**
   * Get user's sessions
   * GET /api/sessions
   */
  getUserSessions = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;

      if (!user) {
        throw new AppError('User not authenticated', StatusCodes.UNAUTHORIZED);
      }

      if (!user.role || (user.role !== 'mentor' && user.role !== 'mentee')) {
        throw new AppError('Invalid user role', StatusCodes.BAD_REQUEST);
      }

      const options = {
        status: req.query.status as SESSION_STATUS,
        limit: req.query.limit ? parseInt(req.query.limit as string) : 20,
        offset: req.query.offset ? parseInt(req.query.offset as string) : 0,
        upcoming: req.query.upcoming === 'true',
        past: req.query.past === 'true',
        menteeId: req.query.menteeId as string,
        mentorId: req.query.mentorId as string,
      };

      const result = await this.sessionService.getUserSessions(
        user.id,
        user.role,
        options
      );

      return sendSuccessResponse(res, {
        sessions: result.sessions,
        total: result.total,
        pagination: {
          limit: options.limit,
          offset: options.offset,
          total: result.total,
          pages: Math.ceil(result.total / options.limit),
        },
        message: 'Sessions retrieved successfully',
      });
    } catch (error: any) {
      this.logger.error('Error getting user sessions', error);
      next(error);
    }
  };

  /**
   * Get a specific session
   * GET /api/sessions/:sessionId
   */
  getSessionById = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;

      if (!user) {
        throw new AppError('User not authenticated', StatusCodes.UNAUTHORIZED);
      }

      const { sessionId } = req.params;
      const session = await this.sessionService.getSessionById(
        sessionId,
        user.id
      );

      return sendSuccessResponse(res, {
        session,
        message: 'Session retrieved successfully',
      });
    } catch (error: any) {
      this.logger.error('Error getting session by ID', error);
      next(error);
    }
  };

  /**
   * Cancel a session
   * DELETE /api/sessions/:sessionId
   */
  cancelSession = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;

      if (!user) {
        throw new AppError('User not authenticated', StatusCodes.UNAUTHORIZED);
      }

      const { sessionId } = req.params;
      const reason = req.body.reason;

      const session = await this.sessionService.cancelSession(
        sessionId,
        user.id,
        reason
      );

      this.logger.info('Session cancelled successfully', {
        sessionId,
        userId: user.id,
      });

      return sendSuccessResponse(res, {
        session,
        message: 'Session cancelled successfully',
      });
    } catch (error: any) {
      this.logger.error('Error cancelling session', error);
      next(error);
    }
  };

  /**
   * Get mentor availability
   * GET /api/sessions/mentor/:mentorId/availability
   */
  getMentorAvailability = async (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    try {
      const { mentorId } = req.params;
      const availability = await this.sessionService.getMentorAvailability(
        mentorId
      );

      return sendSuccessResponse(res, {
        availability,
        message: 'Mentor availability retrieved successfully',
      });
    } catch (error: any) {
      this.logger.error('Error getting mentor availability', error);
      next(error);
    }
  };

  /**
   * Get available time slots for a mentor on a specific date
   * GET /api/sessions/mentor/:mentorId/availability/:date
   */
  getAvailableSlots = async (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    try {
      const { mentorId, date } = req.params;
      // Calendar day in the viewer's zone (?tz=Area/City, sent by current app builds)
      const day = String(date).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || isNaN(new Date(`${day}T00:00:00Z`).getTime())) {
        throw new AppError('Invalid date format', StatusCodes.BAD_REQUEST);
      }
      const tz = typeof req.query.tz === 'string' ? req.query.tz : undefined;

      const slots = await this.sessionService.getAvailableSlots(mentorId, day, tz);

      return sendSuccessResponse(res, {
        mentorId,
        date: day,
        slots,
        message: 'Available slots retrieved successfully',
      });
    } catch (error: any) {
      this.logger.error('Error getting available slots', error);
      next(error);
    }
  };

  /**
   * Create mentor availability
   * POST /api/sessions/availability
   */
  createAvailability = async (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    try {
      const user = req.user;

      if (!user) {
        throw new AppError('User not authenticated', StatusCodes.UNAUTHORIZED);
      }

      if (user.role !== 'mentor') {
        throw new AppError(
          'Only mentors can set availability',
          StatusCodes.FORBIDDEN
        );
      }

      const availabilityData: CreateAvailabilityDTO = {
        mentorId: user.id,
        dayOfWeek: req.body.dayOfWeek,
        startTime: req.body.startTime,
        endTime: req.body.endTime,
        slotDuration: req.body.slotDuration,
        timezone: req.body.timezone,
        specificDate: req.body.specificDate
          ? new Date(req.body.specificDate)
          : undefined,
        breaks: req.body.breaks,
        notes: req.body.notes,
      };

      const availability = await this.sessionService.createAvailability(
        availabilityData
      );

      this.logger.info('Mentor availability created successfully', {
        availabilityId: availability.id,
        mentorId: user.id,
      });

      return sendSuccessResponse(
        res,
        {
          availability,
          message: 'Availability created successfully',
        },
        StatusCodes.CREATED
      );
    } catch (error: any) {
      this.logger.error('Error creating availability', error);
      next(error);
    }
  };

  /**
   * Update session status (for starting/ending sessions)
   * PATCH /api/sessions/:sessionId/status
   */
  updateSessionStatus = async (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    try {
      const user = req.user;

      if (!user) {
        throw new AppError('User not authenticated', StatusCodes.UNAUTHORIZED);
      }

      const { sessionId } = req.params;
      const { status } = req.body;

      if (!Object.values(SESSION_STATUS).includes(status)) {
        throw new AppError('Invalid session status', StatusCodes.BAD_REQUEST);
      }

      // Time window, allowed transitions and startedAt/endedAt are enforced in
      // SessionService.updateSession (common/sessionUpdateRules)
      const updateData: UpdateSessionDTO = { status };

      const session = await this.sessionService.updateSession(
        sessionId,
        updateData,
        user.id
      );

      this.logger.info('Session status updated successfully', {
        sessionId,
        status,
        userId: user.id,
      });

      return sendSuccessResponse(res, {
        session,
        message: 'Session status updated successfully',
      });
    } catch (error: any) {
      this.logger.error('Error updating session status', error);
      next(error);
    }
  };

  /**
   * Add session notes, summary, and assignments
   * PATCH /api/sessions/:sessionId/notes
   */
  addSessionNotes = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { sessionId } = req.params;
      const { notes, summary, assignments } = req.body;
      const user = req.user;

      if (!user) {
        throw new AppError('User not authenticated', StatusCodes.UNAUTHORIZED);
      }

      // What the mentee already had, so only newly added assignments notify them
      const before = await AppDataSource.getRepository(Session).findOne({
        where: { id: sessionId },
        select: ['id', 'assignments'],
      });

      const updateData: UpdateSessionDTO = {
        mentorNotes: notes,
        sessionSummary: summary,
        assignments: assignments,
      };

      const session = await this.sessionService.updateSession(
        sessionId,
        updateData,
        user.id
      );

      this.logger.info('Session notes added successfully', {
        sessionId,
        mentorId: user.id,
      });

      // The items the mentee checks off follow the list (they're also synced whenever read)
      try {
        const { sessionAssignmentService } = await import('../services/sessionAssignment.service');
        await sessionAssignmentService.syncAssignments(session.id);
      } catch (syncError: any) {
        this.logger.error('Failed to sync session assignments', syncError, { sessionId });
      }

      // Only when assignments were added: saving again or editing the summary used to email
      // the mentee the same assignments each time
      const added = newAssignments(before?.assignments, assignments);
      if (added.length > 0 && session.mentee) {
        try {
          const { getAppNotificationService } = await import('../services/appNotification.service');
          const { AppNotificationType } = await import('../database/entities/appNotification.entity');
          const { pushNotificationService } = await import('../services/pushNotification.service');
          const mentorFirst = session.mentor?.firstName || '';
          const { title, body } = assignmentNotificationText(mentorFirst, added);
          const data = {
            type: 'session_assignments',
            sessionId: session.id,
            mentorId: session.mentorId,
            count: added.length,
          };
          await getAppNotificationService().createNotification({
            userId: session.menteeId,
            type: AppNotificationType.SESSION_ASSIGNMENTS,
            title,
            message: body,
            data,
          });
          if (session.mentee.pushToken) {
            await pushNotificationService.sendToUser({
              userId: session.menteeId,
              pushToken: session.mentee.pushToken,
              title,
              body,
              data,
              channelId: 'session-reminders',
            });
          }
        } catch (notifyError: any) {
          // The notes are saved; a failed notification mustn't fail the request
          this.logger.error('Failed to notify mentee of new assignments', notifyError, { sessionId });
        }
      }

      if (added.length > 0) {
        try {
          const { getEmailService, formatUserName } = await import('../services/emailHelper');
          const emailService = getEmailService();
          
          // Format session date in the mentee's timezone
          const menteeTimezone = session.mentee?.timezone || 'UTC';
          const sessionDate = new Date(session.scheduledAt).toLocaleDateString('en-US', {
            weekday: 'long',
            month: 'long',
            day: 'numeric',
            year: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
            timeZone: menteeTimezone,
          });

          const mentorName = formatUserName(session.mentor);
          const menteeName = formatUserName(session.mentee);

          await emailService.sendSessionAssignmentEmail(
            session.mentee.email,
            menteeName,
            mentorName,
            sessionDate,
            assignments
          );

          this.logger.info('Assignment email sent successfully', {
            sessionId,
            menteeEmail: session.mentee.email,
            assignmentCount: assignments.length,
          });
        } catch (emailError: any) {
          // Log email error but don't fail the request
          this.logger.error('Failed to send assignment email', emailError, {
            sessionId,
            menteeId: session.menteeId,
          });
        }
      }

      return sendSuccessResponse(res, {
        session,
        message: 'Session notes added successfully',
      });
    } catch (error: any) {
      this.logger.error('Error adding session notes', error);
      next(error);
    }
  };

  /**
   * Add mentee notes and summary after a session
   * PATCH /api/sessions/:sessionId/mentee-notes
   */
  addMenteeNotes = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { sessionId } = req.params;
      const { notes, summary } = req.body;
      const user = req.user;

      if (!user) {
        throw new AppError('User not authenticated', StatusCodes.UNAUTHORIZED);
      }

      const updateData: UpdateSessionDTO = {
        menteeNotes: notes,
        ...(summary ? { sessionSummary: summary } : {}),
      };

      const session = await this.sessionService.updateSession(
        sessionId,
        updateData,
        user.id
      );

      this.logger.info('Mentee session notes added successfully', {
        sessionId,
        menteeId: user.id,
      });

      return sendSuccessResponse(res, {
        session,
        message: 'Session notes saved successfully',
      });
    } catch (error: any) {
      this.logger.error('Error adding mentee session notes', error);
      next(error);
    }
  };

  /**
   * Accept a session request (mentor only)
   * POST /api/sessions/:sessionId/accept
   */
  acceptSession = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;

      if (!user) {
        throw new AppError('User not authenticated', StatusCodes.UNAUTHORIZED);
      }

      if (user.role !== 'mentor') {
        throw new AppError(
          'Only mentors can accept sessions',
          StatusCodes.FORBIDDEN
        );
      }

      const { sessionId } = req.params;

      const session = await this.sessionService.acceptSession(
        sessionId,
        user.id
      );

      this.logger.info('Session accepted successfully', {
        sessionId,
        mentorId: user.id,
      });

      return sendSuccessResponse(res, {
        session,
        message: 'Session accepted successfully',
      });
    } catch (error: any) {
      this.logger.error('Error accepting session', error);
      next(error);
    }
  };

  /**
   * Decline a session request (mentor only)
   * POST /api/sessions/:sessionId/decline
   */
  declineSession = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;

      if (!user) {
        throw new AppError('User not authenticated', StatusCodes.UNAUTHORIZED);
      }

      if (user.role !== 'mentor') {
        throw new AppError(
          'Only mentors can decline sessions',
          StatusCodes.FORBIDDEN
        );
      }

      const { sessionId } = req.params;
      const { reason } = req.body;

      const session = await this.sessionService.declineSession(
        sessionId,
        user.id,
        reason
      );

      this.logger.info('Session declined successfully', {
        sessionId,
        mentorId: user.id,
        reason,
      });

      return sendSuccessResponse(res, {
        session,
        message: 'Session declined successfully',
      });
    } catch (error: any) {
      this.logger.error('Error declining session', error);
      next(error);
    }
  };

  /**
   * Request to reschedule a session (mentee only)
   * POST /api/sessions/:sessionId/reschedule
   */
  rescheduleSession = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;

      if (!user) {
        throw new AppError('User not authenticated', StatusCodes.UNAUTHORIZED);
      }

      // Mentors may move a pending request; the service enforces who can do what
      if (user.role !== 'mentee' && user.role !== 'mentor') {
        throw new AppError(
          'Only mentees can request to reschedule sessions',
          StatusCodes.FORBIDDEN
        );
      }

      const { sessionId } = req.params;
      const { newScheduledAt, reason, message } = req.body;

      if (!newScheduledAt) {
        throw new AppError(
          'New scheduled time is required',
          StatusCodes.BAD_REQUEST
        );
      }

      if (!reason) {
        throw new AppError(
          'Reason for rescheduling is required',
          StatusCodes.BAD_REQUEST
        );
      }

      const session = await this.sessionService.rescheduleSession(
        sessionId,
        newScheduledAt,
        user.id,
        reason,
        message
      );

      this.logger.info('Session reschedule requested successfully', {
        sessionId,
        menteeId: user.id,
        newScheduledAt,
        reason,
      });

      return sendSuccessResponse(res, {
        session,
        message:
          user.role === 'mentor'
            ? 'Session moved to the new time; the mentee has been notified'
            : 'Session reschedule request sent to mentor',
      });
    } catch (error: any) {
      this.logger.error('Error requesting session reschedule', error);
      next(error);
    }
  };

  /**
   * Accept a reschedule request (mentor only)
   * POST /api/sessions/:sessionId/reschedule/accept
   */
  acceptReschedule = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;

      if (!user) {
        throw new AppError('User not authenticated', StatusCodes.UNAUTHORIZED);
      }

      if (user.role !== 'mentor') {
        throw new AppError(
          'Only mentors can accept reschedule requests',
          StatusCodes.FORBIDDEN
        );
      }

      const { sessionId } = req.params;

      const session = await this.sessionService.acceptReschedule(
        sessionId,
        user.id
      );

      this.logger.info('Session reschedule accepted by mentor', {
        sessionId,
        mentorId: user.id,
        newScheduledAt: session.scheduledAt,
      });

      return sendSuccessResponse(res, {
        session,
        message: 'Session reschedule accepted successfully',
      });
    } catch (error: any) {
      this.logger.error('Error accepting session reschedule', error);
      next(error);
    }
  };

  /**
   * Decline a reschedule request (mentor only)
   * POST /api/sessions/:sessionId/reschedule/decline
   */
  declineReschedule = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;

      if (!user) {
        throw new AppError('User not authenticated', StatusCodes.UNAUTHORIZED);
      }

      if (user.role !== 'mentor') {
        throw new AppError(
          'Only mentors can decline reschedule requests',
          StatusCodes.FORBIDDEN
        );
      }

      const { sessionId } = req.params;
      const { reason } = req.body;

      const session = await this.sessionService.declineReschedule(
        sessionId,
        user.id,
        reason
      );

      this.logger.info('Session reschedule declined by mentor', {
        sessionId,
        mentorId: user.id,
        reason,
      });

      return sendSuccessResponse(res, {
        session,
        message: 'Session reschedule declined - original time confirmed',
      });
    } catch (error: any) {
      this.logger.error('Error declining session reschedule', error);
      next(error);
    }
  };

  /**
   * Delete mentor availability
   * DELETE /api/sessions/availability/:availabilityId
   */
  deleteAvailability = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user;

      if (!user) {
        throw new AppError('User not authenticated', StatusCodes.UNAUTHORIZED);
      }

      if (user.role !== 'mentor') {
        throw new AppError(
          'Only mentors can delete availability',
          StatusCodes.FORBIDDEN
        );
      }

      const { availabilityId } = req.params;

      await this.sessionService.deleteAvailability(availabilityId, user.id);

      this.logger.info('Availability deleted successfully', {
        availabilityId,
        mentorId: user.id,
      });

      return sendSuccessResponse(res, {
        message: 'Availability deleted successfully',
      });
    } catch (error: any) {
      this.logger.error('Error deleting availability', error);
      next(error);
    }
  };
}
