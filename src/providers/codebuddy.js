// Tencent CodeBuddy Code CLI. The whole login is ONE file (JSON, 0600):
//   ~/Library/Application Support/CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info
// { account: { uid, nickname, email, type, ... }, auth: { accessToken, refreshToken, expiresAt,
//   refreshExpiresAt, domain, ... }, accounts: { ... } }. No Keychain item. Tokens are long-lived
// (about a year), so stored copies of other accounts keep working. The label is the access token's email.
// CodeBuddy watches the folder and reloads on external changes. Env vars CODEBUDDY_AUTH_TOKEN /
// CODEBUDDY_API_KEY override the stored login and are not handled.
// Login: only the TUI's /login exists (no CLI flag), so the add flow runs `codebuddy` and the user
// types /login, signs in, then quits; a quit exit code is not a failure (loginIgnoresExit), a missing
// credential is.
// Usage: POST www.codebuddy.ai/billing/meter/get-user-resource (the console's credit-package query;
// the CLI itself has no quota call). Bearer accessToken + x-user-id + x-domain. Read-only.
// Process: a node script, so pgrep -x would see "node"; processMatch matches its command line.
import os from 'node:os';
import path from 'node:path';

// macOS ~/Library/Application Support, Windows ~/AppData/Local, Linux ~/.local/share (as in CodeBuddy's own path table)
const BASE = process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support') : process.platform === 'win32' ? path.join(os.homedir(), 'AppData', 'Local') : path.join(os.homedir(), '.local', 'share');
const AUTH = path.join(BASE, 'CodeBuddyExtension', 'Data', 'Public', 'auth', 'Tencent-Cloud.coding-copilot.info');
const cn = (s) => Date.parse(`${s.replace(' ', 'T')}+08:00`); // package times are Beijing time (assumed UTC+8)

// Sum the ACTIVE packages (Status 0) per group: the plan allowance ("plan") and bonus packs ("bonus").
export function creditItems(data) {
  const groups = {};
  for (const a of data.Accounts || []) {
    if (a.Status !== 0) continue;
    const g = (groups[a.CapacityType === 1 ? 'bonus' : 'plan'] ||= { size: 0, remain: 0, end: Infinity });
    // A plan refills per cycle (month): its Cycle* numbers are what is usable now (the plain ones can say 100 of 100
    // left while this month's allowance is used up and CodeBuddy answers "Credits exhausted").
    const cyc = a.CycleCapacitySizePrecise ?? a.CycleCapacitySize;
    g.size += Number(cyc ?? a.CapacitySizePrecise ?? a.CapacitySize);
    g.remain += Number(cyc != null ? (a.CycleCapacityRemainPrecise ?? a.CycleCapacityRemain) : (a.CapacityRemainPrecise ?? a.CapacityRemain));
    g.end = Math.min(g.end, cn(a.CycleEndTime));
  }
  return Object.entries(groups).filter(([, g]) => g.size > 0).map(([label, g]) => ({
    label,
    percentLeft: Math.max(0, Math.min(100, Math.round((g.remain / g.size) * 100))),
    resetsAt: Number.isFinite(g.end) ? new Date(g.end).toISOString() : null,
  }));
}

export default {
  id: 'codebuddy',
  name: 'CodeBuddy',
  loginCmd: ['codebuddy'],
  loginNote: '(type /login in CodeBuddy, sign in with the new account, then quit CodeBuddy)',
  loginIgnoresExit: true,
  processName: 'codebuddy',
  processMatch: '/codebuddy( |$)',
  files: [AUTH],
  email(text) {
    const j = JSON.parse(text);
    // account.email in the file is masked ("p****@gmail.com"); the access token's email claim is the real one.
    let jwtEmail;
    try { jwtEmail = JSON.parse(Buffer.from(j.auth.accessToken.split('.')[1], 'base64url')).email; } catch {}
    const label = jwtEmail || j.account?.email || j.account?.nickname || j.account?.uid;
    if (!label) throw new Error('no account in CodeBuddy login file');
    return label;
  },
  async usage(cred, { signal }) {
    const j = JSON.parse(Buffer.from(cred.files[AUTH], 'base64').toString('utf8'));
    if (j.auth.expiresAt < Date.now() + 60000) throw new Error('token expired (open codebuddy once)');
    const now = new Date(), fmt = (d) => d.toISOString().slice(0, 19).replace('T', ' ');
    const r = await fetch('https://www.codebuddy.ai/billing/meter/get-user-resource', {
      method: 'POST', signal,
      headers: { authorization: `Bearer ${j.auth.accessToken}`, 'content-type': 'application/json', 'x-user-id': j.account.uid, 'x-domain': j.auth.domain, 'x-product': 'SaaS', 'user-agent': 'CodeBuddy CLI' },
      body: JSON.stringify({ PageNumber: 1, PageSize: 100, ProductCode: 'p_tcaca', Status: [0, 3], PackageEndTimeRangeBegin: fmt(now), PackageEndTimeRangeEnd: fmt(new Date(now.getTime() + 3650 * 864e5)) }),
    });
    if (!r.ok) throw new Error(r.status === 401 ? 'login rejected' : `HTTP ${r.status} from billing`);
    const body = await r.json();
    if (body.code !== 0) throw new Error(`billing: ${String(body.msg).slice(0, 40)}`);
    const items = creditItems(body.data.Response.Data);
    if (!items.length) throw new Error('no active credit package');
    return items;
  },
};
