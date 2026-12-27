// Kilo Code CLI (an opencode fork). Login = ONE file, ~/.local/share/kilo/auth.json (or
// $XDG_DATA_HOME/kilo/auth.json), opencode format: { "<provider>": { type: "api", key } |
// { type: "oauth", access, refresh, expires } | { type: "wellknown", key, token } }; it can hold several
// model providers at once. NOT TESTED WITH A REAL LOGIN (the author's machine has no Kilo login), so
// everything about a Kilo account entry is written defensively.
// Label: the email in the Kilo token's JWT payload when there is one; otherwise the provider names plus a
// short fingerprint, e.g. "anthropic, openai key …ab12".
// Identity: the Kilo token is a JWT with kiloUserId but no email, so the email comes from GET
// /api/profile ({ user: { id, email, name } }). Labels must be synchronous, so the email is cached per
// kiloUserId in ~/.aswap/kilo/identity.json; resolveIdentity() fills it (called by the add flow and by
// usage); without a cache entry the label is "kilo <id prefix>".
// Usage: GET /api/profile/balance (Bearer Kilo token) -> { balance: -0.005962, isDepleted: true }, the
// balance in US DOLLARS (the CLI uses `.balance` as-is). There is no allowance/limit in the response,
// so there is no true total. /api/profile/usage?period=month lists daily spend (total_cost) but not what was
// granted. FALLBACK for a percentage: depleted or <= 0 balance is 0%; otherwise the denominator is the
// largest positive balance ever seen for that account (peak.json, per kiloUserId), so the bar is 100% on
// first sight and shrinks as credits are spent (a top-up raises the peak). The exact dollars ride along
// as a note.
// Process: `kilo` is a node wrapper around a native binary; processMatch matches either command line.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cliDir, writeAtomic } from '../store.js';

const AUTH = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'kilo', 'auth.json');

const secretOf = (e) => (e && typeof e === 'object' ? e.access || e.key || e.token || e.refresh || null : null);
const jwtEmail = (t) => { try { return JSON.parse(Buffer.from(String(t).split('.')[1], 'base64url')).email || null; } catch { return null; } };
// The Kilo account entry: provider id "kilo" / "kilocode" (or anything starting with "kilo").
export const kiloEntry = (auth) => { const k = Object.keys(auth).find((n) => /^kilo/i.test(n)); return k ? auth[k] : null; };

const idFile = () => path.join(cliDir('kilo'), 'identity.json');
const readIds = () => { try { return JSON.parse(fs.readFileSync(idFile(), 'utf8')); } catch { return {}; } };
const jwtClaims = (t) => { try { return JSON.parse(Buffer.from(String(t).split('.')[1], 'base64url')); } catch { return {}; } };
const kiloToken = (auth) => secretOf(kiloEntry(auth));

export function label(text) {
  const auth = JSON.parse(text);
  const names = Object.keys(auth).filter((n) => secretOf(auth[n])).sort();
  if (!names.length) throw new Error('no credentials in kilo auth.json');
  const claims = jwtClaims(kiloToken(auth));
  if (claims.email) return claims.email;
  if (claims.kiloUserId) return readIds()[claims.kiloUserId] || `kilo ${String(claims.kiloUserId).slice(0, 8)}`;
  return `${names.join(', ')} key …${String(secretOf(auth[names[0]])).slice(-4)}`;
}

// Look up (and cache) the account email for a login that has a Kilo token. Returns the email or null.
export async function resolveIdentity(cred, signal) {
  const auth = JSON.parse(Buffer.from(cred.files[AUTH], 'base64').toString('utf8'));
  const token = kiloToken(auth), id = jwtClaims(token).kiloUserId;
  if (!token || !id) return null;
  const r = await fetch('https://api.kilo.ai/api/profile', { signal, headers: { authorization: `Bearer ${token}`, 'user-agent': 'aswap' } });
  if (!r.ok) return null;
  const email = (await r.json().catch(() => null))?.user?.email;
  if (email && readIds()[id] !== email) writeAtomic(idFile(), JSON.stringify({ ...readIds(), [id]: email }, null, 2) + '\n');
  return email || null;
}

export const peakFile = () => path.join(cliDir('kilo'), 'peak.json');
const readPeaks = () => { try { return JSON.parse(fs.readFileSync(peakFile(), 'utf8')); } catch { return {}; } };
// Percent of credits left against the largest balance seen so far; records a new peak.
export function percentLeft(balance, depleted, peak) {
  if (depleted || !(balance > 0)) return { percent: 0, peak };
  const p = Math.max(peak || 0, balance);
  return { percent: Math.max(0, Math.min(100, Math.round((balance / p) * 100))), peak: p };
}

export const usd = (n) => `${n < 0 ? '-' : ''}$${Math.abs(n).toFixed(Math.abs(n) >= 1 ? 2 : 3)}`;

// Find the first number under a balance-like key, however the response nests it.
export function balanceOf(body) {
  const walk = (o, depth = 0) => {
    if (typeof o === 'number') return o;
    if (!o || typeof o !== 'object' || depth > 3) return null;
    for (const k of ['balance', 'credits', 'remaining', 'amount']) if (k in o) { const v = walk(o[k], depth + 1); if (v !== null) return v; }
    return depth === 0 && 'data' in o ? walk(o.data, depth + 1) : null;
  };
  return walk(body);
}

// Kilo Pass (the paid subscription) = GET /api/trpc/kiloPass.getState?batch=1&input={"0":null} (what the kilo CLI reads),
// -> [{ result: { data: { json: { subscription: { status, currentPeriodBaseCreditsUsd, currentPeriodUsageUsd,
// currentPeriodBonusCreditsUsd, nextBillingAt } } } } }]. Returns an item for the pass, or null (no pass / unknown shape).
export function passItem(body) {
  const first = Array.isArray(body) ? body[0] : body;
  const d = first?.result?.data, sub = (d?.json ?? d)?.subscription;
  if (!sub || typeof sub !== 'object' || (typeof sub.status === 'string' && !['active', 'past_due', 'trialing'].includes(sub.status))) return null;
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const total = num(sub.currentPeriodBaseCreditsUsd) + num(sub.currentPeriodBonusCreditsUsd), used = num(sub.currentPeriodUsageUsd);
  if (!(total > 0)) return null;
  return { label: 'pass', percentLeft: Math.max(0, Math.min(100, Math.round(((total - used) / total) * 100))), resetsAt: typeof (sub.nextBillingAt ?? sub.nextRenewalAt) === 'string' ? (sub.nextBillingAt ?? sub.nextRenewalAt) : null, note: `${usd(used)}/${usd(total)}` };
}

export default {
  id: 'kilo',
  name: 'Kilo Code',
  loginCmd: ['kilo', 'auth', 'login'], // prompts for the provider and method itself
  loginNote: '(choose Kilo Gateway / your provider in the prompt and sign in)',
  processName: 'kilo',
  processMatch: '/\\.?kilo( |$)',
  files: [AUTH],
  email: label,
  resolveIdentity,
  async usage(cred, { signal }) {
    const auth = JSON.parse(Buffer.from(cred.files[AUTH], 'base64').toString('utf8'));
    const token = secretOf(kiloEntry(auth));
    if (!token) throw new Error('n/a (no Kilo account in this login)');
    const org = kiloEntry(auth)?.accountId; // an organization login: the balance is the organization's
    const r = await fetch('https://api.kilo.ai/api/profile/balance', { signal, headers: { authorization: `Bearer ${token}`, 'user-agent': 'aswap', ...(org ? { 'x-kilocode-organizationid': String(org) } : {}) } });
    if (!r.ok) throw new Error(r.status === 401 ? 'login rejected' : `HTTP ${r.status} from balance`);
    const body = await r.json().catch(() => null);
    const n = balanceOf(body);
    if (n === null) throw new Error('unexpected balance response');
    resolveIdentity(cred, signal).catch(() => {}); // keep the label cache warm
    const id = jwtClaims(token).kiloUserId || 'unknown';
    const peaks = readPeaks();
    const { percent, peak } = percentLeft(n, body.isDepleted, peaks[id]);
    if (peak && peak !== peaks[id]) writeAtomic(peakFile(), JSON.stringify({ ...readPeaks(), [id]: peak }, null, 2) + '\n');
    const items = [{ label: 'credits', percentLeft: percent, resetsAt: null, note: percent === 0 ? `${usd(n)}, free models only` : usd(n) }]; // free models (kilo-auto/free) still answer at $0
    const q = new URLSearchParams({ batch: '1', input: JSON.stringify({ 0: null }) });
    const pass = await fetch(`https://api.kilo.ai/api/trpc/kiloPass.getState?${q}`, { signal, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'aswap' } })
      .then((x) => (x.ok ? x.json() : null)).then(passItem).catch(() => null); // optional: no pass / endpoint trouble just means no pass item
    return pass ? [pass, ...items] : items;
  },
};
