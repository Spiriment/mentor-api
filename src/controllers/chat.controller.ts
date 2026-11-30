import { BLOCKED_ERROR_CODE } from '@/services/safety.service';
import { Request, Response } from 'express';
import { logger } from '@/config/int-services';
import { ChatService } from '@/services/chat.service';
import { AppDataSource } from '@/config/data-source';
import { CONVERSATION_TYPE, MESSAGE_TYPE } from '@/database/entities';

const chatService = new ChatService(AppDataSource);

export class ChatController {
  // Get user's conversations
  static async getConversations(req: Request, res: Response) {
    try {
      const userId = (req as any).user?.id;
      const { limit = 50, offset = 0 } = req.query;

      const conversations = await chatService.getUserConversations(
        userId,
        parseInt(limit as string),
        parseInt(offset as string)
      );

      res.json({
        success: true,
        data: {
          conversations,
          total: conversations.length,
          limit: parseInt(limit as string),
          offset: parseInt(offset as string),
        },
        message: 'Conversations retrieved successfully',
      });
    } catch (error: any) {
      logger.error('Error getting conversations:', error);
      res.status(500).json({
        success: false,
        error: {
          message: 'Failed to retrieve conversations',
          details: error.message,
        },
      });
    }
  }

  // Get total unread message count
  static async getUnreadCount(req: Request, res: Response) {
    try {
      const userId = (req as any).user?.id;
      const count = await chatService.getUnreadMessageCount(userId);

      res.json({
        success: true,
        data: { count },
        message: 'Unread message count retrieved successfully',
      });
    } catch (error: any) {
      logger.error('Error getting unread count:', error);
      res.status(500).json({
        success: false,
        error: {
          message: 'Failed to retrieve unread message count',
          details: error.message,
        },
      });
    }
  }

  // Get specific conversation with messages
  static async getConversation(req: Request, res: Response) {
    try {
      const userId = (req as any).user?.id;
      const { conversationId } = req.params;
      const { limit = 50, offset = 0, beforeMessageId } = req.query;

      // Resolve conversationId (might be sessionId or groupSessionId)
      const resolvedConversationId = await chatService.resolveConversationId(
        conversationId,
        userId
      );

      if (!resolvedConversationId) {
        return res.status(404).json({
          success: false,
          error: {
            message: 'Conversation not found',
          },
        });
      }

      // Verify user is participant
      const isParticipant = await chatService.isUserParticipant(
        userId,
        resolvedConversationId
      );
      if (!isParticipant) {
        return res.status(403).json({
          success: false,
          error: {
            message: 'Not authorized to access this conversation',
          },
        });
      }

      // Get conversation details
      const conversation = await chatService.getConversationById(
        resolvedConversationId
      );
      if (!conversation) {
        return res.status(404).json({
          success: false,
          error: {
            message: 'Conversation not found',
          },
        });
      }

      // Get messages
      const messages = await chatService.getConversationMessages(
        resolvedConversationId,
        userId,
        parseInt(limit as string),
        parseInt(offset as string),
        beforeMessageId as string
      );

      res.json({
        success: true,
        data: {
          conversation,
          messages,
          total: messages.length,
          limit: parseInt(limit as string),
          offset: parseInt(offset as string),
        },
        message: 'Conversation retrieved successfully',
      });
    } catch (error: any) {
      logger.error('Error getting conversation:', error);
      res.status(500).json({
        success: false,
        error: {
          message: 'Failed to retrieve conversation',
          details: error.message,
        },
      });
    }
  }

  // Create new conversation
  static async createConversation(req: Request, res: Response) {
    try {
      const userId = (req as any).user?.id;
      if (!userId) {
        return res.status(401).json({
          success: false,
          error: {
            message: 'User not authenticated',
          },
        });
      }
      const { participantIds, type, title, description } = req.body;

      if (
        !participantIds ||
        !Array.isArray(participantIds) ||
        participantIds.length === 0
      ) {
        return res.status(400).json({
          success: false,
          error: {
            message: 'Participant IDs are required',
          },
        });
      }

      // Ensure current user is included in participants
      const allParticipants = [...new Set([userId, ...participantIds])];

      const conversationData = {
        participantIds: allParticipants,
        type: type || CONVERSATION_TYPE.MENTOR_MENTEE,
        title: title || null,
        description: description || null,
        createdBy: userId,
      };

      const conversation = await chatService.createConversation(
        conversationData
      );

      res.status(201).json({
        success: true,
        data: conversation,
        message: 'Conversation created successfully',
      });
    } catch (error: any) {
      logger.error('Error creating conversation:', error);
      res.status(500).json({
        success: false,
        error: {
          message: 'Failed to create conversation',
          details: error.message,
        },
      });
    }
  }

  // Send message (for REST API - WebSocket is preferred)
  static async sendMessage(req: Request, res: Response) {
    try {
      const userId = (req as any).user?.id;
      const { conversationId, content, type, metadata } = req.body;

      if (!conversationId || !content) {
        return res.status(400).json({
          success: false,
          error: {
            message: 'Conversation ID and content are required',
          },
        });
      }

      // Resolve conversationId (might be sessionId or groupSessionId)
      const resolvedConversationId = await chatService.resolveConversationId(
        conversationId,
        userId
      );

      if (!resolvedConversationId) {
        return res.status(404).json({
          success: false,
          error: {
            message: 'Conversation not found',
          },
        });
      }

      // Verify user is participant
      const isParticipant = await chatService.isUserParticipant(
        userId,
        resolvedConversationId
      );
      if (!isParticipant) {
        return res.status(403).json({
          success: false,
          error: {
            message: 'Not authorized to send messages to this conversation',
          },
        });
      }

      const messageData = {
        conversationId: resolvedConversationId,
        senderId: userId,
        content,
        type: type || MESSAGE_TYPE.TEXT,
        metadata: metadata || null,
      };

      // A retry of a message already saved (app resends when the socket didn't confirm)
      // gets that message back instead of a duplicate
      const { message, duplicate, hidden } = await chatService.createMessageOnce(messageData);
      if (duplicate) {
        res.status(201).json({ success: true, data: message, message: 'Message sent successfully' });
        return;
      }

      // Sent by someone the other person blocked: shown as sent to the sender, nothing else
      // (no broadcast, last-message update or push; see ChatService.createMessageOnce)
      if (hidden) {
        try {
          const { WebSocketService } = require('@/services/websocket.service');
          WebSocketService.getInstance()?.emitToUser?.(userId, 'new-message', { message, conversationId: resolvedConversationId });
        } catch {
          // the REST response below is enough
        }
        res.status(201).json({ success: true, data: message, message: 'Message sent successfully' });
        return;
      }

      // Update conversation last message (only for non-private messages)
      if (!metadata?.isPrivate) {
        await chatService.updateConversationLastMessage(
          resolvedConversationId,
          message
        );
      }

      // Broadcast via WebSocket for real-time delivery to other participants
      try {
        const { WebSocketService } = require('@/services/websocket.service');
        const wsService = WebSocketService.getInstance();
        if (wsService && !metadata?.isPrivate) {
          wsService.broadcastNewMessage(resolvedConversationId, message);
        }
      } catch (wsError: any) {
        // Don't fail the REST response if WebSocket broadcast fails
        logger.warn('Failed to broadcast message via WebSocket:', wsError);
      }

      // Push to the others who aren't in the chat right now. Only the socket path did
      // this, so messages sent while the sender's socket was down arrived silently.
      if (!metadata?.isPrivate) {
        void (async () => {
          try {
            const { pushNotificationService } = require('@/services/pushNotification.service');
            const participants = await chatService.getConversationParticipants(resolvedConversationId);
            const sender = (req as any).user;
            const senderName = `${sender?.firstName || ''} ${sender?.lastName || ''}`.trim() || 'New message';
            for (const p of participants) {
              if (p.userId === userId || p.isOnline || !p.user?.pushToken) continue;
              await pushNotificationService.sendNewMessageNotification(
                p.user.pushToken,
                p.userId,
                senderName,
                content,
                { conversationId: resolvedConversationId, senderId: userId }
              );
            }
          } catch (pushError: any) {
            logger.warn('Failed to push REST-sent message:', pushError);
          }
        })();
      }

      res.status(201).json({
        success: true,
        data: message,
        message: 'Message sent successfully',
      });
    } catch (error: any) {
      // Blocked: a clear 403 the app shows as "You can't send messages here"
      if (error?.code === BLOCKED_ERROR_CODE) {
        return res.status(403).json({
          success: false,
          error: { message: error.message, code: BLOCKED_ERROR_CODE },
        });
      }
      logger.error('Error sending message:', error);
      res.status(500).json({
        success: false,
        error: {
          message: 'Failed to send message',
          details: error.message,
        },
      });
    }
  }

  // Mark conversation as read
  static async markConversationRead(req: Request, res: Response) {
    try {
      const userId = (req as any).user?.id;
      const { conversationId } = req.params;

      // Resolve conversationId (might be sessionId or groupSessionId)
      const resolvedConversationId = await chatService.resolveConversationId(
        conversationId,
        userId
      );

      if (!resolvedConversationId) {
        return res.status(404).json({
          success: false,
          error: {
            message: 'Conversation not found',
          },
        });
      }

      // Verify user is participant
      const isParticipant = await chatService.isUserParticipant(
        userId,
        resolvedConversationId
      );
      if (!isParticipant) {
        return res.status(403).json({
          success: false,
          error: {
            message: 'Not authorized to access this conversation',
          },
        });
      }

      await chatService.markConversationAsRead(resolvedConversationId, userId);

      res.json({
        success: true,
        message: 'Conversation marked as read',
      });
    } catch (error: any) {
      logger.error('Error marking conversation as read:', error);
      res.status(500).json({
        success: false,
        error: {
          message: 'Failed to mark conversation as read',
          details: error.message,
        },
      });
    }
  }

  // Mark specific message as read
  static async markMessageRead(req: Request, res: Response) {
    try {
      const userId = (req as any).user?.id;
      const { messageId } = req.params;

      await chatService.markMessageAsRead(messageId, userId);

      res.json({
        success: true,
        message: 'Message marked as read',
      });
    } catch (error: any) {
      logger.error('Error marking message as read:', error);
      res.status(500).json({
        success: false,
        error: {
          message: 'Failed to mark message as read',
          details: error.message,
        },
      });
    }
  }

  // Add reaction to message
  static async addReaction(req: Request, res: Response) {
    try {
      const userId = (req as any).user?.id;
      const { messageId } = req.params;
      const { emoji } = req.body;

      if (!emoji) {
        return res.status(400).json({
          success: false,
          error: {
            message: 'Emoji is required',
          },
        });
      }

      await chatService.addReactionToMessage(messageId, userId, emoji);

      res.json({
        success: true,
        message: 'Reaction added successfully',
      });
    } catch (error: any) {
      logger.error('Error adding reaction:', error);
      res.status(500).json({
        success: false,
        error: {
          message: 'Failed to add reaction',
          details: error.message,
        },
      });
    }
  }

  // Remove reaction from message
  static async removeReaction(req: Request, res: Response) {
    try {
      const userId = (req as any).user?.id;
      const { messageId } = req.params;

      await chatService.removeReactionFromMessage(messageId, userId);

      res.json({
        success: true,
        message: 'Reaction removed successfully',
      });
    } catch (error: any) {
      logger.error('Error removing reaction:', error);
      res.status(500).json({
        success: false,
        error: {
          message: 'Failed to remove reaction',
          details: error.message,
        },
      });
    }
  }

  // Delete message
  static async deleteMessage(req: Request, res: Response) {
    try {
      const userId = (req as any).user?.id;
      const { messageId } = req.params;
      const { deleteType = 'me' } = req.query;

      await chatService.deleteMessage(
        messageId,
        userId,
        deleteType as 'me' | 'everyone'
      );

      // Broadcast deletion via WebSocket if it's for everyone
      if (deleteType === 'everyone') {
        const message = await chatService.getMessageById(messageId);
        if (message) {
          const { WebSocketService } = require('@/services/websocket.service');
          const wsService = WebSocketService.getInstance();
          if (wsService) {
            wsService.broadcastMessageDeletion(
              message.conversationId,
              messageId,
              'everyone'
            );
          }
        }
      }

      res.json({
        success: true,
        message: `Message deleted for ${deleteType} successfully`,
      });
    } catch (error: any) {
      logger.error('Error deleting message:', error);
      res.status(500).json({
        success: false,
        error: {
          message: 'Failed to delete message',
          details: error.message,
        },
      });
    }
  }

  // Edit message
  static async editMessage(req: Request, res: Response) {
    try {
      const userId = (req as any).user?.id;
      const { messageId } = req.params;
      const { content } = req.body;

      if (!content) {
        return res.status(400).json({
          success: false,
          error: {
            message: 'Content is required',
          },
        });
      }

      const updatedMessage = await chatService.editMessage(
        messageId,
        userId,
        content
      );

      // Broadcast update via WebSocket
      const { WebSocketService } = require('@/services/websocket.service');
      const wsService = WebSocketService.getInstance();
      if (wsService) {
        wsService.broadcastMessageUpdate(
          updatedMessage.conversationId,
          updatedMessage
        );
      }

      res.json({
        success: true,
        message: 'Message updated successfully',
        data: {
          message: updatedMessage,
        },
      });
    } catch (error: any) {
      const status = error.message.includes('15 minutes') ? 403 : 500;
      logger.error('Error editing message:', error);
      res.status(status).json({
        success: false,
        error: {
          message: 'Failed to edit message',
          details: error.message,
        },
      });
    }
  }

  // Get conversation participants
  static async getConversationParticipants(req: Request, res: Response) {
    try {
      const userId = (req as any).user?.id;
      const { conversationId } = req.params;

      // Resolve conversationId (might be sessionId or groupSessionId)
      const resolvedConversationId = await chatService.resolveConversationId(
        conversationId,
        userId
      );

      if (!resolvedConversationId) {
        return res.status(404).json({
          success: false,
          error: {
            message: 'Conversation not found',
          },
        });
      }

      // Verify user is participant
      const isParticipant = await chatService.isUserParticipant(
        userId,
        resolvedConversationId
      );
      if (!isParticipant) {
        return res.status(403).json({
          success: false,
          error: {
            message: 'Not authorized to access this conversation',
          },
        });
      }

      const conversation = await chatService.getConversationById(
        resolvedConversationId
      );
      if (!conversation) {
        return res.status(404).json({
          success: false,
          error: {
            message: 'Conversation not found',
          },
        });
      }

      res.json({
        success: true,
        data: {
          participants: conversation.participants,
        },
        message: 'Participants retrieved successfully',
      });
    } catch (error: any) {
      logger.error('Error getting conversation participants:', error);
      res.status(500).json({
        success: false,
        error: {
          message: 'Failed to retrieve participants',
          details: error.message,
        },
      });
    }
  }

  // Pin message
  static async pinMessage(req: Request, res: Response) {
    try {
      const userId = (req as any).user?.id;
      const { messageId } = req.params;

      const updatedMessage = await chatService.pinMessage(messageId, userId);

      // Broadcast pin status via WebSocket
      const { WebSocketService } = require('@/services/websocket.service');
      const wsService = WebSocketService.getInstance();
      if (wsService) {
        wsService.broadcastMessagePinStatus(
          updatedMessage.conversationId,
          messageId,
          true
        );
      }

      res.json({
        success: true,
        message: 'Message pinned successfully',
        data: {
          message: updatedMessage,
        },
      });
    } catch (error: any) {
      logger.error('Error pinning message:', error);
      res.status(500).json({
        success: false,
        error: {
          message: 'Failed to pin message',
          details: error.message,
        },
      });
    }
  }

  // Unpin message
  static async unpinMessage(req: Request, res: Response) {
    try {
      const userId = (req as any).user?.id;
      const { messageId } = req.params;

      const updatedMessage = await chatService.unpinMessage(messageId, userId);

      // Broadcast pin status via WebSocket
      const { WebSocketService } = require('@/services/websocket.service');
      const wsService = WebSocketService.getInstance();
      if (wsService) {
        wsService.broadcastMessagePinStatus(
          updatedMessage.conversationId,
          messageId,
          false
        );
      }

      res.json({
        success: true,
        message: 'Message unpinned successfully',
        data: {
          message: updatedMessage,
        },
      });
    } catch (error: any) {
      logger.error('Error unpinning message:', error);
      res.status(500).json({
        success: false,
        error: {
          message: 'Failed to unpin message',
          details: error.message,
        },
      });
    }
  }

  // Toggle star message
  static async toggleStarMessage(req: Request, res: Response) {
    try {
      const userId = (req as any).user?.id;
      const { messageId } = req.params;

      const result = await chatService.toggleStarMessage(messageId, userId);

      // Broadcast star status via WebSocket
      const { WebSocketService } = require('@/services/websocket.service');
      const wsService = WebSocketService.getInstance();
      if (wsService) {
        // Find the message to get conversationId
        const message = await chatService.getMessageById(messageId);
        if (message) {
          wsService.broadcastMessageStarStatus(
            message.conversationId,
            messageId,
            result.isStarred
          );
        }
      }

      res.json({
        success: true,
        message: result.isStarred ? 'Message starred' : 'Message unstarred',
        data: result,
      });
    } catch (error: any) {
      logger.error('Error toggling star message:', error);
      res.status(500).json({
        success: false,
        error: {
          message: 'Failed to toggle star message',
          details: error.message,
        },
      });
    }
  }
}
