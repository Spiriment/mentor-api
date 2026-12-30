import { Entity, Column, CreateDateColumn, UpdateDateColumn, PrimaryGeneratedColumn, Index } from 'typeorm';

/**
 * A prayer request shared between a mentor and their mentee. The author shares it, the partner
 * prays ("I'm praying"), and the author marks it answered with a note on how God answered.
 * No foreign keys (like challenge_progress): a removed account leaves rows nobody reads.
 */
@Entity('prayer_requests')
@Index('IDX_prayer_requests_pair', ['authorId', 'partnerId'])
@Index('IDX_prayer_requests_partner', ['partnerId', 'authorId'])
export class PrayerRequest {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Who shared it */
  @Column({ type: 'varchar', length: 36 })
  authorId!: string;

  /** Their mentor or mentee, who is asked to pray */
  @Column({ type: 'varchar', length: 36 })
  partnerId!: string;

  @Column({ type: 'varchar', length: 500 })
  text!: string;

  /** 'open' | 'answered' */
  @Column({ type: 'varchar', length: 12, default: 'open' })
  status!: string;

  /** When the partner tapped "I'm praying" (once) */
  @Column({ type: 'datetime', nullable: true })
  prayingAt!: Date | null;

  @Column({ type: 'datetime', nullable: true })
  answeredAt!: Date | null;

  /** How God answered, in the author's words */
  @Column({ type: 'varchar', length: 500, nullable: true })
  answerNote!: string | null;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
