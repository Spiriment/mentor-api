import { In, IsNull, LessThanOrEqual, MoreThanOrEqual, Not } from 'typeorm';
import { subDays } from 'date-fns';
import { AppDataSource } from '@/config/data-source';
import { logger } from '@/config/int-services';
import { AppError } from '@/common/errors';
import { StatusCodes } from 'http-status-codes';
import { SessionAssignment } from '@/database/entities/sessionAssignment.entity';
import { Session, SESSION_STATUS } from '@/database/entities/session.entity';
import { User } from '@/database/entities/user.entity';
import { AppNotificationType } from '@/database/entities/appNotification.entity';
import {
  ASSIGNMENT_NUDGE_AFTER_DAYS,
  MAX_ASSIGNMENT_REFLECTION,
  OPEN_ASSIGNMENT_DAYS,
  assignmentCompletedText,
  assignmentNudgeText,
  planAssignmentSync,
} from '@/common/sessionAssignments';

/** Sessions looked at when listing a mentee's assignments for their mentor */
const MENTOR_VIEW_DAYS = 90;
/** Nudges only for assignments given this recently (older ones were given before nudges existed) */
const NUDGE_WINDOW_DAYS = 10;

export type AssignmentView = {
  id: string;
  sessionId: string;
  position: number;
  text: string;
  completedAt: Date | null;
  reflection: string | null;
  sessionDate?: Date;
  mentorId?: string;
  mentorName?: string;
};

const toView = (row: SessionAssignment, session?: Session): AssignmentView => ({
  id: row.id,
  sessionId: row.sessionId,
  position: row.position,
  text: row.text,
  completedAt: row.completedAt ?? null,
  reflection: row.reflection ?? null,
  ...(session
    ? {
        sessionDate: session.scheduledAt,
        mentorId: session.mentorId,
        mentorName: [session.mentor?.firstName, session.mentor?.lastName].filter(Boolean).join(' ') || undefined,
      }
    : {}),
});

const byPosition = (a: SessionAssignment, b: SessionAssignment) => a.position - b.position;

export class SessionAssignmentService {
  private rows = () => AppDataSource.getRepository(SessionAssignment);
  private sessions = () => AppDataSource.getRepository(Session);

  /**
   * Brings a session's tracked assignments in line with the mentor's list (sessions.assignments),
   * keeping what the mentee ticked (see planAssignmentSync). Runs when the mentor saves and
   * whenever the list is read, so sessions from before this existed and edits made by older
   * app versions are picked up. The session row is locked meanwhile, so two at once can't
   * create the same items twice.
   */
  async syncAssignments(sessionId: string): Promise<SessionAssignment[]> {
    return AppDataSource.transaction(async (manager) => {
      const [session] = await manager.query(
        'SELECT id, mentorId, menteeId, assignments FROM sessions WHERE id = ? FOR UPDATE',
        [sessionId],
      );
      if (!session) return [];
      const saved = typeof session.assignments === 'string' ? safeJson(session.assignments) : session.assignments;
      const repo = manager.getRepository(SessionAssignment);
      const existing = await repo.find({ where: { sessionId } });
      const plan = planAssignmentSync(saved, existing);

      const unchanged =
        plan.remove.length === 0 &&
        plan.create.length === 0 &&
        plan.keep.every((k) => {
          const row = existing.find((r) => r.id === k.id)!;
          return row.text === k.text && row.position === k.position;
        });
      if (unchanged) return existing.sort(byPosition);

      if (plan.remove.length) await repo.delete({ id: In(plan.remove) });
      const kept: SessionAssignment[] = [];
      for (const k of plan.keep) {
        const row = existing.find((r) => r.id === k.id)!;
        if (row.text !== k.text || row.position !== k.position) {
          row.text = k.text;
          row.position = k.position;
          await repo.save(row);
        }
        kept.push(row);
      }
      const created = plan.create.length
        ? await repo.save(
            plan.create.map((c) =>
              repo.create({
                sessionId,
                mentorId: session.mentorId,
                menteeId: session.menteeId,
                text: c.text,
                position: c.position,
              }),
            ),
          )
        : [];
      return [...kept, ...created].sort(byPosition);
    });
  }

  /** A session's assignments, for its mentor or mentee */
  async listForSession(sessionId: string, userId: string): Promise<AssignmentView[]> {
    const session = await this.sessions().findOne({
      where: { id: sessionId },
      select: ['id', 'mentorId', 'menteeId'],
    });
    if (!session || (session.mentorId !== userId && session.menteeId !== userId)) {
      throw new AppError('Session not found', StatusCodes.NOT_FOUND);
    }
    return (await this.syncAssignments(sessionId)).map((r) => toView(r));
  }

  /** Sessions with a non-empty assignment list, newest first */
  private async sessionsWithAssignments(where: Record<string, unknown>, sinceDays: number, limit: number) {
    return this.sessions()
      .createQueryBuilder('session')
      .leftJoin('session.mentor', 'mentor')
      .addSelect(['mentor.id', 'mentor.firstName', 'mentor.lastName'])
      .where(where)
      .andWhere('session.status != :cancelled', { cancelled: SESSION_STATUS.CANCELLED })
      .andWhere('session.scheduledAt >= :since', { since: subDays(new Date(), sinceDays) })
      .andWhere('session.assignments IS NOT NULL AND JSON_LENGTH(session.assignments) > 0')
      .orderBy('session.scheduledAt', 'DESC')
      .take(limit)
      .getMany();
  }

  /** What a mentee still has to do: open assignments from their recent sessions, newest first */
  async listOpenForMentee(menteeId: string): Promise<AssignmentView[]> {
    const sessions = await this.sessionsWithAssignments({ menteeId }, OPEN_ASSIGNMENT_DAYS, 20);
    const out: AssignmentView[] = [];
    for (const session of sessions) {
      const rows = await this.syncAssignments(session.id);
      for (const row of rows) if (!row.completedAt) out.push(toView(row, session));
    }
    return out;
  }

  /** A mentee's recent assignments and how they're going, for one of their mentors */
  async listForMentorsMentee(mentorId: string, menteeId: string): Promise<AssignmentView[]> {
    const sessions = await this.sessionsWithAssignments({ mentorId, menteeId }, MENTOR_VIEW_DAYS, 15);
    const out: AssignmentView[] = [];
    for (const session of sessions) {
      for (const row of await this.syncAssignments(session.id)) out.push(toView(row, session));
    }
    return out;
  }

  /**
   * The mentee checks an assignment off (with an optional reflection) or unticks it. The mentor
   * hears about the first time it's finished.
   */
  async setCompleted(
    assignmentId: string,
    menteeId: string,
    input: { completed: boolean; reflection?: string | null },
  ): Promise<AssignmentView> {
    const row = await this.rows().findOne({ where: { id: assignmentId } });
    if (!row || row.menteeId !== menteeId) throw new AppError('Assignment not found', StatusCodes.NOT_FOUND);

    if (input.completed) {
      row.completedAt = row.completedAt ?? new Date();
      if (input.reflection !== undefined) {
        const text = typeof input.reflection === 'string' ? input.reflection.trim() : '';
        row.reflection = text ? text.slice(0, MAX_ASSIGNMENT_REFLECTION) : null;
      }
    } else {
      row.completedAt = null;
      row.reflection = null;
    }
    const notifyMentor = input.completed && !row.mentorNotifiedAt;
    if (notifyMentor) row.mentorNotifiedAt = new Date();
    await this.rows().save(row);

    if (notifyMentor) {
      this.notifyMentorCompleted(row).catch((error) =>
        logger.error('Failed to tell mentor an assignment was done', error instanceof Error ? error : new Error(String(error)), {
          assignmentId: row.id,
        }),
      );
    }
    return toView(row);
  }

  private async notifyMentorCompleted(row: SessionAssignment) {
    const users = await AppDataSource.getRepository(User).find({
      where: { id: In([row.mentorId, row.menteeId]) },
      select: ['id', 'firstName', 'pushToken', 'accountStatus'],
    });
    const mentor = users.find((u) => u.id === row.mentorId);
    const mentee = users.find((u) => u.id === row.menteeId);
    if (!mentor || mentor.accountStatus !== 'active') return;
    const { safetyService } = await import('./safety.service');
    if (await safetyService.isBlockedBetween(row.mentorId, row.menteeId)) return;

    const { title, body } = assignmentCompletedText(mentee?.firstName || '', row.text);
    const data = {
      type: AppNotificationType.SESSION_ASSIGNMENT_COMPLETED,
      sessionId: row.sessionId,
      menteeId: row.menteeId,
      assignmentId: row.id,
    };
    const { getAppNotificationService } = await import('./appNotification.service');
    await getAppNotificationService().createNotification({
      userId: mentor.id,
      type: AppNotificationType.SESSION_ASSIGNMENT_COMPLETED,
      title,
      message: body,
      data,
    });
    const { pushNotificationService } = await import('./pushNotification.service');
    await pushNotificationService.sendToUser({
      userId: mentor.id,
      pushToken: mentor.pushToken ?? '',
      title,
      body,
      data,
      channelId: 'session-reminders',
    });
  }

  /**
   * One reminder per session to mentees whose assignments are still open a few days after they
   * were given (hourly cron). Marked on the session first, so it's never sent twice.
   */
  async sendNudges(): Promise<number> {
    const now = new Date();
    const open = await this.rows().find({
      where: {
        completedAt: IsNull(),
        createdAt: LessThanOrEqual(subDays(now, ASSIGNMENT_NUDGE_AFTER_DAYS)),
      },
      select: ['id', 'sessionId', 'menteeId', 'mentorId', 'createdAt'],
    });
    const recent = open.filter((r) => r.createdAt >= subDays(now, NUDGE_WINDOW_DAYS));
    const sessionIds = [...new Set(recent.map((r) => r.sessionId))];
    if (!sessionIds.length) return 0;

    const sessions = await this.sessions().find({
      where: {
        id: In(sessionIds),
        status: Not(SESSION_STATUS.CANCELLED),
        scheduledAt: MoreThanOrEqual(subDays(now, NUDGE_WINDOW_DAYS + 7)),
      },
      select: ['id', 'mentorId', 'menteeId', 'reminders'],
    });
    const { safetyService } = await import('./safety.service');
    const { getAppNotificationService } = await import('./appNotification.service');
    const { pushNotificationService } = await import('./pushNotification.service');
    const userRepo = AppDataSource.getRepository(User);

    let sent = 0;
    for (const session of sessions) {
      if (session.reminders?.sentAssignmentNudge) continue;
      try {
        session.reminders = { ...session.reminders, sentAssignmentNudge: true };
        await this.sessions().update(session.id, { reminders: session.reminders });

        const openCount = recent.filter((r) => r.sessionId === session.id).length;
        const users = await userRepo.find({
          where: { id: In([session.mentorId, session.menteeId]) },
          select: ['id', 'firstName', 'pushToken', 'accountStatus'],
        });
        const mentee = users.find((u) => u.id === session.menteeId);
        const mentor = users.find((u) => u.id === session.mentorId);
        if (!mentee || mentee.accountStatus !== 'active') continue;
        if (await safetyService.isBlockedBetween(session.mentorId, session.menteeId)) continue;

        const { title, body } = assignmentNudgeText(mentor?.firstName || '', openCount);
        const data = {
          type: AppNotificationType.SESSION_ASSIGNMENTS,
          sessionId: session.id,
          mentorId: session.mentorId,
          reminder: true,
        };
        await getAppNotificationService().createNotification({
          userId: mentee.id,
          type: AppNotificationType.SESSION_ASSIGNMENTS,
          title,
          message: body,
          data,
        });
        await pushNotificationService.sendToUser({
          userId: mentee.id,
          pushToken: mentee.pushToken ?? '',
          title,
          body,
          data,
          channelId: 'session-reminders',
        });
        sent++;
      } catch (error) {
        logger.error(
          'Failed to send assignment reminder to mentee',
          error instanceof Error ? error : new Error(String(error)),
          { sessionId: session.id },
        );
      }
    }
    return sent;
  }
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export const sessionAssignmentService = new SessionAssignmentService();
