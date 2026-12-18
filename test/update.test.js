import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.ASWAP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'aswap-upd-'));
const { cmp, due, available, refresh, DAY, readCache } = await import('../src/update.js');

test('cmp: numeric, not string, compare', () => {
  assert.equal(cmp('1.2.10', '1.2.9'), 1);
  assert.equal(cmp('0.10.0', '0.9.9'), 1);
  assert.equal(cmp('1.0.0', '1.0.0'), 0);
  assert.equal(cmp('1.0', '1.0.0'), 0);
  assert.equal(cmp('v2.0.0', '1.99.99'), 1);
  assert.equal(cmp('1.0.0-beta', '1.0.0'), -1);
  assert.equal(cmp('0.1.0', '0.2.0'), -1);
});

test('available: only a strictly newer cached version', () => {
  assert.equal(available({ latest: '0.2.0' }, '0.1.0'), '0.2.0');
  assert.equal(available({ latest: '0.1.0' }, '0.1.0'), null);
  assert.equal(available({ latest: '0.0.9' }, '0.1.0'), null);
  assert.equal(available({}, '0.1.0'), null);
});

test('24h cache: due only when older than a day; fetch happens once', async () => {
  const t = 1_800_000_000_000;
  assert.equal(due({}, t), true);
  assert.equal(due({ checkedAt: t - DAY + 1000 }, t), false);
  assert.equal(due({ checkedAt: t - DAY - 1 }, t), true);
  let calls = 0;
  const ok = async () => { calls++; return { ok: true, json: async () => ({ version: '9.9.9' }) }; };
  const a = await refresh({ fetchFn: ok, now: t, cache: {} });
  assert.deepEqual(a, { checkedAt: t, latest: '9.9.9' });
  assert.deepEqual(readCache(), a); // written to ~/.aswap/update.json
  await refresh({ fetchFn: ok, now: t + 3600e3, cache: a });
  assert.equal(calls, 1);
  const b = await refresh({ fetchFn: ok, now: t + DAY + 1, cache: a });
  assert.equal(calls, 2); assert.equal(b.checkedAt, t + DAY + 1);
});

test('refresh never throws: offline, 404, bad JSON keep the old answer and remember the attempt', async () => {
  const t = 1_800_000_000_000, old = { checkedAt: 0, latest: '0.5.0' };
  assert.deepEqual(await refresh({ fetchFn: async () => { throw new Error('offline'); }, now: t, cache: old }), { checkedAt: t, latest: '0.5.0' });
  assert.deepEqual(await refresh({ fetchFn: async () => ({ ok: false }), now: t, cache: {} }), { checkedAt: t, latest: null });
  assert.deepEqual(await refresh({ fetchFn: async () => ({ ok: true, json: async () => { throw new Error('x'); } }), now: t, cache: {} }), { checkedAt: t, latest: null });
});
