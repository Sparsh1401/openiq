'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { tokenFields, loginState } = require("../oauth");

const DAY = 24 * 3600 * 1000;

test('a time-limited login stores when it ends', () => {
  const f = tokenFields({ access_token: "a", expires_in: 3600, refresh_token_expires_in: 7 * 86400 }, 0);
  assert.equal(f.expiresAt, 3600 * 1000);
  assert.equal(f.loginExpiresAt, 7 * DAY);
  assert.equal(f.expired, false);
});

test('a login without a limit never ends or warns', () => {
  const f = tokenFields({ access_token: "a", expires_in: 3600 }, 0);
  assert.equal(f.loginExpiresAt, null);
  assert.equal(loginState(f, 400 * DAY), "ok");
});

test('login state: ok, expiring under 2 days, expired', () => {
  const yt = { loginExpiresAt: 7 * DAY };
  assert.equal(loginState(yt, 0), "ok");
  assert.equal(loginState(yt, 5.5 * DAY), "expiring");
  assert.equal(loginState(yt, 7 * DAY), "expired");
});

test('a login Google refused is expired whatever the date says', () => {
  assert.equal(loginState({ expired: true, loginExpiresAt: 7 * DAY }, 0), "expired");
});
