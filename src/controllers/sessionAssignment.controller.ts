import { Request, Response, NextFunction } from 'express';
import { StatusCodes } from 'http-status-codes';
import { sendSuccessResponse } from '@/common/helpers';
import { AppError } from '@/common/errors';
import { sessionAssignmentService } from '@/services/sessionAssignment.service';

const userIdOf = (req: Request): string => {
  const id = (req as any).user?.id;
  if (!id) throw new AppError('User not authenticated', StatusCodes.UNAUTHORIZED);
  return id;
};

/** Assignments from sessions, which mentees check off (see sessionAssignment.service) */
export const sessionAssignmentController = {
  /** GET /api/assignments/open: the mentee's open assignments from recent sessions */
  listOpen: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const assignments = await sessionAssignmentService.listOpenForMentee(userIdOf(req));
      return sendSuccessResponse(res, { assignments });
    } catch (error) {
      next(error);
    }
  },

  /** GET /api/assignments/session/:sessionId: one session's assignments, for its mentor or mentee */
  listForSession: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const assignments = await sessionAssignmentService.listForSession(req.params.sessionId, userIdOf(req));
      return sendSuccessResponse(res, { assignments });
    } catch (error) {
      next(error);
    }
  },

  /** GET /api/assignments/mentee/:menteeId: a mentee's recent assignments, for their mentor */
  listForMentee: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const assignments = await sessionAssignmentService.listForMentorsMentee(userIdOf(req), req.params.menteeId);
      return sendSuccessResponse(res, { assignments });
    } catch (error) {
      next(error);
    }
  },

  /** PATCH /api/assignments/:assignmentId { completed, reflection? }: the mentee ticks or unticks */
  setCompleted: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { completed, reflection } = req.body;
      const assignment = await sessionAssignmentService.setCompleted(req.params.assignmentId, userIdOf(req), {
        completed,
        reflection,
      });
      return sendSuccessResponse(res, { assignment });
    } catch (error) {
      next(error);
    }
  },
};
