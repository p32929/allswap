// ~/.aswap/debug.log: what aswap was doing, with times and memory, to find out what went wrong after a freeze
// or crash. No emails or tokens: tools by id, accounts by slot number. Over 5 MB it moves to debug.log.1.
// Off by default; g in the dashboard turns it on (remembered in settings.json as log: true).
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './store.js';

export const LOG_FILE = path.join(ROOT, 'debug.log');
const MAX = 5e6;
let on = false;
export const setLogging = (v) => { on = !!v; };
export const logging = () => on;

export function debug(...parts) {
  if (!on) return;
  try {
    fs.mkdirSync(ROOT, { recursive: true, mode: 0o700 });
    try { if (fs.statSync(LOG_FILE).size > MAX) fs.renameSync(LOG_FILE, `${LOG_FILE}.1`); } catch {}
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} [${process.pid}] ${parts.join(' ')}\n`, { mode: 0o600 });
  } catch {} // logging must never break aswap
}

export const mem = () => {
  const m = process.memoryUsage(), mb = (n) => `${Math.round(n / 1048576)}MB`;
  return `rss=${mb(m.rss)} heap=${mb(m.heapUsed)} external=${mb(m.external)} buffers=${mb(m.arrayBuffers)}`;
};

// Logs "start label" now and returns end(extra) that logs "end label <ms> extra".
export function step(label) {
  const t = Date.now();
  debug(`start ${label}`);
  return (extra = '') => debug(`end ${label} ${Date.now() - t}ms${extra ? ` ${extra}` : ''}`);
}

// A blocking child process (Keychain, ps): logged only when slow or failed, so the log stays small.
export function slowCall(what, r, ms) {
  if (ms > 1000 || r.error || r.signal) debug(`slow ${what} ${ms}ms status=${r.status}${r.signal ? ` signal=${r.signal}` : ''}${r.error ? ` error=${r.error.code ?? r.error.message}` : ''}`);
  return r;
}

// An error thrown from inside Node's own fetch (undici) on a timer, outside any request: e.g. "socket idle timeout"
// when an HTTP/2 connection goes quiet during a network hiccup. The request it belonged to fails on its own
// timeout; this one has no catcher and would end aswap, so it is logged and ignored.
export const strayNetworkError = (e) => /node:internal\/deps\/undici\//.test(e?.stack ?? '');
