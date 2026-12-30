import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { strayNetworkError } from '../src/log.js';

test('strayNetworkError: only errors thrown from inside node\'s fetch', () => {
  const e = new Error('socket idle timeout');
  e.stack = 'InformationalError: socket idle timeout\n    at Timeout.onHttp2SessionIdleTimeout [as _onTimeout] (node:internal/deps/undici/undici:9083:19)';
  assert.equal(strayNetworkError(e), true);
  assert.equal(strayNetworkError(new Error('boom')), false);
  assert.equal(strayNetworkError(undefined), false);
});

// The real entry point survives a stray fetch error but still exits on any other uncaught error.
test('aswap keeps running after a stray network error, exits on a real one', () => {
  const run = (stack) => spawnSync(process.execPath, ['--input-type=module', '-e', `
    process.argv = [process.argv[0], 'aswap', '--version'];
    await import(${JSON.stringify(new URL('../bin/aswap.js', import.meta.url).href)});
    setTimeout(() => { const e = new Error('x'); e.stack = ${JSON.stringify(stack)}; throw e; }, 50);
    setTimeout(() => console.log('still alive'), 200);
  `], { encoding: 'utf8', env: { ...process.env, ASWAP_HOME: '/tmp/aswap-stray-test' } });
  const stray = run('Error: socket idle timeout\n    at onHttp2SessionIdleTimeout (node:internal/deps/undici/undici:1:1)');
  assert.match(stray.stdout, /still alive/);
  const real = run('Error: x\n    at file:///app.js:1:1');
  assert.equal(real.status, 1);
  assert.doesNotMatch(real.stdout, /still alive/);
});
