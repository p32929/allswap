// Antigravity CLI (agy). The login is Keychain items under service "gemini" (go-keyring values:
// "go-keyring-base64:<b64 JSON>" with {token:{...}, auth_method, id_token_email, ...}):
//   - "antigravity-unified": written by the current `agy login` (plan/tier; wins when present)
//   - "antigravity": the older consumer login
// `antigravity-unified-session` (empty marker file in ~/.gemini, created by login) switches agy to
// the unified item: with it present agy ignores the legacy item ("not logged in"); without it, the reverse.
// `accounts` is in precedence order; the first present one decides the account. installation_id etc. are per-install, not per-account.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cliDir, writeAtomic, readLastSwitch } from '../store.js';

// Usage: the same two calls `agy usage` makes (loadCodeAssist, then retrieveUserQuotaSummary).
// Access tokens last ~1h, so stale ones are refreshed at Google with agy's own OAuth client. The two
// client ids ship inside the agy binary (public); each login type uses its own. Client secrets are not
// kept in this repo: they are read from the installed agy binary the first time and cached (0600).
const API = 'https://cloudcode-pa.googleapis.com/v1internal:';
const UA = 'antigravity/cli/1.6.0 (aidev_client; os_type=darwin; arch=arm64; auth_method=consumer; datacollection_opt_in=false; telemetry_force_disabled=true)';
const CLIENT_IDS = {
  'antigravity-unified': '884354919052-36trc1jjb3tguiac32ov6cod268c5blh.apps.googleusercontent.com',
  antigravity: '1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com',
};
const decode = (v) => JSON.parse(Buffer.from(v.replace(/^go-keyring-base64:/, ''), 'base64').toString('utf8'));
const encode = (o) => 'go-keyring-base64:' + Buffer.from(JSON.stringify(o)).toString('base64');
const oauthFile = () => path.join(cliDir('agy'), 'oauth.json');
const MARKER = path.join(os.homedir(), '.gemini', 'antigravity-unified-session');

function agySecrets() {
  const dirs = (process.env.PATH || '').split(path.delimiter);
  const bin = dirs.map((d) => path.join(d, 'agy')).find((f) => fs.existsSync(f));
  if (!bin) throw new Error('agy binary not found (needed once to refresh tokens)');
  return [...new Set(fs.readFileSync(fs.realpathSync(bin)).toString('latin1').match(/GOCSPX-[A-Za-z0-9_-]{28}/g) || [])];
}

async function refresh(clientId, refreshToken) {
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(oauthFile(), 'utf8')); } catch {}
  const tryOne = async (secret) => {
    const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, client_secret: secret, refresh_token: refreshToken, grant_type: 'refresh_token' }), signal: AbortSignal.timeout(15000) });
    return { r, body: await r.json().catch(() => ({})) };
  };
  const candidates = cache[clientId] ? [cache[clientId]] : agySecrets();
  for (const secret of candidates) {
    const { r, body } = await tryOne(secret);
    if (r.ok) { if (cache[clientId] !== secret) writeAtomic(oauthFile(), JSON.stringify({ ...cache, [clientId]: secret })); return body; }
    if (body.error === 'invalid_grant') throw new Error('login expired, sign in again');
  }
  if (cache[clientId]) { delete cache[clientId]; writeAtomic(oauthFile(), JSON.stringify(cache)); }
  throw new Error('token refresh failed');
}

// The quota calls above can say 100% left while every request is refused with 429 "Individual quota reached"
// (a weekly cap they don't report). agy saves those errors, with the reset time, in its conversation files, so they
// are read from there: errors since the last switch belong to the live account, remembered per account until the
// reset in ~/.aswap/agy/limits.json { email: resetAt ms }. A switch made outside aswap can misattribute one.
const CONVOS = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'conversations');
const limitsFile = () => path.join(cliDir('agy'), 'limits.json');
export function quotaErrors(text) { // -> [{ at: ms of the refusal, resetAt: ms }]
  const out = [];
  for (const m of text.matchAll(/"quotaResetTimeStamp":\s*"([^"]+)"/g)) {
    const before = text.slice(Math.max(0, m.index - 4000), m.index);
    const date = [...before.matchAll(/"Date":\["([^"]+)"\]/g)].at(-1)?.[1];
    const resetAt = Date.parse(m[1]), at = date ? Date.parse(date) : NaN;
    if (Number.isFinite(resetAt) && Number.isFinite(at)) out.push({ at, resetAt });
  }
  return out;
}
function quotaReachedUntil(email, live, now = Date.now()) {
  let limits = {};
  try { limits = JSON.parse(fs.readFileSync(limitsFile(), 'utf8')); } catch {}
  const key = email.toLowerCase();
  if (live) {
    const since = Math.max(readLastSwitch('agy')?.at ?? 0, now - 8 * 864e5); // refusals since this account went live
    let latest = limits[key] ?? 0;
    try {
      for (const f of fs.readdirSync(CONVOS)) {
        const file = path.join(CONVOS, f);
        if (fs.statSync(file).mtimeMs < since) continue;
        for (const e of quotaErrors(fs.readFileSync(file).toString('latin1'))) if (e.at >= since && e.resetAt > latest) latest = e.resetAt;
      }
    } catch {}
    if (latest !== (limits[key] ?? 0)) { limits[key] = latest; try { writeAtomic(limitsFile(), JSON.stringify(limits)); } catch {} }
  }
  return limits[key] > now ? limits[key] : null;
}

const post = async (token, method, body, signal) => {
  const r = await fetch(API + method, { method: 'POST', signal, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': UA }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`HTTP ${r.status} from ${method}`);
  return r.json();
};

// Buckets with a window become one item each; the rest collapse to the lowest one ("quota").
// With several model groups (e.g. "Gemini Models", "Claude Models"), labels get the group's first word.
// retrieveUserQuotaSummary (proto QuotaSummary): groups[].buckets[] (or a flat buckets[]) of { bucketId, displayName, window |
// refreshWindowLabel, remainingFraction, disabled, resetTime }. A bucket is one model's quota; models share windows, so
// buckets with the same label (group + window) collapse to the most limiting one. Windowless buckets collapse to "quota".
export function quotaItems(summary) {
  const groups = Array.isArray(summary?.groups) ? summary.groups : [];
  const gname = (g) => String(g.displayName ?? g.name ?? g.title ?? '').split(/\s+/)[0].toLowerCase();
  const buckets = [
    ...groups.flatMap((g) => (g?.buckets || []).map((b) => ({ ...b, _g: groups.length > 1 ? gname(g) : '' }))),
    ...(Array.isArray(summary?.buckets) ? summary.buckets.map((b) => ({ ...b, _g: '' })) : []),
  ].filter((b) => b && typeof b === 'object' && !b.disabled);
  const win = (w) => (/5\s*-?\s*h|five/i.test(w) ? '5h' : /week/i.test(w) ? 'week' : /month/i.test(w) ? 'month' : /day|daily/i.test(w) ? 'day' : /(\d+)\s*-?\s*h/i.exec(w)?.[0].replace(/\s|-/g, '') || String(w).toLowerCase().slice(0, 8));
  const pct = (b) => Math.max(0, Math.min(100, Math.round((Number(b.remainingFraction) || 0) * 100)));
  const items = [];
  const put = (label, b) => {
    const cur = items.find((i) => i.label === label);
    const next = { label, percentLeft: pct(b), resetsAt: b.resetTime || null };
    if (!cur) items.push(next); else if (next.percentLeft < cur.percentLeft) Object.assign(cur, next);
  };
  for (const b of buckets) { const w = b.window || b.refreshWindowLabel; if (w) put((b._g ? `${b._g} ` : '') + win(w), b); }
  const plain = buckets.filter((b) => !(b.window || b.refreshWindowLabel));
  if (plain.length) items.push({ label: 'quota', percentLeft: Math.min(...plain.map(pct)), resetsAt: null });
  return items;
}

export default {
  platforms: ['darwin'], // login lives in the macOS Keychain; Linux/Windows secret stores not mapped yet
  id: 'agy',
  name: 'Antigravity',
  loginCmd: ['agy', 'login'],
  processName: 'agy', // exact process name for pgrep -x
  keychain: { service: 'gemini', accounts: ['antigravity-unified', 'antigravity'] },
  files: [MARKER], // swapped with the keychain items
  // Who agy is signed in as: with the marker file it uses only antigravity-unified, without it only antigravity
  // (the other item is ignored). So a unified item with no marker is "not logged in", whatever email it holds.
  identity(files, raw) {
    const k = MARKER in files ? 'antigravity-unified' : 'antigravity';
    return raw[k] ? this.email(raw[k]) : null;
  },
  email(secret) {
    const m = /^go-keyring-base64:(.*)$/s.exec(secret);
    const json = m ? Buffer.from(m[1], 'base64').toString('utf8') : secret;
    const email = JSON.parse(json).id_token_email;
    if (!email) throw new Error('no id_token_email in agy credential');
    return email;
  },
  async usage(cred, { signal, persist, live }) {
    const until = quotaReachedUntil(cred.email, live);
    if (until) return [{ label: 'week', percentLeft: 0, resetsAt: new Date(until).toISOString(), note: 'quota reached' }];
    const key = MARKER in cred.files ? 'antigravity-unified' : 'antigravity'; // the one agy itself uses
    if (!cred.secrets[key]) throw new Error('not logged in');
    let obj = decode(cred.secrets[key]);
    if (Date.parse(obj.token.expiry) < Date.now() + 60000) { // expired: refresh, then save back
      const t = await refresh(CLIENT_IDS[key], obj.token.refresh_token);
      obj = { ...obj, token: { ...obj.token, access_token: t.access_token, expiry: new Date(Date.now() + t.expires_in * 1000).toISOString(), expires_in: t.expires_in } };
      persist({ ...cred, secrets: { ...cred.secrets, [key]: encode(obj) } });
    }
    const token = obj.token.access_token;
    const load = await post(token, 'loadCodeAssist', { metadata: { ideType: 'ANTIGRAVITY' } }, signal);
    const project = typeof load.cloudaicompanionProject === 'string' ? load.cloudaicompanionProject : load.cloudaicompanionProject?.id;
    return quotaItems(await post(token, 'retrieveUserQuotaSummary', project ? { project } : {}, signal));
  },
};
