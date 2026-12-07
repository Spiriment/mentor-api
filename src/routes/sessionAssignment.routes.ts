import { Router } from 'express';
import { z } from 'zod';
import { authenticateToken, requireRole } from '../middleware/auth.middleware';
import { validate } from '@/common/middleware/validation';
import { sessionAssignmentController } from '../controllers/sessionAssignment.controller';
import { MAX_ASSIGNMENT_REFLECTION } from '@/common/sessionAssignments';

const router = Router();
router.use(authenticateToken);

const setCompletedSchema = z.object({
  completed: z.boolean(),
  reflection: z.string().max(MAX_ASSIGNMENT_REFLECTION * 2).nullable().optional(),
});

router.get('/open', requireRole(['mentee']), sessionAssignmentController.listOpen);
router.get('/session/:sessionId', sessionAssignmentController.listForSession);
router.get('/mentee/:menteeId', requireRole(['mentor']), sessionAssignmentController.listForMentee);
router.patch(
  '/:assignmentId',
  requireRole(['mentee']),
  validate(setCompletedSchema),
  sessionAssignmentController.setCompleted,
);

export { router as sessionAssignmentRoutes };
