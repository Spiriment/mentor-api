import { In, IsNull, Not } from 'typeorm';
import { AppDataSource } from '@/config/data-source';
import { logger } from '@/config/int-services';
import { User } from '@/database/entities/user.entity';
import {
  MentorshipRequest,
  MENTORSHIP_REQUEST_STATUS,
} from '@/database/entities/mentorshipRequest.entity';
import { ACCOUNT_STATUS } from '@/common/constants/options';
import { birthdayPush, isBirthdayGreetingHour, partnerBirthdayPush } from '@/common/birthday';
import { pushNotificationService } from './pushNotification.service';

const isActive = (u: Pick<User, 'isActive' | 'accountStatus'>) =>
  u.isActive && u.accountStatus !== ACCOUNT_STATUS.DELETED && u.accountStatus !== ACCOUNT_STATUS.SUSPENDED;

export class BirthdayService {
  /**
   * Runs every hour. Greets everyone whose own clock shows 8 AM on their birthday, and tells
   * their mentors / mentees so they can send a word of blessing.
   */
  async sendBirthdayGreetings(now = new Date()): Promise<{ greeted: number; partners: number }> {
    const userRepo = AppDataSource.getRepository(User);
    const candidates = await userRepo.find({
      where: { birthday: Not(IsNull()) },
      select: ['id', 'firstName', 'birthday', 'timezone', 'pushToken', 'role', 'isActive', 'accountStatus'],
    });
    const today = candidates.filter((u) => isActive(u) && isBirthdayGreetingHour(u.birthday, now, u.timezone));
    if (!today.length) return { greeted: 0, partners: 0 };

    let greeted = 0;
    let partners = 0;
    for (const person of today) {
      try {
        const { title, body } = birthdayPush(person.firstName);
        const sent = await pushNotificationService.sendToUser({
          userId: person.id,
          pushToken: person.pushToken || '',
          title,
          body,
          data: { type: 'birthday' },
        });
        if (sent) greeted++;
        partners += await this.tellPartners(person);
      } catch (error) {
        logger.error('Birthday greeting failed', error instanceof Error ? error : new Error(String(error)));
      }
    }
    logger.info(`Birthday greetings: ${today.length} birthdays, ${greeted} greeted, ${partners} partners told`);
    return { greeted, partners };
  }

  /** Push to each active mentor / mentee of the birthday person; opens their chat with a draft */
  private async tellPartners(person: User): Promise<number> {
    const links = await AppDataSource.getRepository(MentorshipRequest).find({
      where: [
        { mentorId: person.id, status: MENTORSHIP_REQUEST_STATUS.ACCEPTED },
        { menteeId: person.id, status: MENTORSHIP_REQUEST_STATUS.ACCEPTED },
      ],
      select: ['id', 'mentorId', 'menteeId'],
    });
    const partnerIds = [...new Set(links.map((l) => (l.mentorId === person.id ? l.menteeId : l.mentorId)))];
    if (!partnerIds.length) return 0;

    const partnerUsers = await AppDataSource.getRepository(User).find({
      where: { id: In(partnerIds) },
      select: ['id', 'pushToken', 'role', 'isActive', 'accountStatus'],
    });
    const { title, body, draft } = partnerBirthdayPush(person.firstName);
    let told = 0;
    for (const partner of partnerUsers.filter(isActive)) {
      const partnerIsMentor = links.some((l) => l.mentorId === partner.id && l.menteeId === person.id);
      // Same fields as a chat push, so the app opens the conversation with this person
      const data = partnerIsMentor
        ? { type: 'birthday_partner', menteeId: person.id, menteeName: person.firstName, senderName: person.firstName, draft }
        : { type: 'birthday_partner', mentorId: person.id, mentorName: person.firstName, senderName: person.firstName, draft };
      const sent = await pushNotificationService.sendToUser({
        userId: partner.id,
        pushToken: partner.pushToken || '',
        title,
        body,
        data,
      });
      if (sent) told++;
    }
    return told;
  }
}

export const birthdayService = new BirthdayService();
