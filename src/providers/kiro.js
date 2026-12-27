// Kiro CLI (`kiro-cli`, formerly Amazon Q Developer CLI; a native binary). The login lives in the
// SQLite DB ~/Library/Application Support/kiro-cli/data.sqlite3 (override: ASWAP_KIRO_DB, tests only):
//   table auth_kv (key, value TEXT): "kirocli:social:token" (Google/GitHub: { access_token, refresh_token,
//     expires_at, provider, profile_arn }), or for Builder ID / IAM Identity Center "kirocli:odic:token"
//     + "kirocli:odic:device-registration" (OIDC client id/secret). All auth_kv rows are the login.
//   table state: key "api.codewhisperer.profile" = the selected profile (account specific, swapped too).
// Everything else in the DB (history, conversations, telemetry ids) is left alone, and only those rows are
// written, in one transaction (the DB uses a rollback journal, so SQLite's own locking makes this safe
// even while kiro-cli runs; aswap still warns). We use node:sqlite directly because kiro-cli has no
// command to import a login (`kiro-cli login/logout` are interactive and logout revokes server-side).
// A slot = those rows as JSON, plus the email, kept in the slot's files.json (a login can be bigger than
// the 4KB the Keychain helper accepts).
// Label = email. The token rows hold no email: it comes from `kiro-cli whoami -f json` (only when the
// refresh-token fingerprint is not cached) or from the usage response, cached in ~/.aswap/kiro/identity.json
// keyed by a hash of the refresh token (no secrets). Fallback label "kiro <provider> …ab12".
// Usage: GET https://codewhisperer.<region>.amazonaws.com/getUsageLimits?origin=KIRO_CLI&resourceType=CREDIT
//   &profileArn=…&isEmailRequired=true (Bearer access token; what the CLI's /usage and app.kiro.dev/account/usage
//   show) -> { nextDateReset (epoch s), subscriptionInfo.subscriptionTitle, userInfo.email,
//   usageBreakdownList: [{ currentUsageWithPrecision, usageLimitWithPrecision, freeTrialInfo? }] }.
//   Credits used / limit is a real total.
// Refresh (NOT tested against the real service; it would rotate the real login): social tokens POST
//   https://prod.us-east-1.auth.desktop.kiro.dev/refreshToken {refreshToken}; odic tokens POST
//   https://oidc.<region>.amazonaws.com/token. Refresh tokens may rotate, so the result is persisted first.
// Process: `kiro-cli` (and its `kiro-cli-chat` child).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { cliDir, dataHome, writeAtomic } from '../store.js';

const DB = process.env.ASWAP_KIRO_DB || path.join(dataHome(), 'kiro-cli', 'data.sqlite3'); // Rust dirs::data_local_dir: Application Support / XDG_DATA_HOME / %LOCALAPPDATA%
const PROFILE_KEY = 'state:api.codewhisperer.profile';
const TOKEN_KEYS = ['kirocli:social:token', 'kirocli:odic:token'];

const sqlite = () => {
  const m = process.getBuiltinModule?.('node:sqlite');
  if (!m) throw new Error('kiro needs Node 22.5+ (node:sqlite)');
  return m;
};
const open = (opts) => { const db = new (sqlite().DatabaseSync)(DB, opts); db.exec('PRAGMA busy_timeout=3000'); return db; };

const idFile = () => path.join(cliDir('kiro'), 'identity.json');
const readIds = () => { try { return JSON.parse(fs.readFileSync(idFile(), 'utf8')); } catch { return {}; } };
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

// rows = { key: valueString }. The token row of the login (the one expiring last).
export function tokenRow(rows) {
  const found = TOKEN_KEYS.filter((k) => rows[k]).map((k) => [k, JSON.parse(rows[k])]);
  return found.sort((a, b) => Date.parse(b[1].expires_at) - Date.parse(a[1].expires_at))[0] ?? null;
}
const fingerprint = (rows) => { const t = tokenRow(rows)?.[1]; return t ? sha(t.refresh_token || t.access_token).slice(0, 16) : null; };

export function rememberEmail(rows, email) {
  const fp = fingerprint(rows);
  if (!fp || !email || readIds()[fp] === email) return;
  writeAtomic(idFile(), JSON.stringify({ ...readIds(), [fp]: email }, null, 2) + '\n');
}

function emailFor(rows) {
  const fp = fingerprint(rows);
  if (readIds()[fp]) return readIds()[fp];
  if (process.env.ASWAP_KIRO_DB) return null; // whoami would read the real DB
  const r = spawnSync('kiro-cli', ['whoami', '-f', 'json'], { encoding: 'utf8', timeout: 15000 });
  try { const e = JSON.parse(r.stdout).email; if (e) { rememberEmail(rows, e); return e; } } catch {}
  return null;
}

export function labelOf(auth) {
  if (auth.email) return auth.email;
  const t = tokenRow(auth.rows);
  if (!t) throw new Error('no token in kiro login');
  return `kiro ${t[1].provider || (t[0].includes('social') ? 'social' : 'sso')} …${fingerprint(auth.rows).slice(0, 4)}`;
}

function readRows() {
  let db;
  try {
    db = open({ readOnly: true });
    const rows = {};
    for (const r of db.prepare('SELECT key, value FROM auth_kv').all()) rows[r.key] = String(r.value);
    const p = db.prepare('SELECT CAST(value AS TEXT) v FROM state WHERE key = ?').get(PROFILE_KEY.slice(6));
    if (p?.v) rows[PROFILE_KEY] = p.v;
    return rows;
  } catch { return null; } finally { db?.close(); }
}

// Replaces the login rows with `rows` (empty = forget).
function writeRows(rows) {
  const db = open({});
  try {
    db.exec('BEGIN IMMEDIATE');
    db.exec('DELETE FROM auth_kv');
    const ins = db.prepare('INSERT INTO auth_kv (key, value) VALUES (?, ?)');
    for (const [k, v] of Object.entries(rows)) if (k !== PROFILE_KEY) ins.run(k, v);
    db.prepare('DELETE FROM state WHERE key = ?').run(PROFILE_KEY.slice(6));
    if (rows[PROFILE_KEY]) db.prepare('INSERT INTO state (key, value) VALUES (?, ?)').run(PROFILE_KEY.slice(6), rows[PROFILE_KEY]);
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; } finally { db.close(); }
}

const money = (n) => Math.round(n * 100) / 100;

// u = the getUsageLimits response. Returns usage items (percent LEFT).
// getUsageLimits: usageBreakdownList has one row per resource (CREDIT; AGENTIC_REQUEST on older Q plans). Each row has the
// plan allowance plus freeTrialInfo and bonuses[] (promo / welcome credits, summed into one "bonus" item), and
// overage (overageConfiguration.overageStatus ENABLED on paid plans: pay-per-credit beyond the allowance, up to overageCap).
export function creditItems(u) {
  const list = Array.isArray(u?.usageBreakdownList) ? u.usageBreakdownList : [];
  const pct = (used, limit) => Math.max(0, Math.min(100, Math.round(((limit - used) / limit) * 100)));
  const iso = (sec) => (sec ? new Date(sec * 1000).toISOString() : null);
  const pair = (x) => [x?.usageLimitWithPrecision ?? x?.usageLimit, x?.currentUsageWithPrecision ?? x?.currentUsage];
  const items = [];
  const bonus = { limit: 0, used: 0, end: Infinity };
  for (const b of list) {
    const [limit, used] = pair(b);
    const kind = b?.resourceType === 'CREDIT' ? 'credits' : b?.resourceType === 'AGENTIC_REQUEST' ? 'requests' : String(b?.resourceType ?? '').toLowerCase().replace(/_/g, ' ').slice(0, 12);
    if (kind && limit > 0 && typeof used === 'number' && !items.some((i) => i.label === kind)) {
      const reset = u.nextDateReset ?? b.nextDateReset;
      items.push({ label: kind, percentLeft: pct(used, limit), resetsAt: iso(reset), note: `${money(used)}/${limit} used` });
    }
    const extras = [...(b?.freeTrialInfo && b.freeTrialInfo.freeTrialStatus !== 'EXPIRED' ? [{ ...b.freeTrialInfo, expiresAt: b.freeTrialInfo.freeTrialExpiry }] : []),
      ...(Array.isArray(b?.bonuses) ? b.bonuses.filter((x) => x && (!x.status || x.status === 'ACTIVE')) : [])];
    for (const x of extras) {
      const [l, c] = pair(x);
      if (!(l > 0) || typeof c !== 'number') continue;
      bonus.limit += l; bonus.used += c;
      const exp = Number(x.expiresAt);
      if (exp > 0) bonus.end = Math.min(bonus.end, exp);
    }
  }
  if (!items.length) throw new Error('unexpected usage response');
  if (bonus.limit > 0) items.push({ label: 'bonus', percentLeft: pct(bonus.used, bonus.limit), resetsAt: Number.isFinite(bonus.end) ? iso(bonus.end) : null, note: `${money(bonus.used)}/${bonus.limit} used` });
  const o = list.find((b) => b?.resourceType === 'CREDIT') ?? list[0];
  const cap = o?.overageCapWithPrecision ?? o?.overageCap, over = o?.currentOveragesWithPrecision ?? o?.currentOverages ?? 0;
  if (u.overageConfiguration?.overageStatus === 'ENABLED' && cap > 0) items.push({ label: 'overage', percentLeft: pct(over, cap), resetsAt: iso(u.nextDateReset ?? o.nextDateReset), note: `${money(over)}/${cap} used` });
  return items;
}

// Refreshes the token row in place (returns the new rows). Throws on failure.
async function refresh(rows) {
  const [key, t] = tokenRow(rows);
  let res;
  if (key.includes('social')) {
    res = await fetch('https://prod.us-east-1.auth.desktop.kiro.dev/refreshToken', { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(15000), body: JSON.stringify({ refreshToken: t.refresh_token }) });
  } else {
    const reg = JSON.parse(rows['kirocli:odic:device-registration'] || '{}');
    res = await fetch(`https://oidc.${t.region || 'us-east-1'}.amazonaws.com/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(15000), body: JSON.stringify({ clientId: reg.client_id, clientSecret: reg.client_secret, refreshToken: t.refresh_token, grantType: 'refresh_token' }) });
  }
  if (!res.ok) throw new Error(res.status === 401 || res.status === 400 ? 'login expired, sign in again' : `token refresh failed (HTTP ${res.status})`);
  const n = await res.json();
  const access = n.accessToken, expires = n.expiresAt || (n.expiresIn && new Date(Date.now() + n.expiresIn * 1000).toISOString());
  if (!access || !expires) throw new Error('unexpected refresh response');
  const next = { ...t, access_token: access, refresh_token: n.refreshToken || t.refresh_token, expires_at: expires };
  if (n.profileArn) next.profile_arn = n.profileArn;
  return { ...rows, [key]: JSON.stringify(next) };
}

const parse = (cred) => JSON.parse(cred.files.auth);

export default {
  id: 'kiro',
  name: 'Kiro',
  loginCmd: ['kiro-cli', 'login'],
  loginNote: '(choose Google, GitHub, Builder ID or Identity Center and sign in in the browser)',
  processName: 'kiro-cli',
  processMatch: '(^|/)kiro-cli(-chat)?( |$)',
  files: [],
  identity: (files) => (files.auth ? labelOf(JSON.parse(files.auth)) : null),
  read() {
    const rows = readRows();
    if (!rows || !tokenRow(rows)) return null;
    const auth = JSON.stringify({ rows, email: emailFor(rows) });
    return { email: labelOf(JSON.parse(auth)), secrets: {}, files: { auth }, raw: {} };
  },
  write(cred) {
    if (!cred.files.auth) return writeRows({});
    writeRows(parse(cred).rows);
  },
  async usage(cred, { signal, persist, critical, running }) {
    let { rows, email } = parse(cred);
    let [, t] = tokenRow(rows);
    if (Date.parse(t.expires_at) < Date.now() + 60000) {
      if (running()) throw new Error('token expired; close kiro-cli to refresh');
      await critical((async () => {
        rows = await refresh(rows);
        persist({ ...cred, files: { auth: JSON.stringify({ rows, email }) } }); // rotated tokens: save first
      })());
      [, t] = tokenRow(rows);
    }
    const region = (t.profile_arn?.split(':')[3]) || t.region || 'us-east-1';
    const q = new URLSearchParams({ origin: 'KIRO_CLI', resourceType: 'CREDIT', isEmailRequired: 'true', ...(t.profile_arn ? { profileArn: t.profile_arn } : {}) });
    const r = await fetch(`https://codewhisperer.${region}.amazonaws.com/getUsageLimits?${q}`, { signal, headers: { authorization: `Bearer ${t.access_token}`, accept: 'application/json', 'user-agent': 'aswap' } });
    if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? 'login rejected' : `HTTP ${r.status} from usage`);
    const u = await r.json();
    if (u.userInfo?.email) rememberEmail(rows, u.userInfo.email);
    return creditItems(u);
  },
};
