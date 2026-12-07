import { In } from 'typeorm';
import { AppDataSource } from '@/config/data-source';
import { Referral } from '@/database/entities/referral.entity';
import { User } from '@/database/entities/user.entity';

const nameOf = (u?: Pick<User, 'firstName' | 'lastName'> | null) =>
  [u?.firstName, u?.lastName].filter(Boolean).join(' ').trim() || null;

/**
 * Who invited whom with a referral code. Referrals and users are read separately and matched
 * in code: production's users.id can have a different collation from newer tables, and joining
 * the two in SQL can fail ("Illegal mix of collations").
 */
export class AdminReferralService {
  /** Everyone with a referral code, with how many people joined through it (most first) */
  async listReferrers() {
    const counts: { referrerId: string; count: string | number; lastAt: Date | null }[] =
      await AppDataSource.getRepository(Referral)
        .createQueryBuilder('r')
        .select('r.referrerId', 'referrerId')
        .addSelect('COUNT(*)', 'count')
        .addSelect('MAX(r.createdAt)', 'lastAt')
        .groupBy('r.referrerId')
        .getRawMany();
    const byId = new Map(counts.map((c) => [c.referrerId, c]));

    const withCode = await AppDataSource.getRepository(User)
      .createQueryBuilder('u')
      .select(['u.id', 'u.firstName', 'u.lastName', 'u.email', 'u.role', 'u.referralCode', 'u.accountStatus'])
      .where('u.referralCode IS NOT NULL')
      .getMany();
    // Referrers whose code was since cleared (e.g. deleted accounts) still have referrals
    const missing = counts.map((c) => c.referrerId).filter((id) => !withCode.some((u) => u.id === id));
    const others = missing.length
      ? await AppDataSource.getRepository(User).find({
          where: { id: In(missing) },
          select: ['id', 'firstName', 'lastName', 'email', 'role', 'referralCode', 'accountStatus'],
        })
      : [];

    const referrers = [...withCode, ...others].map((u) => {
      const c = byId.get(u.id);
      return {
        userId: u.id,
        name: nameOf(u),
        email: u.email,
        role: u.role,
        accountStatus: u.accountStatus,
        referralCode: u.referralCode ?? null,
        referredCount: c ? Number(c.count) : 0,
        lastReferredAt: c?.lastAt ?? null,
      };
    });
    referrers.sort(
      (a, b) =>
        b.referredCount - a.referredCount ||
        new Date(b.lastReferredAt ?? 0).getTime() - new Date(a.lastReferredAt ?? 0).getTime() ||
        (a.name ?? '').localeCompare(b.name ?? ''),
    );
    const totalReferred = referrers.reduce((sum, r) => sum + r.referredCount, 0);
    return { referrers, totalReferred };
  }

  /** The people who joined with one person's code, newest first */
  async listReferredBy(referrerId: string) {
    const rows = await AppDataSource.getRepository(Referral).find({
      where: { referrerId },
      order: { createdAt: 'DESC' },
    });
    const users = rows.length
      ? await AppDataSource.getRepository(User).find({
          where: { id: In(rows.map((r) => r.referredUserId)) },
          select: ['id', 'firstName', 'lastName', 'email', 'role', 'accountStatus', 'isOnboardingComplete'],
        })
      : [];
    return {
      referred: rows.map((r) => {
        const u = users.find((x) => x.id === r.referredUserId);
        return {
          userId: r.referredUserId,
          name: nameOf(u),
          email: u?.email ?? null,
          role: u?.role ?? null,
          accountStatus: u?.accountStatus ?? 'removed',
          onboardingComplete: u?.isOnboardingComplete ?? false,
          referredAt: r.createdAt,
        };
      }),
    };
  }
}

export const adminReferralService = new AdminReferralService();
