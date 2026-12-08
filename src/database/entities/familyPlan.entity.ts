import { Entity, Column, ManyToOne, JoinColumn } from 'typeorm';
import { BaseEntity } from './base.entity';
import { User } from './user.entity';

export type FamilyPlanStatus = 'active' | 'inactive';

@Entity('family_plans')
export class FamilyPlan extends BaseEntity {
  @Column({ type: 'varchar', length: 255 })
  name!: string;

  @Column({ type: 'varchar', length: 16, default: 'active' })
  status!: FamilyPlanStatus;

  @Column({ name: 'parentUserId', type: 'varchar', length: 36 })
  parentUserId!: string;

  /** Last month (YYYY-MM) the family report was emailed to the owner, so each month goes once */
  @Column({ type: 'varchar', length: 7, nullable: true })
  lastReportMonth?: string | null;

  /** The owner turned the monthly family report email off */
  @Column({ type: 'boolean', default: false })
  reportEmailOptOut!: boolean;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'parentUserId' })
  parent!: User;
}
