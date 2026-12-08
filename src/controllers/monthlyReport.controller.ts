import { Request, Response, NextFunction } from 'express';
import { monthlyReportService } from '@/services/monthlyReport.service';
import { sendSuccessResponse } from '@/common/helpers';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export function page(title: string, body: string, form?: { action: string; button?: string }) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>body{margin:0;font:16px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;background:#F4F7F4;color:#162419}
main{max-width:440px;margin:12vh auto;padding:28px 24px;background:#fff;border-radius:16px;border:1px solid #E1E8E2}
h1{font-size:22px;margin:0 0 8px;color:#2F4A35}p{margin:0 0 16px;color:#46534A}
button{font:600 16px inherit;background:#2F4A35;color:#fff;border:0;border-radius:10px;padding:12px 22px;min-height:44px;cursor:pointer}</style></head>
<body><main><h1>${esc(title)}</h1><p>${esc(body)}</p>${
    form ? `<form method="post" action="${esc(form.action)}"><button type="submit">${esc(form.button ?? 'Turn off monthly emails')}</button></form>` : ''
  }</main></body></html>`;
}

export class MonthlyReportController {
  /** GET: confirm first (link scanners open links; they shouldn't unsubscribe anyone) */
  unsubscribePage = (req: Request, res: Response) => {
    const u = String(req.query.u ?? '');
    const t = String(req.query.t ?? '');
    if (!u || !t) return res.status(400).send(page('Link not valid', 'This unsubscribe link is incomplete.'));
    const action = `${req.baseUrl}/unsubscribe?u=${encodeURIComponent(u)}&t=${encodeURIComponent(t)}`;
    return res.send(page('Monthly report emails', 'Stop getting your Spiriment monthly report by email? You can turn it back on any time in the app.', { action }));
  };

  /** POST: the button above, and mail apps' one-click unsubscribe (List-Unsubscribe-Post) */
  unsubscribe = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const ok = await monthlyReportService.unsubscribe(String(req.query.u ?? ''), String(req.query.t ?? ''));
      if (!ok) return res.status(400).send(page('Link not valid', 'This unsubscribe link is invalid or has expired.'));
      return res.send(page('You won\'t get monthly emails', 'Your monthly report is still in the app. To turn the email back on, go to Profile → Notifications.'));
    } catch (e) {
      next(e);
    }
  };

  getEmailPreference = async (req: Request, res: Response, next: NextFunction) => {
    try {
      return sendSuccessResponse(res, { enabled: await monthlyReportService.getEmailEnabled(req.user!.id) });
    } catch (e) {
      next(e);
    }
  };

  setEmailPreference = async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (typeof req.body?.enabled !== 'boolean') {
        return res.status(400).json({ success: false, error: { message: 'enabled must be true or false', code: 'INVALID_PARAMS' } });
      }
      return sendSuccessResponse(res, { enabled: await monthlyReportService.setEmailEnabled(req.user!.id, req.body.enabled) });
    } catch (e) {
      next(e);
    }
  };
}

export const monthlyReportController = new MonthlyReportController();
