// npm update check: at most once per 24h, in the background, silent on any failure.
// Cache: ~/.aswap/update.json { checkedAt (ms), latest (string|null) }.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, writeAtomic } from './store.js';

export const DAY = 24 * 3600e3;
export const NAME = 'allswap';
const FILE = path.join(ROOT, 'update.json');

export const installed = () => JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

// "1.2.10" > "1.2.9"; a prerelease ("1.0.0-beta") is lower than its release. Returns -1, 0 or 1.
export function cmp(a, b) {
  const parse = (v) => { const [core, pre] = String(v).replace(/^v/, '').split('-'); return { n: core.split('.').map((x) => parseInt(x, 10) || 0), pre }; };
  const x = parse(a), y = parse(b);
  for (let i = 0; i < 3; i++) { const d = (x.n[i] ?? 0) - (y.n[i] ?? 0); if (d) return d > 0 ? 1 : -1; }
  return x.pre === y.pre ? 0 : !x.pre ? 1 : !y.pre ? -1 : x.pre > y.pre ? 1 : -1;
}

export function readCache() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; }
}
export const due = (cache, now = Date.now()) => !(now - (cache.checkedAt ?? 0) < DAY);

// The newer version we know of (from the cache), or null.
export function available(cache = readCache(), current = installed()) {
  try { return cache.latest && cmp(cache.latest, current) > 0 ? cache.latest : null; } catch { return null; }
}

// Fetch the latest version if the cache is older than 24h. Never throws. 404/offline: remember the attempt only.
export async function refresh({ fetchFn = fetch, now = Date.now(), cache = readCache() } = {}) {
  if (!due(cache, now)) return cache;
  let latest = cache.latest ?? null;
  try {
    const res = await fetchFn(`https://registry.npmjs.org/${NAME}/latest`, { signal: AbortSignal.timeout(3000), headers: { accept: 'application/json' } });
    if (res.ok) { const v = (await res.json()).version; if (typeof v === 'string') latest = v; }
  } catch {}
  const next = { checkedAt: now, latest };
  try { writeAtomic(FILE, JSON.stringify(next) + '\n'); } catch {}
  return next;
}
