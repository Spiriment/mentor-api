import { Entity, PrimaryGeneratedColumn, Column } from 'typeorm';
import { BaseEntity } from './base.entity';
import { ACCOUNT_STATUS, GENDER, USER_ROLE, MENTOR_APPROVAL_STATUS } from '@/common/constants';

@Entity('users')
export class User extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({
    unique: true,
    transformer: {
      to: (value: string) => value?.toLowerCase(),
      from: (value: string) => value?.toLowerCase(),
    },
  })
  email!: string;

  @Column({ name: 'isVerified', default: false })
  isEmailVerified!: boolean;

  @Column({ name: 'firstName', nullable: true })
  firstName?: string;

  @Column({ type: 'enum', enum: GENDER, nullable: true })
  gender?: GENDER;

  @Column({ name: 'address', nullable: true })
  address?: string;

  @Column({ name: 'city', nullable: true })
  city?: string;

  @Column({ name: 'state', nullable: true })
  state?: string;

  @Column({ name: 'emailVerifiedAt', nullable: true })
  emailVerifiedAt?: Date;

  @Column({ name: 'lastName', nullable: true })
  lastName?: string;

  @Column({ name: 'middleName', nullable: true })
  middleName?: string;

  @Column({ name: 'password', nullable: true, select: false })
  password?: string;

  @Column({ name: 'googleId', nullable: true, unique: true, select: false })
  googleId?: string;

  @Column({ name: 'appleId', nullable: true, unique: true, select: false })
  appleId?: string;

  @Column({
    name: 'otpTokenExpiry',
    nullable: true,
    select: false,
  })
  otpTokenExpiry?: Date;

  @Column({ name: 'otpToken', nullable: true, select: false })
  otpToken?: string;

  @Column({ name: 'isActive', default: true })
  isActive!: boolean;

  @Column({
    name: 'accountStatus',
    type: 'varchar',
    length: 50,
    default: 'active',
  })
  accountStatus!: string;

  // Mentor app specific fields
  @Column({ type: 'enum', enum: USER_ROLE, nullable: true })
  role?: USER_ROLE;

  @Column({ name: 'country', nullable: true })
  country?: string;

  @Column({ name: 'countryCode', nullable: true })
  countryCode?: string;

  @Column({ name: 'birthday', type: 'date', nullable: true })
  birthday?: Date;

  @Column({ name: 'isOnboardingComplete', default: false })
  isOnboardingComplete!: boolean;

  // Mentor approval fields
  @Column({
    name: 'mentorApprovalStatus',
    type: 'enum',
    enum: MENTOR_APPROVAL_STATUS,
    nullable: true,
  })
  mentorApprovalStatus?: MENTOR_APPROVAL_STATUS;

  @Column({ name: 'mentorApprovedAt', type: 'timestamp', nullable: true })
  mentorApprovedAt?: Date;

  // Streak tracking fields
  @Column({ name: 'currentStreak', default: 0 })
  currentStreak!: number;

  @Column({ name: 'longestStreak', default: 0 })
  longestStreak!: number;

  @Column({ name: 'lastStreakDate', type: 'date', nullable: true })
  lastStreakDate?: Date;

  @Column({ name: 'weeklyStreakData', type: 'json', nullable: true })
  weeklyStreakData?: boolean[];

  @Column({ name: 'timezone', default: 'UTC' })
  timezone!: string;

  @Column({ name: 'streakFreezeCount', default: 0 })
  streakFreezeCount!: number;

  @Column({ name: 'monthlyStreakData', type: 'json', nullable: true })
  monthlyStreakData?: { [key: string]: number[] }; // { 'YYYY-MM': [1,2,3,5,10,...] }

  // Push notification token for mobile devices
  @Column({ name: 'pushToken', type: 'varchar', length: 255, nullable: true })
  pushToken?: string | null;

  /** Platform of the device that registered pushToken — targets "update available" pushes. */
  @Column({ name: 'pushPlatform', type: 'varchar', length: 10, nullable: true })
  pushPlatform?: string | null;

  /** Native app version last reported with the push token. Null = a build before 1.0.5. */
  @Column({ name: 'appVersion', type: 'varchar', length: 20, nullable: true })
  appVersion?: string | null;

  // Track last activity for re-engagement emails
  @Column({ name: 'lastActiveAt', nullable: true })
  lastActiveAt?: Date;

  // Track re-engagement email sending to avoid duplicates
  @Column({ name: 'lastReengagementEmailSentAt', nullable: true })
  lastReengagementEmailSentAt?: Date;

  @Column({ name: 'reengagementEmailsSent', type: 'json', nullable: true })
  reengagementEmailsSent?: {
    day3?: Date;
    day7?: Date;
    day30?: Date;
  };

  /** Incomplete-onboarding reminder emails (day1 / day3 / day7 after signup). */
  @Column({ name: 'onboardingReminderEmailsSent', type: 'json', nullable: true })
  onboardingReminderEmailsSent?: {
    day1?: Date;
    day3?: Date;
    day7?: Date;
  };

  @Column({ name: 'lastOnboardingReminderEmailSentAt', nullable: true })
  lastOnboardingReminderEmailSentAt?: Date;

  /** One-time push after the day-7 onboarding reminder email (optional; only if push token exists). */
  @Column({ name: 'onboardingReminderPushSentAt', type: 'datetime', nullable: true })
  onboardingReminderPushSentAt?: Date;

  // Notification preferences
  @Column({ name: 'notificationPreferences', type: 'json', nullable: true })
  notificationPreferences?: string[]; // ['messages', 'session_reminders', 'mentorship_requests', 'study_reminders']

  @Column({ name: 'marketingEmailsOptOut', default: false })
  marketingEmailsOptOut!: boolean;

  /** Turned off the monthly report email (one-click link or app setting) */
  @Column({ name: 'monthlyReportEmailOptOut', default: false })
  monthlyReportEmailOptOut!: boolean;

  @Column({ name: 'pushNotificationsEnabled', type: 'boolean', default: true })
  pushNotificationsEnabled!: boolean;

  @Column({ name: 'orgPlanId', type: 'varchar', length: 36, nullable: true })
  orgPlanId?: string | null;

  @Column({ name: 'churchPortalId', type: 'varchar', length: 36, nullable: true })
  churchPortalId?: string | null;

  /** Discount % granted by the church plan (0 = no discount). */
  @Column({ name: 'churchDiscountPercent', type: 'int', default: 0 })
  churchDiscountPercent!: number;

  @Column({ name: 'stripeCustomerId', type: 'varchar', length: 64, nullable: true })
  stripeCustomerId?: string | null;

  @Column({ name: 'referralCode', type: 'varchar', length: 12, nullable: true, unique: true })
  referralCode?: string | null;

  @Column({ name: 'referralPoints', type: 'int', default: 0 })
  referralPoints!: number;
}
