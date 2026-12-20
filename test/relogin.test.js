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

test('a signed-out (unusable) live login never overwrites the good saved copy', async () => {
  const f = path.join(dir, 'auth2.json');
  const q = { id: 'fake2', name: 'Fake2', files: [f], email: (t) => JSON.parse(t).email, processName: 'no-such-process-aswap',
    usable: (c) => !Buffer.from(c.files[f], 'base64').toString('utf8').includes('"token":""') };
  const put = (email, token) => fs.writeFileSync(f, JSON.stringify({ email, token }));
  put('a@x', 'good-a'); await quiet(() => commands.list(q)); // adopt a@x
  put('b@x', 'good-b'); await quiet(() => commands.list(q)); // adopt b@x (now live)
  await quiet(() => commands.switch(q, 'a@x'));
  put('a@x', ''); // the tool signs a@x out (blanks its token)
  await quiet(() => commands.switch(q, 'b@x')); // switching away must not save the blank login into a@x's slot
  await quiet(() => commands.switch(q, 'a@x'));
  assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).token, 'good-a');
});

test('a switch records from → to for the dashboard arrow; staying put does not', async () => {
  const { readLastSwitch } = await import('../src/store.js');
  const f = path.join(dir, 'auth3.json');
  const q = { id: 'fake3', name: 'Fake3', files: [f], email: (t) => JSON.parse(t).email, processName: 'no-such-process-aswap' };
  const put = (email) => fs.writeFileSync(f, JSON.stringify({ email, token: 't-' + email }));
  put('a@x'); await quiet(() => commands.list(q));
  put('b@x'); await quiet(() => commands.list(q)); // b@x live (slot 2)
  await quiet(() => commands.switch(q, 'a@x'));
  assert.deepEqual((({ from, to }) => ({ from, to }))(readLastSwitch('fake3')), { from: 2, to: 1 });
  await quiet(() => commands.switch(q, 'a@x')); // already on it: the arrow stays as it was
  assert.deepEqual((({ from, to }) => ({ from, to }))(readLastSwitch('fake3')), { from: 2, to: 1 });
});

test('removing the account you are signed in to keeps it removed; adding it again brings it back', async () => {
  const f = path.join(dir, 'auth4.json'), login4 = path.join(dir, 'login4.mjs');
  fs.writeFileSync(login4, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(f)}, JSON.stringify({ email: process.env.LOGIN_AS }));`);
  const q = { id: 'fake4', name: 'Fake4', files: [f], email: (t) => JSON.parse(t).email, loginCmd: [process.execPath, login4], processName: 'no-such-process-aswap' };
  const { load } = await import('../src/store.js');
  const emails = () => Object.values(load('fake4').slots).map((s) => s.email).sort();
  fs.writeFileSync(f, JSON.stringify({ email: 'a@x' })); await quiet(() => commands.list(q));
  fs.writeFileSync(f, JSON.stringify({ email: 'b@x' })); await quiet(() => commands.list(q)); // b@x live
  await quiet(() => commands.remove(q, 'b@x'));
  await quiet(() => commands.list(q)); // a dashboard reload: must not re-adopt b@x
  assert.deepEqual(emails(), ['a@x']);
  process.env.LOGIN_AS = 'b@x'; await quiet(() => commands.add(q)); // the user adds it back on purpose
  assert.deepEqual(emails(), ['a@x', 'b@x']);
});

test('remove both accounts, then add one: only the new one is saved', async () => {
  const f = path.join(dir, 'auth5.json'), login5 = path.join(dir, 'login5.mjs');
  fs.writeFileSync(login5, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(f)}, JSON.stringify({ email: process.env.LOGIN_AS }));`);
  const q = { id: 'fake5', name: 'Fake5', files: [f], email: (t) => JSON.parse(t).email, loginCmd: [process.execPath, login5], processName: 'no-such-process-aswap' };
  const { load } = await import('../src/store.js');
  const emails = () => Object.values(load('fake5').slots).map((s) => s.email).sort();
  fs.writeFileSync(f, JSON.stringify({ email: 'a@x' })); await quiet(() => commands.list(q));
  fs.writeFileSync(f, JSON.stringify({ email: 'b@x' })); await quiet(() => commands.list(q)); // b@x live
  await quiet(() => commands.remove(q, 'a@x'));
  await quiet(() => commands.remove(q, 'b@x'));
  assert.deepEqual(emails(), []);
  process.env.LOGIN_AS = 'c@x'; await quiet(() => commands.add(q)); // adding saves the current login first: not the removed b@x
  assert.deepEqual(emails(), ['c@x']);
});
