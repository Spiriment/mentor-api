import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildActivityMonth } from './activityCalendar';
import {
  buildMonthlyReport,
  goalFor,
  isBestMonthSoFar,
  longestRunInMonth,
  longestRunUntil,
  quizBadgesEarned,
  readingBadgesEarned,
  readingDates,
  reportDueFor,
  topBooksOf,
} from './monthlyReport';

describe('reportDueFor', () => {
  it('is due from 8 AM local on the 1st, for the month that just ended', () => {
    // 07:30 UTC on Dec 1 is 08:30 in Lagos (UTC+1): November is due
    assert.deepEqual(reportDueFor(new Date('2026-12-01T07:30:00Z'), 'Africa/Lagos'), { year: 2026, month: 11 });
    // ...but in New York it's still Nov 30
    assert.equal(reportDueFor(new Date('2026-12-01T07:30:00Z'), 'America/New_York'), null);
    // 7 AM local is too early
    assert.equal(reportDueFor(new Date('2026-12-01T06:30:00Z'), 'Africa/Lagos'), null);
    // January reports December of the year before
    assert.deepEqual(reportDueFor(new Date('2027-01-01T12:00:00Z'), 'UTC'), { year: 2026, month: 12 });
    // the 2nd is not the 1st
    assert.equal(reportDueFor(new Date('2026-12-02T09:00:00Z'), 'UTC'), null);
  });
});

describe('runs and dates', () => {
  it('finds the longest run within a month', () => {
    assert.equal(longestRunInMonth([]), 0);
    assert.equal(longestRunInMonth([2, 3, 4, 8, 10, 11]), 3);
    assert.equal(longestRunInMonth([5, 5, 6]), 2);
  });

  it('turns the streak record into dates and runs across months', () => {
    const dates = readingDates({ '2026-10': [30, 31], '2026-11': [1, 2, 5], bad: [1], '2026-12': [40] });
    assert.deepEqual(dates, ['2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02', '2026-11-05']);
    assert.equal(longestRunUntil(dates, '2026-11-30'), 4);
    assert.equal(longestRunUntil(dates, '2026-10-31'), 2);
  });
});

describe('badges', () => {
  it('credits reading badges first reached in the month, counting runs from earlier months', () => {
    const dates = readingDates({ '2026-10': [29, 30, 31], '2026-11': [1, 2, 3, 4] });
    // run of 3 already existed in October (First Light); it reached 7 on Nov 4 (Daily Bread)
    assert.deepEqual(readingBadgesEarned(dates, 2026, 11).map((b) => b.id), ['read_7']);
    assert.deepEqual(readingBadgesEarned(dates, 2026, 10).map((b) => b.id), ['read_3']);
  });

  it('credits quiz badges by their earned date', () => {
    const start = new Date('2026-11-01T00:00:00Z');
    const end = new Date('2026-12-01T00:00:00Z');
    const earned = { scholar: '2026-11-20T10:00:00Z', seeker: '2026-10-02T10:00:00Z', made_up: '2026-11-05T00:00:00Z' };
    assert.deepEqual(quizBadgesEarned(earned, start, end), [{ id: 'scholar', title: 'Scholar' }]);
  });
});

describe('best month and goal', () => {
  it('is the best month only when it beats every earlier one', () => {
    const data = { '2026-09': [1, 2], '2026-10': [1, 2, 3], '2026-11': [1, 2, 3, 4] };
    assert.equal(isBestMonthSoFar(data, 2026, 11), true);
    assert.equal(isBestMonthSoFar(data, 2026, 10), true);
    assert.equal(isBestMonthSoFar({ '2026-11': [1] }, 2026, 11), false); // nothing to beat
    assert.equal(isBestMonthSoFar({ '2026-10': [1, 2], '2026-11': [1, 2] }, 2026, 11), false);
  });

  it('sets a small, reachable goal', () => {
    assert.deepEqual(goalFor(19, 2026, 12), { readingDays: 21, text: 'Aim for 21 reading days, 2 more than this month.' });
    assert.equal(goalFor(0, 2026, 12).readingDays, 1);
    assert.equal(goalFor(30, 2027, 2).readingDays, 28); // February has 28 days
    assert.equal(goalFor(31, 2027, 1).text, 'Read every day again.');
    assert.equal(goalFor(30, 2027, 2).text, 'Read every day again.'); // never "-2 more"
    assert.equal(goalFor(27, 2027, 2).text, 'Aim for 28 reading days, 1 more than this month.');
  });
});

describe('buildMonthlyReport', () => {
  const activity = buildActivityMonth({
    year: 2026,
    month: 11,
    timezone: 'UTC',
    readingDays: [2, 3, 4, 5, 10],
    quizzes: [
      { book: 'Romans', level: 2, score: 8, total: 10, at: new Date('2026-11-05T09:00:00Z') },
      { book: 'Romans', level: 1, score: 6, total: 10, at: new Date('2026-11-21T09:00:00Z') },
    ],
    studies: [{ book: 'Genesis', chapter: 3, at: new Date('2026-11-12T10:00:00Z') }],
    sessions: [],
  });

  it('summarises an active month', () => {
    const r = buildMonthlyReport({
      year: 2026, month: 11, activity, monthlyStreak: { '2026-11': [2, 3, 4, 5, 10] },
      readingBadges: [{ id: 'read_3', title: 'First Light' }], quizBadges: [],
      proficiency: { from: { key: 'seed', name: 'Seed', score: 10 }, to: { key: 'sprout', name: 'Sprout', score: 30 } },
      topBooks: topBooksOf(activity), mentor: null,
    });
    assert.equal(r.kind, 'active');
    assert.equal(r.readingDays, 5);
    assert.equal(r.activeDays, 7);
    assert.equal(r.longestRun, 4);
    assert.deepEqual(r.quizzes, { count: 2, avgPercent: 70 });
    assert.equal(r.chaptersStudied, 1);
    assert.deepEqual(r.topBooks, ['Romans', 'Genesis']);
    assert.equal(r.proficiency?.grew, true);
    assert.equal(r.goal.readingDays, 7);
  });

  it('is quiet with no activity, unless a mentor held sessions', () => {
    const empty = buildActivityMonth({ year: 2026, month: 11, timezone: 'UTC', readingDays: [], quizzes: [], studies: [], sessions: [] });
    const base = { year: 2026, month: 11, activity: empty, monthlyStreak: {}, readingBadges: [], quizBadges: [], proficiency: null, topBooks: [] };
    assert.equal(buildMonthlyReport({ ...base, mentor: null }).kind, 'quiet');
    assert.equal(buildMonthlyReport({ ...base, mentor: { sessionsHeld: 3, menteesMet: 2, avgRating: 5, menteeReadingDays: 9 } }).kind, 'active');
  });
});
