// Clixad (`clixad-pow`, a node script: "free AI coding funded by ads"). The login lives inside
// ~/.clixad/config.json, which ALSO holds settings (model, seenNotices, turns), so a slot is only the
// login fields: { token, userId, email, login, tokenGateway }. The token (52 chars) is kept in the aswap
// Keychain slot item; the rest is the "profile" (no secrets). Label = the email field.
// `clixad-pow logout` just forgets the token; `clixad-pow login [email]` signs in (inherits the terminal).
// Usage: GET <tokenGateway>/v1/wallet with Bearer token (what `clixad-pow wallet` shows):
//   { balance, free_tier: { daily_credits: 120000, extra_credits, credits_left, ... }, ... }
// The free daily limit has a real total (resets 00:00 UTC), so it is a percent bar:
//   credits_left / (daily_credits + extra_credits), or 0 when free_tier.turns_left is 0 for every model (Clixad then
//   refuses with "Out of credits"). Paid/earned `balance` has no total: shown as a note.
// Process: `clixad-pow` is a node script, so processMatch matches its command line.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeAtomic } from '../store.js';

const CONFIG = path.join(os.homedir(), '.clixad', 'config.json');
const FIELDS = ['userId', 'email', 'login', 'tokenGateway']; // profile fields saved with the token
const readCfg = () => JSON.parse(fs.readFileSync(CONFIG, 'utf8'));

export function labelOf(profile) {
  return profile.email || profile.login || (profile.userId ? `clixad ${String(profile.userId).slice(0, 8)}` : null);
}

// wallet = the /v1/wallet response (shape documented above). Returns usage items.
export function walletItems(w, now = Date.now()) {
  const f = w?.free_tier;
  if ((!f || typeof f.credits_left !== 'number') && w?.balance > 0) return [{ label: 'credits', text: `${Number(w.balance).toLocaleString('en-US')} credits` }]; // paid-only wallet: a balance has no total
  if (!f || typeof f.credits_left !== 'number') throw new Error('unexpected wallet response');
  const total = (f.daily_credits || 0) + (f.extra_credits || 0);
  if (!(total > 0)) throw new Error('no free limit reported');
  const d = new Date(now);
  const reset = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)).toISOString();
  // free_tier.turns_left (per free model) is what Clixad actually enforces: with every model at 0 it answers
  // "Out of credits" even though credits_left still reads the full daily amount.
  const turns = f.turns_left && typeof f.turns_left === 'object' ? Object.values(f.turns_left).filter((n) => typeof n === 'number') : [];
  const noTurns = turns.length > 0 && turns.every((n) => n <= 0);
  const notes = [noTurns ? 'no free turns left today' : null, w.balance > 0 ? `+${Number(w.balance).toLocaleString('en-US')} credits` : null].filter(Boolean);
  return [{
    label: 'free',
    percentLeft: noTurns ? 0 : Math.max(0, Math.min(100, Math.round((f.credits_left / total) * 100))),
    resetsAt: reset,
    note: notes.length ? notes.join(', ') : undefined,
  }];
}

export default {
  id: 'clixad',
  name: 'Clixad',
  loginCmd: ['clixad-pow', 'login'],
  processName: 'clixad-pow',
  processMatch: '/clixad(-pow)?( |$)|clixad-pow/dist/clixad',
  secretKeys: ['token'],
  files: [],
  identity: (files) => (files.profile ? labelOf(JSON.parse(files.profile)) : null),
  read() {
    let cfg;
    try { cfg = readCfg(); } catch { return null; }
    if (!cfg.token) return null;
    const profile = Object.fromEntries(FIELDS.filter((k) => cfg[k] !== undefined).map((k) => [k, cfg[k]]));
    const email = labelOf(profile);
    return email ? { email, secrets: { token: cfg.token }, files: { profile: JSON.stringify(profile) }, raw: { token: cfg.token } } : null;
  },
  // Empty cred = forget: drop only the login fields; model/notices/turns stay.
  write(cred) {
    let cfg = {};
    try { cfg = readCfg(); } catch {}
    const login = cred.secrets.token ? { token: cred.secrets.token, ...JSON.parse(cred.files.profile) } : {};
    const rest = Object.entries(cfg).filter(([k]) => !['token', ...FIELDS].includes(k));
    // Keep Clixad's own key order (model, token, userId, email, login, tokenGateway, ...) so a restore is byte-identical.
    const out = Object.fromEntries([...rest.filter(([k]) => k === 'model'), ...['token', ...FIELDS].filter((k) => k in login).map((k) => [k, login[k]]), ...rest.filter(([k]) => k !== 'model')]);
    writeAtomic(CONFIG, JSON.stringify(out, null, 2) + '\n');
  },
  async usage(cred, { signal }) {
    const gw = JSON.parse(cred.files.profile).tokenGateway || 'https://clixad.onrender.com';
    const r = await fetch(`${gw}/v1/wallet`, { signal, headers: { authorization: `Bearer ${cred.secrets.token}`, 'user-agent': 'aswap' } });
    if (!r.ok) throw new Error(r.status === 401 ? 'login rejected' : `HTTP ${r.status} from wallet`);
    return walletItems(await r.json());
  },
};
