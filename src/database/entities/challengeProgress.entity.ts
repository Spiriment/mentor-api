import { Entity, Column, CreateDateColumn, UpdateDateColumn, PrimaryGeneratedColumn, Index } from 'typeorm';

/**
 * Days someone has done in a challenge ('word-2027'), so partners can see them and they survive a
 * reinstall. No foreign keys (like push_broadcast_opens): a removed account leaves a row nobody reads.
 */
@Entity('challenge_progress')
@Index('UQ_challenge_progress', ['userId', 'challengeId'], { unique: true })
export class ChallengeProgress {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 36 })
  userId!: string;

  @Column({ type: 'varchar', length: 20 })
  challengeId!: string;

  /** Sorted day numbers 1–21 */
  @Column({ type: 'json' })
  days!: number[];

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}

/** Someone's invite code for a challenge: a friend enters it to do the challenge with them */
@Entity('challenge_codes')
@Index('UQ_challenge_codes_user', ['userId', 'challengeId'], { unique: true })
@Index('UQ_challenge_codes_code', ['code'], { unique: true })
export class ChallengeCode {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 36 })
  userId!: string;

  @Column({ type: 'varchar', length: 20 })
  challengeId!: string;

  @Column({ type: 'varchar', length: 12 })
  code!: string;

  @CreateDateColumn()
  createdAt!: Date;
}

/** Two people doing a challenge together. Stored once per pair, userA < userB. */
@Entity('challenge_partners')
@Index('UQ_challenge_partners', ['challengeId', 'userA', 'userB'], { unique: true })
@Index('IDX_challenge_partners_b', ['challengeId', 'userB'])
export class ChallengePartner {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 20 })
  challengeId!: string;

  @Column({ type: 'varchar', length: 36 })
  userA!: string;

  @Column({ type: 'varchar', length: 36 })
  userB!: string;

  /** Last time A nudged B, and B nudged A (one nudge a day each way) */
  @Column({ type: 'datetime', nullable: true })
  aNudgedAt!: Date | null;

  @Column({ type: 'datetime', nullable: true })
  bNudgedAt!: Date | null;

  @CreateDateColumn()
  createdAt!: Date;
}
