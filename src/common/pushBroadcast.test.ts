import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PUSH_DESTINATIONS, audienceRoles, displayFirstName, personalize, usesFirstName, wantsCategory } from './pushBroadcast';

test('personalize fills in the first name', () => {
  assert.equal(personalize('{firstName}, Spiriment is back 🙏', 'Amir'), 'Amir, Spiriment is back 🙏');
  assert.equal(personalize('Welcome back, {firstName}!', 'Taiwo'), 'Welcome back, Taiwo!');
});

test('personalize uses only the first word of the name', () => {
  assert.equal(personalize('Hi {firstName}', '  Mary Jane '), 'Hi Mary');
});

test('personalize accepts loose spellings of the placeholder', () => {
  assert.equal(personalize('Hi {first name} and { FirstName }', 'Ola'), 'Hi Ola and Ola');
  assert.equal(personalize('Hi {first_name}', 'Ola'), 'Hi Ola');
});

test('personalize falls back for accounts with no name, capitalised at the start', () => {
  assert.equal(personalize('{firstName}, we are back', null), 'Friend, we are back');
  assert.equal(personalize('Hello {firstName}!', ''), 'Hello friend!');
  assert.equal(personalize('Hello {firstName}!', undefined, 'there'), 'Hello there!');
});

test('personalize leaves text without the placeholder alone', () => {
  assert.equal(personalize('New features are here', 'Amir'), 'New features are here');
});

test('usesFirstName spots the placeholder, repeatably', () => {
  assert.equal(usesFirstName('Hi {firstName}'), true);
  assert.equal(usesFirstName('Hi {firstName}'), true);
  assert.equal(usesFirstName('Hi there'), false);
});

test('displayFirstName falls back when blank', () => {
  assert.equal(displayFirstName('   ', '  '), 'friend');
});

test('audienceRoles maps audiences to roles', () => {
  assert.deepEqual(audienceRoles('mentors'), ['mentor']);
  assert.deepEqual(audienceRoles('mentees'), ['mentee']);
  assert.deepEqual(audienceRoles('all'), ['mentor', 'mentee']);
});

test('wantsCategory respects chosen notification categories', () => {
  assert.equal(wantsCategory(['messages'], 'study_reminders'), false);
  assert.equal(wantsCategory(['study_reminders'], 'study_reminders'), true);
  assert.equal(wantsCategory(null, 'study_reminders'), true);
  assert.equal(wantsCategory(['messages'], undefined), true);
});

test('the review destination uses the type every app version opens in the store', () => {
  assert.equal(PUSH_DESTINATIONS.review.type, 'app_update');
});

test('placeholder names get the fallback, real names do not', () => {
  for (const name of ['New', ' new ', 'User', 'New User', 'new mentee', 'Mentor']) {
    assert.equal(personalize('{firstName}, Day 9 is open', name), 'Friend, Day 9 is open');
  }
  assert.equal(displayFirstName('Newton'), 'Newton');
  assert.equal(displayFirstName('Tester'), 'Tester');
  assert.equal(displayFirstName('New Hope'), 'New');
});
