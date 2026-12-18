import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import * as kc from './keychain.js';
import * as acc from './accounts.js';
import { load, save, slotDir, writeAtomic } from './store.js';
import agy from './providers/agy.js';
import codex from './providers/codex.js';
import copilot from './providers/copilot.js';
import { select, confirm } from './menu.js';
import * as use from './usage.js';

const providers = { agy, codex, copilot };
const BACKUP = 'aswap';
const USAGE = `usage: aswap            open the interactive menu (needs a terminal)\n\nscripting: aswap <cli> <add|list|status|usage [--json]|switch <n|email>|remove <n|email>>   (clis: ${Object.keys(providers).join(', ')})`;

// A login = a set of keychain items (provider.keychain.accounts, in precedence order; the
// first one present decides the email) plus optional files. cred = { email, secrets: {account: value}, files, raw }.
// `secrets` keeps only items for the effective account; `raw` is everything actually present
// (used to restore exactly).
const items = (p) => p.keychain?.accounts ?? []; // providers may be file-only (no keychain)
const safeEmail = (p, v) => { try { return p.email(v); } catch { return null; } };

function mkCred(p, raw, files) {
  if (p.identity) { // provider knows who is logged in (e.g. a username in its own config)
    const email = p.identity(files);
    return email ? { email, secrets: raw, files, raw } : null;
  }
  // identity comes from the first keychain item present, else from the first file's contents
  const first = items(p).find((a) => a in raw);
  const file = p.files.find((f) => f in files);
  if (!first && !file) return null;
  const email = p.email(first ? raw[first] : Buffer.from(files[file], 'base64').toString('utf8'));
  const secrets = {};
  for (const a of items(p)) if (a in raw && safeEmail(p, raw[a])?.toLowerCase() === email.toLowerCase()) secrets[a] = raw[a];
  return { email, secrets, files, raw };
}

function readLive(p) {
  if (p.read) return p.read(); // provider-specific read (login state lives inside a shared config file)
  const raw = {};
  for (const a of items(p)) { const v = kc.get(p.keychain.service, a); if (v !== null) raw[a] = v; }
  const files = {};
  for (const f of p.files) if (fs.existsSync(f)) files[f] = fs.readFileSync(f).toString('base64');
  return mkCred(p, raw, files);
}

// Makes the live state exactly cred: keychain items and files not in it are deleted.
function writeLive(p, cred) {
  if (p.write) return p.write(cred);
  for (const f of p.files) {
    if (f in cred.files) writeAtomic(f, Buffer.from(cred.files[f], 'base64'));
    else fs.rmSync(f, { force: true });
  }
  for (const a of items(p)) {
    if (a in cred.secrets) kc.set(p.keychain.service, a, cred.secrets[a]);
    else kc.del(p.keychain.service, a);
  }
}

// Make the CLI forget its login locally. Never runs the CLI's logout (could revoke server-side).
function forget(p) {
  writeLive(p, { secrets: {}, files: {} });
}

// Slot backup: one Keychain item per login item ("<cli>:<n>:<account>"), files under slots/<n>/.
function saveSlot(p, n, cred) {
  for (const a of items(p)) {
    if (a in cred.secrets) kc.set(BACKUP, `${p.id}:${n}:${a}`, cred.secrets[a]);
    else kc.del(BACKUP, `${p.id}:${n}:${a}`);
  }
  const fj = path.join(slotDir(p.id, n), 'files.json');
  if (Object.keys(cred.files).length) writeAtomic(fj, JSON.stringify(cred.files));
  else fs.rmSync(fj, { force: true });
}

function loadSlot(p, n) {
  const raw = {};
  for (const a of items(p)) { const v = kc.get(BACKUP, `${p.id}:${n}:${a}`); if (v !== null) raw[a] = v; }
  let files = {};
  try { files = JSON.parse(fs.readFileSync(path.join(slotDir(p.id, n), 'files.json'), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const cred = mkCred(p, raw, files);
  if (!cred) throw new Error(`backup for slot ${n} is missing from the Keychain`);
  return cred;
}

const sameCred = (a, b) => JSON.stringify(a.secrets) === JSON.stringify(b.secrets) && JSON.stringify(a.files) === JSON.stringify(b.files);

function liveOrThrow(p) {
  const live = readLive(p);
  if (!live) throw new Error(`not logged in to ${p.id} (no ${[...items(p).map((a) => `keychain item ${p.keychain.service}/${a}`), ...p.files].join(' or ')})`);
  return live;
}

// Exact process-name match (pgrep -x), never ourselves.
const runningPids = (p) => {
  const r = spawnSync('pgrep', ['-x', p.processName], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split('\n').filter(Boolean).map(Number).filter((n) => n !== process.pid) : [];
};
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// SIGTERM, poll up to ~3s, SIGKILL leftovers. Returns { term, kill } pid lists.
async function closeProcs(pids) {
  const send = (sig, list) => list.forEach((n) => { try { process.kill(n, sig); } catch {} });
  send('SIGTERM', pids);
  for (let i = 0; i < 30 && pids.some(alive); i++) await sleep(100);
  const left = pids.filter(alive);
  send('SIGKILL', left);
  if (left.length) await sleep(200);
  return { term: pids.filter((n) => !left.includes(n)), kill: left };
}

let menuChecked = false; // the menu already asked about running processes; don't nag again
function warnIfRunning(p) {
  if (menuChecked) return;
  const pids = runningPids(p);
  if (pids.length) console.warn(`warning: ${p.processName} is running (pid ${pids.join(', ')}); it may overwrite account changes. Restart it after switching.`);
}

// Menu entry check. Returns false if the user chose Quit.
async function checkRunning(p) {
  const pids = runningPids(p);
  menuChecked = true;
  if (!pids.length) return true;
  console.log(`⚠ ${p.processName} is running (${pids.length} process${pids.length > 1 ? 'es' : ''}) — it may overwrite account changes`);
  const i = await select('What now?', [`Close ${p.processName} and continue`, 'Continue anyway', 'Quit']);
  if (i === null || i === 2) return false;
  if (i === 0) {
    const { term, kill } = await closeProcs(pids);
    console.log(`Closed ${p.processName}: ${term.length} stopped${kill.length ? `, ${kill.length} force-killed` : ''}`);
  }
  return true;
}

const activeSlot = (data, email) => acc.findByEmail(data, email);

// Save the live login into its slot (new slot if the email is new). Returns it, or null if logged out.
function saveLive(p) {
  const live = readLive(p);
  if (!live) return null;
  const r = acc.upsert(load(p.id), live.email);
  saveSlot(p, r.number, live);
  save(p.id, { ...r.data, active: r.number });
  return live;
}

// Usage for all saved accounts of a tool. The live account's own (freshest) credential is used for
// its slot; refreshed tokens are saved to the slot and, if that slot is live, to the live login.
function usageCtx(p) {
  const live = readLive(p);
  const isLive = (slot) => live && live.email.toLowerCase() === slot.email.toLowerCase();
  return {
    getCred: (slot) => (isLive(slot) ? live : loadSlot(p, slot.number)),
    persist: (slot, cred) => { saveSlot(p, slot.number, cred); if (isLive(slot)) writeLive(p, cred); },
    running: () => runningPids(p).length > 0,
    isLive,
  };
}

const commands = {
  // Fully automatic: back up the live login, make the CLI forget it locally (NOT `logout`,
  // which can revoke the refresh token server-side), run the CLI's own login, save the result.
  async add(p) {
    const live = saveLive(p); // 1. nothing is lost: save the current login first
    warnIfRunning(p);
    const restore = () => writeLive(p, live ? { secrets: live.raw, files: live.files } : { secrets: {}, files: {} });
    // 2. forget locally (only the keychain item + files; the server-side session is untouched)
    forget(p);
    let fresh, failure;
    const ignore = () => {}; // Ctrl+C goes to the login child; we must survive to restore
    process.on('SIGINT', ignore);
    try {
      console.log(`Running: ${p.loginCmd.join(' ')} (sign in to the new account in your browser)`);
      const r = spawnSync(p.loginCmd[0], p.loginCmd.slice(1), { stdio: 'inherit' });
      fresh = readLive(p);
      if (r.error) failure = r.error.message;
      else if (r.status !== 0) failure = `login exited with ${r.status ?? r.signal}`;
      else if (!fresh) failure = 'no credential appeared after login';
    } finally { process.off('SIGINT', ignore); }
    if (failure) { // 4. never leave the user logged out
      restore();
      throw new Error(`${failure}; previous login restored`);
    }
    const email = fresh.email;
    const r = acc.upsert(load(p.id), email);
    saveSlot(p, r.number, fresh);
    save(p.id, { ...r.data, active: r.number });
    console.log(`Added ${email}${r.created ? '' : ' (already saved; slot updated)'}`);
  },

  list(p) {
    const data = load(p.id);
    const live = readLive(p);
    const liveEmail = live && live.email;
    const slots = Object.values(data.slots);
    if (!slots.length) return console.log(`no ${p.id} accounts saved. Log in, then run: aswap ${p.id} add`);
    for (const s of slots) {
      const mark = liveEmail && s.email.toLowerCase() === liveEmail.toLowerCase() ? '*' : ' ';
      console.log(`${mark} ${s.number}  ${s.email}  (added ${s.added.slice(0, 10)})`);
    }
    if (liveEmail && !activeSlot(data, liveEmail)) console.log(`\nlive login ${liveEmail} is not saved; run: aswap ${p.id} add`);
  },

  status(p) {
    const data = load(p.id);
    const live = readLive(p);
    if (!live) return console.log(`${p.id}: not logged in`);
    const email = live.email;
    const slot = activeSlot(data, email);
    console.log(`${p.id}: live login ${email}`);
    console.log(slot ? `active slot: ${slot.number}${data.active !== slot.number ? ` (stored label said ${data.active ?? 'none'}; corrected)` : ''}` : 'active slot: none (not saved; run add)');
    if (slot) console.log(`slot backup ${sameCred(live, loadSlot(p, slot.number)) ? 'matches live login' : 'differs from live login (token refreshed since last save)'}`);
  },

  async usage(p, arg) {
    const data = load(p.id);
    const slots = Object.values(data.slots);
    if (!slots.length) return console.log(`no ${p.id} accounts saved`);
    const ctx = usageCtx(p);
    const cache = await use.fetchAll(p, slots, { ...ctx, cache: use.loadCache(p.id) });
    if (arg === '--json') return console.log(JSON.stringify(slots.map((s) => ({ slot: s.number, email: s.email, active: !!ctx.isLive(s), ...cache[s.number] })), null, 2));
    for (const s of slots) console.log(`${ctx.isLive(s) ? '*' : ' '} ${s.number}  ${s.email}   ${use.formatEntry(cache[s.number], false)}`);
  },

  switch(p, arg) {
    const data = load(p.id);
    const target = acc.resolve(data, arg);
    const targetCred = loadSlot(p, target.number);
    const before = readLive(p);
    warnIfRunning(p);

    // Save the outgoing login into its own slot, but only if its email matches that slot.
    if (before) {
      const out = activeSlot(data, before.email);
      if (out) saveSlot(p, out.number, before);
    }
    if (before && sameCred(before, targetCred)) {
      save(p.id, { ...data, active: target.number });
      return console.log(`Already on slot ${target.number}: ${target.email}`);
    }
    if (before && before.email.toLowerCase() === target.email.toLowerCase()) {
      // same account, token refreshed since backup: the save above already updated the slot; keep live as is
      save(p.id, { ...data, active: target.number });
      return console.log(`Already on slot ${target.number}: ${target.email} (slot backup refreshed)`);
    }
    try {
      writeLive(p, targetCred);
      const now = readLive(p);
      if (!now || !sameCred(now, targetCred)) throw new Error('verification after write failed');
    } catch (e) {
      if (before) writeLive(p, { secrets: before.raw, files: before.files }); // restore
      throw new Error(`switch failed, previous login restored: ${e.message}`);
    }
    save(p.id, { ...data, active: target.number });
    console.log(`Switched to slot ${target.number}: ${target.email}`);
  },

  remove(p, arg) {
    const data = load(p.id);
    const s = acc.resolve(data, arg);
    for (const a of items(p)) kc.del(BACKUP, `${p.id}:${s.number}:${a}`);
    fs.rmSync(slotDir(p.id, s.number), { recursive: true, force: true });
    save(p.id, acc.remove(data, s.number));
    console.log(`Removed slot ${s.number}: ${s.email} (live login untouched)`);
  },
};

async function runMenu() {
  const list = Object.values(providers);
  let p = list[0];
  if (list.length > 1) {
    const i = await select('Which tool?', list.map((x) => `${x.name} (${x.id})`));
    if (i === null) return;
    p = list[i];
  }
  if (!(await checkRunning(p))) return;
  for (;;) {
    const data = load(p.id);
    const live = readLive(p);
    const liveEmail = live && live.email;
    const slots = Object.values(data.slots);
    const isActive = (s) => liveEmail && s.email.toLowerCase() === liveEmail.toLowerCase();
    // usage: show cached values at once, then refresh all accounts in parallel as results arrive
    const cache = use.loadCache(p.id);
    let pending = !!p.usage && slots.length > 0;
    const abort = new AbortController();
    const build = () => [...slots.map((s) => {
      const line = p.usage ? use.formatEntry(cache[s.number], pending) : '';
      return `${isActive(s) ? '●' : '○'} ${s.email}${isActive(s) ? '   (active)' : ''}   ${line}`.trimEnd();
    }), '+ Add account', '- Remove account'];
    let update = () => {};
    const done = pending ? use.fetchAll(p, slots, { ...usageCtx(p), cache, signal: abort.signal, onResult: () => update(build()) }).then(() => { pending = false; update(build()); }) : null;
    const i = await select(`${p.name}: pick an account`, build(), (u) => { update = u; });
    abort.abort(); // stop waiting; fetchAll still finishes any token refresh it started
    if (done) await done.catch(() => {});
    if (i === null) return;
    if (i < slots.length) return commands.switch(p, String(slots[i].number));
    if (i === slots.length) return commands.add(p);
    if (!slots.length) { console.log('nothing to remove'); return; }
    const j = await select('Remove which account?', slots.map((s) => s.email));
    if (j === null) continue;
    if (await confirm(`Remove ${slots[j].email}? (your live login is not touched)`)) return commands.remove(p, String(slots[j].number));
  }
}

export async function main(argv) {
  if (process.platform !== 'darwin') throw new Error(`only macOS is supported for now (platform: ${process.platform})`);
  const [cli, cmd, arg] = argv;
  if (!cli) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) return console.log(USAGE);
    return runMenu();
  }
  const p = providers[cli];
  if (!p || !commands[cmd]) { console.error(USAGE); process.exitCode = 2; return; }
  if ((cmd === 'switch' || cmd === 'remove') && !arg) throw new Error(`${cmd} needs a slot number or email`);
  await commands[cmd](p, arg);
}

// exported for tests/ad-hoc use
export { saveLive, commands, providers, readLive, writeLive };
