// OB-1 CLI (`ob1`, an npm/Homebrew package that runs on Bun). NOT TESTED WITH A REAL LOGIN (the author's
// machine is on the keyless "free" provider profile, so there is no auth.json); written from the CLI's source.
// Login = ONE file, ~/.ob1/auth.json (or $OB1_SETTINGS_DIR/auth.json), { token } (0600): a per-user bearer
// token for the managed server, handed to the CLI by `ob1 login`'s browser flow. Settings are the separate
// settings.json, so the auth file is swapped whole. `ob1 logout` just deletes the file (we never run it).
// The OB1_TOKEN environment variable overrides the file in the CLI; not handled here.
// Label: an email claim if the token turns out to be a JWT with one; otherwise a fingerprint "ob1 …ab12"
// (last 4 chars of the token). The server has no account endpoint the CLI uses, so there is no email lookup.
// Usage: GET https://ob1-api.overbrilliant.com/v1/billing/status (Bearer token; what the CLI's /usage and
// footer meter use) -> { plan, credits_remaining, credits_per_month, month: { cap, used } } in US dollars.
// The monthly credit pool (cap) is the real total: (cap - used) / cap. With no cap (free plan) the fallback
// is Kilo's: 0% when the balance is <= 0, else balance / the largest balance seen (peak.json, per token
// fingerprint, no secrets).
// Process: the npm shim (node .../ob1/bin/ob1.mjs) and the Bun child (.../ob1/src/index.ts), or a compiled `ob1`.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cliDir, writeAtomic } from '../store.js';

const AUTH = path.join(process.env.OB1_SETTINGS_DIR || path.join(os.homedir(), '.ob1'), 'auth.json');

const jwtEmail = (t) => { try { return JSON.parse(Buffer.from(String(t).split('.')[1], 'base64url')).email || null; } catch { return null; } };
export function labelOf(text) {
  const token = JSON.parse(text).token;
  if (!token) throw new Error('no token in ob1 auth.json');
  return jwtEmail(token) || `ob1 …${String(token).slice(-4)}`;
}

const peakFile = () => path.join(cliDir('ob1'), 'peak.json');
const readPeaks = () => { try { return JSON.parse(fs.readFileSync(peakFile(), 'utf8')); } catch { return {}; } };
const usd = (n) => `$${(n ?? 0).toFixed(2)}`;

// s = the /v1/billing/status response; peak = the largest balance seen for this login.
// Returns { items, peak }.
export function statusItems(s, peak) {
  if (!s || typeof s !== 'object') throw new Error('unexpected billing response');
  const cap = s.month?.cap ?? s.credits_per_month;
  if (cap > 0) {
    const used = s.month?.used ?? Math.max(0, cap - (s.credits_remaining ?? 0));
    return { items: [{ label: 'credits', percentLeft: Math.max(0, Math.min(100, Math.round(((cap - used) / cap) * 100))), resetsAt: null, note: `${usd(used)}/${usd(cap)}` }], peak };
  }
  const bal = s.credits_remaining ?? 0;
  const p = Math.max(peak || 0, bal);
  const percent = bal > 0 ? Math.max(0, Math.min(100, Math.round((bal / p) * 100))) : 0;
  return { items: [{ label: 'credits', percentLeft: percent, resetsAt: null, note: s.plan === 'free' && !(bal > 0) ? 'free plan' : usd(bal) }], peak: p };
}

export default {
  id: 'ob1',
  name: 'OB-1',
  loginCmd: ['ob1', 'login'],
  processName: 'ob1',
  processMatch: '@overbrilliant/ob1/(bin/ob1\\.mjs|src/index\\.ts)', // the real program paths only; a bare /ob1 matched unrelated command lines
  files: [AUTH],
  email: labelOf,
  async usage(cred, { signal }) {
    const token = JSON.parse(Buffer.from(cred.files[AUTH], 'base64').toString('utf8')).token;
    const r = await fetch('https://ob1-api.overbrilliant.com/v1/billing/status', { signal, headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'user-agent': 'aswap' } });
    if (!r.ok) throw new Error(r.status === 401 ? 'login rejected' : `HTTP ${r.status} from billing`);
    const fp = crypto.createHash('sha256').update(token).digest('hex').slice(0, 12);
    const { items, peak } = statusItems(await r.json(), readPeaks()[fp]);
    if (peak && peak !== readPeaks()[fp]) writeAtomic(peakFile(), JSON.stringify({ ...readPeaks(), [fp]: peak }, null, 2) + '\n');
    return items;
  },
};
