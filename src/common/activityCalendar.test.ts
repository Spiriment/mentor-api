import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildActivityMonth,
  isValidMonth,
  localDayInMonth,
  MAX_ITEMS_PER_DAY,
  monthRangeUtc,
  safeTimeZone,
} from './activityCalendar';

describe('timezones', () => {
  it('falls back to UTC for missing or bad zones', () => {
    assert.equal(safeTimeZone(undefined), 'UTC');
    assert.equal(safeTimeZone('Not/AZone'), 'UTC');
    assert.equal(safeTimeZone('Africa/Lagos'), 'Africa/Lagos');
  });

  it('covers the month in local time', () => {
    const { start, end } = monthRangeUtc(2026, 11, 'Africa/Lagos'); // UTC+1
    assert.equal(start.toISOString(), '2026-10-31T23:00:00.000Z');
    assert.equal(end.toISOString(), '2026-11-30T23:00:00.000Z');
    const dec = monthRangeUtc(2026, 12, 'UTC');
    assert.equal(dec.end.toISOString(), '2027-01-01T00:00:00.000Z');
  });

  it('puts late-night activity on the local day', () => {
    // 23:30 UTC on Nov 10 is 00:30 on Nov 11 in Lagos, 18:30 on Nov 10 in New York
    const at = new Date('2026-11-10T23:30:00Z');
    assert.equal(localDayInMonth(at, 2026, 11, 'Africa/Lagos'), 11);
    assert.equal(localDayInMonth(at, 2026, 11, 'America/New_York'), 10);
    assert.equal(localDayInMonth(new Date('2026-11-30T23:30:00Z'), 2026, 11, 'Africa/Lagos'), null);
  });

  it('validates months', () => {
    assert.equal(isValidMonth(2026, 11), true);
    assert.equal(isValidMonth(2026, 13), false);
    assert.equal(isValidMonth(1999, 5), false);
  });
});

describe('buildActivityMonth', () => {
  const base = { year: 2026, month: 11, timezone: 'UTC', readingDays: [], quizzes: [], studies: [], sessions: [] };

  it('is empty for a quiet month', () => {
    const r = buildActivityMonth(base);
    assert.deepEqual(r.days, {});
    assert.deepEqual(r.totals, { activeDays: 0, readingDays: 0, quizzes: 0, chapters: 0, sessions: 0 });
  });

  it('merges every kind of activity onto its day and counts them', () => {
    const r = buildActivityMonth({
      ...base,
      readingDays: [3, 3, 5, 40],
      quizzes: [
        { book: 'Romans', level: 2, score: 8, total: 10, at: new Date('2026-11-05T09:00:00Z') },
        { book: 'John', level: 1, score: 10, total: 10, at: new Date('2026-10-31T09:00:00Z') },
      ],
      studies: [{ book: 'Romans', chapter: 3, at: new Date('2026-11-05T10:00:00Z') }],
      sessions: [{ id: 's1', withName: 'Pastor J', at: new Date('2026-11-07T15:00:00Z') }],
    });
    assert.deepEqual(Object.keys(r.days).map(Number).sort((a, b) => a - b), [3, 5, 7]);
    assert.equal(r.days[5].read, true);
    assert.deepEqual(r.days[5].quizzes, [{ book: 'Romans', level: 2, score: 8, total: 10 }]);
    assert.deepEqual(r.days[5].studies, [{ book: 'Romans', chapter: 3 }]);
    assert.equal(r.days[7].read, false);
    assert.deepEqual(r.totals, { activeDays: 3, readingDays: 2, quizzes: 1, chapters: 1, sessions: 1 });
  });

  it('caps a busy day but still counts everything', () => {
    const quizzes = Array.from({ length: MAX_ITEMS_PER_DAY + 5 }, (_, i) => ({
      book: 'Ruth', level: 1, score: 5, total: 10, at: new Date(Date.UTC(2026, 10, 2, 8, i)),
    }));
    const r = buildActivityMonth({ ...base, quizzes });
    assert.equal(r.days[2].quizzes.length, MAX_ITEMS_PER_DAY);
    assert.equal(r.totals.quizzes, MAX_ITEMS_PER_DAY + 5);
  });
});
