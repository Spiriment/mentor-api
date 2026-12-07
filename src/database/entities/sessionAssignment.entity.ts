import { Entity, Column, Index } from 'typeorm';
import { BaseEntity } from './base.entity';

/**
 * One assignment a mentor gave in a session, as the mentee tracks it. The mentor writes the
 * list on the session (sessions.assignments, which older app versions read and write); these
 * rows follow it (services/sessionAssignment.service syncAssignments) and add what the mentee
 * does with each one. No foreign keys (like user_blocks): rows of a removed session or account
 * match nothing and are skipped.
 */
@Entity('session_assignments')
@Index('IDX_session_assignments_mentee', ['menteeId', 'completedAt'])
export class SessionAssignment extends BaseEntity {
  @Index('IDX_session_assignments_session')
  @Column({ type: 'varchar', length: 36 })
  sessionId!: string;

  @Column({ type: 'varchar', length: 36 })
  menteeId!: string;

  @Index('IDX_session_assignments_mentor')
  @Column({ type: 'varchar', length: 36 })
  mentorId!: string;

  /** Place in the mentor's list, from 0 */
  @Column({ type: 'int', default: 0 })
  position!: number;

  @Column({ type: 'text' })
  text!: string;

  /** When the mentee checked it off; null while open */
  @Column({ type: 'datetime', nullable: true })
  completedAt?: Date | null;

  /** What the mentee wrote when finishing it (optional, shared with the mentor) */
  @Column({ type: 'text', nullable: true })
  reflection?: string | null;

  /** When the mentor was told it was done, so unticking and ticking again doesn't tell them twice */
  @Column({ type: 'datetime', nullable: true })
  mentorNotifiedAt?: Date | null;
}
