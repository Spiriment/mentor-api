/**
 * Whether a member may move their own subscription up to `targetTier` from the app.
 * Only an active card (Stripe) subscription can be changed in place; App Store plans are
 * changed by Apple, and downgrades go through Manage Subscription (they apply at renewal).
 */
export type PlanChangeBlock = 'no_card_subscription' | 'ending' | 'not_an_upgrade';

const RANK: Record<string, number> = { free: 0, none: 0, basic: 1, pro: 2, premium: 3 };

export function planChangeBlock(
  sub: {
    tier: string;
    status: string;
    externalProvider?: string | null;
    externalRef?: string | null;
    cancelAtPeriodEnd: boolean;
  } | null,
  targetTier: 'basic' | 'pro' | 'premium',
): PlanChangeBlock | null {
  if (!sub || sub.externalProvider !== 'stripe' || !sub.externalRef || sub.status !== 'active') {
    return 'no_card_subscription';
  }
  if (sub.cancelAtPeriodEnd) return 'ending';
  if ((RANK[targetTier] ?? 0) <= (RANK[sub.tier] ?? 0)) return 'not_an_upgrade';
  return null;
}
