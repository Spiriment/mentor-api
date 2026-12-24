import { Router, Request, Response, NextFunction } from 'express';
import { authenticateToken } from '../middleware/auth.middleware';
import { wordChallengeService } from '@/services/wordChallenge.service';

/** Challenges done with friends. Base path: /api/challenges/:challengeId */
const router = Router();

router.use(authenticateToken);

const send = (fn: (req: Request) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json({ success: true, data: await fn(req) });
  } catch (err) {
    next(err);
  }
};

/** My days, my invite code, my partners and their days */
router.get('/:challengeId', send((req) => wordChallengeService.getState(req.user!.id, req.params.challengeId)));

/** Days done on this phone; the server keeps the union */
router.put(
  '/:challengeId/progress',
  send((req) => wordChallengeService.saveProgress(req.user!.id, req.params.challengeId, req.body?.days)),
);

/** Join a friend with their code */
router.post('/:challengeId/join', send((req) => wordChallengeService.join(req.user!.id, req.params.challengeId, req.body?.code)));

router.delete(
  '/:challengeId/partners/:userId',
  send((req) => wordChallengeService.removePartner(req.user!.id, req.params.challengeId, req.params.userId)),
);

router.post(
  '/:challengeId/partners/:userId/nudge',
  send((req) => wordChallengeService.nudge(req.user!.id, req.params.challengeId, req.params.userId)),
);

export default router;
