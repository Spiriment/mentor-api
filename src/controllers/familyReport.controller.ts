import { Request, Response, NextFunction } from 'express';
import { familyReportService } from '@/services/familyReport.service';
import { page } from './monthlyReport.controller';

/** Unsubscribe link in the family report email: works without signing in (signed per plan) */
export class FamilyReportController {
  /** GET: confirm first (link scanners open links; they shouldn't unsubscribe anyone) */
  unsubscribePage = (req: Request, res: Response) => {
    const p = String(req.query.p ?? '');
    const t = String(req.query.t ?? '');
    if (!p || !t) return res.status(400).send(page('Link not valid', 'This unsubscribe link is incomplete.'));
    const action = `${req.baseUrl}/unsubscribe?p=${encodeURIComponent(p)}&t=${encodeURIComponent(t)}`;
    return res.send(
      page('Family report emails', 'Stop getting your family’s monthly reading report by email? You can still see and share it in the app.', {
        action,
        button: 'Turn off family report emails',
      }),
    );
  };

  /** POST: the button above, and mail apps' one-click unsubscribe (List-Unsubscribe-Post) */
  unsubscribe = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ok = await familyReportService.unsubscribe(String(req.query.p ?? ''), String(req.query.t ?? ''));
      if (!ok) return res.status(400).send(page('Link not valid', 'This unsubscribe link is invalid or has expired.'));
      return res.send(page('You won’t get family report emails', 'Your family’s report is still on the Family Plan screen in the app.'));
    } catch (e) {
      next(e);
    }
  };
}

export const familyReportController = new FamilyReportController();
