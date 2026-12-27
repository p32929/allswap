// Neuron CLI (`neuron`, a native Rust binary; its gateway is Zero-X, zero-x.live). The whole login is ONE
// Keychain item: service "neuron-cli", account "zero-x" (the item is owned by `neuron`, so the first
// read by aswap may show a one-time macOS "Always Allow" prompt). Its data is pretty-printed JSON
//   { version, token, expires_at, plan, email, name, saved_at }
// which `security -w` returns hex-encoded (the JSON has newlines). aswap keeps the string exactly as
// returned (hex or plain) and decodes it only to read the email and when writing it back (as the same bytes).
// `neuron login` is a browser device flow; `neuron logout` revokes server-side, so aswap never runs it.
// Label = the email field. Env NEURON_TOKEN / NEURON_CREDENTIAL_STORE (file store) are not handled.
// Usage: GET https://zero-x.live/api/account (Bearer token; what `neuron usage` prints) ->
//   { limits: { daily_requests, daily_tokens, window_tokens, window_seconds },
//     usage_today: { requests, tokens, resets_at }, usage_window: { tokens, limit_tokens, remaining_tokens, resets_at } }
// All three are real totals: requests today, tokens today, and the 5-hour token window.
// ASWAP_NEURON_SERVICE overrides the Keychain service (tests only, to keep the real login out of harm's way).
import * as kc from '../keychain.js';

const SERVICE = process.env.ASWAP_NEURON_SERVICE || 'neuron-cli';
const ACCOUNT = 'zero-x';

// The stored JSON text, from whichever form the Keychain returned (plain JSON or hex of it).
export const decode = (v) => (v.trimStart().startsWith('{') ? v : Buffer.from(v, 'hex').toString('utf8'));

export function labelOf(v) {
  const c = JSON.parse(decode(v));
  if (!c.token) throw new Error('no token in neuron login');
  return c.email || `neuron …${String(c.token).slice(-4)}`;
}

const pct = (left, limit) => Math.max(0, Math.min(100, Math.round((left / limit) * 100)));

// a = the /api/account response. Returns usage items (percent LEFT per limit): daily requests/tokens, the 5h token window,
// usage_month[] (a monthly token cap per model family, e.g. paid-model allowances) and credits (credits.balance_usd, with
// monthly_grant_usd as the total when there is one; otherwise a text balance).
export function accountItems(a) {
  const { limits: l, usage_today: t, usage_window: w } = a ?? {};
  const items = [];
  if (l?.daily_requests > 0 && typeof t?.requests === 'number') items.push({ label: 'req', percentLeft: pct(l.daily_requests - t.requests, l.daily_requests), resetsAt: t.resets_at || null, note: `${t.requests}/${l.daily_requests} used` });
  if (l?.daily_tokens > 0 && typeof t?.tokens === 'number') items.push({ label: 'tokens', percentLeft: pct(l.daily_tokens - t.tokens, l.daily_tokens), resetsAt: t.resets_at || null });
  if (w?.limit_tokens > 0 && typeof w.remaining_tokens === 'number') items.push({ label: '5h', percentLeft: pct(w.remaining_tokens, w.limit_tokens), resetsAt: w.resets_at || null });
  for (const m of Array.isArray(a?.usage_month) ? a.usage_month : []) {
    const name = String(m?.family ?? m?.model_name ?? '').split('/').pop().replace(/^claude-/, '').slice(0, 12);
    if (name && m.limit_tokens > 0 && typeof m.remaining_tokens === 'number' && !items.some((i) => i.label === name)) items.push({ label: name, percentLeft: pct(m.remaining_tokens, m.limit_tokens), resetsAt: m.resets_at || null });
  }
  const c = a?.credits, bal = Number(c?.balance_usd);
  if (bal > 0) items.push(c.monthly_grant_usd > 0 ? { label: 'credits', percentLeft: pct(bal, c.monthly_grant_usd), resetsAt: null, note: `$${bal.toFixed(2)}` } : { label: 'credits', text: `$${bal.toFixed(2)}` });
  if (!items.length) throw new Error('unexpected account response');
  return items;
}

export default {
  platforms: ['darwin'], // login lives in the macOS Keychain; Linux/Windows secret stores not mapped yet
  id: 'neuron',
  name: 'Neuron',
  loginCmd: ['neuron', 'login'],
  processName: 'neuron',
  secretKeys: [ACCOUNT],
  files: [],
  identity: (files, raw) => (raw[ACCOUNT] ? labelOf(raw[ACCOUNT]) : null),
  read() {
    const v = kc.get(SERVICE, ACCOUNT);
    if (v === null) return null;
    try { return { email: labelOf(v), secrets: { [ACCOUNT]: v }, files: {}, raw: { [ACCOUNT]: v } }; } catch { return null; }
  },
  // Empty cred = forget: delete the item. Otherwise store the decoded JSON bytes (updates in place, keeping the item's ACL).
  write(cred) {
    const v = cred.secrets[ACCOUNT];
    if (v) kc.set(SERVICE, ACCOUNT, decode(v)); else kc.del(SERVICE, ACCOUNT);
  },
  async usage(cred, { signal }) {
    const { token } = JSON.parse(decode(cred.secrets[ACCOUNT]));
    const r = await fetch('https://zero-x.live/api/account', { signal, headers: { authorization: `Bearer ${token}`, 'user-agent': 'aswap', accept: 'application/json' } });
    if (!r.ok) throw new Error(r.status === 401 ? 'login rejected' : `HTTP ${r.status} from account`);
    return accountItems(await r.json());
  },
};
