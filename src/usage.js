// Usage/quota for every saved account. A provider may define
//   usage(cred, { signal, persist, critical, running }) -> Promise<[{ label, percentLeft, resetsAt }]>
//   (an item may have `text` instead of percentLeft)
//   (or { items, at } when the data has its own timestamp, ms since epoch)
// (resetsAt = ISO string or null; throw Error(reason) when unknown; reason starting "n/a" = never available).
// Results are cached in ~/.aswap/<cli>/usage.json: { "<slot>": { at, items, error? } }. No secrets in it.
import fs from 'node:fs';
import path from 'node:path';
import { cliDir, writeAtomic } from './store.js';
import { step } from './log.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A cross-process lock: a directory (mkdir is atomic everywhere). A lock older than a minute is from a
// crashed process and is taken over.
export async function withLock(dir, fn, { waitMs = 30e3, staleMs = 60e3 } = {}) {
  fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
  for (const start = Date.now(); ;) {
    try { fs.mkdirSync(dir); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(dir).mtimeMs > staleMs) { fs.rmSync(dir, { recursive: true, force: true }); continue; } } catch {}
      if (Date.now() - start > waitMs) throw new Error('another aswap is checking this account; try again');
      await sleep(150);
    }
  }
  try { return await fn(); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

export const STALE_MS = 5 * 60 * 1000;
const cacheFile = (cli) => path.join(cliDir(cli), 'usage.json');

export function loadCache(cli) {
  try { return JSON.parse(fs.readFileSync(cacheFile(cli), 'utf8')); } catch { return {}; }
}
export const saveCache = (cli, cache) => writeAtomic(cacheFile(cli), JSON.stringify(cache, null, 2) + '\n');

// "3d" / "4h" / "25m" until an ISO time; null if unknown or past.
export function resetIn(iso, now = Date.now()) {
  const ms = Date.parse(iso) - now;
  if (!(ms > 0)) return null;
  const m = Math.round(ms / 60000);
  return m >= 2880 ? `${Math.round(m / 1440)}d` : m >= 120 ? `${Math.round(m / 60)}h` : `${Math.max(m, 1)}m`;
}

// "5h: 72% left · week: 40% left (resets 3d)" - the reset shown is the most limiting item's.
// An item may carry `text` ("$4.20") instead of percentLeft (e.g. a balance with no known total).
export const hasPercent = (i) => typeof i.percentLeft === 'number';
export function formatItems(items, now = Date.now()) {
  if (!items.length) return 'no limits reported';
  const pct = items.filter(hasPercent);
  const worst = pct.length ? pct.reduce((a, b) => (b.percentLeft < a.percentLeft ? b : a)) : null;
  const reset = worst?.resetsAt && resetIn(worst.resetsAt, now);
  return items.map((i) => (hasPercent(i) ? `${i.label}: ${i.percentLeft}% left${i.note ? ` (${i.note})` : ''}` : `${i.label}: ${i.text}`)).join(' · ') + (reset ? ` (resets ${reset})` : '');
}

export const ageText = (at, now = Date.now()) => {
  const m = Math.round((now - at) / 60000);
  return m < 1 ? 'just now' : m < 120 ? `${m}m ago` : `${Math.round(m / 60)}h ago`;
};

// One display string for a slot. entry = cache entry or undefined; pending = a fetch is in flight.
// A login the tool's server rejects or the tool has cleared: only signing in again fixes it.
export const isDead = (err) => /login rejected|sign in again|HTTP 401|signed out/i.test(String(err ?? ''));

export function formatEntry(entry, pending, now = Date.now()) {
  if (!entry) return pending ? 'checking usage…' : 'usage: ?';
  if (isDead(entry.error)) return `login expired: ${entry.error}`; // old numbers would mislead
  if (entry.items) {
    const old = now - entry.at > STALE_MS || entry.error;
    return formatItems(entry.items, now) + (old ? ` (old, ${ageText(entry.at, now)})` : '') + (pending ? ' ⟳' : '');
  }
  return /^n\/a/.test(entry.error) ? `usage: ${entry.error}` : `usage: ? (${entry.error})`;
}

// Merge one fetch outcome into the cache entry (a failure keeps the last good items).
export function merge(prev, outcome, now = Date.now()) {
  if (outcome.items) return { at: outcome.at ?? now, items: outcome.items }; // a provider may say when its data is from
  return { ...(prev?.items ? prev : {}), at: prev?.at ?? now, error: outcome.error };
}

// Fetch every slot in parallel. getCred(slot) -> cred; persist(slot, cred) saves refreshed tokens.
// onResult(slot, entry) fires as each finishes. Never throws.
export async function fetchAll(p, slots, { getCred, persist, running, isLive, onResult, cache, timeoutMs = 8000, signal }) {
  const critical = new Set();
  await Promise.all(slots.map(async (slot) => {
    let outcome;
    const end = step(`usage ${p.id} slot ${slot.number}`);
    try {
      if (!p.usage) throw new Error('n/a (not supported for this tool yet)');
      const t = AbortSignal.timeout(timeoutMs);
      const sig = signal ? AbortSignal.any([t, signal]) : t;
      const ctx = { signal: sig, running, live: !!isLive?.(slot), persist: (c) => persist(slot, c), critical: (pr) => { critical.add(pr); return pr; } };
      // One process at a time per account, and the login is read only once we hold the lock: refresh tokens
      // are single-use, and two processes spending the same one makes the server revoke the whole login.
      const work = withLock(path.join(cliDir(p.id), 'slots', String(slot.number), '.usage.lock'), () => p.usage(getCred(slot), ctx));
      const res = await Promise.race([work, new Promise((_, rej) => t.addEventListener('abort', () => rej(new Error('timed out')))) ]);
      outcome = Array.isArray(res) ? { items: res } : res; // [items] or { items, at }
    } catch (e) { outcome = { error: String(e.message || e).split('\n')[0].slice(0, 80) }; }
    end(outcome.error ? `error: ${outcome.error}` : 'ok');
    if (signal?.aborted && outcome.error) return; // user moved on: don't record a cancelled fetch as a failure
    cache[slot.number] = merge(cache[slot.number], outcome);
    onResult?.(slot, cache[slot.number]);
  }));
  if (critical.size) step(`usage ${p.id} waiting for ${critical.size} token save(s)`)();
  await Promise.allSettled([...critical]); // never abandon a token refresh between server and disk
  saveCache(p.id, cache);
  return cache;
}
