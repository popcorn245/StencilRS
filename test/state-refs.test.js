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

test('numbers go by reference only when the shown text reads back as them', async () => {
  const { textAt, numRef } = await import('../state-refs.js');
  class C { static __tx = { name: 6, price: -8 }; }
  const html = '<h3><!--^t6-->Desk<!--^2--></h3><p>$<!--^t7-->4.70<!--^3--></p>';
  assert.deepEqual(txRefs(C, { name: 'Desk', price: 4.7 }, (c) => textAt(html, c, false)), { '#': { name: 6, price: -8 } });
  assert.deepEqual(txRefs(C, { price: 4.75 }, (c) => textAt(html, c, false)), { price: 4.75 });
  assert.deepEqual(txRefs(C, { price: 4.7 }), { price: 4.7 }, 'no markup, no number refs');
  assert.equal(numRef('', 0), false);
  assert.equal(numRef(' ', 0), false);
  assert.equal(textAt('<x-a s-rs><!--^t7-->1</x-a>', 7, false), null, 'not inside another host');
});
