import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mod = new URL('../src/watchdog.js', import.meta.url).href;
const run = (body, opts) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aswap-wd-'));
  const code = `import { watchdog } from '${mod}'; watchdog({ dir: '${dir}', logFile: '${dir}/log', restore: 'RESTORED', logging: true, ${opts} }); ${body}`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 30e3 });
  return { r, dir, report: fs.readdirSync(dir).find((f) => f.startsWith('freeze-')) };
};

test('watchdog stops a frozen aswap, saves where it was stuck, gives the terminal back', () => {
  const { r, dir, report } = run('setTimeout(function stuckHere() { for (;;); }, 50);', 'stallMs: 1500');
  assert.equal(r.signal, 'SIGKILL');
  assert.match(r.stdout, /RESTORED/);
  assert.match(r.stderr, /froze for \d+ s and was stopped/);
  assert.ok(report, 'a report was written');
  assert.match(fs.readFileSync(path.join(dir, report), 'utf8'), /stuckHere/);
  assert.match(fs.readFileSync(path.join(dir, 'log'), 'utf8'), /watchdog .*froze[\s\S]*stuckHere/);
});

test('watchdog stops aswap when memory runs away', () => {
  const { r } = run('const a = []; setInterval(() => { for (let i = 0; i < 50; i++) a.push(Buffer.alloc(1 << 20, 1)); }, 20);', 'limitMb: 300');
  assert.equal(r.signal, 'SIGKILL');
  assert.match(r.stderr, /used \d+ MB of memory and was stopped/);
});

test('watchdog stays quiet while paused or healthy', () => {
  const { r } = run('setTimeout(() => process.exit(0), 3500);', 'stallMs: 1500');
  assert.equal(r.status, 0);
});
