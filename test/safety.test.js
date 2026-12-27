import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

process.env.ASWAP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'aswap-test-'));
const { runningPids, closeProcs } = await import('../src/procs.js');
const auto = await import('../src/auto.js');

test('never lists or signals itself, an ancestor or a process group', async () => {
  const [me, parent, grand, great, other] = [process.pid, process.ppid, 900001, 900002, 900003];
  const exec = (cmd) => ({ status: 0, stdout: cmd === 'ps'
    ? `${me} ${parent}\n${parent} ${grand}\n${grand} ${great}\n${great} 1\n${other} 1\n`
    : [me, parent, grand, great, other].join('\n') });
  assert.deepEqual(runningPids({ processName: 'claude' }, { platform: 'darwin', exec }), [other]);
  const sent = [];
  await closeProcs([me, parent, grand, great, 0, -1, -other, other], { platform: 'darwin', exec, kill: (n, sig) => sent.push([n, sig]), isAlive: () => false });
  assert.deepEqual(sent, [[other, 'SIGTERM']]);
});

test('one instance: a live holder blocks, a stale lock is taken over', () => {
  const lock = path.join(process.env.ASWAP_HOME, 'auto.lock');
  fs.writeFileSync(lock, String(process.ppid)); // alive
  assert.equal(auto.acquireLock(), false);
  assert.equal(auto.lockHolder(), process.ppid);
  fs.writeFileSync(lock, String(spawnSync(process.execPath, ['-e', '']).pid)); // exited
  assert.equal(auto.acquireLock(), true);
  assert.equal(fs.readFileSync(lock, 'utf8'), String(process.pid));
  auto.releaseLock();
  assert.equal(fs.existsSync(lock), false);
});

test('a test data folder never shares Keychain names with the real one', async () => {
  const { SERVICE } = await import('../src/secrets.js');
  assert.notEqual(SERVICE, 'aswap');
  assert.ok(SERVICE.includes(process.env.ASWAP_HOME));
});
