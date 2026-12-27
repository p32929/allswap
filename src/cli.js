import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import * as kc from './keychain.js';
import * as secrets from './secrets.js';
import * as procs from './procs.js';
import * as acc from './accounts.js';
import { load, save, slotDir, cliDir, writeAtomic, writeLastSwitch } from './store.js';
import claude from './providers/claude.js';
import agy from './providers/agy.js';
import codex from './providers/codex.js';
import copilot from './providers/copilot.js';
import codebuddy from './providers/codebuddy.js';
import kilo from './providers/kilo.js';
import clixad from './providers/clixad.js';
import freebuff from './providers/freebuff.js';
import sparrowcodes from './providers/sparrowcodes.js';
import omi from './providers/omi.js';
import neuron from './providers/neuron.js';
import kiro from './providers/kiro.js';
import cursor from './providers/cursor.js';
import ob1 from './providers/ob1.js';
import vibe from './providers/vibe.js';
import { dashboard } from './dashboard.js';
import * as use from './usage.js';
import { runAuto } from './auto.js';
import * as upd from './update.js';

const providers = { claude, agy, codex, copilot, vibe, codebuddy, kilo, clixad, freebuff, sparrowcodes, omi, neuron, kiro, cursor, ob1 };
// A provider with `platforms` (e.g. ['darwin']) only works there; without it, everywhere.
const supported = (p) => !p.platforms || p.platforms.includes(process.platform);
const UNSUPPORTED = 'not supported on this OS yet';
const USAGE = `usage: aswap (or allswap)   open the dashboard (needs a terminal)\n       aswap auto [--dry-run]   switch accounts before limits are hit (--dry-run: one pass, only prints)\n\nscripting: aswap <cli> <add|list|status|usage [--json]|switch <n|email>|relogin <n|email>|remove <n|email>>   (clis: ${Object.keys(providers).join(', ')})`;

// A login = a set of keychain items (provider.keychain.accounts, in precedence order; the
// first one present decides the email) plus optional files. cred = { email, secrets: {account: value}, files, raw }.
// `secrets` keeps only items for the effective account; `raw` is everything actually present
// (used to restore exactly).
const items = (p) => p.keychain?.accounts ?? p.secretKeys ?? []; // secret names (providers with own read/write may have no `keychain`)
const safeEmail = (p, v) => { try { return p.email(v); } catch { return null; } };
// An error the dashboard can explain: message = what failed (short), detail = why (lines), fix = what to do.
const fail = (message, detail = [], fix) => Object.assign(new Error(message), { detail, fix });

function mkCred(p, raw, files) {
  if (p.identity) { // provider knows who is logged in (e.g. a username in its own config)
    const email = p.identity(files, raw);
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
  if (!supported(p)) return null;
  if (p.read) return p.read(); // provider-specific read (login state lives inside a shared config file)
  const raw = {};
  for (const a of items(p)) { const v = kc.get(p.keychain.service, a); if (v !== null) raw[a] = v; }
  const files = {};
  for (const f of p.files) if (fs.existsSync(f)) files[f] = fs.readFileSync(f).toString('base64');
  try { return mkCred(p, raw, files); } catch { return null; } // an unreadable/empty login file counts as logged out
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
  if (p.usable && !p.usable(cred)) return false; // e.g. a signed-out (blanked) login: keep the good saved copy
  for (const a of items(p)) {
    if (a in cred.secrets) secrets.set(p.id, n, a, cred.secrets[a]);
    else secrets.del(p.id, n, a);
  }
  const fj = path.join(slotDir(p.id, n), 'files.json');
  if (Object.keys(cred.files).length) writeAtomic(fj, JSON.stringify(cred.files));
  else fs.rmSync(fj, { force: true });
}

function loadSlot(p, n) {
  const raw = {};
  for (const a of items(p)) { const v = secrets.get(p.id, n, a); if (v !== null) raw[a] = v; }
  let files = {};
  try { files = JSON.parse(fs.readFileSync(path.join(slotDir(p.id, n), 'files.json'), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const cred = mkCred(p, raw, files);
  if (!cred) throw fail(`the saved login of slot ${n} is broken (missing or incomplete)`, ['Part of its saved copy is gone, so it can\'t be put back.'], 'select it and press l to sign in again');
  return cred;
}

// A slot's saved login, refused when it belongs to another account than the slot's label: installing it would
// sign the tool in as someone else (or out), and its usage would be shown under the wrong name.
function slotCred(p, slot) {
  const cred = loadSlot(p, slot.number);
  if (cred.email.toLowerCase() !== slot.email.toLowerCase()) throw fail(`the saved login of slot ${slot.number} is broken (another account's)`, [`Its saved copy is ${cred.email}'s login, not ${slot.email}'s; switching to it would sign ${p.name} in as the wrong account.`], `select ${slot.email} and press l to sign in again`);
  return cred;
}

// p.comparable(cred), if a provider has it, drops what may differ without being another login (e.g. where a token is stored).
const sameCred = (a, b, p) => {
  const c = (x) => (p?.comparable ? p.comparable(x) : x);
  const [x, y] = [c(a), c(b)];
  return JSON.stringify(x.secrets) === JSON.stringify(y.secrets) && JSON.stringify(x.files) === JSON.stringify(y.files);
};

// Why a login read back after writing doesn't match what was written (names only, never secret values).
function mismatch(p, now, want, target) {
  if (!now) return `After writing, ${p.name} shows no login at all (its login format may have changed, or it was cleared right away).`;
  if (now.email.toLowerCase() !== target.email.toLowerCase()) return `After writing, ${p.name} reports ${now.email} instead of ${target.email}.`;
  const a = p.comparable ? p.comparable(now) : now, b = p.comparable ? p.comparable(want) : want;
  const diff = (x, y) => [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => JSON.stringify(x[k]) !== JSON.stringify(y[k])).map((k) => path.basename(k));
  const parts = [...diff(a.secrets ?? {}, b.secrets ?? {}).map((k) => `secret "${k}"`), ...diff(a.files ?? {}, b.files ?? {}).map((k) => `file "${k}"`)];
  return `After writing, ${p.name}'s login reads back different from the saved one (${parts.join(', ') || 'unknown part'}).`;
}

function liveOrThrow(p) {
  const live = readLive(p);
  if (!live) throw new Error(`not logged in to ${p.id} (no ${[...items(p).map((a) => `keychain item ${p.keychain.service}/${a}`), ...p.files].join(' or ')})`);
  return live;
}

// Running processes of a tool: exact process name (pgrep -x) by default; providers whose tool runs
// under an interpreter (node/python scripts) set `processMatch`, a regex on the full command line
// (pgrep -f). Never ourselves or an ancestor.
const runningPids = (p) => (supported(p) ? procs.runningPids(p) : []);
const { closeProcs } = procs;

function warnIfRunning(p) {
  const pids = runningPids(p);
  if (pids.length) console.warn(`warning: ${p.processName} is running (pid ${pids.join(', ')}); it may overwrite account changes. Restart it after switching.`);
}

const activeSlot = (data, email) => acc.findByEmail(data, email);

// Save the live login into its slot (new slot if the email is new). Returns it, or null if logged out.
// A logged-in account that aswap hasn't saved yet (e.g. logged in before aswap existed) is saved
// automatically, so every account shows without having to "add" it first. Returns true if it saved one.
// One-time import of accounts another tool saved before (p.importExisting). A marker file stops it from running
// again, with its skip notes; delete ~/.aswap/<cli>/imported.json to retry.
const importMarker = (p) => path.join(cliDir(p.id), 'imported.json');
function importOnce(p, live) {
  if (!p.importExisting || fs.existsSync(importMarker(p))) return;
  let r;
  try { r = p.importExisting({ skipEmail: live?.email }); } catch (e) { r = { creds: [], notes: [`import failed: ${e.message}`] }; }
  if (!r) return; // nothing to import
  let n = 0;
  for (const cred of r.creds) {
    if (activeSlot(load(p.id), cred.email)) continue;
    const u = acc.upsert(load(p.id), cred.email);
    saveSlot(p, u.number, cred);
    save(p.id, u.data);
    n++;
  }
  writeAtomic(importMarker(p), JSON.stringify({ at: new Date().toISOString(), imported: n, notes: r.notes }, null, 2) + '\n');
}

function adopt(p, live = readLive(p)) {
  if (supported(p)) importOnce(p, live);
  if (!live || activeSlot(load(p.id), live.email) || acc.wasRemoved(load(p.id), live.email)) return false; // removed by the user: don't bring it back
  const r = acc.upsert(load(p.id), live.email);
  saveSlot(p, r.number, live);
  save(p.id, { ...r.data, active: r.number });
  return true;
}

function saveLive(p) {
  const live = readLive(p);
  if (!live) return null;
  if (acc.wasRemoved(load(p.id), live.email)) return live; // the user removed it: keep it removed (still restorable)
  const r = acc.upsert(load(p.id), live.email);
  saveSlot(p, r.number, live);
  save(p.id, { ...r.data, active: r.number });
  return live;
}

// Usage for all saved accounts of a tool. The live account's own (freshest) credential is used for
// its slot; refreshed tokens are saved to the slot and, if that slot is live, to the live login.
// Saved accounts of a tool: [{ number, email }]. Throws for a tool this OS doesn't support.
const slotsOf = (p) => { if (!supported(p)) throw new Error(UNSUPPORTED); return acc.sorted(load(p.id)); };

function usageCtx(p) {
  const live = readLive(p);
  const isLive = (slot) => live && live.email.toLowerCase() === slot.email.toLowerCase();
  return {
    getCred: (slot) => (isLive(slot) ? live : slotCred(p, slot)),
    persist: (slot, cred) => { saveSlot(p, slot.number, cred); if (isLive(slot)) writeLive(p, cred); },
    running: () => runningPids(p).length > 0,
    isLive,
  };
}

const commands = {
  // Fully automatic: back up the live login, make the CLI forget it locally (NOT `logout`,
  // which can revoke the refresh token server-side), run the CLI's own login, save the result.
  // expect = the email of an existing account when signing in again (relogin): the new login must be
  // that same account, and the account that was live before stays live.
  async add(p, expect) {
    const same = (e) => String(e).toLowerCase() === String(expect).toLowerCase();
    if (p.signIn) { // the provider signs in somewhere safe: the live login is never touched
      const fresh = await p.signIn();
      if (expect && !same(fresh.email)) throw new Error(`signed in as ${fresh.email}, not ${expect}; nothing was changed`);
      if (expect && same(readLive(p)?.email ?? '')) writeLive(p, fresh); // it was the live account: replace the dead login
      const r = acc.upsert(load(p.id), fresh.email);
      saveSlot(p, r.number, fresh);
      save(p.id, r.data);
      return console.log(`Added ${fresh.email}${r.created ? '' : ' (already saved; slot updated)'}. Switch to it with: aswap ${p.id} switch ${r.number}`);
    }
    console.log('Saving your current login first…');
    const live = saveLive(p); // 1. nothing is lost: save the current login first
    warnIfRunning(p);
    const restore = () => writeLive(p, live ? { secrets: live.raw, files: live.files } : { secrets: {}, files: {} });
    // 2. forget locally (only the keychain item + files; the server-side session is untouched)
    forget(p);
    let fresh, failure;
    const ignore = () => {}; // Ctrl+C goes to the login child; we must survive to restore
    process.on('SIGINT', ignore);
    try {
      console.log(`Running: ${p.loginCmd.join(' ')} ${p.loginNote ?? '(sign in to the new account in your browser)'}`);
      const r = spawnSync(p.loginCmd[0], p.loginCmd.slice(1), { stdio: 'inherit', shell: process.platform === 'win32' });
      console.log('\nLogin finished. Saving the new account…');
      fresh = readLive(p);
      if (r.error) failure = r.error.message;
      else if (r.status !== 0 && !p.loginIgnoresExit) failure = `login exited with ${r.status ?? r.signal}`;
      else if (!fresh) failure = 'no credential appeared after login';
    } finally { process.off('SIGINT', ignore); }
    if (failure) { // 4. never leave the user logged out
      restore();
      throw new Error(`${failure}; previous login restored`);
    }
    if (p.resolveIdentity) { try { await p.resolveIdentity(fresh); } catch {} fresh = readLive(p) ?? fresh; } // e.g. look up the account email
    if (expect && !same(fresh.email)) { restore(); throw new Error(`signed in as ${fresh.email}, not ${expect}; previous login restored`); }
    if (expect) { // relogin: save the new login into that account's slot; keep whoever was live before
      const slot = acc.findByEmail(load(p.id), expect);
      saveSlot(p, slot.number, fresh);
      if (live && !same(live.email)) restore();
      return console.log(`Signed in again as ${fresh.email}`);
    }
    const email = fresh.email;
    const r = acc.upsert(load(p.id), email);
    saveSlot(p, r.number, fresh);
    save(p.id, { ...r.data, active: r.number });
    console.log(`Added ${email}${r.created ? '' : ' (already saved; slot updated)'}`);
  },

  async relogin(p, arg) {
    const s = acc.resolve(load(p.id), arg);
    await commands.add(p, s.email);
  },

  list(p) {
    const live = readLive(p);
    adopt(p, live);
    const data = load(p.id);
    const liveEmail = live && live.email;
    const slots = acc.sorted(data);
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
    try { for (const n of JSON.parse(fs.readFileSync(importMarker(p), 'utf8')).notes ?? []) console.log(`import: ${n}`); } catch {}
    console.log(slot ? `active slot: ${slot.number}${data.active !== slot.number ? ` (stored label said ${data.active ?? 'none'}; corrected)` : ''}` : 'active slot: none (not saved; run add)');
    if (slot) console.log(`slot backup ${sameCred(live, loadSlot(p, slot.number), p) ? 'matches live login' : 'differs from live login (token refreshed since last save)'}`);
  },

  async usage(p, arg) {
    adopt(p);
    const slots = slotsOf(p);
    if (!slots.length) return console.log(`no ${p.id} accounts saved`);
    const ctx = usageCtx(p);
    const cache = await use.fetchAll(p, slots, { ...ctx, cache: use.loadCache(p.id) });
    if (arg === '--json') return console.log(JSON.stringify(slots.map((s) => ({ slot: s.number, email: s.email, active: !!ctx.isLive(s), ...cache[s.number] })), null, 2));
    for (const s of slots) console.log(`${ctx.isLive(s) ? '*' : ' '} ${s.number}  ${s.email}   ${use.formatEntry(cache[s.number], false)}`);
  },

  switch(p, arg) {
    const data = load(p.id);
    const target = acc.resolve(data, arg);
    const targetCred = slotCred(p, target);
    const before = readLive(p);
    warnIfRunning(p);

    // Save the outgoing login into its own slot, but only if its email matches that slot.
    if (before) {
      const out = activeSlot(data, before.email);
      if (out) saveSlot(p, out.number, before);
    }
    if (before && sameCred(before, targetCred, p)) {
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
      if (!now || !sameCred(now, targetCred, p)) throw fail('verification', [mismatch(p, now, targetCred, target)]);
    } catch (e) {
      const why = e.message === 'verification' ? e.detail : [`Writing the login failed: ${e.message}`];
      let back = before ? `Your previous login (${before.email}) is back in place.` : `${p.name} had no login before, so it is signed out now.`;
      if (before) try { writeLive(p, { secrets: before.raw, files: before.files }); } catch (re) { back = `Putting your previous login (${before.email}) back ALSO failed: ${re.message}`; }
      const busy = runningPids(p).length > 0;
      throw fail(`couldn't switch ${p.name} to ${target.email}`, [...why, ...(busy ? [`${p.name} is running and may have rewritten its login during the switch.`] : []), back],
        busy ? `press k to close ${p.name}, then switch again` : 'try again; if it keeps failing, press l on that account to sign in again');
    }
    save(p.id, { ...data, active: target.number });
    const from = before && activeSlot(data, before.email);
    if (from && from.number !== target.number) writeLastSwitch(p.id, { from: from.number, to: target.number, at: Date.now() });
    console.log(`Switched to slot ${target.number}: ${target.email}`);
  },

  remove(p, arg) {
    const data = load(p.id);
    const s = acc.resolve(data, arg);
    for (const a of items(p)) secrets.del(p.id, s.number, a);
    fs.rmSync(slotDir(p.id, s.number), { recursive: true, force: true });
    let live = null;
    try { live = readLive(p); } catch {}
    save(p.id, acc.remove(data, s.number, { live: live?.email?.toLowerCase() === s.email.toLowerCase() }));
    console.log(`Removed slot ${s.number}: ${s.email} (live login untouched)`);
  },
};

export async function main(argv) {
  if (argv[0] === '-v' || argv[0] === '--version') return console.log(upd.installed());
  const [cli, cmd, arg] = argv;
  const api = { providers, readLive, adopt, slots: slotsOf, usageCtx, runningPids, closeProcs, commands };
  if (!cli) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) return console.log(USAGE);
    return dashboard(api);
  }
  if (cli === 'auto') return runAuto(api, { dryRun: argv.includes('--dry-run') });
  const p = providers[cli];
  if (!p || !commands[cmd]) { console.error(USAGE); process.exitCode = 2; return; }
  if (!supported(p)) throw new Error(`${p.name}: ${UNSUPPORTED} (${process.platform})`);
  if ((cmd === 'switch' || cmd === 'remove' || cmd === 'relogin') && !arg) throw new Error(`${cmd} needs a slot number or email`);
  await commands[cmd](p, arg);
  const latest = upd.available();
  if (latest && !argv.includes('--json')) console.error(process.stderr.isTTY ? `\x1b[2mupdate ${latest} available: npm i -g allswap@latest\x1b[0m` : `update ${latest} available: npm i -g allswap@latest`);
}

// exported for tests/ad-hoc use
export { saveLive, commands, providers, readLive, writeLive, adopt, usageCtx, loadSlot, slotCred };
