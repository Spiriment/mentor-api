import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  availableFirst,
  capacityFields,
  isMentorFull,
  parseMenteeCapacity,
  atCapacityMessage,
  notAcceptingMessage,
} from './mentorCapacity';

test('no limit set is never full', () => {
  assert.equal(isMentorFull(null, 50), false);
  assert.equal(isMentorFull(undefined, 0), false);
});

test('full at or over the limit', () => {
  assert.equal(isMentorFull(5, 4), false);
  assert.equal(isMentorFull(5, 5), true);
  assert.equal(isMentorFull(5, 7), true);
  assert.equal(isMentorFull(0, 0), true);
});

test('capacity fields for mentees', () => {
  assert.deepEqual(capacityFields(3, 3), { activeMenteeCount: 3, acceptingMentees: false });
  assert.deepEqual(capacityFields(null, 9), { activeMenteeCount: 9, acceptingMentees: true });
});

test('available mentors first, order kept within groups', () => {
  const list = [
    { id: 'a', full: true },
    { id: 'b', full: false },
    { id: 'c', full: true },
    { id: 'd', full: false },
  ];
  assert.deepEqual(availableFirst(list, (m) => m.full).map((m) => m.id), ['b', 'd', 'a', 'c']);
});

test('limit parsing', () => {
  assert.equal(parseMenteeCapacity(5), 5);
  assert.equal(parseMenteeCapacity('12'), 12);
  assert.equal(parseMenteeCapacity(100), 100);
  for (const bad of [0, -1, 2.5, 101, '', ' ', 'abc', null, undefined, NaN, '5x']) {
    assert.equal(parseMenteeCapacity(bad), null, String(bad));
  }
});

test('messages', () => {
  assert.match(atCapacityMessage(1), /limit of 1 mentee\./);
  assert.match(atCapacityMessage(4), /limit of 4 mentees\./);
  assert.equal(notAcceptingMessage('Grace'), "Grace isn't taking new mentees right now. Please choose another mentor.");
  assert.match(notAcceptingMessage(null), /^This mentor isn't/);
});
