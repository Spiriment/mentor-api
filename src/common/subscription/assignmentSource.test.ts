import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getSubscriptionAssignmentSource } from '@/services/adminSubscription.service';

test("the app's own trial shows as a free trial", () => {
  assert.equal(getSubscriptionAssignmentSource({ externalProvider: null, notes: null, status: 'trialing' } as any), 'free_trial');
});

test('a store trial keeps its store, and other rows are unchanged', () => {
  assert.equal(getSubscriptionAssignmentSource({ externalProvider: 'revenuecat', notes: null, status: 'trialing' } as any), 'app_store');
  assert.equal(getSubscriptionAssignmentSource({ externalProvider: 'admin', notes: null, status: 'active' } as any), 'admin_manual');
  assert.equal(getSubscriptionAssignmentSource({ externalProvider: null, notes: null, status: 'active' } as any), 'unknown');
});
