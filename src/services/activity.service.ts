import { Between, In } from 'typeorm';
import { StatusCodes } from 'http-status-codes';
import { AppDataSource } from '@/config/data-source';
import { AppError } from '@/common';
import { User } from '@/database/entities/user.entity';
import { QuizAttempt } from '@/database/entities/quizAttempt.entity';
import { StudySession } from '@/database/entities/studySession.entity';
import { Session, SESSION_STATUS } from '@/database/entities/session.entity';
import { MAX_QUIZ_QUESTIONS } from '@/common/quizLeaderboard';
import { buildActivityMonth, isValidMonth, monthRangeUtc, safeTimeZone, type ActivityMonth } from '@/common/activityCalendar';

/** Activity calendar: reading, quizzes, Bible study and mentorship sessions per day of a month */
export class ActivityService {
  async getMonth(userId: string, year: number, month: number): Promise<ActivityMonth> {
    if (!isValidMonth(year, month)) throw new AppError('Invalid month', StatusCodes.BAD_REQUEST);

    const user = await AppDataSource.getRepository(User).findOne({
      where: { id: userId },
      select: ['id', 'timezone', 'monthlyStreakData'],
    });
    if (!user) throw new AppError('User not found', StatusCodes.NOT_FOUND);

    const timezone = safeTimeZone(user.timezone);
    const { start, end } = monthRangeUtc(year, month, timezone);
    // Between is inclusive; anything landing exactly on `end` is dropped by the day check
    const inMonth = Between(start, end);

    const [quizzes, studies, sessions] = await Promise.all([
      AppDataSource.getRepository(QuizAttempt).find({
        where: { userId, completedAt: inMonth },
        select: ['id', 'book', 'version', 'score', 'total', 'completedAt'],
        order: { completedAt: 'ASC' },
        take: 2000,
      }),
      AppDataSource.getRepository(StudySession).find({
        where: { userId, completedAt: inMonth },
        select: ['id', 'book', 'chapter', 'completedAt'],
        order: { completedAt: 'ASC' },
        take: 2000,
      }),
      AppDataSource.getRepository(Session).find({
        where: [
          { mentorId: userId, status: In([SESSION_STATUS.COMPLETED]), scheduledAt: inMonth },
          { menteeId: userId, status: In([SESSION_STATUS.COMPLETED]), scheduledAt: inMonth },
        ],
        relations: ['mentor', 'mentee'],
        select: {
          id: true,
          scheduledAt: true,
          mentorId: true,
          menteeId: true,
          mentor: { id: true, firstName: true, lastName: true },
          mentee: { id: true, firstName: true, lastName: true },
        },
        take: 500,
      }),
    ]);

    const monthKey = `${year}-${String(month).padStart(2, '0')}`;
    const readingDays = (user.monthlyStreakData ?? {})[monthKey] ?? [];

    return buildActivityMonth({
      year,
      month,
      timezone,
      readingDays,
      // Same caps as the leaderboard: a round is at most MAX_QUIZ_QUESTIONS
      quizzes: quizzes.map((q) => {
        const total = Math.min(Math.max(Math.floor(q.total), 1), MAX_QUIZ_QUESTIONS);
        return { book: q.book, level: q.version, score: Math.min(Math.max(Math.floor(q.score), 0), total), total, at: q.completedAt };
      }),
      studies: studies.map((s) => ({ book: s.book, chapter: s.chapter, at: s.completedAt })),
      sessions: sessions.map((s) => {
        const other = s.mentorId === userId ? s.mentee : s.mentor;
        const withName = [other?.firstName, other?.lastName?.[0] ? `${other.lastName[0]}.` : ''].filter(Boolean).join(' ') || 'Session';
        return { id: s.id, withName, at: s.scheduledAt };
      }),
    });
  }
}

export const activityService = new ActivityService();
