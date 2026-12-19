import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A fake file-based tool: the login is one JSON file; "logging in" writes the email given in LOGIN_AS.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aswap-relogin-'));
process.env.ASWAP_HOME = path.join(dir, 'home');
process.env.ASWAP_SECRET_STORE = 'file';
const auth = path.join(dir, 'auth.json');
const loginScript = path.join(dir, 'login.mjs');
fs.writeFileSync(loginScript, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(auth)}, JSON.stringify({ email: process.env.LOGIN_AS, token: 'fresh-' + process.env.LOGIN_AS }));`);
const p = { id: 'fake', name: 'Fake', files: [auth], email: (t) => JSON.parse(t).email, loginCmd: [process.execPath, loginScript], processName: 'no-such-process-aswap' };
const { commands, readLive } = await import('../src/cli.js');
const { load } = await import('../src/store.js');
const quiet = async (fn) => { const l = console.log, w = console.warn; console.log = console.warn = () => {}; try { return await fn(); } finally { console.log = l; console.warn = w; } };
const login = (email) => fs.writeFileSync(auth, JSON.stringify({ email, token: 'old-' + email }));
const token = () => JSON.parse(fs.readFileSync(auth, 'utf8')).token;

test('relogin: same account only; the live account stays live', async () => {
  // two saved accounts, a@x live
  login('b@x'); process.env.LOGIN_AS = 'b@x'; await quiet(() => commands.add(p));
  login('a@x'); process.env.LOGIN_AS = 'a@x'; await quiet(() => commands.add(p));
  assert.equal(readLive(p).email, 'a@x');

  // signing in again to b@x (not live): b's slot gets the new login, a@x stays live
  process.env.LOGIN_AS = 'b@x';
  await quiet(() => commands.relogin(p, 'b@x'));
  assert.equal(readLive(p).email, 'a@x');
  assert.equal(token(), 'fresh-a@x'); // a@x's live login is what it was before
  await quiet(() => commands.switch(p, 'b@x'));
  assert.equal(token(), 'fresh-b@x'); // the slot holds the new login

  // signing in as someone else: refused, previous login restored
  const before = fs.readFileSync(auth, 'utf8');
  process.env.LOGIN_AS = 'c@x';
  await assert.rejects(quiet(() => commands.relogin(p, 'a@x')), /not a@x/);
  assert.equal(fs.readFileSync(auth, 'utf8'), before);
  assert.equal(Object.keys(load('fake').slots).length, 2); // no account was added

  // signing in again to the live account: the new login stays live
  process.env.LOGIN_AS = 'b@x';
  await quiet(() => commands.relogin(p, 'b@x'));
  assert.equal(readLive(p).email, 'b@x');
  assert.equal(token(), 'fresh-b@x');
});

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('dead logins are recognised (only those need signing in again)', async () => {
  const { deadLogin } = await import('../src/dashboard.js');
  for (const e of ['login rejected, sign in again', 'HTTP 401 from usage', 'login expired, sign in again']) assert.ok(deadLogin(e), e);
  for (const e of ['timed out', 'sign-in token expired (open vibe once)', 'token expired; Claude Code refreshes it when you use it', undefined]) assert.ok(!deadLogin(e), String(e));
});
