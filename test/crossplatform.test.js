// Linux/Windows branches through injected platform + exec. Never touches a real keychain.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.ASWAP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'aswap-test-'));
const { createStore, osBackend } = await import('../src/secrets.js');
const { parseWinProcs, matchWin, runningPids } = await import('../src/procs.js');

// A fake `secret-tool` / PowerShell: remembers values by account.
function fakeExec(platform, { broken = false } = {}) {
  const mem = new Map(), calls = [];
  const exec = (cmd, args, o = {}) => {
    calls.push({ cmd, args, o });
    if (broken) return { status: 1, stdout: '', stderr: 'Cannot connect to D-Bus' };
    if (platform === 'linux') {
      const op = args[0], acct = args[args.indexOf('account') + 1];
      if (op === 'store') { mem.set(acct, o.input); return { status: 0, stdout: '', stderr: '' }; }
      if (op === 'clear') { mem.delete(acct); return { status: 0, stdout: '', stderr: '' }; }
      return mem.has(acct) ? { status: 0, stdout: mem.get(acct), stderr: '' } : { status: 1, stdout: '', stderr: '' };
    }
    const t = o.env.ASWAP_TARGET, op = o.env.ASWAP_OP;
    if (op === 'set') { mem.set(t, o.input); return { status: 0, stdout: '' }; }
    if (op === 'del') { mem.delete(t); return { status: 0, stdout: '' }; }
    return mem.has(t) ? { status: 0, stdout: mem.get(t) } : { status: 3, stdout: '' };
  };
  return { exec, mem, calls };
}

for (const platform of ['linux', 'win32']) {
  test(`${platform}: OS store used, secret never in argv, fallback file stays empty`, () => {
    const f = fakeExec(platform);
    const s = createStore(platform, { exec: f.exec, env: {} });
    assert.equal(s.get('x', 1, 'tok'), null);
    s.set('x', 1, 'tok', 'S3CRET-VALUE');
    assert.equal(s.get('x', 1, 'tok'), 'S3CRET-VALUE');
    assert.equal(s.exists('x', 1, 'tok'), true);
    assert.equal(f.calls.some((c) => c.args.join(' ').includes('S3CRET-VALUE')), false);
    assert.equal(fs.existsSync(path.join(process.env.ASWAP_HOME, 'x', 'slots', '1', 'secrets.json')), false);
    s.del('x', 1, 'tok');
    assert.equal(s.get('x', 1, 'tok'), null);
    assert.equal(s.kind(), platform === 'linux' ? 'libsecret' : 'credential-manager');
  });

  test(`${platform}: no secret service -> file fallback (0600 on POSIX)`, () => {
    const s = createStore(platform, { exec: fakeExec(platform, { broken: true }).exec, env: {} });
    assert.equal(s.kind(), 'file');
    s.set('y', 2, 'tok', 'v1'); s.set('y', 2, 'other', 'v2');
    assert.equal(s.get('y', 2, 'tok'), 'v1');
    const file = path.join(process.env.ASWAP_HOME, 'y', 'slots', '2', 'secrets.json');
    if (platform !== 'win32' && process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    s.del('y', 2, 'tok');
    assert.equal(s.get('y', 2, 'tok'), null);
    assert.equal(s.get('y', 2, 'other'), 'v2');
    s.del('y', 2, 'other');
    assert.equal(fs.existsSync(file), false);
  });
}

test('ASWAP_SECRET_STORE=file skips the OS store entirely', () => {
  const f = fakeExec('linux');
  const s = createStore('linux', { exec: f.exec, env: { ASWAP_SECRET_STORE: 'file' } });
  s.set('z', 1, 'a', 'v');
  assert.equal(f.calls.length, 0);
  assert.equal(s.get('z', 1, 'a'), 'v');
});

test('a value the OS store refuses (too large) falls back to the file; get finds it', () => {
  const f = fakeExec('win32');
  const real = f.exec;
  const exec = (c, a, o) => (o.env?.ASWAP_OP === 'set' && o.input.length > 100 ? { status: 1 } : real(c, a, o));
  const s = createStore('win32', { exec, env: {} });
  s.set('w', 1, 'big', 'x'.repeat(500));
  assert.equal(s.get('w', 1, 'big'), 'x'.repeat(500));
});

test('osBackend: darwin uses the Keychain service "aswap", unknown platforms none', () => {
  assert.ok(osBackend('darwin'));
  assert.equal(osBackend('freebsd'), null);
});

test('Windows process list: parse PowerShell JSON, match by name and command line', () => {
  const json = JSON.stringify([
    { ProcessId: 10, Name: 'Codex.exe', CommandLine: 'C:\\Users\\a\\codex.exe' },
    { ProcessId: 11, Name: 'node.exe', CommandLine: '"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\omi\\bin\\omi.js' },
    { ProcessId: 12, Name: 'System', CommandLine: null },
  ]);
  const procs = parseWinProcs(json);
  assert.equal(procs.length, 3);
  assert.deepEqual(matchWin(procs, { processName: 'codex' }), [10]);
  assert.deepEqual(matchWin(procs, { processName: 'omi', processMatch: '/omi(\\.js)?( |$)' }), [11]);
  assert.deepEqual(parseWinProcs('{"ProcessId":5,"Name":"a.exe","CommandLine":null}').map((x) => x.pid), [5]); // single object
  assert.deepEqual(parseWinProcs('garbage'), []);
});

test('runningPids: pgrep on Linux, PowerShell on Windows (listing cached), failures = none', () => {
  const calls = [];
  const lin = runningPids({ processName: 'codex' }, { platform: 'linux', exec: (c, a) => { calls.push([c, ...a]); return { status: 0, stdout: '5\n6\n' }; } });
  assert.deepEqual(lin, [5, 6]);
  assert.deepEqual(calls[0], ['pgrep', '-x', 'codex']);
  runningPids({ processName: 'a', processMatch: '/a( |$)' }, { platform: 'linux', exec: (c, a) => { calls.push([c, ...a]); return { status: 1, stdout: '' }; } });
  assert.deepEqual(calls.filter((c) => c[0] === 'pgrep')[1], ['pgrep', '-f', '/a( |$)']);
  let n = 0;
  const exec = () => { n++; return { status: 0, stdout: '[{"ProcessId":77,"Name":"codex.exe","CommandLine":"codex.exe"}]' }; };
  const t = 10_000_000;
  assert.deepEqual(runningPids({ processName: 'codex' }, { platform: 'win32', exec, now: t }), [77]);
  runningPids({ processName: 'omi' }, { platform: 'win32', exec, now: t + 1000 });
  assert.equal(n, 1);
  assert.deepEqual(runningPids({ processName: 'codex' }, { platform: 'win32', exec: () => ({ status: 1 }), now: t + 99999 }), []);
});
