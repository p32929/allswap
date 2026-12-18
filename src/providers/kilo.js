// Kilo Code CLI (an opencode fork). Login = ONE file, ~/.local/share/kilo/auth.json (or
// $XDG_DATA_HOME/kilo/auth.json), opencode format: { "<provider>": { type: "api", key } |
// { type: "oauth", access, refresh, expires } | { type: "wellknown", key, token } }; it can hold several
// model providers at once. NOT TESTED WITH A REAL LOGIN (the author's machine has no Kilo login), so
// everything about a Kilo account entry is written defensively.
// Label: the email in the Kilo token's JWT payload when there is one; otherwise the provider names plus a
// short fingerprint, e.g. "anthropic, openai key …ab12".
// Usage: GET https://api.kilo.ai/api/profile/balance (Bearer Kilo token), a USD balance with no known
// total, so it is shown as text ("credits: $4.20"). The response shape is unverified, hence the
// defensive parse. A login without a Kilo entry has no balance: "n/a".
// Process: `kilo` is a node wrapper around a native binary; processMatch matches either command line.
import os from 'node:os';
import path from 'node:path';

const AUTH = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'kilo', 'auth.json');

const secretOf = (e) => (e && typeof e === 'object' ? e.access || e.key || e.token || e.refresh || null : null);
const jwtEmail = (t) => { try { return JSON.parse(Buffer.from(String(t).split('.')[1], 'base64url')).email || null; } catch { return null; } };
// The Kilo account entry: provider id "kilo" / "kilocode" (or anything starting with "kilo").
export const kiloEntry = (auth) => { const k = Object.keys(auth).find((n) => /^kilo/i.test(n)); return k ? auth[k] : null; };

export function label(text) {
  const auth = JSON.parse(text);
  const names = Object.keys(auth).filter((n) => secretOf(auth[n])).sort();
  if (!names.length) throw new Error('no credentials in kilo auth.json');
  const kilo = kiloEntry(auth);
  const email = kilo && [kilo.access, kilo.key, kilo.token].map(jwtEmail).find(Boolean);
  if (email) return email;
  return `${names.join(', ')} key …${String(secretOf(auth[names[0]])).slice(-4)}`;
}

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

export default {
  id: 'kilo',
  name: 'Kilo Code',
  loginCmd: ['kilo', 'auth', 'login'], // prompts for the provider and method itself
  loginNote: '(choose Kilo Gateway / your provider in the prompt and sign in)',
  processName: 'kilo',
  processMatch: '/\\.?kilo( |$)',
  files: [AUTH],
  email: label,
  async usage(cred, { signal }) {
    const auth = JSON.parse(Buffer.from(cred.files[AUTH], 'base64').toString('utf8'));
    const token = secretOf(kiloEntry(auth));
    if (!token) throw new Error('n/a (no Kilo account in this login)');
    const r = await fetch('https://api.kilo.ai/api/profile/balance', { signal, headers: { authorization: `Bearer ${token}`, 'user-agent': 'aswap' } });
    if (!r.ok) throw new Error(r.status === 401 ? 'login rejected' : `HTTP ${r.status} from balance`);
    const n = balanceOf(await r.json().catch(() => null));
    if (n === null) throw new Error('unexpected balance response');
    return [{ label: 'credits', text: `$${n.toFixed(2)}` }];
  },
};
