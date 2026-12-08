import assert from 'node:assert/strict';
import { describe, it, test } from 'node:test';
import { summarizeCallSession } from './callHealth';

const roles = { mentorId: 'mentor-1', menteeId: 'mentee-1' };

describe('summarizeCallSession', () => {
  it('flags the Android-no-video pattern from the Oct 13 test call', () => {
    const health = summarizeCallSession(
      {
        sessionId: 's1',
        participants: [
          {
            user_id: 'mentor-1',
            name: 'Ada',
            sessions: [{ os: 'iOS', published_tracks: { video: true, audio: true }, cq_score: 93 }],
          },
          {
            user_id: 'mentee-1',
            name: 'Ben',
            sessions: [
              { os: 'android', published_tracks: { video: false, audio: false }, cq_score: 100 },
              { os: 'android', published_tracks: { video: false, audio: true }, cq_score: 88 },
              { os: 'android', published_tracks: { video: false, audio: true }, cq_score: 34 },
            ],
          },
        ],
      },
      roles,
    );
    const mentee = health.participants.find((p) => p.role === 'mentee')!;
    assert.equal(mentee.joins, 3);
    assert.equal(mentee.sentVideo, false);
    assert.equal(mentee.sentAudio, true);
    assert.equal(mentee.worstQuality, 34);
    assert.deepEqual(health.warnings, [
      "Mentee (Ben)'s video never reached the call on android.",
      'Mentee (Ben) joined 3 times — likely dropped connections.',
      'Mentee (Ben) had a poor connection (quality 34/100).',
    ]);
  });

  it('reports a party who never joined', () => {
    const health = summarizeCallSession(
      {
        sessionId: 's2',
        participants: [
          { user_id: 'mentor-1', sessions: [{ published_tracks: { video: true, audio: true } }] },
        ],
      },
      roles,
    );
    assert.deepEqual(health.warnings, ['Mentee never joined this call.']);
  });

  it('a healthy call has no warnings', () => {
    const ok = { published_tracks: { video: true, audio: true }, cq_score: 90 };
    const health = summarizeCallSession(
      {
        sessionId: 's3',
        participants: [
          { user_id: 'mentor-1', sessions: [ok] },
          { user_id: 'mentee-1', sessions: [ok] },
        ],
      },
      roles,
    );
    assert.deepEqual(health.warnings, []);
  });
});

test('time on the call adds up each join, and time together is the overlap', () => {
  const h = summarizeCallSession(
    {
      sessionId: 's1',
      participants: [
        {
          user_id: 'mentor-1',
          sessions: [
            { started_at: '2026-11-24T15:11:00Z', ended_at: '2026-11-24T15:40:00Z' }, // 29 min
            { started_at: '2026-11-24T15:42:00Z', ended_at: '2026-11-24T16:05:30Z' }, // 23.5 min after a drop
          ],
        },
        {
          user_id: 'mentee-1',
          sessions: [
            { started_at: '2026-11-24T15:15:00Z', ended_at: '2026-11-24T16:00:00Z' }, // 45 min
            { started_at: '2026-11-24T15:20:00Z', ended_at: '2026-11-24T15:30:00Z' }, // second device, inside the first
          ],
        },
      ],
    },
    { mentorId: 'mentor-1', menteeId: 'mentee-1' },
  );
  const byId = Object.fromEntries(h.participants.map((p) => [p.userId, p.secondsOnCall]));
  assert.equal(byId['mentor-1'], 52 * 60 + 30);
  assert.equal(byId['mentee-1'], 45 * 60);
  // Together: 15:15-15:40 (25 min) + 15:42-16:00 (18 min)
  assert.equal(h.togetherSeconds, 43 * 60);
});

test('no time together when one of them never joined', () => {
  const h = summarizeCallSession(
    { sessionId: 's2', participants: [{ user_id: 'mentor-1', sessions: [{ started_at: '2026-11-24T15:00:00Z', ended_at: '2026-11-24T15:10:00Z' }] }] },
    { mentorId: 'mentor-1', menteeId: 'mentee-1' },
  );
  assert.equal(h.togetherSeconds, null);
  assert.equal(h.participants[0].secondsOnCall, 600);
});

test('call time totals add up every stretch of the call', async () => {
  const { callTimeTotals } = await import('./callHealth');
  const part = (role: 'mentor' | 'mentee', secondsOnCall: number | null) =>
    ({ userId: role, name: '', role, joins: 1, platforms: [], appSdk: null, sentVideo: true, sentAudio: true, worstQuality: null, avgLatencyMs: null, firstJoinedAt: null, lastLeftAt: null, secondsOnCall });
  const call = (together: number | null, mentor: number | null, mentee?: number) =>
    ({ sessionId: 'x', startedAt: null, endedAt: null, durationSeconds: null, qualityScore: null, warnings: [], togetherSeconds: together,
       participants: [part('mentor', mentor), ...(mentee === undefined ? [] : [part('mentee', mentee)])] });
  assert.deepEqual(callTimeTotals([call(1200, 1300, 1250), call(600, 650, 700)]), { together: 1800, mentor: 1950, mentee: 1950 });
  assert.deepEqual(callTimeTotals([call(null, 300)]), { together: 0, mentor: 300, mentee: 0 });
  assert.deepEqual(callTimeTotals([]), { together: 0, mentor: 0, mentee: 0 });
});
