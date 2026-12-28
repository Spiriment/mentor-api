import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  birthdayMonthDay,
  isBirthdayToday,
  isBirthdayGreetingHour,
  localParts,
  birthdayPush,
  partnerBirthdayPush,
} from './birthday';

test('reads DATE strings and Dates', () => {
  assert.deepEqual(birthdayMonthDay('1990-03-15'), { month: 3, day: 15 });
  assert.deepEqual(birthdayMonthDay(new Date(1990, 2, 15)), { month: 3, day: 15 });
  assert.equal(birthdayMonthDay(null), null);
  assert.equal(birthdayMonthDay('nonsense'), null);
});

test('birthday follows the person’s own clock', () => {
  // 23:30 UTC on 14 March is already 15 March in Lagos (UTC+1), still 14 March in New York
  const now = new Date(Date.UTC(2027, 2, 14, 23, 30));
  assert.equal(isBirthdayToday('1990-03-15', now, 'Africa/Lagos'), true);
  assert.equal(isBirthdayToday('1990-03-15', now, 'America/New_York'), false);
  assert.equal(isBirthdayToday('1990-03-14', now, 'America/New_York'), true);
});

test('greeted only in the 8 AM hour', () => {
  const lagos8 = new Date(Date.UTC(2027, 2, 15, 7, 0)); // 08:00 in Lagos
  assert.equal(isBirthdayGreetingHour('1990-03-15', lagos8, 'Africa/Lagos'), true);
  assert.equal(isBirthdayGreetingHour('1990-03-15', lagos8, 'UTC'), false); // 07:00 UTC
  const utc8 = new Date(Date.UTC(2027, 2, 15, 8, 0));
  assert.equal(isBirthdayGreetingHour('1990-03-15', utc8, 'UTC'), true);
});

test('exactly one greeting hour per birthday, in many zones', () => {
  for (const tz of ['UTC', 'Africa/Lagos', 'America/Los_Angeles', 'Asia/Kolkata', 'Pacific/Auckland']) {
    let hits = 0;
    const start = Date.UTC(2027, 5, 9, 0, 0);
    for (let h = 0; h < 72; h++) {
      if (isBirthdayGreetingHour('2000-06-10', new Date(start + h * 3600_000), tz)) hits++;
    }
    assert.equal(hits, 1, tz);
  }
});

test('29 February birthdays are greeted on 28 February in other years', () => {
  assert.equal(isBirthdayToday('2000-02-29', new Date(Date.UTC(2027, 1, 28, 12)), 'UTC'), true);
  assert.equal(isBirthdayToday('2000-02-29', new Date(Date.UTC(2027, 2, 1, 12)), 'UTC'), false);
  assert.equal(isBirthdayToday('2000-02-29', new Date(Date.UTC(2028, 1, 29, 12)), 'UTC'), true);
  assert.equal(isBirthdayToday('2000-02-29', new Date(Date.UTC(2028, 1, 28, 12)), 'UTC'), false);
});

test('a broken time zone falls back to UTC', () => {
  const now = new Date(Date.UTC(2027, 2, 15, 8, 0));
  assert.equal(localParts(now, 'Not/AZone').hour, 8);
  assert.equal(isBirthdayGreetingHour('1990-03-15', now, ''), true);
});

test('push wording', () => {
  assert.equal(birthdayPush('Amir Mukhtar').title, 'Happy birthday, Amir 🎉');
  assert.equal(birthdayPush(null).title, 'Happy birthday, friend 🎉');
  assert.equal(birthdayPush('New User').title, 'Happy birthday, friend 🎉');
  assert.equal(partnerBirthdayPush(null).title, "It's your friend's birthday today 🎂");
  const p = partnerBirthdayPush('Sarah');
  assert.equal(p.title, "It's Sarah's birthday today 🎂");
  assert.match(p.draft, /^Happy birthday, Sarah!/);
});
