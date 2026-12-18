// Claude Code, via the user's installed `cswap` (claude-swap). cswap owns the slots and credentials;
// aswap keeps no copies and never touches Claude Code's login. Everything goes through `p.external`.
import { spawnSync } from 'node:child_process';

export const MISSING = 'cswap not installed: uv tool install claude-swap (or pipx install claude-swap)';

function cswap(args, opts) {
  const r = spawnSync('cswap', args, { encoding: 'utf8', timeout: 30000, ...opts });
  if (r.error) throw new Error(r.error.code === 'ENOENT' ? MISSING : `cswap failed: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`cswap ${args[0]} failed: ${String(r.stderr || r.stdout || r.status).trim().split('\n')[0].slice(0, 120)}`);
  return r;
}

// `cswap list --json` -> [{ number, email, active, items, status, at }]. pct there is % USED.
export function mapAccounts(json) {
  return (json.accounts ?? []).map((a) => {
    const u = a.usage ?? {};
    const item = (label, w) => ({ label, percentLeft: Math.max(0, Math.round(100 - w.pct)), resetsAt: w.resetsAt ?? null });
    const items = [u.fiveHour && item('5h', u.fiveHour), u.sevenDay && item('week', u.sevenDay), ...(u.scoped ?? []).map((s) => item(String(s.name).toLowerCase(), s))].filter(Boolean);
    if (items[0] && a.plan?.label) items[0].note = a.plan.label;
    return { number: Number(a.number), email: a.email, active: !!a.active, items, status: a.usageStatus, at: Date.parse(a.usageFetchedAt) || Date.now() };
  });
}

export default {
  id: 'claude',
  name: 'Claude Code',
  processName: 'claude',
  external: {
    list: () => mapAccounts(JSON.parse(cswap(['list', '--json']).stdout)),
    switch: (n) => { cswap(['switch', String(n)]); },
    remove: (n) => { cswap(['remove', String(n)], { input: 'y\n' }); }, // cswap asks "[y/N]"; the caller already confirmed
    add() { // interactive browser sign-in; the active account stays
      const r = spawnSync('cswap', ['login'], { stdio: 'inherit' });
      if (r.error) throw new Error(r.error.code === 'ENOENT' ? MISSING : r.error.message);
      if (r.status !== 0) throw new Error(`cswap login exited with ${r.status ?? r.signal}`);
    },
  },
  // cred = one entry of external.list() (see usageCtx in cli.js)
  async usage(cred) {
    if (!cred.items.length && cred.status !== 'ok') throw new Error(`usage ${cred.status ?? 'unavailable'}`);
    return { items: cred.items, at: cred.at };
  },
};
