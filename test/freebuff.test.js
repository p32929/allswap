import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// A fake home: Freebuff's file and aswap's store live there; the Keychain item for that file path doesn't exist.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aswap-fb-'));
Object.assign(process.env, { HOME: home, ASWAP_HOME: path.join(home, '.aswap'), ASWAP_SECRET_STORE: 'file' });
const { default: fb } = await import('../src/providers/freebuff.js');
const CREDS = path.join(home, '.config', 'manicode', 'credentials.json');
const inKeychain = () => spawnSync('/usr/bin/security', ['find-generic-password', '-s', 'freebuff-cli', '-a', CREDS]).status === 0;
const cred = (email, token) => ({ email, secrets: { token }, files: { profile: JSON.stringify({ id: 'x', email, tokenStore: 'keychain' }) } });

test('freebuff switch writes the token to its file, never the Keychain; reads need no Keychain', { skip: process.platform !== 'darwin' }, () => {
  fs.mkdirSync(path.dirname(CREDS), { recursive: true });
  fs.writeFileSync(CREDS, JSON.stringify({ other: { keep: 1 } }));
  fb.write(cred('a@x.y', 'TOKEN-A'));
  const file = JSON.parse(fs.readFileSync(CREDS, 'utf8'));
  assert.equal(file.default.authToken, 'TOKEN-A');
  assert.equal(file.default.tokenStore, undefined);
  assert.deepEqual(file.other, { keep: 1 });
  assert.equal(inKeychain(), false);
  assert.equal(fb.read().secrets.token, 'TOKEN-A');
  assert.equal(fb.read().files.profile, cred('a@x.y', 'TOKEN-A').files.profile); // read back = what was written (a switch verifies this)
  // Freebuff starts and moves the token into the Keychain: the file says tokenStore keychain, no token
  fs.writeFileSync(CREDS, JSON.stringify({ default: { id: 'x', email: 'a@x.y', tokenStore: 'keychain' } }));
  const r = fb.read();
  assert.equal(r.email, 'a@x.y');
  assert.equal(r.secrets.token, 'TOKEN-A'); // aswap's own copy, no Keychain read
  assert.equal(fb.read().secrets.token, 'TOKEN-A'); // still, now that the change is recorded
  // a different account signed in outside aswap: aswap's copy is not used for it
  fs.writeFileSync(CREDS, JSON.stringify({ default: { id: 'y', email: 'b@x.y', tokenStore: 'keychain' } }));
  assert.equal(fb.read(), null); // (its token would be read from the Keychain; there is none here)
});

test('freebuff: a saved profile with or without tokenStore is the same login', () => {
  const a = { secrets: { token: 'T' }, files: { profile: JSON.stringify({ id: 'x', email: 'a@x.y' }) } };
  const b = { secrets: { token: 'T' }, files: { profile: JSON.stringify({ id: 'x', email: 'a@x.y', tokenStore: 'keychain' }) } };
  assert.deepEqual(fb.comparable(a), fb.comparable(b));
});
