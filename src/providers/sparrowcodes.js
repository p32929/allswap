// SparrowCodes (`sparrowcodes`, an opencode-v2-style CLI with a background service). It keeps SEVERAL
// credentials per integration itself, in its own database (sparrowcodes.db) which the service holds
// open, so aswap never touches the database: everything goes through the CLI:
//   `auth export` -> [{ id, integrationID, label, active, value: { type: "key", key } }]  (secrets!)
//   `auth switch sparrowcodes <id>` makes one active; `auth import` (stdin) restores a deleted one.
// A slot = the active credential's API key (label: "key …last4"; keys carry no email). Forget (used by
// the add flow) never logs out: it just hides the current credentials until `auth login` adds a new one.
// Usage: GET https://api.sparrowcodes.com/v1/plan -> { data: { free: { limit, used, resets_at }, plan, auto } }
//   plus /v1/credits -> { data: { balance } }. API keys are paid from credits only (free requests are for the CLI's
//   own /login sign-in), so the free block is not shown and credits are an item: 0% left when the balance is $0.
//   Shapes for a paid `plan` are unknown; handled defensively (limit/used if present).
// Process: the background service (`serve --service`) always runs, so the close-running check only matches
// an interactive session started with no arguments.
import { spawnSync } from 'node:child_process';

const INTEGRATION = 'sparrowcodes';
const API = process.env.SPARROWCODES_URL || 'https://api.sparrowcodes.com/v1';
const hidden = new Set(); // credential ids ignored until the next login (see forget above)

const run = (args, input) => spawnSync('sparrowcodes', args, { encoding: 'utf8', input, timeout: 10000, shell: process.platform === 'win32' });
function exportAll() {
  const r = run(['auth', 'export']);
  try { return JSON.parse(r.stdout).filter((c) => c.integrationID === INTEGRATION && c.value?.key); } catch { return []; }
}
export const fingerprint = (key) => `key …${String(key).slice(-4)}`;

// plan = the /v1/plan `data` object. Returns usage items (percent left of each limit that has one).
// Free: free { limit, used, resets_at } (daily requests). Paid (the CLI's own schema): plan { name, period_end,
// allowance { percent, resets_at } = the monthly allowance, window_5h { percent, resets_at }, week { percent, resets_at } },
// where percent is USED. A plan { limit, used } (older shape) is still read.
export function planItems(plan, creditsBalance) {
  const items = [];
  const clamp = (n) => Math.max(0, Math.min(100, Math.round(n)));
  const add = (label, b) => {
    if (b && typeof b.limit === 'number' && b.limit > 0 && typeof b.used === 'number') {
      items.push({ label, percentLeft: clamp(((b.limit - b.used) / b.limit) * 100), resetsAt: b.resets_at || null, note: `${Math.max(0, b.limit - b.used)}/${b.limit}` });
    }
  };
  const meter = (label, m, resetsAt) => {
    if (m && typeof m.percent === 'number') items.push({ label, percentLeft: clamp(100 - m.percent), resetsAt: m.resets_at || resetsAt || null });
  };
  // No 'free' item: SparrowCodes' free daily requests cover only its own CLI signed in with /login, and aswap's
  // slots are API keys, which "are paid from credits" (the server's own error). So credits are the real limit.
  const p = plan?.plan;
  if (p && typeof p === 'object') {
    meter('5h', p.window_5h); meter('week', p.week); meter('month', p.allowance, p.period_end);
    add('plan', p);
    if (items.length && p.name) items[0].note = items[0].note ? `${p.name}, ${items[0].note}` : p.name;
  }
  add('auto', plan?.auto);
  if (typeof creditsBalance === 'number') items.push({ label: 'credits', ...(creditsBalance > 0 ? {} : { percentLeft: 0 }), resetsAt: null, note: `$${creditsBalance.toFixed(2)}` }); // no total: empty only when $0
  return items;
}

export default {
  id: 'sparrowcodes',
  name: 'SparrowCodes',
  loginCmd: ['sparrowcodes', 'auth', 'login', INTEGRATION],
  loginNote: '(paste the new account\'s API key when asked)',
  processName: 'sparrowcodes',
  processMatch: '/sparrowcodes(\\.exe)?$',
  secretKeys: ['key'],
  files: [],
  identity: (_files, raw) => (raw.key ? fingerprint(raw.key) : null),
  read() {
    const cands = exportAll().filter((c) => !hidden.has(c.id));
    let live = cands.find((c) => c.active);
    if (!live && hidden.size && cands.length) { // a login just added a credential without activating it: make it the live one
      live = cands.at(-1);
      if (run(['auth', 'switch', INTEGRATION, live.id]).status !== 0) return null;
    }
    if (!live) return null;
    const key = live.value.key;
    return { email: fingerprint(key), secrets: { key }, files: { profile: JSON.stringify({ id: live.id, label: live.label }) }, raw: { key } };
  },
  write(cred) {
    if (!cred.secrets.key) { for (const c of exportAll()) hidden.add(c.id); return; } // forget
    hidden.clear();
    const all = exportAll();
    let target = all.find((c) => c.value.key === cred.secrets.key);
    if (!target) { // it was logged out in the meantime: put it back (secret goes over stdin)
      const p = JSON.parse(cred.files.profile);
      const item = { id: p.id, integrationID: INTEGRATION, label: p.label, active: false, value: { type: 'key', key: cred.secrets.key } };
      const r = run(['auth', 'import'], JSON.stringify([item]));
      if (r.status !== 0) throw new Error('could not restore the credential in SparrowCodes');
      target = item;
    }
    if (target.active) return;
    const r = run(['auth', 'switch', INTEGRATION, target.id]);
    if (r.status !== 0) throw new Error('sparrowcodes auth switch failed');
  },
  async usage(cred, { signal }) {
    const headers = { authorization: `Bearer ${cred.secrets.key}`, 'user-agent': 'aswap' };
    const r = await fetch(`${API}/plan`, { signal, headers });
    if (!r.ok) throw new Error(r.status === 401 ? 'key rejected' : `HTTP ${r.status} from plan`);
    const credits = await fetch(`${API}/credits`, { signal, headers }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
    const items = planItems((await r.json()).data, credits?.data?.balance);
    if (!items.length) throw new Error('no limits reported');
    return items;
  },
};
