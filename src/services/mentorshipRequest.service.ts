import { Repository } from 'typeorm';
import { AppDataSource } from '../config/data-source';
import {
  MentorshipRequest,
  MENTORSHIP_REQUEST_STATUS,
} from '../database/entities/mentorshipRequest.entity';
import { User } from '../database/entities/user.entity';
import { AppNotificationService } from './appNotification.service';
import { AppNotificationType } from '../database/entities/appNotification.entity';
import { logger } from '@/config/int-services';
import { safetyService } from './safety.service';
import { getEmailService, formatUserName } from './emailHelper';
import { pushNotificationService } from './pushNotification.service';
import { AppError } from '../common/errors';
import { StatusCodes } from 'http-status-codes';
import { In, MoreThan } from 'typeorm';
import { mentorCapacityState } from './mentorCapacity.service';
import {
  MENTOR_AT_CAPACITY,
  MENTOR_NOT_ACCEPTING,
  atCapacityMessage,
  notAcceptingMessage,
} from '../common/mentorCapacity';
import { Session, SESSION_STATUS } from '../database/entities/session.entity';

export class MentorshipRequestService {
  private requestRepository: Repository<MentorshipRequest>;
  private userRepository: Repository<User>;
  private notificationService: AppNotificationService;

  constructor() {
    this.requestRepository = AppDataSource.getRepository(MentorshipRequest);
    this.userRepository = AppDataSource.getRepository(User);
    this.notificationService = new AppNotificationService();
  }

  /**
   * Create a mentorship request from mentee to mentor
   * Returns the request and a flag indicating if it was already pending
   */
  async createRequest(data: {
    mentorId: string;
    menteeId: string;
    message?: string;
  }): Promise<{ request: MentorshipRequest; alreadyExists: boolean }> {
    try {
      // Neutral wording: a blocked person isn't told they were blocked
      await safetyService.assertNotBlocked(data.menteeId, data.mentorId, "This mentor isn't available right now.");

      // Check if request already exists
      const existingRequest = await this.requestRepository.findOne({
        where: {
          mentorId: data.mentorId,
          menteeId: data.menteeId,
        },
      });

      if (existingRequest) {
        // If there's a pending request, return it with flag
        if (existingRequest.status === MENTORSHIP_REQUEST_STATUS.PENDING) {
          return { request: existingRequest, alreadyExists: true };
        }
        // If there's an accepted request, throw error
        if (existingRequest.status === MENTORSHIP_REQUEST_STATUS.ACCEPTED) {
          throw new AppError(
            'You already have an active mentorship with this mentor.',
            StatusCodes.BAD_REQUEST
          );
        }
        // If declined, cancelled or ended, allow asking again (if the mentor has room)
        if (
          existingRequest.status === MENTORSHIP_REQUEST_STATUS.DECLINED ||
          existingRequest.status === MENTORSHIP_REQUEST_STATUS.CANCELLED ||
          existingRequest.status === MENTORSHIP_REQUEST_STATUS.ENDED
        ) {
          await this.assertMentorAccepting(data.mentorId);
          // Update the existing request instead of creating new one
          existingRequest.status = MENTORSHIP_REQUEST_STATUS.PENDING;
          existingRequest.message = data.message;
          existingRequest.responseMessage = undefined;
          existingRequest.respondedAt = undefined;
          existingRequest.endedAt = null;
          existingRequest.endedBy = null;
          await this.requestRepository.save(existingRequest);

          // Send notifications for renewed request
          await this.sendRequestNotifications(existingRequest);

          return { request: existingRequest, alreadyExists: false };
        }
      }

      // Get mentor and mentee details
      const [mentor, mentee] = await Promise.all([
        this.userRepository.findOne({ where: { id: data.mentorId } }),
        this.userRepository.findOne({ where: { id: data.menteeId } }),
      ]);

      if (!mentor) {
        logger.error('Mentor not found', undefined, {
          mentorId: data.mentorId,
          mentorIdType: typeof data.mentorId,
        });
        throw new AppError('Mentor not found', StatusCodes.NOT_FOUND);
      }

      // Verify the user is actually a mentor
      if (mentor.role !== 'mentor') {
        logger.error('User is not a mentor', undefined, {
          mentorId: data.mentorId,
          userRole: mentor.role,
        });
        throw new AppError(
          'The specified user is not a mentor',
          StatusCodes.BAD_REQUEST
        );
      }

      if (!mentee) {
        logger.error('Mentee not found', undefined, {
          menteeId: data.menteeId,
          menteeIdType: typeof data.menteeId,
        });
        throw new AppError('Mentee not found', StatusCodes.NOT_FOUND);
      }

      // Verify the user is actually a mentee
      if (mentee.role !== 'mentee') {
        logger.error('User is not a mentee', undefined, {
          menteeId: data.menteeId,
          userRole: mentee.role,
        });
        throw new AppError(
          'The specified user is not a mentee',
          StatusCodes.BAD_REQUEST
        );
      }

      await this.assertMentorAccepting(data.mentorId);

      // Create the request
      const request = this.requestRepository.create({
        mentorId: data.mentorId,
        menteeId: data.menteeId,
        message: data.message,
        status: MENTORSHIP_REQUEST_STATUS.PENDING,
      });

      const savedRequest = await this.requestRepository.save(request);

      logger.info('Mentorship request created', {
        requestId: savedRequest.id,
        mentorId: data.mentorId,
        menteeId: data.menteeId,
      });

      // Send notifications and email
      await this.sendRequestNotifications(savedRequest);

      return { request: savedRequest, alreadyExists: false };
    } catch (error: any) {
      logger.error('Error creating mentorship request', error);
      throw error;
    }
  }

  /**
   * Send notifications and email for a mentorship request
   */
  private async sendRequestNotifications(
    request: MentorshipRequest
  ): Promise<void> {
    try {
      // Get mentor and mentee details
      const [mentor, mentee] = await Promise.all([
        this.userRepository.findOne({ where: { id: request.mentorId } }),
        this.userRepository.findOne({ where: { id: request.menteeId } }),
      ]);

      if (!mentor || !mentee) {
        logger.error('Mentor or mentee not found for notifications');
        return;
      }

      const menteeName = formatUserName(mentee);

      // Create in-app notification for mentor
      await this.notificationService.createNotification({
        userId: request.mentorId,
        type: AppNotificationType.MENTORSHIP_REQUEST,
        title: `New Mentorship Request from ${menteeName}`,
        message: request.message
          ? `${menteeName} wants you to be their mentor: "${request.message}"`
          : `${menteeName} wants you to be their mentor.`,
        data: {
          requestId: request.id,
          menteeId: request.menteeId,
          menteeName,
        },
      });

      // Send email to mentor
      const emailService = getEmailService();
      if (emailService) {
        await emailService.sendEmailWithTemplate({
          to: mentor.email,
          subject: `New Mentorship Request from ${menteeName}`,
          partialName: 'mentorship-request',
          templateData: {
            mentorName: formatUserName(mentor),
            menteeName,
            message:
              request.message || 'I would love to have you as my mentor.',
            requestId: request.id,
          },
        });
      }

      // Send push notification to mentor
      if (mentor.pushToken) {
        await pushNotificationService.sendMentorshipRequestNotification(
          mentor.pushToken,
          mentor.id,
          menteeName
        );
        logger.info('Push notification sent to mentor for mentorship request', {
          requestId: request.id,
          mentorId: mentor.id,
        });
      }

      logger.info('Mentorship request notifications sent', {
        requestId: request.id,
        mentorEmail: mentor.email,
      });
    } catch (error: any) {
      logger.error('Error sending mentorship request notifications', error);
      // Don't throw error, as request is already created
    }
  }

  /**
   * Accept a mentorship request
   */
  async acceptRequest(
    requestId: string,
    mentorId: string,
    responseMessage?: string
  ): Promise<MentorshipRequest> {
    try {
      const request = await this.requestRepository.findOne({
        where: { id: requestId, mentorId },
      });

      if (!request) {
        throw new AppError(
          'Mentorship request not found',
          StatusCodes.NOT_FOUND
        );
      }

      await safetyService.assertNotBlocked(request.mentorId, request.menteeId, 'This request is no longer available.');

      if (!request.canRespond()) {
        throw new AppError(
          'This request has already been responded to',
          StatusCodes.BAD_REQUEST
        );
      }

      // Check the mentor's limit and accept in one transaction, holding the mentor's profile row,
      // so two accepts at the same moment can't both take the last place
      const savedRequest = await AppDataSource.transaction(async (manager) => {
        const capacity = await mentorCapacityState(mentorId, manager, true);
        if (capacity.isFull) {
          throw new AppError(
            atCapacityMessage(capacity.capacity ?? 0),
            StatusCodes.CONFLICT,
            MENTOR_AT_CAPACITY,
            { capacity: capacity.capacity, activeMentees: capacity.activeMentees },
          );
        }
        request.status = MENTORSHIP_REQUEST_STATUS.ACCEPTED;
        request.responseMessage = responseMessage;
        request.respondedAt = new Date();
        return manager.getRepository(MentorshipRequest).save(request);
      });

      logger.info('Mentorship request accepted', {
        requestId,
        mentorId,
      });

      // Send notifications
      await this.sendAcceptanceNotifications(savedRequest);

      return savedRequest;
    } catch (error: any) {
      logger.error('Error accepting mentorship request', error);
      throw error;
    }
  }

  /**
   * Send notifications and email for accepted mentorship request
   */
  private async sendAcceptanceNotifications(
    request: MentorshipRequest
  ): Promise<void> {
    try {
      const [mentor, mentee] = await Promise.all([
        this.userRepository.findOne({ where: { id: request.mentorId } }),
        this.userRepository.findOne({ where: { id: request.menteeId } }),
      ]);

      if (!mentor || !mentee) {
        logger.error('Mentor or mentee not found for notifications');
        return;
      }

      const mentorName = formatUserName(mentor);

      // Create in-app notification for mentee
      await this.notificationService.createNotification({
        userId: request.menteeId,
        type: AppNotificationType.MENTORSHIP_ACCEPTED,
        title: `${mentorName} Accepted Your Request!`,
        message: request.responseMessage
          ? `${mentorName} accepted your mentorship request: "${request.responseMessage}"`
          : `${mentorName} accepted your mentorship request. You can now message them and schedule sessions!`,
        data: {
          requestId: request.id,
          mentorId: request.mentorId,
          mentorName,
        },
      });

      // Send email to mentee
      const emailService = getEmailService();
      if (emailService) {
        await emailService.sendEmailWithTemplate({
          to: mentee.email,
          subject: `${mentorName} Accepted Your Mentorship Request!`,
          partialName: 'mentorship-accepted',
          templateData: {
            menteeName: formatUserName(mentee),
            mentorName,
            responseMessage:
              request.responseMessage || 'I look forward to mentoring you!',
            requestId: request.id,
          },
        });
      }

      // Send push notification to mentee
      if (mentee.pushToken) {
        await pushNotificationService.sendMentorshipAcceptedNotification(
          mentee.pushToken,
          mentee.id,
          mentorName
        );
        logger.info(
          'Push notification sent to mentee for mentorship acceptance',
          {
            requestId: request.id,
            menteeId: mentee.id,
          }
        );
      }

      logger.info('Mentorship acceptance notifications sent', {
        requestId: request.id,
        menteeEmail: mentee.email,
      });
    } catch (error: any) {
      logger.error('Error sending acceptance notifications', error);
    }
  }

  /**
   * Decline a mentorship request
   */
  async declineRequest(
    requestId: string,
    mentorId: string,
    responseMessage?: string
  ): Promise<MentorshipRequest> {
    try {
      const request = await this.requestRepository.findOne({
        where: { id: requestId, mentorId },
      });

      if (!request) {
        throw new AppError(
          'Mentorship request not found',
          StatusCodes.NOT_FOUND
        );
      }

      if (!request.canRespond()) {
        throw new AppError(
          'This request has already been responded to',
          StatusCodes.BAD_REQUEST
        );
      }

      // Update request status
      request.status = MENTORSHIP_REQUEST_STATUS.DECLINED;
      request.responseMessage = responseMessage;
      request.respondedAt = new Date();

      const savedRequest = await this.requestRepository.save(request);

      logger.info('Mentorship request declined', {
        requestId,
        mentorId,
      });

      // Send notifications
      await this.sendDeclineNotifications(savedRequest);

      return savedRequest;
    } catch (error: any) {
      logger.error('Error declining mentorship request', error);
      throw error;
    }
  }

  /**
   * Send notifications and email for declined mentorship request
   */
  private async sendDeclineNotifications(
    request: MentorshipRequest
  ): Promise<void> {
    try {
      const [mentor, mentee] = await Promise.all([
        this.userRepository.findOne({ where: { id: request.mentorId } }),
        this.userRepository.findOne({ where: { id: request.menteeId } }),
      ]);

      if (!mentor || !mentee) {
        logger.error('Mentor or mentee not found for notifications');
        return;
      }

      const mentorName = formatUserName(mentor);

      // Create in-app notification for mentee
      await this.notificationService.createNotification({
        userId: request.menteeId,
        type: AppNotificationType.MENTORSHIP_DECLINED,
        title: `Mentorship Request Response from ${mentorName}`,
        message: request.responseMessage
          ? `${mentorName} is unable to accept your mentorship request: "${request.responseMessage}"`
          : `${mentorName} is unable to accept your mentorship request at this time.`,
        data: {
          requestId: request.id,
          mentorId: request.mentorId,
          mentorName,
        },
      });

      // Send email to mentee
      const emailService = getEmailService();
      if (emailService) {
        await emailService.sendEmailWithTemplate({
          to: mentee.email,
          subject: `Mentorship Request Update from ${mentorName}`,
          partialName: 'mentorship-declined',
          templateData: {
            menteeName: formatUserName(mentee),
            mentorName,
            responseMessage:
              request.responseMessage ||
              'Unfortunately, I am unable to accept new mentees at this time. Please consider reaching out to other mentors.',
            requestId: request.id,
          },
        });
      }

      // Send push notification to mentee
      if (mentee.pushToken) {
        await pushNotificationService.sendMentorshipDeclinedNotification(
          mentee.pushToken,
          mentee.id,
          mentorName
        );
        logger.info('Push notification sent to mentee for mentorship decline', {
          requestId: request.id,
          menteeId: mentee.id,
        });
      }

      logger.info('Mentorship decline notifications sent', {
        requestId: request.id,
        menteeEmail: mentee.email,
      });
    } catch (error: any) {
      logger.error('Error sending decline notifications', error);
    }
  }

  /**
   * Cancel a mentorship request (by mentee)
   */
  async cancelRequest(
    requestId: string,
    menteeId: string
  ): Promise<MentorshipRequest> {
    try {
      const request = await this.requestRepository.findOne({
        where: { id: requestId, menteeId },
      });

      if (!request) {
        throw new AppError(
          'Mentorship request not found',
          StatusCodes.NOT_FOUND
        );
      }

      if (!request.canCancel()) {
        throw new AppError(
          'This request can no longer be cancelled',
          StatusCodes.BAD_REQUEST
        );
      }

      request.status = MENTORSHIP_REQUEST_STATUS.CANCELLED;
      const savedRequest = await this.requestRepository.save(request);

      logger.info('Mentorship request cancelled', {
        requestId,
        menteeId,
      });

      return savedRequest;
    } catch (error: any) {
      logger.error('Error cancelling mentorship request', error);
      throw error;
    }
  }

  /**
   * Get mentorship request status between mentor and mentee
   */
  async getRequestStatus(
    mentorId: string,
    menteeId: string
  ): Promise<MentorshipRequest | null> {
    try {
      const request = await this.requestRepository.findOne({
        where: {
          mentorId,
          menteeId,
        },
        order: {
          createdAt: 'DESC',
        },
      });

      return request;
    } catch (error: any) {
      logger.error('Error getting request status', error);
      throw error;
    }
  }

  /**
   * Get all mentorship requests for a mentor
   */
  async getMentorRequests(
    mentorId: string,
    status?: MENTORSHIP_REQUEST_STATUS
  ): Promise<MentorshipRequest[]> {
    try {
      const queryBuilder = this.requestRepository
        .createQueryBuilder('request')
        .leftJoinAndSelect('request.mentee', 'mentee')
        .where('request.mentorId = :mentorId', { mentorId })
        .orderBy('request.createdAt', 'DESC');

      if (status) {
        queryBuilder.andWhere('request.status = :status', { status });
      }

      return await queryBuilder.getMany();
    } catch (error: any) {
      logger.error('Error getting mentor requests', error);
      throw error;
    }
  }

  /**
   * Get all mentorship requests for a mentee
   */
  async getMenteeRequests(
    menteeId: string,
    status?: MENTORSHIP_REQUEST_STATUS
  ): Promise<MentorshipRequest[]> {
    try {
      const queryBuilder = this.requestRepository
        .createQueryBuilder('request')
        .leftJoinAndSelect('request.mentor', 'mentor')
        .where('request.menteeId = :menteeId', { menteeId })
        .orderBy('request.createdAt', 'DESC');

      if (status) {
        queryBuilder.andWhere('request.status = :status', { status });
      }

      return await queryBuilder.getMany();
    } catch (error: any) {
      logger.error('Error getting mentee requests', error);
      throw error;
    }
  }

  /**
   * Check if mentee has active mentorship with mentor
   */
  /** Refuses a new request when the mentor is at their mentee limit */
  private async assertMentorAccepting(mentorId: string): Promise<void> {
    const capacity = await mentorCapacityState(mentorId);
    if (!capacity.isFull) return;
    const mentor = await this.userRepository.findOne({ where: { id: mentorId }, select: ['id', 'firstName'] });
    throw new AppError(notAcceptingMessage(mentor?.firstName), StatusCodes.CONFLICT, MENTOR_NOT_ACCEPTING);
  }

  /**
   * Ends an accepted mentorship. Either the mentor or the mentee can do it. Their upcoming sessions
   * together are cancelled; past sessions, notes and chats are kept. The other person is told.
   */
  async endMentorship(
    userId: string,
    otherUserId: string
  ): Promise<{ request: MentorshipRequest; cancelledSessions: number }> {
    const request = await this.requestRepository.findOne({
      where: [
        { mentorId: userId, menteeId: otherUserId, status: MENTORSHIP_REQUEST_STATUS.ACCEPTED },
        { mentorId: otherUserId, menteeId: userId, status: MENTORSHIP_REQUEST_STATUS.ACCEPTED },
      ],
    });
    if (!request) {
      throw new AppError('There is no active mentorship to end.', StatusCodes.NOT_FOUND);
    }

    const now = new Date();
    const cancelledSessions = await AppDataSource.transaction(async (manager) => {
      request.status = MENTORSHIP_REQUEST_STATUS.ENDED;
      request.endedAt = now;
      request.endedBy = userId;
      await manager.getRepository(MentorshipRequest).save(request);

      const sessionRepo = manager.getRepository(Session);
      const upcoming = await sessionRepo.find({
        where: {
          mentorId: request.mentorId,
          menteeId: request.menteeId,
          status: In([SESSION_STATUS.SCHEDULED, SESSION_STATUS.CONFIRMED, SESSION_STATUS.RESCHEDULED]),
          scheduledAt: MoreThan(now),
        },
        select: ['id'],
      });
      if (upcoming.length) {
        await sessionRepo.update(
          { id: In(upcoming.map((x) => x.id)) },
          { status: SESSION_STATUS.CANCELLED, cancelledAt: now, cancellationReason: 'Mentorship ended' },
        );
      }
      return upcoming.length;
    });

    logger.info('Mentorship ended', {
      requestId: request.id,
      endedBy: userId === request.mentorId ? 'mentor' : 'mentee',
      cancelledSessions,
    });

    await this.sendEndedNotifications(request, userId, cancelledSessions);
    return { request, cancelledSessions };
  }

  /** Tells the other person, gently, that the mentorship has ended */
  private async sendEndedNotifications(
    request: MentorshipRequest,
    endedByUserId: string,
    cancelledSessions: number
  ): Promise<void> {
    try {
      const endedByMentor = endedByUserId === request.mentorId;
      const [ender, other] = await Promise.all([
        this.userRepository.findOne({ where: { id: endedByUserId } }),
        this.userRepository.findOne({ where: { id: endedByMentor ? request.menteeId : request.mentorId } }),
      ]);
      if (!ender || !other) return;

      const enderName = formatUserName(ender);
      const sessionsNote =
        cancelledSessions === 1
          ? ' Your upcoming session together was cancelled.'
          : cancelledSessions > 1
            ? ` Your ${cancelledSessions} upcoming sessions together were cancelled.`
            : '';
      const message = endedByMentor
        ? `${enderName} has ended your mentorship. Thank you for the time you spent growing together. You can ask another mentor whenever you're ready.${sessionsNote}`
        : `${enderName} has ended your mentorship. Thank you for the time you invested in them.${sessionsNote}`;

      await this.notificationService.createNotification({
        userId: other.id,
        type: AppNotificationType.MENTORSHIP_ENDED,
        title: 'Mentorship ended',
        message,
        data: {
          requestId: request.id,
          mentorId: request.mentorId,
          menteeId: request.menteeId,
        },
      });

      await pushNotificationService.sendToUser({
        userId: other.id,
        pushToken: other.pushToken || '',
        title: 'Mentorship ended',
        body: `${enderName} has ended your mentorship.`,
        data: { type: 'mentorship_ended', mentorId: request.mentorId, menteeId: request.menteeId },
        channelId: 'mentorship-requests',
      });
    } catch (error: any) {
      logger.error('Error sending mentorship ended notifications', error);
    }
  }

  async hasActiveMentorship(
    mentorId: string,
    menteeId: string
  ): Promise<boolean> {
    try {
      const request = await this.requestRepository.findOne({
        where: {
          mentorId,
          menteeId,
          status: MENTORSHIP_REQUEST_STATUS.ACCEPTED,
        },
      });

      return !!request;
    } catch (error: any) {
      logger.error('Error checking active mentorship', error);
      throw error;
    }
  }
}
