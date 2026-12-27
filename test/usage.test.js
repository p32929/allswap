import test from 'node:test';
import assert from 'node:assert/strict';
import { formatItems, formatEntry, resetIn, merge, STALE_MS } from '../src/usage.js';
import { quotaItems } from '../src/providers/agy.js';
import codex, { usageItems as codexItems } from '../src/providers/codex.js';
import { usageItems as copilotItems } from '../src/providers/copilot.js';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const iso = (ms) => new Date(NOW + ms).toISOString();

test('resetIn buckets', () => {
  assert.equal(resetIn(iso(3 * 86400e3), NOW), '3d');
  assert.equal(resetIn(iso(5 * 3600e3), NOW), '5h');
  assert.equal(resetIn(iso(25 * 60e3), NOW), '25m');
  assert.equal(resetIn(iso(-1000), NOW), null);
});

test('formatItems shows the most limiting reset', () => {
  const items = [{ label: '5h', percentLeft: 72, resetsAt: iso(3600e3 * 2) }, { label: 'week', percentLeft: 40, resetsAt: iso(3 * 86400e3) }];
  assert.equal(formatItems(items, NOW), '5h: 72% left · week: 40% left (resets 3d)');
});

test('formatEntry: pending, cached-old, error, n/a', () => {
  assert.equal(formatEntry(undefined, true, NOW), 'checking usage…');
  const fresh = { at: NOW - 1000, items: [{ label: 'week', percentLeft: 9, resetsAt: null }] };
  assert.equal(formatEntry(fresh, false, NOW), 'week: 9% left');
  assert.match(formatEntry({ ...fresh, at: NOW - STALE_MS - 60000 }, true, NOW), /\(old, 6m ago\) ⟳$/);
  assert.equal(formatEntry({ at: NOW, error: 'timed out' }, false, NOW), 'usage: ? (timed out)');
  assert.equal(formatEntry({ at: NOW, error: 'n/a (private)' }, false, NOW), 'usage: n/a (private)');
});

test('merge keeps the last good items on failure', () => {
  const good = merge(undefined, { items: [{ label: 'x', percentLeft: 1 }] }, 100);
  const bad = merge(good, { error: 'boom' }, 200);
  assert.deepEqual(bad.items, good.items);
  assert.equal(bad.at, 100);
  assert.equal(formatEntry(bad, false, 100).includes('(old'), true);
});

test('provider parsers', () => {
  assert.deepEqual(quotaItems({ groups: [{ buckets: [{ window: 'weekly', remainingFraction: 0, resetTime: 'T' }] }] }), [{ label: 'week', percentLeft: 0, resetsAt: 'T' }]);
  assert.deepEqual(quotaItems({ groups: [{ buckets: [{ remainingFraction: 1 }, { remainingFraction: 0.5 }] }] }), [{ label: 'quota', percentLeft: 50, resetsAt: null }]);
  const c = codexItems({ rate_limit: { primary_window: { used_percent: 28, limit_window_seconds: 18000, reset_at: 1 }, secondary_window: { used_percent: 60.4, limit_window_seconds: 604800, reset_at: 2 } } });
  assert.deepEqual(c.map((i) => [i.label, i.percentLeft]), [['5h', 72], ['week', 40]]);
  const g = copilotItems({ quota_reset_date: '2027-01-01', quota_snapshots: { chat: { entitlement: 200, percent_remaining: 10 }, completions: { unlimited: true, entitlement: 0 } } });
  assert.deepEqual(g, [{ label: 'chat', percentLeft: 10, resetsAt: '2027-01-01' }]);
});

test('codex refresh: rotated tokens are persisted before the usage call', async () => {
  const jwt = (exp) => `h.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.s`;
  const auth = { tokens: { access_token: jwt(1), refresh_token: 'old-rt', account_id: 'acct', oauth_provenance: { client_id: 'cid' } } };
  const cred = { email: 'a@b.c', secrets: {}, files: { [codex.files[0]]: Buffer.from(JSON.stringify(auth)).toString('base64') } };
  const order = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    order.push(String(url).includes('oauth/token') ? 'refresh' : 'usage');
    return String(url).includes('oauth/token')
      ? Response.json({ access_token: jwt(9999999999), refresh_token: 'new-rt' })
      : Response.json({ rate_limit: { primary_window: { used_percent: 10, limit_window_seconds: 18000 } } });
  };
  try {
    let saved;
    const items = await codex.usage(cred, { signal: undefined, running: () => false, critical: (p) => p, persist: (c) => { order.push('persist'); saved = JSON.parse(Buffer.from(Object.values(c.files)[0], 'base64')); } });
    assert.deepEqual(order, ['refresh', 'persist', 'usage']);
    assert.equal(saved.tokens.refresh_token, 'new-rt');
    assert.equal(items[0].percentLeft, 90);
    await assert.rejects(codex.usage(cred, { running: () => true, critical: (p) => p, persist() {} }), /close codex/);
  } finally { globalThis.fetch = realFetch; }
});

import { cachedUsage } from '../src/providers/copilot.js';
test('copilot cache: skips // header, matches login case-insensitively, uses retrievedAt', () => {
  const snap = (pct) => ({ chat: { entitlement: 200, percent_remaining: pct }, completions: { unlimited: true }, premium_interactions: { entitlement: 0, percent_remaining: 0 } });
  const file = '// Disposable cache\n// Managed automatically.\n' + JSON.stringify({ copilotUserCache: {
    'v1:a': { retrievedAt: '2026-12-18T10:00:00.000Z', response: { login: 'Fake-User', quota_snapshots: snap(10), quota_reset_date_utc: '2027-01-01T00:00:00.000Z' } },
    'v1:b': { retrievedAt: '2026-12-18T12:00:00.000Z', response: { login: 'fake-user', quota_snapshots: snap(55) } },
    'v1:c': { retrievedAt: '2026-12-18T12:00:00.000Z', response: { login: 'other', quota_snapshots: snap(1) } },
  } });
  const hit = cachedUsage(file, 'FAKE-user');
  assert.equal(hit.at, Date.parse('2026-12-18T12:00:00.000Z')); // newest entry wins
  assert.deepEqual(hit.items, [{ label: 'chat', percentLeft: 55, resetsAt: null }]); // unlimited / zero-entitlement skipped
  assert.equal(cachedUsage(file, 'nobody'), null);
});

test('merge uses the provider-supplied timestamp', () => {
  assert.equal(merge(undefined, { items: [], at: 42 }, 1000).at, 42);
  assert.equal(merge(undefined, { items: [] }, 1000).at, 1000);
});

import neuron, { accountItems as neuronItems, decode as neuronDecode } from '../src/providers/neuron.js';
test('neuron: label from plain or hex login JSON, account items', () => {
  const json = JSON.stringify({ version: 1, token: 'fake-token-0001', email: 'a@example.invalid' }, null, 2);
  assert.equal(neuron.identity({}, { 'zero-x': json }), 'a@example.invalid');
  assert.equal(neuron.identity({}, { 'zero-x': Buffer.from(json).toString('hex') }), 'a@example.invalid');
  assert.equal(neuronDecode(Buffer.from(json).toString('hex')), json);
  assert.equal(neuron.identity({}, {}), null);
  const items = neuronItems({
    limits: { daily_requests: 100, daily_tokens: 5000000, window_tokens: 3000000 },
    usage_today: { requests: 92, tokens: 1250000, resets_at: '2026-12-19T00:00:00.000Z' },
    usage_window: { tokens: 0, limit_tokens: 3000000, remaining_tokens: 750000, resets_at: null },
  });
  assert.deepEqual(items.map((i) => [i.label, i.percentLeft]), [['req', 8], ['tokens', 75], ['5h', 25]]);
  assert.throws(() => neuronItems({}), /unexpected/);
});

import kiro, { creditItems as kiroItems, tokenRow as kiroToken, labelOf as kiroLabel } from '../src/providers/kiro.js';
test('kiro: token row, labels, credit items', () => {
  const social = JSON.stringify({ access_token: 'fake-a', refresh_token: 'fake-r', expires_at: '2026-12-18T17:35:19Z', provider: 'google' });
  const rows = { 'kirocli:social:token': social };
  assert.equal(kiroToken(rows)[0], 'kirocli:social:token');
  assert.equal(kiroToken({}), null);
  assert.equal(kiroLabel({ rows, email: 'a@example.invalid' }), 'a@example.invalid');
  assert.match(kiroLabel({ rows, email: null }), /^kiro google …[0-9a-f]{4}$/);
  assert.equal(kiro.identity({}), null);
  const u = { nextDateReset: 1798761600, usageBreakdownList: [{ resourceType: 'CREDIT', currentUsageWithPrecision: 13.24, usageLimitWithPrecision: 50,
    freeTrialInfo: { freeTrialStatus: 'ACTIVE', currentUsageWithPrecision: 100, usageLimitWithPrecision: 500, freeTrialExpiry: 1798000000 } }] };
  assert.deepEqual(kiroItems(u).map((i) => [i.label, i.percentLeft, i.note]), [['credits', 74, '13.24/50 used'], ['bonus', 80, '100/500 used']]);
  assert.equal(kiroItems(u)[0].resetsAt, '2027-01-01T00:00:00.000Z');
  assert.throws(() => kiroItems({ usageBreakdownList: [] }), /unexpected/);
});

import cursor, { periodItems as cursorItems, labelOf as cursorLabel } from '../src/providers/cursor.js';
test('cursor: labels and period usage items', () => {
  const jwt = `h.${Buffer.from(JSON.stringify({ sub: 'google-oauth2|user_ABCD1234' })).toString('base64url')}.s`;
  assert.equal(cursorLabel({ email: 'a@example.invalid' }, jwt), 'a@example.invalid');
  assert.equal(cursorLabel(null, jwt), 'cursor …1234');
  assert.equal(cursor.identity({}, {}), null);
  assert.equal(cursor.identity({}, { access: jwt }), 'cursor …1234');
  const items = cursorItems({ billingCycleEnd: '1799920518093', planUsage: { totalPercentUsed: 62, autoPercentUsed: 100, apiPercentUsed: 0.4 } });
  assert.deepEqual(items.map((i) => [i.label, i.percentLeft]), [['total', 38], ['auto', 0], ['api', 100]]);
  assert.equal(items[0].resetsAt, new Date(1799920518093).toISOString());
  assert.throws(() => cursorItems({}), /unexpected/);
});

import ob1, { statusItems as ob1Items, labelOf as ob1Label, pageEmail as ob1PageEmail } from '../src/providers/ob1.js';
test('ob1: labels and billing status items (cap, and peak fallback)', () => {
  const jwt = (e) => `h.${Buffer.from(JSON.stringify(e)).toString('base64url')}.s`;
  assert.equal(ob1Label(JSON.stringify({ token: jwt({ email: 'a@example.invalid' }) })), 'a@example.invalid');
  assert.equal(ob1Label(JSON.stringify({ token: 'opaque-token-ab12' })), 'ob1 …ab12');
  assert.throws(() => ob1Label('{}'), /no token/);
  assert.throws(() => ob1.email('not json'));
  const real = ob1Items({ plan: 'pro', credits_remaining: 15, credits_per_month: 20, month: { cap: 20, used: 5 } }, undefined);
  assert.deepEqual([real.items[0].percentLeft, real.items[0].note], [75, '$5.00/$20.00 used']);
  const fb = ob1Items({ plan: 'payg', credits_remaining: 2.5 }, 10);
  assert.deepEqual([fb.items[0].percentLeft, fb.peak], [25, 10]);
  const free = ob1Items({ plan: 'free', credits_remaining: 0, credits_per_month: 0, period_start: 0, month: { cap: 0, used: 0 } }, undefined); // real free-plan shape
  assert.deepEqual([free.items[0].percentLeft, free.items[0].note], [0, 'free plan']);
  assert.equal(ob1PageEmail('<div class="av-menu">\n <div class="em">a@example.invalid</div>\n</div>'), 'a@example.invalid');
  assert.equal(ob1PageEmail('<input placeholder="you@example.com">'), null);
  assert.throws(() => ob1Items(null), /unexpected/);
});

test('codex maps every reported limit; agy keeps per-model groups apart', () => {
  const u = { rate_limit: { primary_window: { used_percent: 30, limit_window_seconds: 18000 }, secondary_window: { used_percent: 60, limit_window_seconds: 604800 } },
    code_review_rate_limit: { primary_window: { used_percent: 10, limit_window_seconds: 604800 } },
    additional_rate_limits: [{ limit_name: 'model_x', rate_limit: { primary_window: { used_percent: 5, limit_window_seconds: 18000 } } }] };
  assert.deepEqual(codexItems(u).map((i) => [i.label, i.percentLeft]), [['5h', 70], ['week', 40], ['review week', 90], ['model x 5h', 95]]);
  assert.equal(codexItems({ rate_limit: { primary_window: { used_percent: 100, limit_window_seconds: 2592000 } } })[0].label, 'month');
  const g = quotaItems({ groups: [{ displayName: 'Gemini Models', buckets: [{ window: 'weekly', remainingFraction: 0.4 }] }, { displayName: 'Claude Models', buckets: [{ window: 'weekly', remainingFraction: 0.9 }] }] });
  assert.deepEqual(g.map((i) => i.label), ['gemini week', 'claude week']);
});

test('withLock: two processes never run the same account at once, and the second sees the first one\'s result', async () => {
  const { withLock } = await import('../src/usage.js');
  const os = await import('node:os'); const fs = await import('node:fs'); const path = await import('node:path');
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aswap-lock-')), 'slot', '.usage.lock');
  let token = 'rt-0', inside = 0, maxInside = 0;
  const refresh = () => withLock(dir, async () => { // read the saved token only once the lock is held
    inside++; maxInside = Math.max(maxInside, inside);
    const used = token; await new Promise((r) => setTimeout(r, 50)); token = `rt-${Number(used.slice(3)) + 1}`;
    inside--; return used;
  });
  const used = await Promise.all([refresh(), refresh(), refresh()]);
  assert.equal(maxInside, 1);
  assert.deepEqual(used.sort(), ['rt-0', 'rt-1', 'rt-2']); // every refresh token spent exactly once
  assert.equal(fs.existsSync(dir), false);
});
