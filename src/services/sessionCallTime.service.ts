import { In, IsNull, LessThan, MoreThan } from 'typeorm';
import { AppDataSource } from '@/config/data-source';
import { logger } from '@/config/int-services';
import { Session, SESSION_STATUS } from '@/database/entities/session.entity';
import { StreamService } from '@/core/stream.service';
import { callTimeTotals } from '@/common/callHealth';

/** Wait this long after a session closes before reading its call (Stream builds the stats after the call) */
const SETTLE_MS = 60 * 60 * 1000;
/** Older sessions aren't looked up (Stream keeps stats for a limited time) */
const LOOK_BACK_MS = 60 * 24 * 60 * 60 * 1000;
/** Sessions per run: each one is a few Stream API calls */
const PER_RUN = 25;

/**
 * Saves how long a session's two people were really on the video call (from Stream), once the
 * session is closed. Runs every 30 minutes; a Stream error leaves the session for the next run.
 */
export class SessionCallTimeService {
  private stream: StreamService | null = null;

  private client() {
    if (!this.stream) this.stream = new StreamService();
    return this.stream;
  }

  /** Same id the app joins with (generateStreamCallId in mentor-app/src/utils/callUtils.ts) */
  static callIdFor(sessionId: string) {
    return sessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
  }

  async recordDue(now = new Date()): Promise<{ saved: number; failed: number }> {
    const repo = AppDataSource.getRepository(Session);
    const due = await repo.find({
      where: {
        status: In([SESSION_STATUS.COMPLETED, SESSION_STATUS.NO_SHOW]),
        callTimeCheckedAt: IsNull(),
        // Closed at least an hour ago (a null endedAt never matches)
        endedAt: LessThan(new Date(now.getTime() - SETTLE_MS)),
        scheduledAt: MoreThan(new Date(now.getTime() - LOOK_BACK_MS)),
      },
      select: ['id', 'mentorId', 'menteeId'],
      order: { scheduledAt: 'DESC' },
      take: PER_RUN,
    });

    let saved = 0;
    let failed = 0;
    for (const session of due) {
      try {
        const calls = await this.client().getCallHealth(SessionCallTimeService.callIdFor(session.id), {
          mentorId: session.mentorId,
          menteeId: session.menteeId,
        });
        const t = callTimeTotals(calls);
        await repo.update(
          { id: session.id },
          {
            callTogetherSeconds: t.together,
            callMentorSeconds: t.mentor,
            callMenteeSeconds: t.mentee,
            callTimeCheckedAt: now,
          },
        );
        saved++;
      } catch (error) {
        failed++;
        logger.warn(`Call time not read for session ${session.id}: ${error instanceof Error ? error.message : error}`);
      }
    }
    if (saved || failed) logger.info('Session call times saved', { saved, failed });
    return { saved, failed };
  }
}

export const sessionCallTimeService = new SessionCallTimeService();
