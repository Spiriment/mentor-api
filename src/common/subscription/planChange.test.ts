import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { planChangeBlock } from './planChange';

const basicCard = {
  tier: 'basic',
  status: 'active',
  externalProvider: 'stripe',
  externalRef: 'sub_123',
  cancelAtPeriodEnd: false,
};

describe('planChangeBlock', () => {
  it('lets an active Basic card subscriber move up to Pro or Premium', () => {
    assert.equal(planChangeBlock(basicCard, 'premium'), null);
    assert.equal(planChangeBlock(basicCard, 'pro'), null);
  });

  it('refuses the same plan or a lower one (downgrades go through Manage Subscription)', () => {
    assert.equal(planChangeBlock(basicCard, 'basic'), 'not_an_upgrade');
    assert.equal(planChangeBlock({ ...basicCard, tier: 'premium' }, 'pro'), 'not_an_upgrade');
  });

  it('refuses App Store, family, trial and missing subscriptions', () => {
    assert.equal(planChangeBlock({ ...basicCard, externalProvider: 'revenuecat' }, 'premium'), 'no_card_subscription');
    assert.equal(planChangeBlock({ ...basicCard, externalProvider: 'stripe_family' }, 'premium'), 'no_card_subscription');
    assert.equal(planChangeBlock({ ...basicCard, status: 'trialing' }, 'premium'), 'no_card_subscription');
    assert.equal(planChangeBlock({ ...basicCard, status: 'past_due' }, 'premium'), 'no_card_subscription');
    assert.equal(planChangeBlock({ ...basicCard, externalRef: null }, 'premium'), 'no_card_subscription');
    assert.equal(planChangeBlock(null, 'premium'), 'no_card_subscription');
  });

  it('refuses a plan that is set to end', () => {
    assert.equal(planChangeBlock({ ...basicCard, cancelAtPeriodEnd: true }, 'premium'), 'ending');
  });
});
