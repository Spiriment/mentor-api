import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assignmentCompletedText,
  assignmentNotificationText,
  assignmentNudgeText,
  cleanAssignments,
  newAssignments,
  planAssignmentSync,
  textSimilarity,
} from './sessionAssignments';

test('newAssignments: only what was added', () => {
  assert.deepEqual(newAssignments(null, ['Read John 3', ' Pray daily ']), ['Read John 3', 'Pray daily']);
  assert.deepEqual(newAssignments(['Read John 3'], ['read john 3 ', 'Pray daily']), ['Pray daily']);
  assert.deepEqual(newAssignments(['A', 'B'], ['A', 'B']), []);
  assert.deepEqual(newAssignments(['A'], []), []);
  assert.deepEqual(newAssignments([], ['', '  ', 'X', 'x', 42 as any]), ['X']);
  assert.deepEqual(newAssignments('junk', undefined), []);
  assert.deepEqual(newAssignments(['Read Jonh 3'], ['Read John 3', 'Fast on Friday']), ['Fast on Friday']);
});

test('assignmentNotificationText: one quoted, several counted, long ones shortened', () => {
  assert.deepEqual(assignmentNotificationText('Daniel', ['Please send the video']), {
    title: 'New assignment',
    body: 'Daniel gave you an assignment: "Please send the video"',
  });
  assert.equal(assignmentNotificationText('', ['a', 'b']).body, 'Your mentor gave you 2 new assignments');
  const long = assignmentNotificationText('D', ['x'.repeat(200)]).body;
  assert.ok(long.length < 120 && long.endsWith('…"'));
});

test('cleanAssignments: trimmed, no blanks or repeats', () => {
  assert.deepEqual(cleanAssignments([' A ', '', 'a', 'B', 3 as any]), ['A', 'B']);
  assert.deepEqual(cleanAssignments(null), []);
});

test('planAssignmentSync: first save creates every item', () => {
  assert.deepEqual(planAssignmentSync(['Read John 3', 'Pray'], []), {
    keep: [],
    create: [
      { text: 'Read John 3', position: 0 },
      { text: 'Pray', position: 1 },
    ],
    remove: [],
  });
});

test('planAssignmentSync: same text keeps its item, even moved or recased', () => {
  const rows = [
    { id: 'a', text: 'Read John 3', position: 0 },
    { id: 'b', text: 'Pray', position: 1 },
  ];
  assert.deepEqual(planAssignmentSync(['pray', 'Read John 3'], rows), {
    keep: [
      { id: 'b', text: 'pray', position: 0 },
      { id: 'a', text: 'Read John 3', position: 1 },
    ],
    create: [],
    remove: [],
  });
});

test('planAssignmentSync: a reworded line in the same place keeps its item', () => {
  const rows = [
    { id: 'a', text: 'Read Jonh 3', position: 0 },
    { id: 'b', text: 'Pray', position: 1 },
  ];
  assert.deepEqual(planAssignmentSync(['Read John 3', 'Pray'], rows).keep, [
    { id: 'a', text: 'Read John 3', position: 0 },
    { id: 'b', text: 'Pray', position: 1 },
  ]);
});

test('planAssignmentSync: a typo fix plus a new line on top: the tick stays with the fixed line', () => {
  const rows = [
    { id: 'a', text: 'Read Jonh 3', position: 0 },
    { id: 'b', text: 'Pray daily', position: 1 },
  ];
  const plan = planAssignmentSync(['Memorize Psalm 23', 'Read John 3', 'Pray daily'], rows);
  assert.deepEqual(plan.keep, [
    { id: 'a', text: 'Read John 3', position: 1 },
    { id: 'b', text: 'Pray daily', position: 2 },
  ]);
  assert.deepEqual(plan.create, [{ text: 'Memorize Psalm 23', position: 0 }]);
});

test('planAssignmentSync: a different line in the same place is new, not the old one', () => {
  const plan = planAssignmentSync(['Fast on Friday'], [{ id: 'a', text: 'Read John 3', position: 0 }]);
  assert.deepEqual(plan, { keep: [], create: [{ text: 'Fast on Friday', position: 0 }], remove: ['a'] });
});

test('textSimilarity', () => {
  assert.equal(textSimilarity('Pray', 'pray '), 1);
  assert.ok(textSimilarity('Read Jonh 3', 'Read John 3') >= 0.75);
  assert.ok(textSimilarity('Read John 3', 'Memorize Psalm 23') < 0.5);
});

test('planAssignmentSync: removed lines are removed, new ones created', () => {
  const rows = [
    { id: 'a', text: 'A', position: 0 },
    { id: 'b', text: 'B', position: 1 },
  ];
  assert.deepEqual(planAssignmentSync(['B'], rows), {
    keep: [{ id: 'b', text: 'B', position: 0 }],
    create: [],
    remove: ['a'],
  });
  assert.deepEqual(planAssignmentSync(['A', 'B', 'C'], rows).create, [{ text: 'C', position: 2 }]);
  assert.deepEqual(planAssignmentSync([], rows).remove, ['a', 'b']);
});

test('assignment nudge and completion text', () => {
  assert.equal(assignmentNudgeText('Daniel', 1).title, 'An assignment is waiting');
  assert.match(assignmentNudgeText('', 2).body, /2 assignments from your mentor/);
  assert.equal(assignmentCompletedText('Ruth', 'Pray').body, 'Ruth finished "Pray"');
});
