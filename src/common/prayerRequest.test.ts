import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanAnswerNote, cleanPrayerText, prayerPush, previewText, sortPrayers, PRAYER_TEXT_MAX } from './prayerRequest';

test('cleanPrayerText trims, tidies spaces and blank lines', () => {
  assert.equal(cleanPrayerText('  Pray for my   exams  '), 'Pray for my exams');
  assert.equal(cleanPrayerText('Line one\r\n\r\n\r\n\r\nLine two'), 'Line one\n\nLine two');
});

test('cleanPrayerText rejects empty, non-text and too long', () => {
  assert.equal(cleanPrayerText('   \n  '), null);
  assert.equal(cleanPrayerText(42), null);
  assert.equal(cleanPrayerText(undefined), null);
  assert.equal(cleanPrayerText('a'.repeat(PRAYER_TEXT_MAX + 1)), null);
  assert.equal(cleanPrayerText('a'.repeat(PRAYER_TEXT_MAX))?.length, PRAYER_TEXT_MAX);
});

test('cleanAnswerNote: missing or blank is no note, too long is an error', () => {
  assert.deepEqual(cleanAnswerNote(undefined), { ok: true, note: null });
  assert.deepEqual(cleanAnswerNote('  '), { ok: true, note: null });
  assert.deepEqual(cleanAnswerNote(' Got the job! '), { ok: true, note: 'Got the job!' });
  assert.deepEqual(cleanAnswerNote('x'.repeat(501)), { ok: false });
  assert.deepEqual(cleanAnswerNote(5), { ok: false });
});

test('previewText keeps short text and cuts long text at a word', () => {
  assert.equal(previewText('Pray\nfor me'), 'Pray for me');
  const long = 'word '.repeat(60);
  const p = previewText(long, 50);
  assert.ok(p.length <= 50);
  assert.ok(p.endsWith('…'));
  assert.ok(!p.includes('wor…'));
});

test('push texts name the person', () => {
  assert.equal(prayerPush.shared('Kim', 'Exams').title, 'Kim shared a prayer request 🙏');
  assert.equal(prayerPush.praying('Ada', 'Exams').title, 'Ada is praying for you 🙏');
  assert.equal(prayerPush.answered('Kim', 'Exams', 'Passed!').body, 'Passed! (Exams)');
  assert.equal(prayerPush.answered('Kim', 'Exams', null).body, 'Exams');
});

test('sortPrayers: open newest first, then answered by answer date', () => {
  const d = (n: number) => new Date(2027, 0, n);
  const list = [
    { id: 'a1', status: 'answered', createdAt: d(1), answeredAt: d(5) },
    { id: 'o1', status: 'open', createdAt: d(2), answeredAt: null },
    { id: 'a2', status: 'answered', createdAt: d(3), answeredAt: d(9) },
    { id: 'o2', status: 'open', createdAt: d(4), answeredAt: null },
  ];
  assert.deepEqual(sortPrayers(list).map((x) => x.id), ['o2', 'o1', 'a2', 'a1']);
});
