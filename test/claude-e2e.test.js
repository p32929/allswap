// Claude Code end to end on the runner's own OS, with FAKE logins in the places Claude Code keeps them
// (HOME / USERPROFILE / CLAUDE_CONFIG_DIR point at a temp dir; the Keychain is never touched).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aswap-claude-'));
const home = path.join(tmp, 'home'), cfgDir = path.join(home, '.claude'), bin = path.join(tmp, 'bin');
for (const d of [home, cfgDir, bin]) fs.mkdirSync(d, { recursive: true });
Object.assign(process.env, { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: cfgDir, ASWAP_HOME: path.join(tmp, 'aswap'), ASWAP_CLAUDE_STORE: 'file', ASWAP_SECRET_STORE: 'file', XDG_DATA_HOME: path.join(home, '.local', 'share') });
process.env.PATH = bin + path.delimiter + process.env.PATH;

const { commands, providers, readLive, adopt, usageCtx } = await import('../src/cli.js');
const p = providers.claude;

const creds = (name, extra = {}) => JSON.stringify({ claudeAiOauth: { accessToken: `at-${name}`, refreshToken: `rt-${name}`, expiresAt: 4102444800000, scopes: ['user:inference'], subscriptionType: 'max', rateLimitTier: 'default_claude_max_5x', ...extra } });
const account = (name) => ({ accountUuid: `uuid-${name}`, emailAddress: `${name}@example.com`, organizationUuid: `org-${name}`, organizationName: `${name} org` });
const credPath = path.join(cfgDir, '.credentials.json'), cfgPath = path.join(cfgDir, '.claude.json');
const original = JSON.stringify({ numStartups: 7, theme: 'dark', oauthAccount: account('alice'), projects: { '/x': { allowedTools: [] } }, tail: true }, null, 2);
fs.writeFileSync(credPath, creds('alice'), { mode: 0o600 });
fs.writeFileSync(cfgPath, original, { mode: 0o600 });

// a fake `claude auth login` that writes a second login the way Claude Code does
const fake = `const fs=require('fs'),path=require('path');const d=process.env.CLAUDE_CONFIG_DIR;
fs.writeFileSync(path.join(d,'.claude.json'),JSON.stringify({oauthAccount:${JSON.stringify(account('bob'))}}));
fs.writeFileSync(path.join(d,'.credentials.json'),${JSON.stringify(creds('bob'))});`;
fs.writeFileSync(path.join(bin, 'fake-claude.js'), fake);
if (process.platform === 'win32') fs.writeFileSync(path.join(bin, 'claude.cmd'), `@echo off\r\nnode "%~dp0fake-claude.js" %*\r\n`);
else { fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec node "${path.join(bin, 'fake-claude.js')}" "$@"\n`); fs.chmodSync(path.join(bin, 'claude'), 0o755); }

async function run(cmd, arg) { // capture console output
  const said = [], saved = { log: console.log, warn: console.warn };
  console.log = console.warn = (...a) => said.push(a.join(' '));
  try { await commands[cmd](p, arg); } finally { Object.assign(console, saved); }
  return said.join('\n');
}
const liveCreds = () => fs.readFileSync(credPath, 'utf8');
const noLocks = () => assert.deepEqual(fs.readdirSync(cfgDir).filter((n) => n.endsWith('.lock')).concat(fs.readdirSync(home).filter((n) => n.endsWith('.lock'))), []);

test('live identity comes from oauthAccount; the live login is adopted into slot 1', () => {
  assert.equal(readLive(p).email, 'alice@example.com');
  assert.equal(adopt(p), true);
  assert.match(fs.readFileSync(path.join(process.env.ASWAP_HOME, 'claude', 'accounts.json'), 'utf8'), /alice@example.com/);
});

test('add signs in inside a scratch profile and leaves the live login untouched', async () => {
  const before = [liveCreds(), fs.readFileSync(cfgPath, 'utf8')];
  assert.match(await run('add'), /Added bob@example.com/);
  assert.deepEqual([liveCreds(), fs.readFileSync(cfgPath, 'utf8')], before);
  assert.equal(fs.existsSync(path.join(process.env.ASWAP_HOME, 'claude', 'signin')), false); // scratch removed
  const list = await run('list');
  assert.match(list, /\* 1  alice@example.com/);
  assert.match(list, /  2  bob@example.com/);
});

test('switch round trip: credentials and oauthAccount swap, everything else byte-identical, locks released', async () => {
  assert.match(await run('switch', '2'), /Switched to slot 2: bob@example.com/);
  assert.equal(liveCreds(), creds('bob'));
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  assert.equal(cfg.oauthAccount.emailAddress, 'bob@example.com');
  assert.deepEqual([cfg.numStartups, cfg.theme, cfg.tail, Object.keys(cfg).join()], [7, 'dark', true, 'numStartups,theme,oauthAccount,projects,tail']);
  assert.equal(readLive(p).email, 'bob@example.com');
  noLocks();
  assert.match(await run('switch', 'alice@example.com'), /Switched to slot 1/);
  assert.equal(liveCreds(), creds('alice'));
  assert.equal(fs.readFileSync(cfgPath, 'utf8'), original); // byte-identical restore
  assert.match(await run('status'), /slot backup matches live login/);
  noLocks();
});

test('a stale Claude Code lock is taken over', async () => {
  const lock = path.join(cfgDir, '.oauth_refresh.lock');
  fs.mkdirSync(lock);
  const old = new Date(Date.now() - 120e3);
  fs.utimesSync(lock, old, old);
  await run('switch', '2');             // stale (older than 60s): taken over
  assert.equal(readLive(p).email, 'bob@example.com');
  await run('switch', '1');
  noLocks();
});

test('remove forgets the slot; the live login is untouched', async () => {
  assert.match(await run('remove', '2'), /Removed slot 2/);
  assert.equal(readLive(p).email, 'alice@example.com');
  assert.doesNotMatch(await run('list'), /bob@/);
});

test('one-time import of claude-swap accounts (.enc files) skips the live account; unreadable ones are skipped with a note', async () => {
  const root = path.join(home, '.claude-swap-backup');
  fs.mkdirSync(path.join(root, 'credentials'), { recursive: true });
  fs.writeFileSync(path.join(root, 'sequence.json'), JSON.stringify({ sequence: [1, 2, 3], accounts: {
    1: { email: 'alice@example.com', uuid: 'uuid-alice' }, 2: { email: 'carol@example.com', uuid: 'uuid-carol', organizationUuid: 'o', organizationName: 'c org' }, 3: { email: 'dave@example.com', uuid: 'uuid-dave' } } }));
  fs.writeFileSync(path.join(root, 'credentials', '.creds-2-carol@example.com.enc'), Buffer.from(creds('carol')).toString('base64'));
  adopt(p);
  const list = await run('list');
  assert.match(list, /carol@example.com/);
  assert.doesNotMatch(list, /dave@/);
  assert.match(await run('status'), /import: account 3: no usable saved login found; skipped/);
  assert.equal((await run('list')).match(/alice@/g).length, 1);
});

test('usage: expired live token is not refreshed while Claude runs; a saved account is; rotated tokens are saved first', async () => {
  const realFetch = globalThis.fetch, calls = [];
  globalThis.fetch = async (url) => {
    calls.push(url);
    if (String(url).includes('/oauth/token')) return { ok: true, json: async () => ({ access_token: 'at-new', refresh_token: 'rt-new', expires_in: 3600 }) };
    return { ok: true, json: async () => ({ five_hour: { utilization: 10, resets_at: null }, seven_day: { utilization: 20, resets_at: null } }) };
  };
  try {
    // live account (alice) with an expired token, Claude running
    fs.writeFileSync(credPath, creds('alice', { expiresAt: 1 }));
    const ctx = { signal: undefined, persist: () => { throw new Error('must not persist'); }, critical: (x) => x, running: () => true };
    await assert.rejects(p.usage(readLive(p), ctx), /Claude Code refreshes it/);
    assert.equal(calls.length, 0);
    // saved account (carol), Claude running: refreshed, saved before the usage call
    const saved = []; const slotCred = { email: 'carol@example.com', secrets: { credentials: creds('carol', { expiresAt: 1 }) }, files: {} };
    const items = await p.usage(slotCred, { ...ctx, persist: (c) => saved.push([calls.length, JSON.parse(c.secrets.credentials).claudeAiOauth.refreshToken]) });
    assert.deepEqual(saved, [[1, 'rt-new']]);                         // persisted after the token call, before the usage call
    assert.deepEqual(items.map((i) => [i.label, i.percentLeft]), [['5h', 90], ['week', 80]]);
    assert.ok(calls.slice(1).some((u) => String(u).endsWith('/api/oauth/usage'))); // usage is called after the token refresh (the profile call for the plan name runs alongside)
  } finally { globalThis.fetch = realFetch; fs.writeFileSync(credPath, creds('alice')); }
});
