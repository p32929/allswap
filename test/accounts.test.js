import test from 'node:test';
import assert from 'node:assert/strict';
import { empty, upsert, resolve, remove, findByEmail } from '../src/accounts.js';
import agy from '../src/providers/agy.js';

test('upsert adds, then updates same email (case-insensitive)', () => {
  let r = upsert(empty(), 'a@x.com', 'd1');
  assert.deepEqual([r.number, r.created], [1, true]);
  r = upsert(r.data, 'b@x.com', 'd2');
  assert.equal(r.number, 2);
  r = upsert(r.data, 'A@X.com', 'd3');
  assert.deepEqual([r.number, r.created], [1, false]);
  assert.equal(Object.keys(r.data.slots).length, 2);
  assert.equal(r.data.slots[1].added, 'd1');
});

test('resolve by number or email; unknown throws', () => {
  const { data } = upsert(empty(), 'a@x.com');
  assert.equal(resolve(data, '1').email, 'a@x.com');
  assert.equal(resolve(data, 'a@x.com').number, 1);
  assert.throws(() => resolve(data, '9'));
});

test('remove clears active only for that slot; numbers are not reused downward', () => {
  let { data } = upsert(empty(), 'a@x.com');
  ({ data } = upsert(data, 'b@x.com'));
  data.active = 2;
  assert.equal(remove(data, 1).active, 2);
  const d2 = remove(data, 2);
  assert.equal(d2.active, null);
  assert.equal(findByEmail(d2, 'b@x.com'), undefined);
  assert.equal(upsert(d2, 'c@x.com').number, 2);
});

test('agy email extraction from go-keyring value', () => {
  const v = 'go-keyring-base64:' + Buffer.from(JSON.stringify({ token: {}, id_token_email: 'me@x.com' })).toString('base64');
  assert.equal(agy.email(v), 'me@x.com');
  assert.throws(() => agy.email('go-keyring-base64:' + Buffer.from('{}').toString('base64')));
});

import { move } from '../src/menu.js';
test('menu cursor wraps', () => {
  assert.equal(move(0, -1, 3), 2);
  assert.equal(move(2, 1, 3), 0);
  assert.equal(move(1, 1, 3), 2);
});
