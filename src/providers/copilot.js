// GitHub Copilot CLI. Copilot natively supports several logged-in GitHub users: each user's token lives
// in its own Keychain item (service "copilot-cli", account "<host>:<login>"), and ~/.copilot/config.json
// lists them in `loggedInUsers` with the active one in `lastLoggedInUser` (the file also holds
// unrelated settings and has leading // comment lines). So a slot is just the user entry; the tokens
// stay in Copilot's own Keychain items and aswap never reads them (they belong to the copilot binary,
// so `security -w` would pop an access prompt). Switching = pointing lastLoggedInUser at that user.
// Env tokens (COPILOT_GITHUB_TOKEN, GH_TOKEN, GITHUB_TOKEN) override stored logins; not handled.
// The label is the GitHub username. Process: `copilot` is a node loader that spawns a native
// binary also named `copilot`, so pgrep -x copilot finds the native one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as kc from '../keychain.js';
import { writeAtomic } from '../store.js';

const SERVICE = 'copilot-cli';
const CONFIG = path.join(process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot'), 'config.json');
const acct = (u) => `${u.host}:${u.login}`;
// Copilot writes the token under "<host>:<login>" and (newer versions) "<host>:<login>:github"; name lookup only.
// Only macOS can ask the Keychain; elsewhere every listed user counts as logged in.
const hasToken = (u) => process.platform !== 'darwin' || [acct(u), `${acct(u)}:github`].some((a) => kc.exists(SERVICE, a));

function readCfg() {
  const text = fs.readFileSync(CONFIG, 'utf8');
  const i = text.indexOf('{');
  return { header: text.slice(0, i), cfg: JSON.parse(text.slice(i)) };
}

// Usage: Copilot keeps its token private, so aswap never calls the API. Instead it reads the
// user-info cache Copilot itself writes (~/Library/Caches/copilot/copilot-user-cache.json): one
// copilot_internal/user response per user, stamped with retrievedAt. It is only as fresh as the last
// time Copilot ran as that user, and only has the legacy quota_snapshots.
const USER_CACHE = path.join(process.env.COPILOT_CACHE_HOME || (process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Caches', 'copilot') : process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'copilot') : path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'copilot')), 'copilot-user-cache.json');

// copilot_internal/user. Paid plans (Pro/Pro+/Business/Enterprise) put chat/completions as `unlimited` (skipped) and
// meter premium_interactions with overage_permitted / overage_count; the older free schema has limited_user_quotas
// (remaining) + monthly_quotas (totals) + limited_user_reset_date instead of quota_snapshots.
export function usageItems(u) {
  const reset = u?.quota_reset_date_utc || u?.quota_reset_date || u?.limited_user_reset_date || null;
  const items = [];
  for (const [id, q] of Object.entries(u?.quota_snapshots || {})) {
    if (!q || q.unlimited || !(q.entitlement > 0)) continue;
    const pct = typeof q.percent_remaining === 'number' ? q.percent_remaining : typeof q.quota_remaining === 'number' ? (q.quota_remaining / q.entitlement) * 100 : null;
    if (pct === null) continue;
    items.push({ label: id.replace('premium_interactions', 'premium').replace(/_/g, ' ').slice(0, 12), percentLeft: Math.max(0, Math.min(100, Math.round(pct))), resetsAt: reset, ...(q.overage_count > 0 ? { note: `${q.overage_count} overage` } : {}) });
  }
  if (!items.length) { // legacy free schema
    for (const [id, total] of Object.entries(u?.monthly_quotas || {})) {
      const rem = u.limited_user_quotas?.[id];
      if (total > 0 && typeof rem === 'number') items.push({ label: id.slice(0, 12), percentLeft: Math.max(0, Math.min(100, Math.round((rem / total) * 100))), resetsAt: reset });
    }
  }
  return items;
}

// text = file contents (it starts with // comment lines). Returns { items, at } for the login, or null.
export function cachedUsage(text, login) {
  const body = text.slice(text.indexOf('{'));
  const entries = Object.values(JSON.parse(body).copilotUserCache || {});
  const hit = entries.filter((e) => e.response?.login?.toLowerCase() === login.toLowerCase()).sort((a, b) => Date.parse(b.retrievedAt) - Date.parse(a.retrievedAt))[0];
  return hit ? { items: usageItems(hit.response), at: Date.parse(hit.retrievedAt) } : null;
}

export default {
  id: 'copilot',
  name: 'GitHub Copilot',
  loginCmd: ['copilot', 'login'],
  processName: 'copilot',
  files: [],
  identity: (files) => (files.user ? JSON.parse(files.user).login : null),
  read() {
    let cfg;
    try { cfg = readCfg().cfg; } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    const last = cfg.lastLoggedInUser;
    if (!last) return null;
    const user = (cfg.loggedInUsers || []).find((u) => u.host === last.host && u.login === last.login) || last;
    const files = { user: JSON.stringify(user) };
    return { email: user.login, secrets: {}, files, raw: {} };
  },
  // empty cred = "forget": unset the active user only; tokens and the user list stay in Copilot's Keychain.
  write(cred) {
    const { header, cfg } = readCfg();
    if (!cred.files.user) delete cfg.lastLoggedInUser;
    else {
      const u = JSON.parse(cred.files.user);
      if (!hasToken(u)) throw new Error(`no Copilot token for ${u.login} in the Keychain; run \`copilot login\` as that user`);
      cfg.loggedInUsers = [...(cfg.loggedInUsers || []).filter((x) => acct(x) !== acct(u)), u];
      cfg.lastLoggedInUser = { host: u.host, login: u.login };
    }
    writeAtomic(CONFIG, header + JSON.stringify(cfg, null, 2) + '\n');
  },
  async usage(cred) {
    let text;
    try { text = fs.readFileSync(USER_CACHE, 'utf8'); } catch { throw new Error('no Copilot cache yet (use copilot once)'); }
    const hit = cachedUsage(text, cred.email);
    if (!hit) throw new Error('use copilot once with this account');
    if (!hit.items.length) throw new Error('no metered quota on this plan');
    return hit;
  },
};
