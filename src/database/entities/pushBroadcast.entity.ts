import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from './base.entity';

/**
 * One push sent from the admin "Push notifications" page (test sends aren't kept). Its id goes
 * into every push and in-app copy as data.broadcastId, so taps can be counted per send.
 */
@Entity('push_broadcasts')
export class PushBroadcast extends BaseEntity {
  @Column({ type: 'varchar', length: 255 })
  title!: string;

  @Column({ type: 'text' })
  body!: string;

  @Column({ type: 'varchar', length: 20 })
  audience!: string;

  @Column({ type: 'varchar', length: 20 })
  destination!: string;

  @Column({ type: 'varchar', length: 50, nullable: true })
  preferenceCategory?: string | null;

  /** Admin user who sent it */
  @Column({ type: 'varchar', length: 36, nullable: true })
  sentBy?: string | null;

  @Column({ type: 'int', default: 0 })
  recipientsCount!: number;

  @Column({ type: 'int', default: 0 })
  mentors!: number;

  @Column({ type: 'int', default: 0 })
  mentees!: number;

  /** Devices it was sent to (people can have several) */
  @Column({ type: 'int', default: 0 })
  devices!: number;

  /** Devices the push service accepted it for */
  @Column({ type: 'int', default: 0 })
  delivered!: number;

  @Column({ type: 'int', default: 0 })
  savedInApp!: number;

  /** Set when sending finished; null while sending (or if the server stopped part way) */
  @Column({ type: 'datetime', nullable: true })
  completedAt?: Date | null;
}
