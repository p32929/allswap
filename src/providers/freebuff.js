// Freebuff (a Codebuff variant: node launcher + native binary in ~/.config/manicode/). The login is
//   ~/.config/manicode/credentials.json: { default: { id, name, email, fingerprintId, fingerprintHash,
//                                                      tokenStore: "keychain" } }   (profile, no token)
//   Keychain "freebuff-cli" / account = that file's path: the auth token (a UUID); /usr/bin/security is
//   in the item's ACL, so reading it needs no prompt.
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
import { writeAtomic } from '../store.js';

const CREDS = path.join(os.homedir(), '.config', 'manicode', 'credentials.json');
const SERVICE = 'freebuff-cli';
const readRaw = () => fs.readFileSync(CREDS, 'utf8');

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
  read() {
    let cfg;
    try { cfg = JSON.parse(readRaw()); } catch { return null; }
    const { authToken, ...profile } = cfg.default || {};
    let token = authToken;
    if (!token) { try { token = kc.get(SERVICE, CREDS); } catch { token = null; } }
    const email = labelOf(profile);
    return token && email ? { email, secrets: { token }, files: { profile: JSON.stringify(profile) }, raw: { token } } : null;
  },
  // Empty cred = forget: drop the profile and the Keychain token; any other keys in the file stay.
  write(cred) {
    let text = '', cfg = {};
    try { text = readRaw(); cfg = JSON.parse(text); } catch {}
    const pretty = !text || text.includes('\n'), nl = !text || text.endsWith('\n');
    if (!cred.secrets.token) { delete cfg.default; kc.del(SERVICE, CREDS); }
    else {
      const profile = JSON.parse(cred.files.profile);
      if (profile.tokenStore === 'keychain' || !profile.tokenStore) kc.set(SERVICE, CREDS, cred.secrets.token);
      else profile.authToken = cred.secrets.token;
      cfg.default = profile;
    }
    writeAtomic(CREDS, JSON.stringify(cfg, null, pretty ? 2 : 0) + (nl ? '\n' : ''));
  },
  async usage(cred, { signal }) {
    const r = await fetch('https://www.codebuff.com/api/v1/freebuff/session', { signal, headers: { authorization: `Bearer ${cred.secrets.token}`, 'user-agent': 'aswap' } });
    if (!r.ok) throw new Error(r.status === 401 ? 'login rejected' : `HTTP ${r.status} from session`);
    return sessionItems(await r.json());
  },
};
