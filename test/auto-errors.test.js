import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.ASWAP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'aswap-autoerr-'));
const { check, autoErrors } = await import('../src/auto.js');

test('auto mode keeps a tool\'s background error for the dashboard (no popup) and clears it after a good check', async () => {
  let boom = true;
  const api = {
    providers: { errtool: { id: 'errtool', name: 'ErrTool', usage: async () => [] } },
    readLive: () => ({ email: 'a@x.y' }),
    slots: () => [{ number: 1, email: 'a@x.y' }, { number: 2, email: 'b@x.y' }],
    usageCtx: () => { if (boom) throw Object.assign(new Error('kaboom'), { detail: ['why'], fix: 'do this' }); return { getCred: (s) => ({ email: s.email }), persist: () => {}, running: () => false, isLive: () => false }; },
  };
  assert.deepEqual(await check(api, {}), []); // nothing to pop up
  const e = autoErrors().errtool;
  assert.deepEqual([e.text, e.detail, e.fix], ['kaboom', ['why'], 'do this']);
  boom = false;
  await check(api, {});
  assert.equal(autoErrors().errtool, undefined);
});
