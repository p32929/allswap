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
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import * as kc from '../keychain.js';
import { writeAtomic } from '../store.js';

const SERVICE = 'copilot-cli';
const CONFIG = path.join(process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot'), 'config.json');
const acct = (u) => `${u.host}:${u.login}`;

function readCfg() {
  const text = fs.readFileSync(CONFIG, 'utf8');
  const i = text.indexOf('{');
  return { header: text.slice(0, i), cfg: JSON.parse(text.slice(i)) };
}

// Usage: Copilot keeps its token private (reading it prompts for Keychain access), so aswap can only
// ask GitHub for a quota when the `gh` CLI is logged in as the same user (gh reads its own token, no prompt).
export function usageItems(u) {
  return Object.entries(u.quota_snapshots || {})
    .filter(([, q]) => !q.unlimited && q.entitlement > 0)
    .map(([id, q]) => ({ label: id.replace('premium_interactions', 'premium'), percentLeft: Math.round(q.percent_remaining), resetsAt: u.quota_reset_date_utc || u.quota_reset_date || null }));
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
      if (!kc.exists(SERVICE, acct(u))) throw new Error(`no Copilot token for ${u.login} in the Keychain; run \`copilot login\` as that user`);
      cfg.loggedInUsers = [...(cfg.loggedInUsers || []).filter((x) => acct(x) !== acct(u)), u];
      cfg.lastLoggedInUser = { host: u.host, login: u.login };
    }
    writeAtomic(CONFIG, header + JSON.stringify(cfg, null, 2) + '\n');
  },
  async usage(cred, { signal }) {
    const r = spawnSync('gh', ['auth', 'token', '--user', cred.email], { encoding: 'utf8', timeout: 5000 });
    if (r.error || r.status !== 0 || !r.stdout.trim()) throw new Error('n/a (Copilot keeps its token private; gh is not logged in as this user)');
    const res = await fetch('https://api.github.com/copilot_internal/user', { signal, headers: { authorization: `token ${r.stdout.trim()}`, 'user-agent': 'aswap' } });
    if (!res.ok) throw new Error(`HTTP ${res.status} from github`);
    const items = usageItems(await res.json());
    if (!items.length) throw new Error('no metered quota on this plan');
    return items;
  },
};
