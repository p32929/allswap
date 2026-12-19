// Claude Code. Where its login lives (mirrors Claude Code itself):
//   credentials  macOS: Keychain item "Claude Code-credentials" (account = $USER), JSON { claudeAiOauth: { accessToken,
//                refreshToken, expiresAt, scopes, subscriptionType, rateLimitTier } }.
//                Linux/Windows (and macOS when CLAUDE_CONFIG_DIR is set): <config home>/.credentials.json, 0600.
//   identity     <global config>/.claude.json -> "oauthAccount" { emailAddress, accountUuid, organizationUuid, ... }.
//                That file holds many other settings: only the oauthAccount key is replaced, the rest and the
//                formatting stay as they were.
//   config home  CLAUDE_CONFIG_DIR or ~/.claude; the global config is (CLAUDE_CONFIG_DIR or ~)/.claude.json.
// A slot = the credentials string (a secret) + the oauthAccount JSON. Writes hold Claude Code's own lock
// directories (proper-lockfile style, see withLocks), so a running Claude Code and aswap never write at once.
// Usage: GET api.anthropic.com/api/oauth/usage (five_hour / seven_day / per-model weekly windows). Expired tokens are
// refreshed at platform.claude.com; refresh tokens ROTATE, so the new tokens are saved (slot, and the live login if
// it is the live one) before anything else. The LIVE account's token is never refreshed while Claude Code runs.
// Add: `claude auth login` runs in a scratch CLAUDE_CONFIG_DIR, so the live login is never touched.
// Env overrides (tests only): ASWAP_CLAUDE_KEYCHAIN_SERVICE (a throwaway Keychain item), ASWAP_CLAUDE_STORE=file (never touch the Keychain).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import * as kc from '../keychain.js';
import { ROOT, writeAtomic } from '../store.js';

const KC_SERVICE = 'Claude Code-credentials';
const CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e'; // Claude Code's public OAuth client id
const TOKEN_URL = 'https://platform.claude.com/v1/oauth/token';
const UA = 'allswap';

// ── paths ──
const configHome = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const credFile = () => path.join(configHome(), '.credentials.json');
export function globalConfig() { // Claude Code's rule: a non-empty legacy <home>/.config.json wins, else .claude.json
  const base = process.env.CLAUDE_CONFIG_DIR || os.homedir();
  try { const st = fs.statSync(path.join(configHome(), '.config.json')); if (st.isFile() && st.size > 0) return path.join(configHome(), '.config.json'); } catch {}
  return path.join(base, '.claude.json');
}
const kcOk = () => process.platform === 'darwin' && process.env.ASWAP_CLAUDE_STORE !== 'file';
const useKeychain = () => kcOk() && (!process.env.CLAUDE_CONFIG_DIR || !!process.env.ASWAP_CLAUDE_KEYCHAIN_SERVICE); // a custom profile on macOS keeps its login in a file
const kcService = () => process.env.ASWAP_CLAUDE_KEYCHAIN_SERVICE || KC_SERVICE;
const kcAccount = () => process.env.USER || os.userInfo().username || 'claude-code-user';

// ── Claude Code's lock directories (mkdir is the mutex; stale after 60s for credentials, 10s for the config) ──
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function lockDir(dir, staleMs, timeoutMs = 9000) {
  const start = Date.now();
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  for (;;) {
    try { fs.mkdirSync(dir); break; } catch (e) { if (e.code !== 'EEXIST') throw e; }
    try { if (Date.now() - fs.statSync(dir).mtimeMs > staleMs) { fs.rmdirSync(dir); continue; } } catch { continue; } // dead holder: take over (ponytail: no takeover serialisation like claude-swap's)
    if (Date.now() - start > timeoutMs) throw new Error(`${path.basename(dir)} is held: Claude Code is busy refreshing. Try again in a few seconds`);
    sleepSync(250 + Math.random() * 250);
  }
  // ponytail: no mtime toucher; we hold each lock for one local write, well under the stale limits
  return () => { try { fs.rmdirSync(dir); } catch {} };
}
function withLocks(dirs, fn) { // acquire in order, release in reverse
  const releases = [];
  try { for (const [d, s] of dirs) releases.push(lockDir(d, s)); return fn(); } finally { releases.reverse().forEach((r) => r()); }
}
const credLocks = () => [[path.join(configHome(), '.oauth_refresh.lock'), 60000], [path.join(path.dirname(configHome()), `${path.basename(configHome())}.lock`), 60000]];
const configLock = () => [[`${globalConfig()}.lock`, 10000]];

// ── live reads / writes ──
function readCreds() {
  if (useKeychain()) { try { const v = kc.get(kcService(), kcAccount()); if (v) return v; } catch {} }
  try { return fs.readFileSync(credFile(), 'utf8'); } catch { return null; }
}
function writeCreds(creds) { // undefined = forget
  if (creds === undefined) {
    if (useKeychain()) kc.del(kcService(), kcAccount());
    fs.rmSync(credFile(), { force: true });
    return;
  }
  if (useKeychain()) {
    kc.set(kcService(), kcAccount(), creds);
    if (fs.existsSync(credFile())) writeAtomic(credFile(), creds); // keep a shadow file in step (its mtime tells a running Claude Code to reload)
  } else writeAtomic(credFile(), creds);
}
const readConfig = () => { const text = fs.readFileSync(globalConfig(), 'utf8'); return { text, cfg: JSON.parse(text) }; };
const readOauthAccount = () => { try { return readConfig().cfg.oauthAccount ?? null; } catch { return null; } };

// Replace only "oauthAccount" (undefined = remove it); everything else and the layout stay.
export function spliceOauthAccount(text, json) {
  const cfg = text ? JSON.parse(text) : {};
  if (json) cfg.oauthAccount = JSON.parse(json); else delete cfg.oauthAccount;
  const indent = text ? (/^\{\r?\n([ \t]+)"/.exec(text)?.[1] ?? (text.includes('\n') ? '  ' : 0)) : '  ';
  return JSON.stringify(cfg, null, indent) + (!text || text.endsWith('\n') ? '\n' : '');
}
function writeOauthAccount(json) {
  let text = '';
  try { text = fs.readFileSync(globalConfig(), 'utf8'); } catch { if (!json) return; }
  let mode = 0o600;
  try { mode = fs.statSync(globalConfig()).mode & 0o777; } catch {}
  writeAtomic(globalConfig(), spliceOauthAccount(text, json), mode);
}

// ── parsing ──
export const oauthOf = (creds) => { try { return JSON.parse(creds).claudeAiOauth ?? null; } catch { return null; } };
export const emailOf = (accountJson) => { try { return JSON.parse(accountJson).emailAddress || null; } catch { return null; } };
export function planLabel(o) {
  const t = String(o?.rateLimitTier ?? '');
  const m = /max_(\d+x)/.exec(t);
  if (m) return `Max ${m[1]}`;
  return o?.subscriptionType ? o.subscriptionType[0].toUpperCase() + o.subscriptionType.slice(1) : null;
}

// data = the usage response; o = claudeAiOauth (for the plan note). Items are percent LEFT.
// Sources: five_hour/seven_day (+ _opus/_sonnet/_oauth_apps/_cowork) windows, the newer `limits[]` list (session,
// weekly_all, weekly_scoped per model or surface), and extra_usage (monthly pay-as-you-go spend cap).
// Unknown/null/odd fields are skipped; a label is never listed twice.
export function usageItems(data, o) {
  const left = (u) => Math.max(0, Math.min(100, Math.round(100 - u)));
  const items = [];
  const add = (label, used, resetsAt, note) => {
    if (typeof used !== 'number' || !label || items.some((i) => i.label === label)) return;
    items.push({ label, percentLeft: left(used), resetsAt: resetsAt ?? null, ...(note ? { note } : {}) });
  };
  const win = (label, w) => add(label, w?.utilization, w?.resets_at);
  win('5h', data.five_hour); win('week', data.seven_day);
  win('opus week', data.seven_day_opus); win('sonnet week', data.seven_day_sonnet);
  win('apps week', data.seven_day_oauth_apps); win('cowork week', data.seven_day_cowork);
  for (const l of Array.isArray(data.limits) ? data.limits : []) {
    if (!l || typeof l !== 'object') continue;
    const name = l.scope?.model?.display_name ?? l.scope?.surface?.display_name; // per-model ("Fable") or per-surface weekly window
    const label = l.kind === 'session' ? '5h' : l.kind === 'weekly_all' ? 'week' : name ? String(name).toLowerCase().slice(0, 12).replace(/^(opus|sonnet)$/, '$1 week') : null;
    add(label, l.percent, l.resets_at);
  }
  const x = data.extra_usage; // amounts are minor units (cents)
  if (x?.is_enabled && x.monthly_limit > 0 && typeof x.used_credits === 'number') {
    const unit = 10 ** (Number.isInteger(x.decimal_places) ? x.decimal_places : 2), cur = x.currency && x.currency !== 'USD' ? ` ${x.currency}` : '';
    add('extra', typeof x.utilization === 'number' ? x.utilization : (x.used_credits / x.monthly_limit) * 100, x.resets_at, `${(x.used_credits / unit).toFixed(2)}/${(x.monthly_limit / unit).toFixed(2)}${cur}`);
  }
  const plan = planLabel(o);
  if (items[0] && plan) items[0].note = plan;
  return items;
}

// credentials string -> refreshed credentials string (throws with a short reason)
export async function refreshCreds(creds, { fetchFn = fetch, now = Date.now(), signal } = {}) {
  const data = JSON.parse(creds), o = data.claudeAiOauth;
  const res = await fetchFn(TOKEN_URL, { method: 'POST', signal: signal ?? AbortSignal.timeout(15000), headers: { 'content-type': 'application/json', 'user-agent': UA },
    body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: o.refreshToken, client_id: CLIENT_ID }) });
  if (!res.ok) throw new Error(res.status === 400 || res.status === 401 ? 'login expired, sign in again' : `token refresh failed (HTTP ${res.status})`);
  const t = await res.json();
  if (!t.access_token) throw new Error('token refresh returned no token');
  o.accessToken = t.access_token;
  o.expiresAt = now + Number(t.expires_in) * 1000;
  if (t.refresh_token) o.refreshToken = t.refresh_token;
  if (t.scope) o.scopes = String(t.scope).split(' ');
  return JSON.stringify(data);
}

// ── add: sign in inside a scratch profile, never touching the live login ──
const hashedService = (dir) => `Claude Code-credentials-${crypto.createHash('sha256').update(dir.normalize('NFC')).digest('hex').slice(0, 8)}`;
const DROP = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR', 'CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR', 'CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_REFRESH_TOKEN', 'CLAUDE_CODE_OAUTH_SCOPES', 'CLAUDE_CODE_FORCE_WINDOWS_CREDMAN'];

async function signIn({ fetchFn = fetch } = {}) {
  const scratch = path.join(ROOT, 'claude', 'signin');
  const wipe = () => { fs.rmSync(scratch, { recursive: true, force: true }); if (kcOk()) { try { kc.del(hashedService(scratch), kcAccount()); } catch {} } };
  wipe();
  fs.mkdirSync(scratch, { recursive: true, mode: 0o700 });
  try {
    console.log('Running: claude auth login (open the printed link where the right account is signed in, then paste the code)');
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !DROP.includes(k)));
    Object.assign(env, { CLAUDE_CONFIG_DIR: scratch, ANTHROPIC_CONFIG_DIR: path.join(scratch, 'anthropic'), BROWSER: 'true' }); // BROWSER=true: no browser opens by itself
    const r = spawnSync('claude', ['auth', 'login'], { stdio: 'inherit', cwd: scratch, env, shell: process.platform === 'win32' });
    if (r.error) throw new Error(r.error.code === 'ENOENT' ? 'claude not found on PATH. Install Claude Code first' : r.error.message);
    if (r.status !== 0) throw new Error(`sign-in did not complete (exit ${r.status}). Nothing was changed`);
    let account;
    try { account = JSON.parse(fs.readFileSync(path.join(scratch, '.claude.json'), 'utf8')).oauthAccount; } catch {}
    if (!account?.emailAddress) throw new Error('sign-in finished without recording an account. Nothing was changed');
    let creds = null;
    if (kcOk()) { try { creds = kc.get(hashedService(scratch), kcAccount()); } catch {} }
    if (!creds) { try { creds = fs.readFileSync(path.join(scratch, '.credentials.json'), 'utf8'); } catch {} }
    const o = oauthOf(creds);
    if (!o?.accessToken || !o?.refreshToken) throw new Error('sign-in stored no subscription login (a Console sign-in stores an API key instead). Nothing was changed');
    await verifyOwner(o.accessToken, account, fetchFn);
    const json = JSON.stringify(account);
    return { email: account.emailAddress, secrets: { credentials: creds }, files: { oauthAccount: json }, raw: { credentials: creds } };
  } finally { wipe(); }
}

// Whose token is this? Only a DEFINITE mismatch refuses; offline or an unexpected answer is let through.
export async function verifyOwner(token, account, fetchFn = fetch) {
  let uuid;
  try {
    const res = await fetchFn('https://api.anthropic.com/api/oauth/profile', { signal: AbortSignal.timeout(5000), headers: { authorization: `Bearer ${token}`, 'user-agent': UA } });
    if (res.ok) uuid = (await res.json())?.account?.uuid;
  } catch {}
  if (typeof uuid === 'string' && account.accountUuid && uuid !== account.accountUuid) throw new Error('the login belongs to a different account than the profile says; refusing to save a mismatched pair');
}

// ── one-time import of accounts saved by the older claude-swap tool (convenience; every failure just skips) ──
export function importExisting({ skipEmail } = {}) {
  const roots = [path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'claude-swap'), path.join(os.homedir(), '.claude-swap-backup')];
  const root = roots.find((r) => fs.existsSync(path.join(r, 'sequence.json')));
  if (!root) return null;
  const creds = [], notes = [];
  let seq;
  try { seq = JSON.parse(fs.readFileSync(path.join(root, 'sequence.json'), 'utf8')); } catch { return { creds, notes: ['could not read the old account list'] }; }
  for (const n of seq.sequence ?? Object.keys(seq.accounts ?? {})) {
    const a = seq.accounts?.[n];
    if (!a?.email || a.email.toLowerCase() === String(skipEmail ?? '').toLowerCase()) continue;
    let secret = null;
    try { secret = Buffer.from(fs.readFileSync(path.join(root, 'credentials', `.creds-${n}-${a.email}.enc`), 'utf8'), 'base64').toString('utf8'); } catch {}
    if (!secret && kcOk()) {
      try { secret = kc.get('claude-swap', `account-${n}-${a.email}`); } catch { notes.push(`account ${n}: the old saved login could not be read (Keychain locked or denied); skipped`); continue; }
    }
    if (!oauthOf(secret)?.refreshToken) { notes.push(`account ${n}: no usable saved login found; skipped`); continue; }
    let account;
    try { account = JSON.parse(fs.readFileSync(path.join(root, 'configs', `.claude-config-${n}-${a.email}.json`), 'utf8')).oauthAccount; } catch {}
    account ??= { accountUuid: a.uuid, emailAddress: a.email, organizationUuid: a.organizationUuid, organizationName: a.organizationName }; // Claude Code fills in the rest itself
    creds.push({ email: a.email, secrets: { credentials: secret }, files: { oauthAccount: JSON.stringify(account) }, raw: { credentials: secret } });
  }
  return { creds, notes };
}

export default {
  id: 'claude',
  name: 'Claude Code',
  processName: 'claude',
  secretKeys: ['credentials'],
  // A login Claude Code has cleared (it blanks both tokens when a refresh fails) must never replace a good saved copy.
  usable: (cred) => !!oauthOf(cred?.secrets?.credentials)?.refreshToken,
  files: [],
  identity: (files) => (files.oauthAccount ? emailOf(files.oauthAccount) : null),
  signIn,
  importExisting,
  read() {
    const creds = readCreds(), account = readOauthAccount();
    if (!creds || !account?.emailAddress || !oauthOf(creds)) return null;
    return { email: account.emailAddress, secrets: { credentials: creds }, files: { oauthAccount: JSON.stringify(account) }, raw: { credentials: creds } };
  },
  // Config first: if the credential write then fails, the caller restores the previous login. Empty cred = forget.
  write(cred) {
    withLocks(configLock(), () => writeOauthAccount(cred.files.oauthAccount));
    withLocks(credLocks(), () => writeCreds(cred.secrets.credentials));
  },
  async usage(cred, { signal, persist, critical, running }) {
    let creds = cred.secrets.credentials, o = oauthOf(creds);
    if (o && !o.accessToken && !o.refreshToken) throw new Error('signed out (Claude Code cleared this login), sign in again');
    if (!o?.accessToken) throw new Error('no subscription login (API key?)');
    if (Number(o.expiresAt) < Date.now() + 5 * 60e3) {
      if (!o.refreshToken) throw new Error('login expired, sign in again');
      // Only the LIVE account's token can race Claude Code; a saved account's token is ours alone.
      if (running() && this.read()?.email === cred.email) throw new Error('token expired; Claude Code refreshes it when you use it');
      await critical((async () => {
        creds = await refreshCreds(creds);
        persist({ ...cred, secrets: { credentials: creds }, raw: { credentials: creds } }); // rotated tokens: save first
      })());
      o = oauthOf(creds);
    }
    const headers = { authorization: `Bearer ${o.accessToken}`, 'anthropic-beta': 'oauth-2025-04-20', 'user-agent': UA };
    // The plan's display name ("Ultra" shares the Max 20x tier) only comes from the profile; it's optional.
    const [res, prof] = await Promise.all([
      fetch('https://api.anthropic.com/api/oauth/usage', { signal, headers }),
      fetch('https://api.anthropic.com/api/oauth/profile', { signal, headers }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    if (!res.ok) throw new Error(res.status === 401 ? 'login rejected, sign in again' : `HTTP ${res.status} from usage`);
    const items = usageItems(await res.json(), o);
    const name = prof?.organization?.plan_display_name;
    if (items[0] && typeof name === 'string' && name) items[0].note = name;
    return items;
  },
};
