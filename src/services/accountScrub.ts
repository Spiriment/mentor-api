import { AppDataSource } from '@/config/data-source';
import { MentorProfile } from '@/database/entities/mentorProfile.entity';
import { MenteeProfile } from '@/database/entities/menteeProfile.entity';
import { UserPushToken } from '@/database/entities/userPushToken.entity';

/**
 * Email a self-deleted account is given (auth.service deleteMyAccount). This is what sets them
 * apart from accounts an admin marked "deleted", which can be restored and keep their profile.
 */
export const selfDeletedEmail = (userId: string) => `deleted_${userId}@deleted.local`;

/**
 * What a self-deleted account leaves outside the users row: identifying profile fields
 * (the rows stay, so past sessions, reviews and chats still resolve) and its phones.
 */
export async function scrubDeletedAccountData(userId: string) {
  // Mentor: out of the directory, photo, intro video, story, church and signature gone
  await AppDataSource.getRepository(MentorProfile).update(
    { userId },
    {
      isApproved: false,
      profileImage: null as any,
      videoIntroduction: null as any,
      christianJourney: null as any,
      maturityDefinition: null as any,
      churchAffiliation: null as any,
      leadershipRoles: null as any,
      eSignature: null,
    },
  );
  // Mentee: photo (shown to mentors in requests and chats), church and signature
  await AppDataSource.getRepository(MenteeProfile).update(
    { userId },
    { profileImage: null as any, churchName: null as any, eSignature: null },
  );
  // Every signed-in phone, so nothing is pushed to them any more
  await AppDataSource.getRepository(UserPushToken).delete({ userId });
}
