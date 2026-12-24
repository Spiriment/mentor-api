import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CODE_LENGTH,
  NUDGE_EVERY_MS,
  canNudge,
  cleanDays,
  isChallengeId,
  isOpen,
  JOIN_OPEN,
  NUDGE_OPEN,
  makeCode,
  mergeDays,
  normalizeCode,
  orderPair,
} from './wordChallenge';

test('days: only whole days 1-21, unique and sorted', () => {
  assert.deepEqual(cleanDays([3, 1, 3, 0, 22, 2.5, '4', -1, 21]), [1, 3, 21]);
  assert.deepEqual(cleanDays(null), []);
  assert.deepEqual(cleanDays('1,2'), []);
});

test('progress only grows: days from either phone are kept', () => {
  assert.deepEqual(mergeDays([1, 2, 5], [2, 3]), [1, 2, 3, 5]);
  assert.deepEqual(mergeDays(undefined, [4]), [4]);
});

test('codes: right length, no look-alike characters', () => {
  for (let i = 0; i < 300; i++) {
    const c = makeCode();
    assert.equal(c.length, CODE_LENGTH);
    assert.match(c, /^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]+$/);
    assert.equal(normalizeCode(c), c);
  }
});

test('typed codes: case, spaces and dashes are forgiven; impossible codes refused', () => {
  assert.equal(normalizeCode(' k7q-2md '), 'K7Q2MD');
  assert.equal(normalizeCode('K7Q2M'), null);
  assert.equal(normalizeCode('K7Q2MDX'), null);
  assert.equal(normalizeCode('K7Q2M0'), null); // 0 never appears in a code
  assert.equal(normalizeCode('KIQ2MD'), null); // nor I
  assert.equal(normalizeCode(123456), null);
});

test('pairs are stored one way round', () => {
  assert.deepEqual(orderPair('b', 'a'), ['a', 'b']);
  assert.deepEqual(orderPair('a', 'b'), ['a', 'b']);
});

test('one nudge a day', () => {
  const now = new Date('2027-01-05T18:00:00Z');
  assert.ok(canNudge(null, now));
  assert.ok(!canNudge(new Date(now.getTime() - NUDGE_EVERY_MS + 1000), now));
  assert.ok(canNudge(new Date(now.getTime() - NUDGE_EVERY_MS), now));
});

test('joining opens with the teaser, nudging with day 1; both close after January', () => {
  assert.ok(!isOpen(JOIN_OPEN, new Date('2026-12-26T12:00:00Z')));
  assert.ok(isOpen(JOIN_OPEN, new Date('2026-12-28T00:00:00Z')));
  assert.ok(!isOpen(NUDGE_OPEN, new Date('2026-12-29T12:00:00Z')));
  assert.ok(isOpen(NUDGE_OPEN, new Date('2027-01-01T00:00:00Z')));
  assert.ok(isOpen(NUDGE_OPEN, new Date('2027-01-31T23:00:00Z')));
  assert.ok(!isOpen(JOIN_OPEN, new Date('2027-02-03T00:00:00Z')));
});

test('only known challenges', () => {
  assert.ok(isChallengeId('word-2027'));
  assert.ok(!isChallengeId('word-2028'));
});
