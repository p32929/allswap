// OB-1 CLI (`ob1`, an npm/Homebrew package that runs on Bun). NOT TESTED WITH A REAL LOGIN (the author's
// machine is on the keyless "free" provider profile, so there is no auth.json); written from the CLI's source.
// Login = ONE file, ~/.ob1/auth.json (or $OB1_SETTINGS_DIR/auth.json), { token } (0600): a per-user bearer
// token for the managed server, handed to the CLI by `ob1 login`'s browser flow. Settings are the separate
// settings.json, so the auth file is swapped whole. `ob1 logout` just deletes the file (we never run it).
// The OB1_TOKEN environment variable overrides the file in the CLI; not handled here.
// The token is opaque (not a JWT) and no JSON endpoint reveals the account (/v1/me, /v1/account, /v1/billing/status,
// /v1/usage carry no email). The one place the email appears is the signed-in web account page, so resolveIdentity
// does what the CLI's own "Choose a plan" does: POST /v1/web-login {next:"/account"} (Bearer token) -> one-time URL,
// follow it (sets a web session cookie), and read `<div class="em">EMAIL</div>` from /account. That mints a web
// session, so it runs once per token: the email is cached per token hash in ~/.aswap/ob1/identity.json (no
// secrets) and the saved slot that carried the fingerprint label is renamed to the email (number and
// credentials unchanged). Label: the cached email, else a JWT email claim, else a fingerprint "ob1 …ab12".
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
import { cliDir, writeAtomic, load, save } from '../store.js';

const AUTH = path.join(process.env.OB1_SETTINGS_DIR || path.join(os.homedir(), '.ob1'), 'auth.json');

const jwtEmail = (t) => { try { return JSON.parse(Buffer.from(String(t).split('.')[1], 'base64url')).email || null; } catch { return null; } };
const fp = (token) => crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);
const idFile = () => path.join(cliDir('ob1'), 'identity.json');
const readIds = () => { try { return JSON.parse(fs.readFileSync(idFile(), 'utf8')); } catch { return {}; } };
const fingerprintLabel = (token) => `ob1 …${String(token).slice(-4)}`;
export function labelOf(text) {
  const token = JSON.parse(text).token;
  if (!token) throw new Error('no token in ob1 auth.json');
  return readIds()[fp(token)] || jwtEmail(token) || fingerprintLabel(token);
}

// The email shown on the web account page (`<div class="em">…</div>`), or null.
export const pageEmail = (html) => html.match(/<div class="em">([^<@\s]+@[^<\s]+)<\/div>/)?.[1] ?? null;

const SERVER = 'https://ob1-api.overbrilliant.com';
// Looks up (and caches) the account email for a login. Returns the email or null; never throws on a miss.
export async function resolveIdentity(cred, signal) {
  const token = JSON.parse(Buffer.from(cred.files[AUTH], 'base64').toString('utf8')).token;
  if (!token) return null;
  const cached = readIds()[fp(token)];
  if (cached) return cached;
  const r = await fetch(`${SERVER}/v1/web-login`, { method: 'POST', signal, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'aswap' }, body: JSON.stringify({ next: '/account', source: 'cli' }) });
  const url = r.ok && (await r.json().catch(() => null))?.url;
  if (!url || new URL(url).origin !== SERVER) return null; // only follow our own server
  let next = url, cookie = '', html = '';
  for (let i = 0; i < 5 && next; i++) { // redirects are followed by hand to carry the session cookie
    const x = await fetch(next, { signal, redirect: 'manual', headers: { cookie } });
    cookie = [cookie, ...(x.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0])].filter(Boolean).join('; ');
    const loc = x.headers.get('location');
    if (x.status >= 300 && x.status < 400 && loc) { next = new URL(loc, next).toString(); if (new URL(next).origin !== SERVER) return null; continue; }
    html = await x.text(); break;
  }
  const email = pageEmail(html);
  if (!email) return null;
  writeAtomic(idFile(), JSON.stringify({ ...readIds(), [fp(token)]: email }, null, 2) + '\n');
  const data = load('ob1'), old = fingerprintLabel(token); // relabel the slot saved under the fingerprint
  for (const slot of Object.values(data.slots)) if (slot.email === old) slot.email = email;
  save('ob1', data);
  return email;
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
    return { items: [{ label: 'credits', percentLeft: Math.max(0, Math.min(100, Math.round(((cap - used) / cap) * 100))), resetsAt: null, note: `${usd(used)}/${usd(cap)} used` }], peak };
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
  resolveIdentity,
  async usage(cred, { signal }) {
    const token = JSON.parse(Buffer.from(cred.files[AUTH], 'base64').toString('utf8')).token;
    const r = await fetch('https://ob1-api.overbrilliant.com/v1/billing/status', { signal, headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'user-agent': 'aswap' } });
    if (!r.ok) throw new Error(r.status === 401 ? 'login rejected' : `HTTP ${r.status} from billing`);
    resolveIdentity(cred, signal).catch(() => {}); // keep the label cache warm
    const key = fp(token);
    const { items, peak } = statusItems(await r.json(), readPeaks()[key]);
    if (peak && peak !== readPeaks()[key]) writeAtomic(peakFile(), JSON.stringify({ ...readPeaks(), [key]: peak }, null, 2) + '\n');
    return items;
  },
};
