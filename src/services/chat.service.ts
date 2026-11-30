import { DataSource, Repository, In } from 'typeorm';
import { logger } from '@/config/int-services';
import { safetyService, BLOCKED_ERROR_CODE } from './safety.service';
import { AppError } from '@/common';

/** A copy of the message without metadata.hiddenFor, for the sender */
function stripHiddenFor<T extends { metadata?: any }>(message: T): T {
  if (!message?.metadata || !('hiddenFor' in message.metadata)) return message;
  const { hiddenFor: _hiddenFor, ...rest } = message.metadata;
  return { ...message, metadata: rest } as T;
}
import {
  User,
  Conversation,
  Message,
  ConversationParticipant,
  CONVERSATION_TYPE,
  MESSAGE_TYPE,
  MESSAGE_STATUS,
  PARTICIPANT_ROLE,
  PARTICIPANT_STATUS,
  MentorProfile,
  MenteeProfile,
  Session,
  GroupSession,
} from '@/database/entities';

// Shared by every ChatService instance (the REST controllers and the WebSocket server each
// make their own) so concurrent requests for the same pair create a single conversation
const pendingConversationCreates = new Map<string, Promise<Conversation | null>>();

export interface CreateConversationData {
  type?: CONVERSATION_TYPE;
  title?: string;
  description?: string;
  participantIds: string[];
  createdBy: string;
}

export interface CreateMessageData {
  conversationId: string;
  senderId: string;
  content: string;
  type?: MESSAGE_TYPE;
  metadata?: any;
}

export interface UpdateParticipantData {
  isOnline?: boolean;
  lastSeen?: Date;
  isTyping?: boolean;
  typingAt?: Date;
}

export class ChatService {
  private dataSource: DataSource;
  private userRepository: Repository<User>;
  private conversationRepository: Repository<Conversation>;
  private messageRepository: Repository<Message>;
  private participantRepository: Repository<ConversationParticipant>;

  constructor(dataSource: DataSource) {
    this.dataSource = dataSource;
    this.userRepository = dataSource.getRepository(User);
    this.conversationRepository = dataSource.getRepository(Conversation);
    this.messageRepository = dataSource.getRepository(Message);
    this.participantRepository = dataSource.getRepository(
      ConversationParticipant
    );
  }

  // Conversation Management
  async createConversation(
    data: CreateConversationData
  ): Promise<Conversation> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // Create conversation - use queryRunner.manager.create() when in a transaction
      const conversation = queryRunner.manager.create(Conversation, {
        type: data.type || CONVERSATION_TYPE.MENTOR_MENTEE,
        title: data.title,
        description: data.description,
      });

      const savedConversation = await queryRunner.manager.save(Conversation, conversation);

      // Add participants - use queryRunner.manager.create() when in a transaction
      const participants = data.participantIds.map((userId) => {
        return queryRunner.manager.create(ConversationParticipant, {
          conversationId: savedConversation.id,
          userId,
          role: this.determineParticipantRole(userId, data.createdBy),
          status: PARTICIPANT_STATUS.ACTIVE,
        });
      });

      await queryRunner.manager.save(ConversationParticipant, participants);

      await queryRunner.commitTransaction();

      // Load full conversation with participants
      const fullConversation = await this.conversationRepository.findOne({
        where: { id: savedConversation.id },
        relations: ['participants', 'participants.user'],
      });

      logger.info(
        `Conversation ${savedConversation.id} created with ${participants.length} participants`
      );
      return fullConversation!;
    } catch (error) {
      await queryRunner.rollbackTransaction();
      logger.error('Error creating conversation:', error instanceof Error ? error : new Error(String(error)));
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  async getConversationById(
    conversationId: string
  ): Promise<Conversation | null> {
    // Not the messages relation: it held every message unfiltered (other people's private
    // notes, messages hidden from this user). Messages come from getConversationMessages.
    return await this.conversationRepository.findOne({
      where: { id: conversationId },
      relations: ['participants', 'participants.user'],
    });
  }

  async getConversationByUsers(
    userIds: string[]
  ): Promise<Conversation | null> {
    const userCount = userIds.length;
    
    // Find conversations that have exactly these participants
    const query = this.conversationRepository
      .createQueryBuilder('conversation')
      .innerJoin('conversation.participants', 'participant')
      .where('conversation.type = :type', { type: CONVERSATION_TYPE.MENTOR_MENTEE })
      .andWhere('participant.userId IN (:...userIds)', { userIds })
      .groupBy('conversation.id')
      .having('COUNT(participant.id) = :count', { count: userCount })
      // Deterministic: if two were ever created for the same pair, always use the oldest
      .orderBy('conversation.createdAt', 'ASC');

    const conversation = await query.getOne();
    
    if (conversation) {
      return this.getConversationById(conversation.id);
    }
    
    return null;
  }

  async resolveConversationId(
    identifier: string,
    currentUserId: string
  ): Promise<string | null> {
    // 1. Check if it's already a valid conversationId
    const conversation = await this.conversationRepository.findOne({
      where: { id: identifier }
    });
    if (conversation) return identifier;

    // 2. Check if it's a GroupSession ID (they have a conversationId field)
    const groupSession = await this.dataSource.getRepository(GroupSession).findOne({
      where: { id: identifier }
    });
    if (groupSession?.conversationId) return groupSession.conversationId;

    // 3. Check if it's a regular Session ID (1-on-1)
    const session = await this.dataSource.getRepository(Session).findOne({
      where: { id: identifier },
      relations: ['mentor', 'mentee']
    });
    
    if (session) {
      const chat = await this.getConversationByUsers([session.mentorId, session.menteeId]);
      if (chat) return chat.id;

      // No chat yet between these two (they've never messaged): the in-call chat of their
      // session used to fail with "Conversation not found" on load and on every send. Create
      // it — but only for the session's own mentor or mentee.
      const isSessionParticipant =
        currentUserId === session.mentorId || currentUserId === session.menteeId;
      if (isSessionParticipant && session.mentorId && session.menteeId) {
        const created = await this.createMentorMenteeConversationOnce(
          session.mentorId,
          session.menteeId,
          currentUserId
        );
        return created?.id ?? null;
      }
    }

    return null;
  }

  /**
   * The in-call chat opens the conversation and joins its live room at the same moment, and
   * both sides may join together, so several requests can try to create the same chat at once.
   * Share one in-flight creation per pair, and re-read afterwards so everyone lands on the
   * oldest conversation even if another server process created one too.
   */
  private async createMentorMenteeConversationOnce(
    mentorId: string,
    menteeId: string,
    createdBy: string
  ): Promise<Conversation | null> {
    const key = [mentorId, menteeId].sort().join(':');
    const pending = pendingConversationCreates.get(key);
    if (pending) return pending;

    const work = (async () => {
      const existing = await this.getConversationByUsers([mentorId, menteeId]);
      if (existing) return existing;
      await this.createConversation({
        type: CONVERSATION_TYPE.MENTOR_MENTEE,
        participantIds: [mentorId, menteeId],
        createdBy,
      } as CreateConversationData);
      return this.getConversationByUsers([mentorId, menteeId]);
    })();

    pendingConversationCreates.set(key, work);
    try {
      return await work;
    } finally {
      pendingConversationCreates.delete(key);
    }
  }

  async getUnreadMessageCount(userId: string): Promise<number> {
    // Get all conversations for the user
    const participants = await this.participantRepository.find({
      where: {
        userId,
        status: PARTICIPANT_STATUS.ACTIVE,
      },
    });

    let totalUnread = 0;

    for (const participant of participants) {
      const queryBuilder = this.messageRepository
        .createQueryBuilder('message')
        .where('message.conversationId = :conversationId', {
          conversationId: participant.conversationId,
        })
        .andWhere('message.senderId != :userId', { userId })
        // Not other people's private notes, nor messages hidden from this user (deleted "for
        // me", or sent by someone they blocked)
        .andWhere("(JSON_VALUE(message.metadata, '$.isPrivate') IS NULL)")
        .andWhere(
          "(message.metadata IS NULL OR JSON_CONTAINS(message.metadata, JSON_QUOTE(:userId), '$.hiddenFor') IS NULL OR JSON_CONTAINS(message.metadata, JSON_QUOTE(:userId), '$.hiddenFor') = 0)",
          { userId }
        );

      if (participant.lastReadMessageId) {
        // If we have a lastReadMessageId, we need to count messages after that one
        // Since messages are ordered by sentAt, we can find the message and use its sentAt
        const lastReadMessage = await this.messageRepository.findOne({
          where: { id: participant.lastReadMessageId },
        });

        if (lastReadMessage) {
          queryBuilder.andWhere('message.sentAt > :lastReadAt', {
            lastReadAt: lastReadMessage.sentAt,
          });
        }
      }

      const count = await queryBuilder.getCount();
      totalUnread += count;
    }

    return totalUnread;
  }

  async getUserConversations(
    userId: string,
    limit = 50,
    offset = 0
  ): Promise<Conversation[]> {
    // First, find conversation IDs where the user is a participant
    const userParticipantQuery = this.participantRepository
      .createQueryBuilder('participant')
      .select('participant.conversationId')
      .where('participant.userId = :userId', { userId })
      .andWhere('participant.status = :status', {
        status: PARTICIPANT_STATUS.ACTIVE,
      });

    // Then, get all conversations with ALL their participants
    const queryBuilder = this.conversationRepository
      .createQueryBuilder('conversation')
      .leftJoinAndSelect('conversation.participants', 'participant')
      .leftJoinAndSelect('participant.user', 'user')
      // No messages join: it sent every message of every conversation, unfiltered, and made
      // limit() count message rows instead of conversations. The list uses lastMessagePreview.
      .where('conversation.id IN (' + userParticipantQuery.getQuery() + ')')
      .setParameters(userParticipantQuery.getParameters())
      .andWhere('conversation.status = :conversationStatus', {
        conversationStatus: 'active',
      })
      .orderBy('conversation.lastMessageAt', 'DESC')
      // take/skip page by conversation; limit/offset counted joined participant rows
      .take(limit)
      .skip(offset);

    const conversations = await queryBuilder.getMany();

    // Collect all user IDs and their roles
    const userIds = new Set<string>();
    const userRoleMap = new Map<string, 'mentor' | 'mentee'>();
    
    for (const conversation of conversations) {
      if (conversation.participants) {
        for (const participant of conversation.participants) {
          if (participant.user) {
            userIds.add(participant.user.id);
            if (participant.user.role) {
              userRoleMap.set(participant.user.id, participant.user.role as 'mentor' | 'mentee');
            }
          }
        }
      }
    }

    // Batch load all profile images
    const userIdsArray = Array.from(userIds);
    if (userIdsArray.length > 0) {
      const mentorUserIds = userIdsArray.filter(id => userRoleMap.get(id) === 'mentor');
      const menteeUserIds = userIdsArray.filter(id => userRoleMap.get(id) === 'mentee');

      const [mentorProfiles, menteeProfiles] = await Promise.all([
        mentorUserIds.length > 0
          ? this.dataSource.getRepository(MentorProfile).find({
              where: { userId: In(mentorUserIds) },
              select: ['userId', 'profileImage'],
            })
          : [],
        menteeUserIds.length > 0
          ? this.dataSource.getRepository(MenteeProfile).find({
              where: { userId: In(menteeUserIds) },
              select: ['userId', 'profileImage'],
            })
          : [],
      ]);

      // Create maps for quick lookup
      const mentorProfileMap = new Map(
        mentorProfiles.map(p => [p.userId, p.profileImage])
      );
      const menteeProfileMap = new Map(
        menteeProfiles.map(p => [p.userId, p.profileImage])
      );

      // Enrich participants with profile images
      for (const conversation of conversations) {
        if (conversation.participants) {
          for (const participant of conversation.participants) {
            if (participant.user) {
              const profileImage =
                mentorProfileMap.get(participant.user.id) ||
                menteeProfileMap.get(participant.user.id);
              if (profileImage) {
                (participant.user as any).profileImage = profileImage;
              }
            }
          }
        }
      }
    }

    return conversations;
  }

  /**
   * Whether two users may call each other: they share an active conversation, or a 1:1 /
   * group session. Calls used to be relayed to anyone by user id.
   */
  async usersAreConnected(userA: string, userB: string): Promise<boolean> {
    if (!userA || !userB || userA === userB) return false;
    const shared = await this.participantRepository
      .createQueryBuilder('p1')
      .innerJoin(
        ConversationParticipant,
        'p2',
        'p2.conversationId = p1.conversationId AND p2.userId = :userB AND p2.status = :active',
        { userB, active: PARTICIPANT_STATUS.ACTIVE }
      )
      .where('p1.userId = :userA AND p1.status = :active', { userA, active: PARTICIPANT_STATUS.ACTIVE })
      .getCount();
    if (shared > 0) return true;
    const [session] = await this.dataSource.query(
      `SELECT 1 FROM sessions WHERE (mentorId = ? AND menteeId = ?) OR (mentorId = ? AND menteeId = ?) LIMIT 1`,
      [userA, userB, userB, userA]
    );
    return !!session;
  }

  async isUserParticipant(
    userId: string,
    conversationId: string
  ): Promise<boolean> {
    const participant = await this.participantRepository.findOne({
      where: {
        userId,
        conversationId,
        status: PARTICIPANT_STATUS.ACTIVE,
      },
    });
    return !!participant;
  }

  async getConversationParticipants(
    conversationId: string
  ): Promise<ConversationParticipant[]> {
    return await this.participantRepository.find({
      where: {
        conversationId,
        status: PARTICIPANT_STATUS.ACTIVE,
      },
      relations: ['user'],
    });
  }

  // Message Management
  async createMessage(data: CreateMessageData): Promise<Message> {
    const message = this.messageRepository.create({
      conversationId: data.conversationId,
      senderId: data.senderId,
      content: data.content,
      type: data.type || MESSAGE_TYPE.TEXT,
      metadata: data.metadata,
      status: MESSAGE_STATUS.SENT,
      sentAt: new Date(),
    });

    const savedMessage = await this.messageRepository.save(message);

    // Load message with sender information
    const fullMessage = await this.messageRepository.findOne({
      where: { id: savedMessage.id },
      relations: ['sender', 'conversation'],
    });

    logger.info(
      `Message ${savedMessage.id} created in conversation ${data.conversationId}`
    );
    return this.enrichMessage(fullMessage!);
  }

  /**
   * createMessage, but a retry carrying the same metadata.clientMessageId (made on the phone)
   * returns the message already saved instead of a duplicate. The app resends over REST
   * when the socket doesn't confirm in time, and the first attempt may have got through.
   */
  async createMessageOnce(
    data: CreateMessageData
  ): Promise<{ message: Message; duplicate: boolean; hidden?: boolean }> {
    // Blocks (private notes only reach the sender, so they're never affected):
    // the blocker can't send; a blocked person's message is kept but hidden from the blocker,
    // who isn't sent it, notified or shown it (common/safety messageDeliveryFor)
    let hidden = false;
    if (!(data.metadata as any)?.isPrivate) {
      const { delivery, recipientId } = await safetyService.messageDelivery(data.conversationId, data.senderId);
      if (delivery === 'refuse') {
        throw new AppError("You can't send messages in this conversation.", 403, BLOCKED_ERROR_CODE);
      }
      if (delivery === 'hide' && recipientId) {
        hidden = true;
        const metadata = (data.metadata ?? {}) as Record<string, unknown>;
        data = { ...data, metadata: { ...metadata, hiddenFor: [recipientId] } as any };
      }
    }
    const clientMessageId = (data.metadata as any)?.clientMessageId;
    if (typeof clientMessageId === 'string' && clientMessageId) {
      const existing = await this.messageRepository
        .createQueryBuilder('message')
        .where('message.conversationId = :conversationId', { conversationId: data.conversationId })
        .andWhere('message.senderId = :senderId', { senderId: data.senderId })
        .andWhere('message.sentAt > :since', { since: new Date(Date.now() - 60 * 60 * 1000) })
        .andWhere("JSON_UNQUOTE(JSON_EXTRACT(message.metadata, '$.clientMessageId')) = :clientMessageId", { clientMessageId })
        .getOne();
      if (existing) {
        const full = await this.messageRepository.findOne({
          where: { id: existing.id },
          relations: ['sender', 'conversation'],
        });
        return { message: stripHiddenFor(await this.enrichMessage(full!)), duplicate: true, hidden };
      }
    }
    // The sender gets their message back without the hiddenFor list (it would give the block away)
    return { message: stripHiddenFor(await this.createMessage(data)), duplicate: false, hidden };
  }

  async createCallLog(data: {
    conversationId: string;
    senderId: string;
    callStatus: 'completed' | 'missed' | 'rejected' | 'failed' | 'cancelled';
    duration?: number;
  }): Promise<Message> {
    const content = this.formatCallLogContent(data.callStatus, data.duration);
    
    return this.createMessage({
      conversationId: data.conversationId,
      senderId: data.senderId,
      content,
      type: MESSAGE_TYPE.CALL,
      metadata: {
        callStatus: data.callStatus,
        duration: data.duration,
      },
    });
  }

  private formatCallLogContent(status: string, duration?: number): string {
    switch (status) {
      case 'completed':
        return `Video call ended - ${this.formatDuration(duration || 0)}`;
      case 'missed':
        return 'Missed video call';
      case 'rejected':
        return 'Video call declined';
      case 'failed':
        return 'Video call failed';
      case 'cancelled':
        return 'Video call cancelled';
      default:
        return 'Video call';
    }
  }

  private formatDuration(seconds: number): string {
    if (seconds === 0) return '0s';
    
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;

    const parts = [];
    if (hrs > 0) parts.push(`${hrs}h`);
    if (mins > 0) parts.push(`${mins}m`);
    if (secs > 0 || parts.length === 0) parts.push(`${secs}s`);

    return parts.join(' ');
  }

  async toggleStarMessage(
    messageId: string,
    userId: string
  ): Promise<{ isStarred: boolean }> {
    const message = await this.messageRepository.findOne({
      where: { id: messageId },
    });

    if (!message) {
      throw new Error('Message not found');
    }

    // Verify user is a participant
    const isParticipant = await this.isUserParticipant(
      userId,
      message.conversationId
    );
    if (!isParticipant) {
      throw new Error('Not authorized to star messages in this conversation');
    }

    message.isStarred = !message.isStarred;
    message.starredAt = message.isStarred ? new Date() : undefined;

    await this.messageRepository.save(message);
    return { isStarred: message.isStarred };
  }

  async getConversationMessages(
    conversationId: string,
    userId: string,
    limit = 50,
    offset = 0,
    beforeMessageId?: string
  ): Promise<Message[]> {
    const queryBuilder = this.messageRepository
      .createQueryBuilder('message')
      .leftJoinAndSelect('message.sender', 'sender')
      .where('message.conversationId = :conversationId', { conversationId })
      // Filter out private messages not belonging to the user
      .andWhere("(JSON_VALUE(message.metadata, '$.isPrivate') IS NULL OR message.senderId = :userId)", { userId })
      // Messages this user deleted "for me"
      .andWhere(
        "(message.metadata IS NULL OR JSON_CONTAINS(message.metadata, JSON_QUOTE(:userId), '$.hiddenFor') IS NULL OR JSON_CONTAINS(message.metadata, JSON_QUOTE(:userId), '$.hiddenFor') = 0)",
        { userId }
      )
      .orderBy('message.sentAt', 'DESC');

    if (beforeMessageId) {
      const beforeMessage = await this.messageRepository.findOne({
        where: { id: beforeMessageId },
      });
      if (beforeMessage) {
        queryBuilder.andWhere('message.sentAt < :beforeSentAt', {
          beforeSentAt: beforeMessage.sentAt,
        });
      }
    }

    const messages = await queryBuilder.limit(limit).offset(offset).getMany();
    return this.enrichMessages(messages);
  }

  async getMessageById(messageId: string): Promise<Message | null> {
    const message = await this.messageRepository.findOne({
      where: { id: messageId },
      relations: ['conversation', 'sender'],
    });
    return message ? this.enrichMessage(message) : null;
  }

  async markMessageAsRead(messageId: string, userId: string): Promise<void> {
    // Only the other person in the conversation can mark a message read (anyone could, and
    // a sender marking their own message turned on the read receipt)
    const message = await this.messageRepository.findOne({
      where: { id: messageId },
      select: ['id', 'conversationId', 'senderId'],
    });
    if (!message || message.senderId === userId) return;
    if (!(await this.isUserParticipant(userId, message.conversationId))) return;
    await this.messageRepository.update(
      { id: messageId },
      {
        status: MESSAGE_STATUS.READ,
        readAt: new Date(),
      }
    );
  }

  /** Reactions and similar actions are for people in the conversation only */
  private async assertParticipantOfMessage(message: Message, userId: string): Promise<void> {
    if (!(await this.isUserParticipant(userId, message.conversationId))) {
      throw new Error('Not authorized for this conversation');
    }
  }

  async markMessageAsDelivered(messageId: string): Promise<void> {
    await this.messageRepository.update(
      { id: messageId },
      {
        status: MESSAGE_STATUS.DELIVERED,
        deliveredAt: new Date(),
      }
    );
  }

  async markConversationAsRead(
    conversationId: string,
    userId: string
  ): Promise<void> {
    // Mark all unread messages in conversation as read
    await this.messageRepository
      .createQueryBuilder()
      .update(Message)
      .set({
        status: MESSAGE_STATUS.READ,
        readAt: new Date(),
      })
      .where('conversationId = :conversationId', { conversationId })
      .andWhere('senderId != :userId', { userId })
      .andWhere('status != :readStatus', { readStatus: MESSAGE_STATUS.READ })
      .execute();

    // Update participant's last read message
    const lastMessage = await this.messageRepository.findOne({
      where: { conversationId },
      order: { sentAt: 'DESC' },
    });

    if (lastMessage) {
      await this.participantRepository.update(
        { userId, conversationId },
        {
          lastReadMessageId: lastMessage.id,
          lastReadAt: new Date(),
        }
      );
    }
  }

  async updateConversationLastMessage(
    conversationId: string,
    message: Message
  ): Promise<void> {
    await this.conversationRepository.update(conversationId, {
      lastMessageId: message.id,
      lastMessageAt: message.sentAt,
      lastMessagePreview: message.content.substring(0, 100),
    });
  }

  // Participant Management
  async updateParticipantStatus(
    userId: string,
    conversationId: string,
    data: UpdateParticipantData
  ): Promise<void> {
    const updateData: any = {};

    if (data.isOnline !== undefined) {
      updateData.isOnline = data.isOnline;
    }
    if (data.lastSeen !== undefined) {
      updateData.lastSeen = data.lastSeen;
    }
    if (data.isTyping !== undefined) {
      updateData.isTyping = data.isTyping;
      updateData.typingAt = data.typingAt || new Date();
    }

    // Only update if there's something to update
    if (Object.keys(updateData).length > 0) {
      await this.participantRepository.update(
        { userId, conversationId },
        updateData
      );
    }
  }

  // Reaction Management
  async addReactionToMessage(
    messageId: string,
    userId: string,
    emoji: string
  ): Promise<void> {
    const message = await this.messageRepository.findOne({
      where: { id: messageId },
    });
    if (!message) throw new Error('Message not found');
    await this.assertParticipantOfMessage(message, userId);

    const metadata = message.metadata || {};
    const reactions = metadata.reactions || {};
    reactions[userId] = emoji;
    metadata.reactions = reactions;

    await this.messageRepository.update(messageId, { metadata });
  }

  async removeReactionFromMessage(
    messageId: string,
    userId: string
  ): Promise<void> {
    const message = await this.messageRepository.findOne({
      where: { id: messageId },
    });
    if (!message) throw new Error('Message not found');
    await this.assertParticipantOfMessage(message, userId);

    const metadata = message.metadata || {};
    const reactions = metadata.reactions || {};
    delete reactions[userId];
    metadata.reactions = reactions;

    await this.messageRepository.update(messageId, { metadata });
  }

  async deleteMessage(
    messageId: string,
    userId: string,
    deleteType: 'me' | 'everyone'
  ): Promise<void> {
    const message = await this.messageRepository.findOne({
      where: { id: messageId },
    });
    if (!message) throw new Error('Message not found');

    if (deleteType === 'everyone') {
      // Verify user is the sender
      if (message.senderId !== userId) {
        throw new Error('Not authorized to delete this message for everyone');
      }

      // Mark as deleted for everyone
      await this.messageRepository.update(messageId, {
        deletedAt: new Date(),
        content: 'This message was deleted',
      });
    } else {
      // Hide it for this person only. It used to set deletedAt on the sender's own messages
      // (a global flag the app doesn't filter on) and do nothing on anyone else's, so the
      // message came back on the next load either way.
      await this.assertParticipantOfMessage(message, userId);
      const metadata = message.metadata || {};
      const hiddenFor: string[] = Array.isArray(metadata.hiddenFor) ? metadata.hiddenFor : [];
      if (!hiddenFor.includes(userId)) {
        metadata.hiddenFor = [...hiddenFor, userId];
        await this.messageRepository.update(messageId, { metadata });
      }
    }
  }

  async editMessage(
    messageId: string,
    userId: string,
    newContent: string
  ): Promise<Message> {
    const message = await this.messageRepository.findOne({
      where: { id: messageId },
      relations: ['conversation'],
    });

    if (!message) {
      throw new Error('Message not found');
    }

    if (message.senderId !== userId) {
      throw new Error('You can only edit your own messages');
    }

    if (message.deletedAt) {
      throw new Error('Cannot edit a deleted message');
    }

    // Enforce 15-minute edit limit
    const fifteenMinutesAgo = new Date(Date.now() - 15 * 60 * 1000);
    if (message.sentAt < fifteenMinutesAgo) {
      throw new Error('Messages can only be edited within 15 minutes of sending');
    }

    message.content = newContent;
    message.editedAt = new Date();
    
    return await this.messageRepository.save(message);
  }

  async pinMessage(messageId: string, userId: string): Promise<Message> {
    const message = await this.messageRepository.findOne({
      where: { id: messageId },
      relations: ['conversation'],
    });

    if (!message) {
      throw new Error('Message not found');
    }

    // Verify user is a participant
    const isParticipant = await this.isUserParticipant(
      userId,
      message.conversationId
    );
    if (!isParticipant) {
      throw new Error('Not authorized to pin messages in this conversation');
    }

    // For simplicity, we'll unpin any existing pinned messages in this conversation
    // (Optional: support multiple pins later)
    await this.messageRepository.update(
      { conversationId: message.conversationId, isPinned: true },
      { isPinned: false, pinnedAt: undefined }
    );

    message.isPinned = true;
    message.pinnedAt = new Date();

    return await this.messageRepository.save(message);
  }

  async unpinMessage(messageId: string, userId: string): Promise<Message> {
    const message = await this.messageRepository.findOne({
      where: { id: messageId },
      relations: ['conversation'],
    });

    if (!message) {
      throw new Error('Message not found');
    }

    // Verify user is a participant
    const isParticipant = await this.isUserParticipant(
      userId,
      message.conversationId
    );
    if (!isParticipant) {
      throw new Error('Not authorized to unpin messages in this conversation');
    }

    message.isPinned = false;
    message.pinnedAt = undefined;

    return await this.messageRepository.save(message);
  }

  private async enrichMessage(message: Message): Promise<Message> {
    if (!message.metadata || !message.metadata.repliedToMessageId) {
      return message;
    }

    try {
      const repliedToMessage = await this.messageRepository.findOne({
        where: { id: message.metadata.repliedToMessageId },
        relations: ['sender'],
      });

      if (repliedToMessage) {
        message.metadata.repliedToMessage = {
          id: repliedToMessage.id,
          content: repliedToMessage.content,
          senderId: repliedToMessage.senderId,
          senderName: `${repliedToMessage.sender.firstName} ${repliedToMessage.sender.lastName || ''}`.trim(),
          type: repliedToMessage.type as any,
        };
      }
    } catch (error: any) {
      logger.error(`Error enriching message ${message.id}:`, error);
    }

    return message;
  }

  private async enrichMessages(messages: Message[]): Promise<Message[]> {
    return Promise.all(messages.map((m) => this.enrichMessage(m)));
  }

  // Helper methods
  private determineParticipantRole(
    userId: string,
    createdBy: string
  ): PARTICIPANT_ROLE {
    // This is a simple implementation - you might want to check user roles from database
    return userId === createdBy
      ? PARTICIPANT_ROLE.MENTOR
      : PARTICIPANT_ROLE.MENTEE;
  }

  public getUserRepository(): Repository<User> {
    return this.userRepository;
  }

  public getConversationRepository(): Repository<Conversation> {
    return this.conversationRepository;
  }

  public getMessageRepository(): Repository<Message> {
    return this.messageRepository;
  }

  public getParticipantRepository(): Repository<ConversationParticipant> {
    return this.participantRepository;
  }
}
