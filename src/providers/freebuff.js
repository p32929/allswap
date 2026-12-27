// Freebuff (a Codebuff variant: node launcher + native binary in ~/.config/manicode/). The login is
//   ~/.config/manicode/credentials.json: { default: { id, name, email, fingerprintId, fingerprintHash,
//                                                      tokenStore: "keychain" } }   (profile, no token)
//   Keychain "freebuff-cli" / account = that file's path: the auth token (a UUID). Freebuff writes the item
//   itself, which leaves only Freebuff in its access list: every read by /usr/bin/security makes macOS ask for
//   the keychain password. So aswap reads it only after Freebuff changed it (a new sign-in), keeping its own copy
//   in aswap's store (no prompts); the item's change date is read without decrypting (never asks).
//   A switch puts the token in the file as authToken (Freebuff reads that first) instead of the Keychain;
//   Freebuff moves it into the Keychain itself on its next start (live.json pending -> that change is ours).
// A slot = the `default` profile + that token. ~/.config/manicode/device-key.json (one device keypair
// with a per-user registrations map) is shared and left alone. NOT tested with a real login switch.
// If tokenStore is not "keychain", the token is in default.authToken instead (handled, untested).
// Usage: GET https://www.codebuff.com/api/v1/freebuff/session (Bearer token) ->
//   { freebucks: { daily: { limit, spent, remaining, resetAt }, wallet: { balance, monthlyBonus } } }
// The daily freebucks allowance is a real total: remaining / limit. Wallet balance has no total: note.
// Process: `freebuff` is a node launcher that runs the native ~/.config/manicode/freebuff; processMatch
// matches either command line.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as kc from '../keychain.js';
import * as secrets from '../secrets.js';
import { writeAtomic, cliDir } from '../store.js';

const CREDS = path.join(os.homedir(), '.config', 'manicode', 'credentials.json');
const SERVICE = 'freebuff-cli';
const readRaw = () => fs.readFileSync(CREDS, 'utf8');
// live.json: { email, mdat } of the Keychain item when aswap last read it, or pending: true after aswap wrote the token
const MIRROR = () => path.join(cliDir('freebuff'), 'live.json');
const readMirror = () => { try { return JSON.parse(fs.readFileSync(MIRROR(), 'utf8')); } catch { return {}; } };
const saveMirror = (m) => { try { fs.mkdirSync(path.dirname(MIRROR()), { recursive: true, mode: 0o700 }); writeAtomic(MIRROR(), JSON.stringify(m) + '\n'); } catch {} };
const ownCopy = () => { try { return secrets.get('freebuff', 'live', 'token'); } catch { return null; } };

// The live token without a Keychain prompt when possible: aswap's own copy while the item is unchanged (or the
// change is Freebuff moving the token aswap gave it); else the one read that may ask.
function keychainToken(email) {
  const m = readMirror(), now = kc.modified(SERVICE, CREDS);
  if (m.email === email && (m.mdat === now || m.pending)) {
    const t = ownCopy();
    if (t) { if (m.pending) saveMirror({ email, mdat: now }); return t; }
  }
  let t = null;
  try { t = kc.get(SERVICE, CREDS); } catch {}
  if (t) { try { secrets.set('freebuff', 'live', 'token', t); saveMirror({ email, mdat: now }); } catch {} }
  return t;
}

export function labelOf(profile) {
  return profile.email || profile.name || (profile.id ? `freebuff ${String(profile.id).slice(0, 8)}` : null);
}

// s = the /api/v1/freebuff/session response (shape documented above). freebucks.daily is the daily allowance; any other
// freebucks pool with { limit, remaining, resetAt } (e.g. weekly / monthly on subscriptions) is listed the same way, and
// the wallet (pay-as-you-go top-up, no total) rides along as a note. Per-model rateLimitsByModel and the plan tier table
// are not account-wide limits and are ignored.
export function sessionItems(s) {
  const d = s?.freebucks?.daily;
  if (!d || typeof d.remaining !== 'number' || !(d.limit > 0)) throw new Error('unexpected session response');
  const wallet = s.freebucks.wallet?.balance;
  const pct = (p) => Math.max(0, Math.min(100, Math.round((p.remaining / p.limit) * 100)));
  const items = [{ label: 'daily', percentLeft: pct(d), resetsAt: d.resetAt || null, note: wallet > 0 ? `+${wallet} wallet` : `${d.remaining}/${d.limit}` }];
  for (const [k, p] of Object.entries(s.freebucks)) {
    if (k !== 'daily' && p && typeof p === 'object' && p.limit > 0 && typeof p.remaining === 'number') items.push({ label: k.slice(0, 12), percentLeft: pct(p), resetsAt: p.resetAt || null, note: `${p.remaining}/${p.limit}` });
  }
  return items;
}

export default {
  platforms: ['darwin'], // login lives in the macOS Keychain; Linux/Windows secret stores not mapped yet
  id: 'freebuff',
  name: 'Freebuff',
  loginCmd: ['freebuff', 'login'],
  processName: 'freebuff',
  processMatch: '/freebuff( |$)',
  secretKeys: ['token'],
  files: [],
  identity: (files) => (files.profile ? labelOf(JSON.parse(files.profile)) : null),
  // Same login whether the token sits in the file or the Keychain: tokenStore only says where (older saves lack it).
  comparable(cred) {
    if (!cred.files?.profile) return cred;
    const { tokenStore, authToken, ...rest } = JSON.parse(cred.files.profile);
    return { ...cred, files: { ...cred.files, profile: JSON.stringify(rest) } };
  },
  read() {
    let cfg;
    try { cfg = JSON.parse(readRaw()); } catch { return null; }
    // The profile in the form Freebuff writes it (tokenStore "keychain" last), whether the token is in the file (after an
    // aswap switch) or the Keychain: so a login read back after a switch is identical to the saved one.
    const { authToken, tokenStore, ...rest } = cfg.default || {};
    const profile = { ...rest, tokenStore: 'keychain' };
    const email = labelOf(profile);
    const token = authToken || (email ? keychainToken(email) : null);
    return token && email ? { email, secrets: { token }, files: { profile: JSON.stringify(profile) }, raw: { token } } : null;
  },
  // Empty cred = forget: drop the profile and the Keychain token; any other keys in the file stay.
  write(cred) {
    let text = '', cfg = {};
    try { text = readRaw(); cfg = JSON.parse(text); } catch {}
    const pretty = !text || text.includes('\n'), nl = !text || text.endsWith('\n');
    if (!cred.secrets.token) { delete cfg.default; kc.del(SERVICE, CREDS); saveMirror({}); }
    else { // in the file, not the Keychain (a write there would ask too); Freebuff moves it on its next start
      const { tokenStore, authToken, ...profile } = JSON.parse(cred.files.profile);
      cfg.default = { ...profile, authToken: cred.secrets.token };
      secrets.set('freebuff', 'live', 'token', cred.secrets.token);
      saveMirror({ email: labelOf(profile), pending: true });
    }
    writeAtomic(CREDS, JSON.stringify(cfg, null, pretty ? 2 : 0) + (nl ? '\n' : ''));
  },
  async usage(cred, { signal }) {
    const r = await fetch('https://www.codebuff.com/api/v1/freebuff/session', { signal, headers: { authorization: `Bearer ${cred.secrets.token}`, 'user-agent': 'aswap' } });
    if (!r.ok) throw new Error(r.status === 401 ? 'login rejected' : `HTTP ${r.status} from session`);
    return sessionItems(await r.json());
  },
};
