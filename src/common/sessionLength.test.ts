import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'crypto';
import jwt from 'jsonwebtoken';
import { refreshLifetimeSeconds, isStayLoggedIn, ALWAYS_IDLE_DAYS } from './sessionLength';
import { JwtService, USER_REFRESH_JWT_TYP } from './auth/jwt';

const DAY = 86_400;
const now = 1_800_000_000;

test("'always' lives 60 days from every refresh", () => {
  assert.equal(refreshLifetimeSeconds('always', now - 400 * DAY, now), ALWAYS_IDLE_DAYS * DAY);
});

test('fixed choices end that long after logging in', () => {
  assert.equal(refreshLifetimeSeconds('7d', now, now), 7 * DAY);
  assert.equal(refreshLifetimeSeconds('7d', now - 6 * DAY, now), DAY);
  assert.equal(refreshLifetimeSeconds('30d', now - 29 * DAY, now), DAY);
  assert.equal(refreshLifetimeSeconds('1d', now - DAY + 10, now), 10);
});

test('a fixed choice that is over gives null', () => {
  assert.equal(refreshLifetimeSeconds('1d', now - DAY, now), null);
  assert.equal(refreshLifetimeSeconds('7d', now - 8 * DAY, now), null);
});

test('only the four choices are accepted', () => {
  for (const ok of ['always', '30d', '7d', '1d']) assert.ok(isStayLoggedIn(ok));
  for (const bad of ['forever', '', null, undefined, 7, '90d']) assert.ok(!isStayLoggedIn(bad));
});

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const svc = new JwtService(privateKey, publicKey, '1d');
const payload = { userId: 'u1', email: 'a@b.c', accountStatus: 'active' as any };

test('a refresh token is refused as an access token', () => {
  const refresh = svc.signUserRefresh({ ...payload, stay: 'always', authAt: now }, 90 * DAY);
  assert.equal((jwt.decode(refresh) as any).typ, USER_REFRESH_JWT_TYP);
  assert.throws(() => svc.verify(refresh), /Invalid token/);
  assert.throws(() => svc.verifyAllowingRecentExpiry(refresh, 3600), /Invalid token/);
  assert.equal(svc.verifyUserRefresh(refresh).userId, 'u1');
});

test('older untyped refresh tokens still refresh; access tokens still verify', () => {
  const legacy = svc.sign(payload);
  assert.equal(svc.verifyUserRefresh(legacy).userId, 'u1');
  assert.equal(svc.verify(legacy).userId, 'u1');
});

test('the access token is cut short when the session ends sooner, never lengthened', () => {
  const short = jwt.decode(svc.sign(payload, 3600)) as any;
  assert.equal(short.exp - short.iat, 3600);
  const normal = jwt.decode(svc.sign(payload, 400 * DAY)) as any;
  assert.equal(normal.exp - normal.iat, DAY);
  const tiny = jwt.decode(svc.sign(payload, 5)) as any;
  assert.equal(tiny.exp - tiny.iat, 60);
});

test('the refresh lifetime is what was asked for', () => {
  const t = jwt.decode(svc.signUserRefresh({ ...payload, stay: '7d', authAt: now }, 7 * DAY)) as any;
  assert.equal(t.exp - t.iat, 7 * DAY);
  assert.equal(t.stay, '7d');
  assert.equal(t.authAt, now);
});
