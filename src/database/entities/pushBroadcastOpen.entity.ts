import { Entity, Column, CreateDateColumn, PrimaryGeneratedColumn, Index } from 'typeorm';

export const PUSH_OPEN_SOURCES = ['push', 'in_app'] as const;
export type PushOpenSource = (typeof PUSH_OPEN_SOURCES)[number];

/**
 * Someone opened a broadcast: by tapping the push ('push') or the copy in their in-app
 * notifications ('in_app'). Once per person, broadcast and source. No foreign keys (like
 * user_blocks), so a removed account or broadcast leaves rows that match nothing.
 */
@Entity('push_broadcast_opens')
@Index('UQ_push_broadcast_opens', ['broadcastId', 'userId', 'source'], { unique: true })
export class PushBroadcastOpen {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 36 })
  broadcastId!: string;

  @Column({ type: 'varchar', length: 36 })
  userId!: string;

  @Column({ type: 'varchar', length: 10 })
  source!: PushOpenSource;

  @CreateDateColumn()
  openedAt!: Date;
}
