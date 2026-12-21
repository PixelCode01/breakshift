import test from 'node:test';
import assert from 'node:assert/strict';
import { isRateLimited, remainingQuota } from '../src/rateLimiter.mjs';
import { applyCoupon, qualifiesForFreeShipping } from '../src/pricing.mjs';
import { isSessionValid, canAccessResource } from '../src/auth.mjs';
import { shouldRetry, backoffDelayMs } from '../src/retry.mjs';

test('rateLimiter basic behavior', () => {
  assert.equal(isRateLimited([1000, 2000], 3000, 5000, 5), false);
  assert.equal(isRateLimited([1000, 2000, 3000], 3500, 5000, 2), true);
  assert.equal(remainingQuota([1000], 2000, 5000, 5), 4);
});

test('pricing basic behavior', () => {
  assert.equal(applyCoupon(1000, { active: true, type: 'percent', value: 10 }), 900);
  assert.equal(applyCoupon(1000, null), 1000);
  assert.equal(qualifiesForFreeShipping(7000, false), true);
  assert.equal(qualifiesForFreeShipping(2000, false), false);
});

test('auth basic behavior', () => {
  assert.equal(isSessionValid({ expiresAtMs: 9000, revoked: false }, 5000), true);
  assert.equal(isSessionValid({ expiresAtMs: 1000, revoked: false }, 5000), false);
  assert.equal(canAccessResource({ id: 'u1', role: 'admin', active: true }, { ownerId: 'u2' }), true);
  assert.equal(canAccessResource({ id: 'u1', role: 'user', active: true }, { ownerId: 'u2' }), false);
});

test('retry basic behavior', () => {
  assert.equal(shouldRetry(0, 3, 503), true);
  assert.equal(shouldRetry(4, 3, 503), false);
  assert.equal(backoffDelayMs(1, 100, 1000), 200);
});
