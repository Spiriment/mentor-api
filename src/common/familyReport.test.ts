import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFamilyReport, familyReportDueFor, memberName, readDaysIn, UNNAMED_MEMBER } from './familyReport';

const family = [
  { firstName: 'David', isParent: false, readDays: [1, 2, 3, 5], currentStreak: 3 },
  { firstName: 'Grace', isParent: true, readDays: [1, 2, 3, 4, 5, 6, 7, 8], currentStreak: 30 },
  { firstName: '  ', isParent: false, readDays: [2, 3], currentStreak: 0 },
];

test('owner first, first names only, unnamed members get a placeholder', () => {
  const r = buildFamilyReport({ year: 2026, month: 12, daysSoFar: 8, members: family });
  assert.deepEqual(r.members.map((m) => m.name), ['Grace', 'David', UNNAMED_MEMBER]);
  assert.equal(JSON.stringify(r).includes('@'), false);
});

test('days read are out of the days so far', () => {
  const r = buildFamilyReport({ year: 2026, month: 12, daysSoFar: 8, members: family });
  assert.equal(r.daysSoFar, 8);
  assert.equal(r.inProgress, true);
  assert.deepEqual(r.members.map((m) => [m.daysRead, m.percent]), [[8, 100], [4, 50], [2, 25]]);
});

test('family days: anyone read; together days: everyone read', () => {
  const r = buildFamilyReport({ year: 2026, month: 12, daysSoFar: 8, members: family });
  assert.equal(r.familyDays, 8);
  assert.equal(r.togetherDays, 2); // the 2nd and 3rd
  assert.deepEqual(r.topStreak, { name: 'Grace', days: 30 });
});

test('a finished month covers every day', () => {
  const r = buildFamilyReport({ year: 2026, month: 2, daysSoFar: 99, members: family });
  assert.equal(r.daysSoFar, 28);
  assert.equal(r.inProgress, false);
});

test('a quiet month still reads kindly', () => {
  const r = buildFamilyReport({ year: 2026, month: 11, daysSoFar: 30, members: family.map((m) => ({ ...m, readDays: [], currentStreak: 0 })) });
  assert.equal(r.familyDays, 0);
  assert.equal(r.topStreak, null);
  assert.match(r.encouragement, /fresh start/);
});

test('reading days come from the streak record, deduplicated and within the month', () => {
  assert.deepEqual(readDaysIn({ '2026-12': [3, 1, 3, 40, 0] }, 2026, 12), [1, 3]);
  assert.deepEqual(readDaysIn({ '2026-12': [1, 5, 9] }, 2026, 12, 5), [1, 5]);
  assert.deepEqual(readDaysIn(null, 2026, 12), []);
  assert.equal(memberName(null), UNNAMED_MEMBER);
});

test('due from 6 PM local on the last day, with a catch-up on the 1st morning', () => {
  const tz = 'Africa/Lagos'; // UTC+1
  assert.equal(familyReportDueFor(new Date('2026-12-31T16:00:00Z'), tz), null); // 5 PM
  assert.deepEqual(familyReportDueFor(new Date('2026-12-31T17:00:00Z'), tz), { year: 2026, month: 12 }); // 6 PM
  assert.deepEqual(familyReportDueFor(new Date('2027-01-01T09:00:00Z'), tz), { year: 2026, month: 12 }); // 10 AM on the 1st
  assert.equal(familyReportDueFor(new Date('2027-01-01T12:00:00Z'), tz), null); // 1 PM on the 1st
  assert.equal(familyReportDueFor(new Date('2026-12-15T20:00:00Z'), tz), null);
  assert.deepEqual(familyReportDueFor(new Date('2027-02-28T19:00:00Z'), tz), { year: 2027, month: 2 });
});

test('the encouragement fits a month still running', () => {
  const r = buildFamilyReport({ year: 2026, month: 12, daysSoFar: 8, members: family });
  assert.match(r.encouragement, /What a start/);
  const done = buildFamilyReport({ year: 2026, month: 12, daysSoFar: 31, members: family.map((m) => ({ ...m, readDays: Array.from({ length: 31 }, (_, i) => i + 1) })) });
  assert.match(done.encouragement, /What a month/);
});
