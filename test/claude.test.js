import test from 'node:test';
import assert from 'node:assert/strict';
import claude, { mapAccounts } from '../src/providers/claude.js';

const fake = { schemaVersion: 1, activeAccountNumber: 2, accounts: [
  { number: 1, email: 'one@example.test', active: false, usageStatus: 'ok', plan: { label: 'Max 5x' }, usageFetchedAt: '2026-12-18T19:12:49Z',
    usage: { fiveHour: { pct: 12.4 }, sevenDay: { pct: 40, resetsAt: '2026-12-24T02:00:00+00:00' }, scoped: [{ name: 'Fable', pct: 5, resetsAt: '2026-12-24T02:00:00+00:00' }] } },
  { number: 2, email: 'two@example.test', active: true, usageStatus: 'error', usage: {} },
] };

test('mapAccounts: pct used -> percentLeft, labels, plan note', () => {
  const [a, b] = mapAccounts(fake);
  assert.deepEqual(a.items, [
    { label: '5h', percentLeft: 88, resetsAt: null, note: 'Max 5x' },
    { label: 'week', percentLeft: 60, resetsAt: '2026-12-24T02:00:00+00:00' },
    { label: 'fable', percentLeft: 95, resetsAt: '2026-12-24T02:00:00+00:00' },
  ]);
  assert.equal(a.at, Date.parse('2026-12-18T19:12:49Z'));
  assert.deepEqual([a.number, a.active, b.number, b.active, b.items], [1, false, 2, true, []]);
});

test('usage: items and cswap timestamp; no items + bad status = error', async () => {
  const [a, b] = mapAccounts(fake);
  assert.equal((await claude.usage(a)).items.length, 3);
  await assert.rejects(claude.usage(b), /usage error/);
  assert.equal(mapAccounts({}).length, 0);
});
