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
