import test from 'node:test';
import assert from 'node:assert/strict';
import vibe, { refreshTokens } from '../src/providers/vibe.js';

const A = 'cli-oidc:v1:tokens';
const jwt = (o) => `h.${Buffer.from(JSON.stringify(o)).toString('base64url')}.s`;
const blob = (exp, extra = {}) => JSON.stringify({ version: 1, issuer: 'https://iss.test', client_id: 'cid', audience: 'aud', subject: 's', access_token: 'at0', refresh_token: 'rt0', id_token: jwt({ email: 'a@x.com', exp }), expires_at: 1, id_token_expires_at: exp, tenant: { selection: '', organization_id: 'org', workspace_id: 'ws' }, ...extra });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

test('vibe refresh: form request, same blob shape, tenant kept, rotated tokens', async () => {
  const calls = [], newExp = 4102444800;
  const fetchFn = async (url, init) => { calls.push({ url, init }); return url.endsWith('openid-configuration') ? json({ token_endpoint: 'https://iss.test/oauth2/token' }) : json({ access_token: 'at1', refresh_token: 'rt1', id_token: jwt({ exp: newExp }), expires_in: 3600 }); };
  const out = JSON.parse(await refreshTokens(blob(1), { fetchFn, now: 1e6 }));
  assert.equal(calls[1].url, 'https://iss.test/oauth2/token');
  assert.equal(calls[1].init.body, 'grant_type=refresh_token&refresh_token=rt0&client_id=cid');
  assert.equal(out.refresh_token, 'rt1'); assert.equal(out.access_token, 'at1');
  assert.equal(out.id_token_expires_at, newExp); assert.equal(out.expires_at, 1000 + 3600);
  assert.equal(out.tenant.workspace_id, 'ws'); assert.equal(out.client_id, 'cid');
});

test('vibe refresh: invalid_grant means sign in again', async () => {
  const fetchFn = async (url) => (url.endsWith('openid-configuration') ? json({ token_endpoint: 'https://iss.test/t' }) : json({ error: 'invalid_grant' }, 400));
  await assert.rejects(refreshTokens(blob(1), { fetchFn }), /sign in again/);
});

test('vibe usage: persists rotated tokens before calling budget; skips live account while running', async () => {
  const order = [], real = globalThis.fetch, exp = 4102444800;
  globalThis.fetch = async (url) => {
    if (url.endsWith('openid-configuration')) return json({ token_endpoint: 'https://iss.test/t' });
    if (url === 'https://iss.test/t') { order.push('refresh'); return json({ access_token: 'at1', refresh_token: 'rt1', id_token: jwt({ exp }), expires_in: 3600 }); }
    order.push('usage'); return json({ vibe_budget: { usage_percentage: 10, reset_at: 'R' } });
  };
  try {
    const cred = { email: 'a@x.com', secrets: { [A]: blob(1) }, files: {}, raw: {} };
    const ctx = { persist: (c) => { order.push('persist'); assert.equal(JSON.parse(c.secrets[A]).refresh_token, 'rt1'); }, critical: (p) => p, running: () => false, signal: undefined };
    const items = await vibe.usage.call({ read: () => null }, cred, ctx);
    assert.deepEqual(order, ['refresh', 'persist', 'usage']);
    assert.equal(items[0].percentLeft, 90);
    await assert.rejects(vibe.usage.call({ read: () => ({ email: 'a@x.com' }) }, cred, { ...ctx, running: () => true }), /Vibe refreshes it/);
  } finally { globalThis.fetch = real; }
});

test('vibe usable: empty or broken blobs are not savable', () => {
  assert.equal(vibe.usable({ secrets: { [A]: blob(1) } }), true);
  assert.equal(vibe.usable({ secrets: { [A]: '{}' } }), false);
  assert.equal(vibe.usable({ secrets: { [A]: 'junk' } }), false);
  assert.equal(vibe.usable({ secrets: {} }), false);
  assert.equal(vibe.usable({ secrets: { MISTRAL_API_KEY: 'abcdefgh' } }), true);
});
