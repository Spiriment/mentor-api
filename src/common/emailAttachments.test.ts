import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withDefaultEmailAttachments } from './emailAttachments';

const cids = (list: Array<Record<string, any>>) => list.map((a) => a.cid).filter(Boolean);

test('only images the email shows are attached', () => {
  const html = `<img src='cid:logo' alt='Spiriment' /><img src="https://res.cloudinary.com/x/instagram.png" />`;
  assert.deepEqual(cids(withDefaultEmailAttachments([], html)), ['logo']);
});

test('an email that embeds an icon still gets it', () => {
  const html = `<img src="cid:logo"><img src="CID:icon-clock">`;
  assert.deepEqual(cids(withDefaultEmailAttachments([], html)).sort(), ['icon-clock', 'logo']);
});

test('an email with no embedded images gets none', () => {
  assert.deepEqual(cids(withDefaultEmailAttachments([], '<p>Hello</p>')), []);
});

test("the caller's own attachments are always kept", () => {
  const own = [{ filename: 'invoice.pdf', path: '/tmp/invoice.pdf' }];
  assert.deepEqual(withDefaultEmailAttachments(own, '<p>Hi</p>'), own);
});
