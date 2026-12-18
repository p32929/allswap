import test from 'node:test';
import assert from 'node:assert/strict';
import { usageItems, planLabel, emailOf, oauthOf, spliceOauthAccount, refreshCreds, verifyOwner } from '../src/providers/claude.js';
import claude from '../src/providers/claude.js';

const o = { accessToken: 'AT', refreshToken: 'RT', expiresAt: 1, rateLimitTier: 'default_claude_max_5x', subscriptionType: 'max' };

test('usageItems: utilization -> percent left, 5h/week/scoped, plan note', () => {
  const items = usageItems({
    five_hour: { utilization: 12.4, resets_at: '2026-12-18T20:00:00+00:00' },
    seven_day: { utilization: 40, resets_at: '2026-12-24T02:00:00+00:00' },
    limits: [{ scope: { model: { display_name: 'Fable' } }, percent: 5, resets_at: '2026-12-24T02:00:00+00:00' }, { percent: 9 }],
  }, o);
  assert.deepEqual(items, [
    { label: '5h', percentLeft: 88, resetsAt: '2026-12-18T20:00:00+00:00', note: 'Max 5x' },
    { label: 'week', percentLeft: 60, resetsAt: '2026-12-24T02:00:00+00:00' },
    { label: 'fable', percentLeft: 95, resetsAt: '2026-12-24T02:00:00+00:00' },
  ]);
  assert.deepEqual(usageItems({ five_hour: null, seven_day: { utilization: null } }, o), []); // absent / null windows are skipped
  assert.equal(usageItems({ seven_day: { utilization: 130 } }, {})[0].percentLeft, 0);
});

test('planLabel', () => {
  assert.equal(planLabel(o), 'Max 5x');
  assert.equal(planLabel({ subscriptionType: 'pro' }), 'Pro');
  assert.equal(planLabel({}), null);
});

test('identity and credential parsing', () => {
  assert.equal(claude.identity({ oauthAccount: '{"emailAddress":"alice@example.com"}' }), 'alice@example.com');
  assert.equal(claude.identity({}), null);
  assert.equal(emailOf('garbage'), null);
  assert.equal(oauthOf('{"claudeAiOauth":{"accessToken":"x"}}').accessToken, 'x');
  assert.equal(oauthOf('nope'), null);
});

test('spliceOauthAccount replaces only oauthAccount and keeps the layout', () => {
  const text = '{\n  "numStartups": 5,\n  "oauthAccount": {\n    "emailAddress": "a@example.com"\n  },\n  "theme": "dark"\n}';
  const out = spliceOauthAccount(text, '{"emailAddress":"b@example.com","accountUuid":"u"}');
  assert.deepEqual(JSON.parse(out), { numStartups: 5, oauthAccount: { emailAddress: 'b@example.com', accountUuid: 'u' }, theme: 'dark' });
  assert.equal(Object.keys(JSON.parse(out)).join(), 'numStartups,oauthAccount,theme'); // key order kept
  assert.ok(!out.endsWith('\n'));                       // no trailing newline added
  assert.ok(out.includes('\n  "numStartups"'));         // 2-space indent kept
  assert.ok(!('oauthAccount' in JSON.parse(spliceOauthAccount(text, undefined))));
  assert.equal(spliceOauthAccount('{"a":1}', '{"emailAddress":"x"}'), '{"a":1,"oauthAccount":{"emailAddress":"x"}}'); // compact stays compact
});

test('refreshCreds: rotates both tokens, expiry from expires_in; failures are short messages', async () => {
  const ok = async (url, init) => {
    assert.equal(url, 'https://platform.claude.com/v1/oauth/token');
    assert.deepEqual(JSON.parse(init.body), { grant_type: 'refresh_token', refresh_token: 'RT', client_id: '9d1c250a-e61b-44d9-88ed-5944d1962f5e' });
    return { ok: true, json: async () => ({ access_token: 'AT2', refresh_token: 'RT2', expires_in: 3600, scope: 'user:profile user:inference' }) };
  };
  const out = JSON.parse(await refreshCreds(JSON.stringify({ claudeAiOauth: { ...o }, other: 1 }), { fetchFn: ok, now: 1000 }));
  assert.deepEqual([out.claudeAiOauth.accessToken, out.claudeAiOauth.refreshToken, out.claudeAiOauth.expiresAt, out.other], ['AT2', 'RT2', 3601000, 1]);
  assert.deepEqual(out.claudeAiOauth.scopes, ['user:profile', 'user:inference']);
  await assert.rejects(refreshCreds(JSON.stringify({ claudeAiOauth: o }), { fetchFn: async () => ({ ok: false, status: 400 }) }), /sign in again/);
  await assert.rejects(refreshCreds(JSON.stringify({ claudeAiOauth: o }), { fetchFn: async () => ({ ok: false, status: 503 }) }), /HTTP 503/);
});

test('verifyOwner: only a definite mismatch refuses', async () => {
  const prof = (uuid) => async () => ({ ok: true, json: async () => ({ account: { uuid } }) });
  await verifyOwner('t', { accountUuid: 'u1' }, prof('u1'));
  await assert.rejects(verifyOwner('t', { accountUuid: 'u1' }, prof('u2')), /different account/);
  await verifyOwner('t', { accountUuid: 'u1' }, async () => { throw new Error('offline'); });
  await verifyOwner('t', { accountUuid: 'u1' }, async () => ({ ok: false, status: 500 }));
});
