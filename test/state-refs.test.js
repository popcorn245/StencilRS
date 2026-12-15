import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refable, txRefs } from '../state-refs.js';

test('refable: plain strings longer than a claim number', () => {
  assert.equal(refable('Pretty table #1'), true);
  assert.equal(refable('ab'), false);
  assert.equal(refable(12345), false);
  for (const bad of ['a & b', 'a<b', 'say "hi"', 'back\\slash', 'line\nbreak', 'sep x']) assert.equal(refable(bad), false, bad);
});

test('txRefs moves shown members under # and keeps the rest', () => {
  class C { static __tx = { name: 6 }; }
  assert.deepEqual(txRefs(C, { name: 'Big desk #3', price: 8.4 }), { price: 8.4, '#': { name: 6 } });
  assert.deepEqual(txRefs(C, { name: 'a&b', price: 1 }), { name: 'a&b', price: 1 });
  class D {}
  assert.deepEqual(txRefs(D, { name: 'Big desk #3' }), { name: 'Big desk #3' });
});
