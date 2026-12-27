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

import { buildRows, step, bar, fit, visLen } from '../src/dashboard.js';
test('dashboard rows: headers are skipped, movement wraps', () => {
  const g = (id, n) => ({ p: { id }, slots: Array.from({ length: n }, (_, i) => ({ number: i + 1 })) });
  const rows = buildRows([g('a', 2), g('b', 0)]);
  assert.deepEqual(rows.map((r) => r.kind), ['group', 'account', 'account', 'group', 'add']); // '+ add' only for a tool without accounts
  assert.equal(step(rows, -1, 1), 1); // first selectable
  assert.equal(step(rows, 2, 1), 4); // jumps over the next header
  assert.equal(step(rows, 4, 1), 1); // wraps from the last row to the first
  assert.equal(step(rows, 1, -1), 4); // wraps from the first row to the last, skipping headers
});
test('dashboard bar and fit', () => {
  assert.equal(visLen(bar(70)), 10);
  assert.equal(visLen(bar(0)), 10);
  assert.equal(visLen(fit('\x1b[32mhi\x1b[0m', 5)), 5);
  assert.equal(visLen(fit('abcdef', 4)), 4);
  assert.match(fit('\x1b[32mabcdef\x1b[0m', 4), /^\x1b\[32mabc/); // cutting keeps colors
});

import vibe, { keyLabel, identity as vibeIdentity } from '../src/providers/vibe.js';
test('vibe labels: key fingerprint, oidc email', () => {
  assert.equal(keyLabel('abcdefgh-1234-WXYZ\n'), 'key …WXYZ');
  assert.throws(() => keyLabel('short'));
  const jwt = `h.${Buffer.from(JSON.stringify({ email: 'me@x.com' })).toString('base64url')}.s`;
  assert.equal(vibeIdentity({}, { 'cli-oidc:v1:tokens': JSON.stringify({ id_token: jwt }) }), 'me@x.com');
  assert.equal(vibeIdentity({}, { MISTRAL_API_KEY: 'abcdefgh-WXYZ' }), 'key …WXYZ');
  assert.equal(vibeIdentity({}, {}), null);
  assert.ok(vibe.secretKeys.includes('MISTRAL_API_KEY'));
});

import { budgetItems } from '../src/providers/vibe.js';
test('vibe budget parser: percent used becomes percent left, per budget and window', () => {
  const items = budgetItems({
    vibe_budget: { windows: [{ name: 'month', usage_percentage: 69.84, resets_at: 'R' }] },
    api_budget: { windows: [{ name: 'month', usage_percentage: 0.56, resets_at: 'R' }, { name: 'week', usage_percentage: 100.4 }] },
  });
  assert.deepEqual(items.map((i) => [i.label, i.percentLeft]), [['vibe', 30], ['api', 99], ['api week', 0]]);
  assert.deepEqual(budgetItems({}), []);
});

import codebuddy, { creditItems } from '../src/providers/codebuddy.js';
test('codebuddy: label from the access token email (file copy is masked); credits grouped, active only', () => {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const file = JSON.stringify({ account: { email: 'f****@x.com', uid: 'u' }, auth: { accessToken: `h.${b64({ email: 'fake@x.com' })}.s` } });
  assert.equal(codebuddy.email(file), 'fake@x.com');
  assert.equal(codebuddy.email(JSON.stringify({ account: { email: 'f****@x.com' }, auth: {} })), 'f****@x.com');
  const pkg = (type, size, remain, status, end) => ({ CapacityType: type, CapacitySizePrecise: String(size), CapacityRemainPrecise: String(remain), Status: status, CycleEndTime: end });
  const items = creditItems({ Accounts: [pkg(4, 100, 50, 0, '2026-12-31 23:59:59'), pkg(1, 30, 15, 0, '2027-01-15 08:00:00'), pkg(1, 30, 0, 0, '2027-01-10 08:00:00'), pkg(1, 30, 0, 3, '2026-12-20 08:00:00')] });
  assert.deepEqual(items.map((i) => [i.label, i.percentLeft]), [['plan', 50], ['bonus', 25]]); // exhausted (Status 3) ignored
  assert.equal(items[0].resetsAt, '2026-12-31T15:59:59.000Z'); // Beijing time -> UTC
  assert.deepEqual(creditItems({ Accounts: [pkg(1, 30, 0, 3, 'x')] }), []);
});

import kilo, { balanceOf, usd, percentLeft } from '../src/providers/kilo.js';
test('kilo: labels for plausible auth.json shapes, defensive balance parse', () => {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const jwt = `h.${b64({ email: 'me@x.com' })}.s`;
  assert.equal(kilo.email(JSON.stringify({ kilo: { type: 'oauth', access: jwt, refresh: 'r', expires: 1 } })), 'me@x.com');
  assert.equal(kilo.email(JSON.stringify({ kilocode: { type: 'api', key: jwt } })), 'me@x.com');
  assert.equal(kilo.email(JSON.stringify({ openai: { type: 'api', key: 'sk-zzzz1234' }, anthropic: { type: 'oauth', access: 'a-abcd9999', refresh: 'r' } })), 'anthropic, openai key …9999');
  assert.equal(kilo.email(JSON.stringify({ kilo: { type: 'api', key: 'not-a-jwt-WXYZ' } })), 'kilo key …WXYZ');
  assert.throws(() => kilo.email('{}'));
  assert.equal(balanceOf({ balance: 4.2 }), 4.2);
  assert.equal(balanceOf({ data: { balance: 7 } }), 7);
  assert.equal(balanceOf({ credits: { remaining: 1.5 } }), 1.5);
  assert.equal(balanceOf({ nope: 1 }), null);
  assert.equal(balanceOf(null), null);
});

import { formatItems } from '../src/usage.js';
test('items with text instead of a percent', () => {
  assert.equal(formatItems([{ label: 'credits', text: '$4.20' }]), 'credits: $4.20');
  assert.equal(formatItems([{ label: 'week', percentLeft: 40, resetsAt: null }, { label: 'credits', text: '$1.00' }]), 'week: 40% left · credits: $1.00');
});

test('kilo: real response shape (fake values): balance is in dollars, token has kiloUserId but no email', () => {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const tok = `h.${b64({ env: 'prod', kiloUserId: 'abcdef12-fake-user-id', version: 3, exp: 1 })}.s`;
  assert.equal(kilo.email(JSON.stringify({ kilo: { type: 'oauth', access: tok, refresh: tok, expires: 1 } })), 'kilo abcdef12'); // no cached email yet
  const body = { balance: -0.005962, isDepleted: true };
  assert.equal(balanceOf(body), -0.005962);
  assert.equal(usd(-0.005962), '-$0.006');
  assert.equal(usd(4.2), '$4.20');
  assert.equal(usd(0), '$0.000');
});

test('kilo: no total exists, so percent is against the largest balance seen (peak); depleted is 0%', () => {
  assert.deepEqual(percentLeft(5, false, undefined), { percent: 100, peak: 5 }); // first sight
  assert.deepEqual(percentLeft(3.5, false, 5), { percent: 70, peak: 5 });
  assert.deepEqual(percentLeft(8, false, 5), { percent: 100, peak: 8 }); // top-up raises the peak
  assert.deepEqual(percentLeft(-0.006, true, 5), { percent: 0, peak: 5 });
  assert.equal(percentLeft(0, false, 5).percent, 0);
  assert.equal(formatItems([{ label: 'credits', percentLeft: 0, resetsAt: null, note: '-$0.006' }]), 'credits: 0% left (-$0.006)');
});

import clixad, { walletItems, labelOf } from '../src/providers/clixad.js';
test('clixad: wallet response (fake values) -> free-limit percent; labels', () => {
  const now = Date.parse('2026-12-18T12:00:00Z');
  const w = { balance: 0, free_tier: { daily_credits: 120000, extra_credits: 200, credits_left: 60100 } };
  const [i] = walletItems(w, now);
  assert.deepEqual([i.label, i.percentLeft, i.resetsAt, i.note], ['free', 50, '2026-12-19T00:00:00.000Z', undefined]);
  assert.equal(walletItems({ ...w, balance: 12345 }, now)[0].note, '+12,345 credits');
  assert.equal(walletItems({ balance: 0, free_tier: { daily_credits: 100, credits_left: 0 } }, now)[0].percentLeft, 0);
  assert.equal(walletItems({ balance: 0, free_tier: { daily_credits: 100, credits_left: 500 } }, now)[0].percentLeft, 100); // clamped
  assert.throws(() => walletItems({}, now));
  assert.equal(labelOf({ email: 'a@b.c', login: 'x' }), 'a@b.c');
  assert.equal(labelOf({ login: 'octo' }), 'octo');
  assert.equal(labelOf({ userId: '12345678-aaaa' }), 'clixad 12345678');
  assert.equal(clixad.identity({ profile: JSON.stringify({ email: 'e@x.y' }) }), 'e@x.y');
});

import freebuff, { sessionItems, labelOf as fbLabel } from '../src/providers/freebuff.js';
test('freebuff: session response (fake values) -> daily freebucks percent; labels', () => {
  const s = { status: 'none', freebucks: { balance: 5, daily: { limit: 25, spent: 20, remaining: 5, resetAt: '2026-12-18T20:00:00.000Z' }, wallet: { balance: 0, monthlyBonus: 0 } } };
  assert.deepEqual(sessionItems(s), [{ label: 'daily', percentLeft: 20, resetsAt: '2026-12-18T20:00:00.000Z', note: '5/25' }]);
  assert.equal(sessionItems({ freebucks: { ...s.freebucks, wallet: { balance: 7 } } })[0].note, '+7 wallet');
  assert.equal(sessionItems({ freebucks: { daily: { limit: 25, remaining: 0 } } })[0].percentLeft, 0);
  assert.throws(() => sessionItems({}));
  assert.throws(() => sessionItems({ freebucks: { daily: { limit: 0, remaining: 0 } } }));
  assert.equal(fbLabel({ email: 'a@b.c', name: 'N' }), 'a@b.c');
  assert.equal(fbLabel({ name: 'Nameonly' }), 'Nameonly');
  assert.equal(fbLabel({ id: '12345678-aaaa' }), 'freebuff 12345678');
  assert.equal(freebuff.identity({ profile: JSON.stringify({ email: 'e@x.y' }) }), 'e@x.y');
});

import sparrow, { planItems, fingerprint as spFp } from '../src/providers/sparrowcodes.js';
test('sparrowcodes: /v1/plan shape (fake values) -> percent of each limit; key fingerprint', () => {
  const plan = { auto: null, free: { limit: 50, max_context_tokens: 64000, resets_at: '2026-12-19T00:00:00Z', used: 23 }, plan: null };
  // an API key is paid from credits only: the free daily requests don't apply to it
  assert.deepEqual(planItems(plan, 0), [{ label: 'credits', percentLeft: 0, resetsAt: null, note: '$0.00' }]);
  assert.deepEqual(planItems(plan, 1.5), [{ label: 'credits', resetsAt: null, note: '$1.50' }]);
  const both = planItems({ free: { limit: 10, used: 5 }, plan: { limit: 100, used: 10, resets_at: 'R' } }, 0);
  assert.deepEqual(both.map((i) => [i.label, i.percentLeft]), [['plan', 90], ['credits', 0]]);
  assert.deepEqual(planItems({ free: null, plan: null }), []);
  assert.equal(spFp('sk-sc-v1-abcdef1234'), 'key …1234');
  assert.equal(sparrow.identity({}, { key: 'sk-zzzz9999' }), 'key …9999');
});

import omi, { meItems } from '../src/providers/omi.js';
test('omi: /api/cli/me shape (fake values) -> percent left per window; label', () => {
  const me = { email: 'a@b.c', wallet: { planName: 'Omi CLI Free', usage: { fiveHour: { percentUsed: 0, resetsAt: null }, week: { percentUsed: 100, resetsAt: 1797674748597 } } } };
  assert.deepEqual(meItems(me), [{ label: '5h', percentLeft: 100, resetsAt: null }, { label: 'week', percentLeft: 0, resetsAt: '2026-12-19T10:05:48.597Z' }]);
  assert.equal(meItems({ wallet: { usage: { week: { percentUsed: 33.4, resetsAt: null } } } })[0].percentLeft, 67);
  assert.throws(() => meItems({}));
  assert.throws(() => meItems({ wallet: { usage: {} } }));
  assert.equal(omi.email(JSON.stringify({ token: 'tok-abcdWXYZ', email: 'me@x.y' })), 'me@x.y');
  assert.equal(omi.email(JSON.stringify({ token: 'tok-abcdWXYZ' })), 'omi …WXYZ');
  assert.throws(() => omi.email('{}'));
});

test('accounts are listed alphabetically by email, whatever order they were added in', async () => {
  const { sorted } = await import('../src/accounts.js');
  const data = { active: 1, slots: { 1: { number: 1, email: 'zoe@x' }, 2: { number: 2, email: 'Bob@x' }, 3: { number: 3, email: 'alice@x' } } };
  assert.deepEqual(sorted(data).map((s) => s.number), [3, 2, 1]);
});

test('after removing the selected account, the selection stays in place', async () => {
  const { buildRows, keepSelection } = await import('../src/dashboard.js');
  const g = (id, nums) => ({ p: { id }, slots: nums.map((number) => ({ number })) });
  const before = buildRows([g('a', [1]), g('b', [1, 2, 3]), g('c', [1])]);
  const at = (rows, i) => [rows[i].g.p.id, rows[i].s?.number ?? rows[i].kind];
  // remove b#2 (row 4): lands on b#3, now at row 4
  let rows = buildRows([g('a', [1]), g('b', [1, 3]), g('c', [1])]);
  assert.deepEqual(at(rows, keepSelection(rows, before[4], 4)), ['b', 3]);
  // remove b#3 (the last of b, row 5): lands on b#2
  rows = buildRows([g('a', [1]), g('b', [1, 2]), g('c', [1])]);
  assert.deepEqual(at(rows, keepSelection(rows, before[5], 5)), ['b', 2]);
  // remove a's only account: lands on a's "no accounts" row
  rows = buildRows([g('a', []), g('b', [1, 2, 3]), g('c', [1])]);
  assert.deepEqual(at(rows, keepSelection(rows, before[1], 1)), ['a', 'add']);
});

test('agy: the marker file decides which Keychain item is the login (the other is ignored)', () => {
  const marker = agy.files[0];
  const item = (email) => 'go-keyring-base64:' + Buffer.from(JSON.stringify({ id_token_email: email, token: {} })).toString('base64');
  assert.equal(agy.identity({ [marker]: '' }, { 'antigravity-unified': item('u@x.y'), antigravity: item('l@x.y') }), 'u@x.y');
  assert.equal(agy.identity({}, { 'antigravity-unified': item('u@x.y'), antigravity: item('l@x.y') }), 'l@x.y');
  assert.equal(agy.identity({}, { 'antigravity-unified': item('u@x.y') }), null); // unified item without marker: logged out
  assert.equal(agy.identity({ [marker]: '' }, { antigravity: item('l@x.y') }), null); // marker without unified item: logged out
});

import { labelOf as cursorLabel } from '../src/providers/cursor.js';
test('cursor: the config name is used only when it belongs to the token', () => {
  const jwt = (sub) => `x.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.y`;
  assert.equal(cursorLabel({ email: 'a@x.y', authId: 'google-oauth2|user_AAA1' }, jwt('google-oauth2|user_AAA1')), 'a@x.y');
  assert.equal(cursorLabel({ email: 'a@x.y', authId: 'google-oauth2|user_AAA1' }, jwt('google-oauth2|user_BBB2')), 'cursor …BBB2');
  assert.equal(cursorLabel({ email: 'a@x.y' }, jwt('google-oauth2|user_BBB2')), 'a@x.y'); // old configs without authId
});

test('codebuddy: a plan counts what is left this cycle, not over its whole life', () => {
  const free = { Status: 0, CapacityType: 4, CycleEndTime: '2026-12-31 23:59:59', CapacitySize: 100, CapacityRemain: 100, CycleCapacitySize: 100, CycleCapacityRemain: 0 };
  assert.deepEqual(creditItems({ Accounts: [free] }).map((i) => [i.label, i.percentLeft]), [['plan', 0]]);
});

test('clixad: no free turns left on any model means 0% left, whatever credits_left says', () => {
  const w = { balance: 0, free_tier: { daily_credits: 120000, extra_credits: 0, credits_left: 120000, turns_left: { a: 0, b: 0 } } };
  assert.equal(walletItems(w)[0].percentLeft, 0);
  assert.equal(walletItems({ ...w, free_tier: { ...w.free_tier, turns_left: { a: 3, b: 0 } } })[0].percentLeft, 100);
});

import { quotaErrors } from '../src/providers/agy.js';
test('agy: quota refusals saved in its conversation files -> when and until when', () => {
  const rec = '"Date":["Sun, 27 Dec 2026 16:02:55 GMT"],"x":1} {"error":{"code":429,"metadata":{"quotaResetTimeStamp": "2027-01-03T15:53:44Z"}}}';
  assert.deepEqual(quotaErrors(`junk ${rec} more`), [{ at: Date.parse('2026-12-27T16:02:55Z'), resetAt: Date.parse('2027-01-03T15:53:44Z') }]);
  assert.deepEqual(quotaErrors('nothing here'), []);
});
