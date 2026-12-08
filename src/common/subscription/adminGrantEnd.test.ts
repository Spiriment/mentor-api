import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grantEndsAt } from './adminGrantEnd';

test('a bare date means the end of that day (UTC)', () => {
  assert.equal(grantEndsAt('2027-05-31')!.toISOString(), '2027-05-31T23:59:59.000Z');
});

test('a full timestamp is kept as given', () => {
  assert.equal(grantEndsAt('2027-05-31T10:00:00.000Z')!.toISOString(), '2027-05-31T10:00:00.000Z');
});

test('blank means no end', () => {
  assert.equal(grantEndsAt(undefined), null);
  assert.equal(grantEndsAt(null), null);
  assert.equal(grantEndsAt('  '), null);
});

test('dates that do not exist or cannot be read are rejected', () => {
  assert.throws(() => grantEndsAt('2027-02-30'));
  assert.throws(() => grantEndsAt('next may'));
});
