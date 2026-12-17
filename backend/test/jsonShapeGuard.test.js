import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bodyTooLarge } from '../src/jsonShapeGuard.js';

test('json shape guard: normal bodies pass, abusive shapes are refused', () => {
  assert.equal(bodyTooLarge({ client_ids: Array.from({ length: 5000 }, (_, i) => `c${i}`), channels: ['sms'] }), null);
  assert.equal(bodyTooLarge({ sets: [{ reps: 10, weight: 60 }], notes: 'x'.repeat(100_000) }), null);
  assert.equal(bodyTooLarge('plain text'), null);
  assert.equal(bodyTooLarge(null), null);
  assert.equal(bodyTooLarge({ ids: new Array(10_001).fill(1) }), 'a list is too long');
  assert.equal(bodyTooLarge({ a: Array.from({ length: 400 }, () => ({ b: new Array(900).fill(0) })) }), 'too many values');
  // Deep nesting does not blow the call stack.
  let deep = {}; const root = deep;
  for (let i = 0; i < 100_000; i += 1) { deep.n = {}; deep = deep.n; }
  assert.equal(bodyTooLarge(root), null);
});
