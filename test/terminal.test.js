import test from 'node:test';
import assert from 'node:assert';
import { EventEmitter } from 'node:events';
import { restoreOnDeath } from '../src/dashboard.js';

test('terminal is restored on a signal or crash, unless someone else handles the signal', () => {
  const proc = Object.assign(new EventEmitter(), { pid: 1, killed: [], kill(_p, sig) { this.killed.push(sig); } });
  let restored = 0;
  restoreOnDeath(() => restored++, proc);
  const login = () => {};
  proc.on('SIGINT', login);
  proc.emit('SIGINT');
  assert.equal(restored, 0);
  proc.off('SIGINT', login);
  proc.emit('uncaughtExceptionMonitor', new Error('x'));
  proc.emit('SIGHUP');
  assert.equal(restored, 2);
  assert.deepEqual(proc.killed, ['SIGHUP']);
  assert.equal(proc.listenerCount('SIGTERM'), 0);
});

import { rowProblem, wrap } from '../src/dashboard.js';
test('dashboard: account problems say what is wrong and what to do; messages wrap', () => {
  const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(plain(rowProblem("the saved login of slot 1 is broken (another account's)")), /saved login is broken \(it's another account's\) · l to sign in again/);
  assert.match(plain(rowProblem('login rejected')), /login expired · l to sign in again/);
  assert.match(plain(rowProblem('timed out')), /couldn't check usage \(timed out\) · r to retry/);
  assert.match(plain(rowProblem('token expired; close codex to refresh')), /close codex \(k\), then r/);
  assert.equal(rowProblem(null), null);
  assert.deepEqual(wrap('aaa bbb ccc', 7), ['aaa bbb', 'ccc']);
  assert.ok(wrap('x'.repeat(25), 10).every((l) => l.length <= 10));
});
