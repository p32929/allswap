// Cursor CLI (`cursor-agent` / `agent`, a node script). The login is
//   Keychain "cursor-access-token" / account "cursor-user"   (a session JWT, ~56 days)
//   Keychain "cursor-refresh-token" / account "cursor-user"  (same shape)
//   ~/.cursor/cli-config.json  "authInfo": { email, displayName, userId, authId }
// The config file also holds all of cursor-agent's settings, so only the `authInfo` key is swapped (its
// formatting is preserved); account-keyed caches in it (privacyCache, serverConfigCache, ...) are left
// for the CLI to revalidate. The Cursor desktop app keeps its own login (state.vscdb) and is NOT
// touched: it is not read by cursor-agent and a switch here does not log it in or out.
// The JWTs carry no email, so the label is authInfo.email when its authId matches the JWT sub; else "cursor …<last 4 of the sub>".
// `cursor-agent login` is a browser flow; `logout` clears server-side session state, so aswap never runs it.
// AGENT_CLI_CREDENTIAL_STORE=file (credentials in a file) is not handled.
// Usage: POST https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage (Connect JSON, Bearer
// access token, body {}) -> { billingCycleEnd (ms), planUsage: { totalPercentUsed, autoPercentUsed, apiPercentUsed } }
// (the percentages on cursor.com's usage page and in the CLI's "You've used 62% of your included total usage").
// Token refresh: both tokens live ~56 days and the CLI refreshes them itself, so aswap does NOT refresh (no
// rotation risk); an expired token reports "run cursor-agent once to refresh".
// Tests: ASWAP_CURSOR_SUFFIX is appended to both Keychain services and ASWAP_CURSOR_CONFIG replaces the config path.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as kc from '../keychain.js';
import { writeAtomic } from '../store.js';

const SUFFIX = process.env.ASWAP_CURSOR_SUFFIX || '';
const SERVICES = { access: `cursor-access-token${SUFFIX}`, refresh: `cursor-refresh-token${SUFFIX}` };
const ACCOUNT = 'cursor-user';
const CONFIG = process.env.ASWAP_CURSOR_CONFIG || path.join(os.homedir(), '.cursor', 'cli-config.json');

const claims = (t) => { try { return JSON.parse(Buffer.from(String(t).split('.')[1], 'base64url')); } catch { return {}; } };

// authInfo is only a name tag in the config: trusted only when its authId is the token's account (sub). After a bad
// restore the two can disagree (cursor-agent uses the token), and the name would be someone else's.
export function labelOf(authInfo, access) {
  if (authInfo?.email && (!authInfo.authId || authInfo.authId === claims(access).sub)) return authInfo.email;
  const sub = claims(access).sub;
  return `cursor …${String(sub || access).slice(-4)}`;
}

// u = the GetCurrentPeriodUsage response. Returns usage items (percent LEFT).
// GetCurrentPeriodUsage. planUsage = the included allowance (Pro/Pro+/Ultra; absent on enterprise); spendLimitUsage =
// on-demand spend in CENTS: individualLimit/individualUsed for a personal cap or a per-member team cap, and
// pooledLimit/pooledRemaining for the team pool. int64 fields arrive as strings. Cursor's own CLI derives the
// total from includedSpend/limit when totalPercentUsed is missing.
export function periodItems(u) {
  const p = u?.planUsage, sp = u?.spendLimitUsage, num = (v) => (v === undefined || v === null || v === '' ? NaN : Number(v));
  const resetsAt = u?.billingCycleEnd ? new Date(Number(u.billingCycleEnd)).toISOString() : null;
  const left = (used) => Math.max(0, Math.min(100, Math.round(100 - used)));
  const usd = (cents) => `$${(cents / 100).toFixed(2)}`;
  const items = [];
  if (p) {
    const total = typeof p.totalPercentUsed === 'number' ? p.totalPercentUsed : num(p.limit) > 0 && Number.isFinite(num(p.includedSpend)) ? (num(p.includedSpend) / num(p.limit)) * 100 : null;
    if (total !== null) items.push({ label: 'total', percentLeft: left(total), resetsAt });
    if (typeof p.autoPercentUsed === 'number') items.push({ label: 'auto', percentLeft: left(p.autoPercentUsed), resetsAt });
    if (typeof p.apiPercentUsed === 'number') items.push({ label: 'api', percentLeft: left(p.apiPercentUsed), resetsAt });
  }
  const il = num(sp?.individualLimit), iu = num(sp?.individualUsed) || 0;
  if (il > 0) items.push({ label: 'on-demand', percentLeft: left((iu / il) * 100), resetsAt, note: `${usd(iu)}/${usd(il)} used` });
  const pl = num(sp?.pooledLimit), pr = num(sp?.pooledRemaining);
  if (pl > 0 && Number.isFinite(pr)) items.push({ label: 'team pool', percentLeft: left(((pl - pr) / pl) * 100), resetsAt, note: `${usd(pr)} left` });
  if (!items.length) throw new Error('unexpected usage response');
  return items;
}

const readCfg = () => { const text = fs.readFileSync(CONFIG, 'utf8'); return { text, cfg: JSON.parse(text) }; };

export default {
  platforms: ['darwin'], // login lives in the macOS Keychain; Linux/Windows secret stores not mapped yet
  id: 'cursor',
  name: 'Cursor',
  loginCmd: ['cursor-agent', 'login'],
  processName: 'cursor-agent',
  processMatch: '/cursor-agent/versions/[^ ]*/index\\.js',
  secretKeys: ['access', 'refresh'],
  files: [],
  identity: (files, raw) => (raw.access ? labelOf(files.authInfo && JSON.parse(files.authInfo), raw.access) : null),
  read() {
    const raw = {};
    for (const k of Object.keys(SERVICES)) { const v = kc.get(SERVICES[k], ACCOUNT); if (v !== null) raw[k] = v; }
    if (!raw.access) return null;
    const files = {};
    try { const a = readCfg().cfg.authInfo; if (a) files.authInfo = JSON.stringify(a); } catch {}
    return { email: labelOf(files.authInfo && JSON.parse(files.authInfo), raw.access), secrets: raw, files, raw };
  },
  // Empty cred = forget: delete both items and the authInfo key; everything else in the config stays.
  write(cred) {
    for (const k of Object.keys(SERVICES)) {
      if (cred.secrets[k]) kc.set(SERVICES[k], ACCOUNT, cred.secrets[k]); else kc.del(SERVICES[k], ACCOUNT);
    }
    let text, cfg;
    try { ({ text, cfg } = readCfg()); } catch { if (!cred.files.authInfo) return; text = ''; cfg = {}; }
    if (cred.files.authInfo) cfg.authInfo = JSON.parse(cred.files.authInfo); else delete cfg.authInfo;
    const pretty = !text || text.includes('\n'), nl = !text || text.endsWith('\n');
    writeAtomic(CONFIG, JSON.stringify(cfg, null, pretty ? 2 : 0) + (nl ? '\n' : ''), 0o644);
  },
  async usage(cred, { signal }) {
    const token = cred.secrets.access;
    if (claims(token).exp * 1000 < Date.now() + 60000) throw new Error('token expired; run cursor-agent once to refresh');
    const r = await fetch('https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage', { method: 'POST', signal, body: '{}',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'connect-protocol-version': '1', 'user-agent': 'aswap' } });
    if (!r.ok) throw new Error(r.status === 401 ? 'login rejected' : `HTTP ${r.status} from usage`);
    return periodItems(await r.json());
  },
};
