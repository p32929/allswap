// Auto mode: switch a tool's account before its limit is hit. decide() is pure; the rest is I/O.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { ROOT, writeAtomic } from './store.js';
import * as use from './usage.js';
import { step } from './log.js';
import { notify } from './notify.js';

export const INTERVAL_MS = 90e3; // the next check starts this long after the previous one finished
export const every = (ms = INTERVAL_MS) => (ms % 60e3 ? `${Math.round(ms / 1000)}s` : `${ms / 60e3} min`);
// Limits auto mode never lets an account pass (% used). A short window (5-hour, daily: it resets within
// hours) is left earlier; long windows (week, month) are used further. Both stay well under 100%, because a
// check can land a few minutes late and a running tool picks up a switch only at its next token refresh.
export const LIMIT = 90, SHORT_LIMIT = 85;
const MIN_GAP = 45 * 60e3;   // no flip-flopping between switches (leaving an account about to run out excepted)
const UNKNOWN_MS = 7 * 60e3 - 30e3; // an unknown account is kept ~7 min (30s slack: the check that switched ran a bit before `now`)
const ETA_MS = 10 * 60e3;    // leave an account that will reach its limit within this long at its current pace
const NEAR = 10;             // a target needs at least this many points of room
const BETTER = 30;           // an almost-full account is left for one with this much more room, even if it resets later
const HIST_MS = 30 * 60e3;   // how far back the pace is measured
const AT_RISK_MS = 24 * 3600e3; // a long window (week, month) counts as "would be lost" only in its last day
const USE_FIRST = 20;          // ...and only with at least this many points of room in it: smaller isn't worth a restart
const FIRST_GAP = 60 * 60e3;   // moving for it needs its quota to be lost at least this much sooner than the current one's
const SHORT_MS = 5 * 3600e3;   // a short window that hasn't started yet: its quota is gone in about this long if unused
// "3h 10m", "45m", "2d 4h"
export const dur = (ms) => { const m = Math.max(1, Math.round(ms / 60e3)), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60); return d ? `${d}d${h ? ` ${h}h` : ''}` : h ? `${h}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`; };

// Use first what would be lost first. A 5-hour (or daily) window's quota is gone when it resets, used or not; a
// week's only at the end of the week. So an account whose short window has room is used before another account's
// week, and a week (or month) is hurried only in its last day. Otherwise an account is kept (every switch means
// restarting the tool) until it's at or about to hit its limit, almost full, dead, or unreadable.
// accounts: [{ slot, used, room?, resetAt (ms|null), expiresAt?, expires?, unknown }]. expiresAt = when quota of it
// that's unused would be lost (soonest such window; null = nothing at risk), expires = that window's label.
// room = points left before its own limit
// (from summarize; LIMIT - used when missing). state: { unknownSince, hist } (copied, never
// mutated). -> { switchTo: slot|null, reason, state }
export function decide({ accounts, current, lastSwitchAt = null, now, state = {} }) {
  const st = { ...state, unknownSince: {} };
  // usage history per account (for the pace): [[time, used], …] over the last 30 min
  st.hist = {};
  for (const a of accounts) {
    const h = (state.hist?.[a.slot] ?? []).filter(([t]) => now - t <= HIST_MS && t < now);
    st.hist[a.slot] = a.unknown || a.dead ? h : [...h, [now, a.used]].slice(-40);
  }
  const stay = (reason) => ({ switchTo: null, reason, state: st });
  const cur = accounts.find((a) => a.slot === current);
  if (accounts.length < 2 || !cur) return stay('needs 2+ saved accounts');
  const go = (a, reason) => {
    st.unknownSince = a.unknown ? { [a.slot]: now } : {};
    return { switchTo: a.slot, reason, state: st };
  };
  const room = (a) => a.room ?? LIMIT - a.used;
  const key = (a) => a.resetAt ?? Infinity; // no known reset = the farthest one
  const exp = (a) => a.expiresAt ?? Infinity;
  const best = (list) => [...list].sort((a, b) => exp(a) - exp(b) || key(a) - key(b) || a.used - b.used || a.slot - b.slot)[0]; // whose quota would be lost first
  const roomiest = (list) => [...list].sort((a, b) => room(b) - room(a) || a.slot - b.slot)[0];
  const others = accounts.filter((a) => a !== cur && !a.unknown && !a.dead);
  const known = others.filter((a) => room(a) >= NEAR);             // good targets
  const open = others.filter((a) => room(a) > 0);                  // still under their limit
  const sorted = [...accounts].sort((a, b) => a.slot - b.slot);
  const nextUnknown = () => { // the next unknown account after the current one (only to leave a full account)
    for (let k = 1; k < sorted.length; k++) { const a = sorted[(sorted.indexOf(cur) + k) % sorted.length]; if (a.unknown && !a.hold) return a; }
  };

  // Usage can't be read only because the tool hasn't refreshed its own token yet: switching away would
  // just rotate stale logins (and can sign the tool out), so stay until the numbers come back.
  if (cur.hold) return stay("can't read usage until the tool refreshes its sign-in; staying");
  if (cur.unknown) {
    const since = state.unknownSince?.[cur.slot] ?? now;
    st.unknownSince = { [cur.slot]: since };
    if (now - since < UNKNOWN_MS) return stay('current account has no usage numbers yet; keeping it for 7 min');
    // Only to an account known to have room: hopping between accounts nobody can read tells nothing new.
    const to = known.length && best(known);
    return to ? go(to, `no usage numbers for 7+ min; ${Math.round(room(to))} points of room there`) : stay('no usage numbers here or elsewhere; staying');
  }

  // Never let it run out: leave now if it's at its limit, or will be within ~10 min at its current pace.
  const h = st.hist[cur.slot], first = h.find(([t]) => now - t >= 3 * 60e3) ?? null; // pace over ≥ 3 min
  const pace = first ? (cur.used - first[1]) / ((now - first[0]) / 60e3) : 0; // points per minute
  const eta = pace > 0 ? room(cur) / pace : Infinity; // minutes until its limit
  if (room(cur) <= 0 || eta * 60e3 <= ETA_MS) {
    const why = room(cur) <= 0 ? `limit reached (${Math.round(cur.used)}% used)` : `would reach its limit in ~${Math.max(1, Math.round(eta))} min (+${pace.toFixed(1)}%/min)`;
    const to = (known.length && best(known)) || (open.length && roomiest(open)) || nextUnknown();
    if (to && (to.unknown || room(to) > room(cur))) return go(to, why);
    // Every account is past aswap's safety limit, but this one is fully used up while another still has some
    // quota left (e.g. 94% of its week): use that rest rather than sit on an account that can't work at all.
    if (cur.used >= 100) {
      const rest = others.filter((a) => a.used < 100).sort((a, b) => a.used - b.used || a.slot - b.slot)[0];
      if (rest) return go(rest, `used up (100%); ${Math.round(100 - rest.used)}% still left there`);
    }
    return stay(room(cur) <= 0 ? 'all accounts at the limit; waiting for a reset' : `${why}; no account with more room`);
  }

  if (lastSwitchAt != null && now - lastSwitchAt < MIN_GAP) return stay('switched less than 45 min ago');
  // Almost full, and another account has far more room: go, even if this one resets sooner.
  if (room(cur) < NEAR) {
    const to = roomiest(known);
    if (to && room(to) >= room(cur) + BETTER) return go(to, `almost at its limit (${Math.round(cur.used)}% used); ${Math.round(room(to))} points of room elsewhere`);
  }

  // Use first what would be lost first: another account's short window (or a week in its last day) still has room
  // and resets well before anything of this one's would be lost.
  const urgent = best(known.filter((a) => a.expiresAt != null && room(a) >= USE_FIRST));
  if (urgent && exp(urgent) < exp(cur) - FIRST_GAP) {
    const lost = urgent.expiresStarted === false ? `every hour it isn't used is lost` : `the rest is lost when it resets in ${dur(urgent.expiresAt - now)}`;
    return go(urgent, `use its ${urgent.expires} first: ${lost}`);
  }
  if (cur.expiresAt != null) return stay(`using its ${cur.expires} first (${cur.expiresStarted === false ? 'not started yet' : `resets in ${dur(cur.expiresAt - now)}`})`);
  return stay(`fine here (${Math.round(cur.used)}% used); nothing elsewhere would be lost sooner`);
}

// ── usage cache entry -> decide() account ──
export const LAST_KNOWN_MS = 60 * 60e3; // a failed check keeps the last numbers this long
// now: when deciding. A failed check doesn't erase what we knew: numbers fetched within the last hour
// (and whose limit hasn't reset since) still count, so one network blip can't make a full account look free.
export function summarize(slot, entry, now = Date.now()) {
  const pct = (entry?.items ?? []).filter(use.hasPercent);
  if (use.isDead(entry?.error)) return { slot, used: 100, room: -100, resetAt: null, unknown: false, dead: true }; // never switch to a dead login; leave it if current
  const resetPassed = pct.some((i) => i.resetsAt && Date.parse(i.resetsAt) <= now);
  // Usage only goes up until a reset, so a used-up window stays used up however old the numbers are: a tool whose
  // usage can't be read right now (Copilot without its cache) still counts as full until that window resets.
  const full = pct.some((i) => i.percentLeft <= 0 && i.resetsAt && Date.parse(i.resetsAt) > now);
  const recent = entry?.items && (now - entry.at < LAST_KNOWN_MS || full) && !resetPassed;
  if (entry?.error && !(recent && pct.length)) {
    // Numbers that only come back once the tool itself is used: switching accounts can't bring them, so stay.
    if (/open \S+ once|use \S+ once|refreshes it when you use it|token expired/i.test(entry.error)) return { slot, used: 0, resetAt: null, unknown: true, hold: true };
    return { slot, used: 0, resetAt: null, unknown: true };
  }
  if (!entry || !pct.length) return { slot, used: 0, resetAt: null, unknown: true };
  const worst = pct.reduce((a, b) => (b.percentLeft < a.percentLeft ? b : a));
  const t = worst.resetsAt ? Date.parse(worst.resetsAt) : NaN;
  // room: points left before the nearest of its limits; a short window (5h/daily, or resetting within 6h)
  // gets the earlier SHORT_LIMIT.
  const short = (i) => /^(\d+h|5h|session|hour|day|daily)\b/i.test(i.label) || (i.resetsAt && Date.parse(i.resetsAt) - now < 6 * 3600e3);
  const room = Math.min(...pct.map((i) => (short(i) ? SHORT_LIMIT : LIMIT) - (100 - i.percentLeft)));
  // When unused quota would be lost: a short window at its reset (one not started yet: in about 5 h), a long one at
  // its reset only within its last day; only windows with real room count.
  let expiresAt = null, expires = null, expiresStarted = null;
  for (const i of pct) {
    if ((short(i) ? SHORT_LIMIT : LIMIT) - (100 - i.percentLeft) < USE_FIRST) continue;
    const at = i.resetsAt ? Date.parse(i.resetsAt) : short(i) ? now + SHORT_MS : null;
    if (at == null || Number.isNaN(at) || (!short(i) && at - now > AT_RISK_MS)) continue;
    if (expiresAt == null || at < expiresAt) { expiresAt = at; expires = i.label; expiresStarted = !!i.resetsAt; }
  }
  return { slot, used: 100 - worst.percentLeft, room, resetAt: Number.isNaN(t) ? null : t, expiresAt, expires, expiresStarted, unknown: false };
}

// ── files: settings, per-tool state, lock, log ──
const file = (n) => path.join(ROOT, n);
const readJson = (n, d) => { try { return JSON.parse(fs.readFileSync(file(n), 'utf8')); } catch { return d; } };
// The last background (auto mode) error per tool: { toolId: { text, detail, fix, at } }; cleared by its next good check.
export const autoErrors = () => Object.fromEntries(Object.entries(readJson('auto-state.json', {})).filter(([, s]) => s?.lastError).map(([k, s]) => [k, s.lastError]));
// What auto mode last decided per tool and why: { toolId: { text, at } }, shown in the dashboard.
export const autoDecisions = () => Object.fromEntries(Object.entries(readJson('auto-state.json', {})).filter(([, s]) => s?.decision).map(([k, s]) => [k, s.decision]));
export const readSettings = () => ({ auto: false, notify: null, ...readJson('settings.json', {}) });
export const writeSettings = (patch) => writeAtomic(file('settings.json'), JSON.stringify({ ...readSettings(), ...patch }, null, 2) + '\n');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// One aswap at a time (the dashboard or `aswap auto`): auto.lock holds its pid. Two would switch and refresh
// the same logins behind each other's back.
// pid of ANOTHER live process holding the lock, else null
export const lockHolder = () => { try { const pid = Number(fs.readFileSync(file('auto.lock'), 'utf8').trim()); return pid > 0 && pid !== process.pid && alive(pid) ? pid : null; } catch { return null; } };
export function acquireLock() {
  fs.mkdirSync(ROOT, { recursive: true, mode: 0o700 });
  for (let tries = 0; tries < 2; tries++) {
    try { fs.writeFileSync(file('auto.lock'), String(process.pid), { flag: 'wx', mode: 0o600 }); return true; } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (lockHolder()) return false;
    // ponytail: left by a dead process. Two starting in the same instant on a stale lock could both get it.
    fs.rmSync(file('auto.lock'), { force: true });
  }
  return false;
}
export function releaseLock() { try { if (Number(fs.readFileSync(file('auto.lock'), 'utf8')) === process.pid) fs.rmSync(file('auto.lock'), { force: true }); } catch {} }
export const stamp = (t = Date.now()) => new Date(t).toLocaleString('sv-SE');
export function logLine(s) { try { fs.appendFileSync(file('auto.log'), s + '\n', { mode: 0o600 }); } catch {} }

// Ask once whether to show desktop notifications; saves the answer. rl-based, for a terminal.
export async function askNotify() {
  if (readSettings().notify !== null || !process.stdin.isTTY) return;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const a = await new Promise((r) => rl.question('Show a desktop notification for each automatic switch? [y/N] ', r));
  rl.close();
  writeSettings({ notify: /^y/i.test(a.trim()) });
}

// One pass over every tool with 2+ saved accounts. Returns the switches made (or planned, with dryRun).
// api: { providers, readLive, adopt, usageCtx, runningPids, commands }
export async function check(api, { dryRun = false, now = Date.now(), log = () => {}, signal } = {}) { // signal: stop early (quitting)
  const states = readJson('auto-state.json', {}), events = [];
  for (const p of Object.values(api.providers)) {
    if (signal?.aborted) break;
    if (!p.usage) continue;
    const end = step(`auto ${p.id}`);
    let failed = false;
    try {
      let live = null;
      try { live = api.readLive(p); api.adopt?.(p, live); } catch {}
      let slots;
      try { slots = api.slots(p); } catch { continue; } // e.g. a tool this OS does not support
      const cur = live && slots.find((s) => s.email.toLowerCase() === live.email.toLowerCase());
      if (slots.length < 2 || !cur) continue;
      const cache = await use.fetchAll(p, slots, { ...api.usageCtx(p), cache: use.loadCache(p.id), signal });
      if (signal?.aborted) break; // never decide on a half-finished check
      if (slots.every((s) => cache[s.number]?.items && !cache[s.number].items.some(use.hasPercent))) continue; // text-only usage (balance): nothing to balance
      const accounts = slots.map((s) => summarize(s.number, cache[s.number], now));
      const st = states[p.id] ?? {};
      const d = decide({ accounts, current: cur.number, lastSwitchAt: st.lastSwitchAt ?? null, now, state: st });
      const me = accounts.find((a) => a.slot === cur.number);
      const head = `${stamp(now)}  ${p.id}  ${cur.email} (${me.unknown ? 'usage unknown' : `${Math.round(me.used)}% used`})`;
      if (d.switchTo == null) { log(`${head}  stay: ${d.reason}`); if (!dryRun) states[p.id] = { ...d.state, lastSwitchAt: st.lastSwitchAt, decision: { text: `stays on ${cur.email}: ${d.reason}`, at: now } }; continue; }
      const to = slots.find((s) => s.number === d.switchTo);
      if (dryRun) { log(`${head}  would switch -> ${to.email}: ${d.reason}`); continue; }
      const running = api.runningPids(p).length > 0;
      const saved = { log: console.log, warn: console.warn };
      console.log = console.warn = () => {};
      try { await api.commands.switch(p, String(to.number)); } finally { Object.assign(console, saved); }
      states[p.id] = { ...d.state, lastSwitchAt: now, decision: { text: `moved to ${to.email}: ${d.reason}`, at: now } };
      log(`${head}  switched -> ${to.email}: ${d.reason}`);
      events.push({ tool: p.id, at: now, why: d.reason, text: `${p.name} switched to ${to.email}${running ? ` — restart ${p.name} to use it` : ''}` });
    } catch (e) {
      failed = true;
      log(`${stamp(now)}  ${p.id}  error: ${e.message}`);
      // kept for the dashboard to show on that tool (no popup, no notification) until a later check of it succeeds
      if (!dryRun) states[p.id] = { ...(states[p.id] ?? {}), lastError: { text: e.message, detail: e.detail ?? [], fix: e.fix ?? null, at: now } };
    } finally {
      if (!failed && !dryRun && states[p.id]?.lastError) { const { lastError, ...rest } = states[p.id]; states[p.id] = rest; } // a good check clears it
      end();
    }
  }
  if (!dryRun) writeAtomic(file('auto-state.json'), JSON.stringify(states, null, 2) + '\n');
  return events;
}

// `aswap auto`: foreground loop until Ctrl+C. dryRun = one pass that only prints.
export async function runAuto(api, { dryRun = false } = {}) {
  const log = (s) => { console.log(s); if (!dryRun) logLine(s); };
  if (!dryRun) {
    if (!acquireLock()) throw new Error(`already open in another terminal (pid ${lockHolder()})`);
    process.on('exit', releaseLock);
    await askNotify();
    log(`${stamp()}  auto mode on; checking ${every()} after each check (Ctrl+C to stop)`);
  }
  let stop = false, wake;
  const onSig = () => { stop = true; wake?.(); };
  process.on('SIGINT', onSig); process.on('SIGTERM', onSig); process.on('SIGHUP', onSig);
  try {
    do {
      for (const e of await check(api, { dryRun, log })) if (!e.error && readSettings().notify) notify(e.text);
      if (dryRun || stop) break;
      const next = Date.now() + INTERVAL_MS; // wait, saying once a minute how long until the next check
      await new Promise((r) => {
        const tick = setInterval(() => { const ms = next - Date.now(); if (ms > 1000) console.log(`${stamp()}  next check in ${every(Math.round(ms / 1000) * 1000)}`); }, 60e3);
        const done = () => { clearTimeout(t); clearInterval(tick); r(); };
        const t = setTimeout(done, INTERVAL_MS);
        wake = done;
      });
    } while (!stop);
  } finally { releaseLock(); process.off('SIGINT', onSig); process.off('SIGTERM', onSig); process.off('SIGHUP', onSig); process.off('exit', releaseLock); if (!dryRun) logLine(`${stamp()}  auto mode stopped`); }
}
