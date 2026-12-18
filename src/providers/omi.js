// Omi CLI (`omi`, a node script). The whole login is ONE file, ~/.omi/credentials.json
//   { token, at, email }   (settings live in the separate ~/.omi/config.json, so the file is swapped whole)
// Label = the `email` field. `omi login` runs a device flow in the browser; OMI_API_URL overrides the
// service URL (not handled).
// Usage: GET https://cli.builditomi.com/api/cli/me (Bearer token; what `omi usage` prints) ->
//   { email, wallet: { planName, usage: { fiveHour: { percentUsed, resetsAt }, week: { percentUsed, resetsAt } } } }
// Both windows are real percentages (resetsAt in ms; fiveHour.resetsAt is null until the next message).
// Process: a node script; processMatch matches its command line (`omi bg` background agents match too).
import os from 'node:os';
import path from 'node:path';

const CREDS = path.join(process.env.OMI_HOME || path.join(os.homedir(), '.omi'), 'credentials.json');

// me = the /api/cli/me response. Returns usage items (percent LEFT per window). wallet.usage = { fiveHour, week } with
// percentUsed + resetsAt (ms epoch); other { percentUsed } windows (e.g. month) are picked up by key. wallet.oldCredits is
// the legacy credit-pack balance (no total: shown as text; used after the windows run out).
export function meItems(me) {
  const u = me?.wallet?.usage;
  if (!u || typeof u !== 'object') throw new Error('unexpected response');
  const names = { fiveHour: '5h', week: 'week', month: 'month' };
  const items = Object.entries(u).flatMap(([k, w]) => (w && typeof w.percentUsed === 'number'
    ? [{ label: names[k] ?? k.replace(/([A-Z])/g, ' $1').toLowerCase().slice(0, 12), percentLeft: Math.max(0, Math.min(100, Math.round(100 - w.percentUsed))), resetsAt: w.resetsAt ? new Date(w.resetsAt).toISOString() : null }]
    : []));
  const rank = (i) => { const r = ['5h', 'week', 'month'].indexOf(i.label); return r < 0 ? 9 : r; };
  items.sort((a, b) => rank(a) - rank(b)); // known windows first, in this order
  if (Number(me.wallet.oldCredits) > 0) items.push({ label: 'credits', text: `${Number(me.wallet.oldCredits).toLocaleString('en-US')} credits` });
  if (!items.length) throw new Error('no limits reported');
  return items;
}

export default {
  id: 'omi',
  name: 'Omi',
  loginCmd: ['omi', 'login'],
  processName: 'omi',
  processMatch: '/omi( |$)',
  files: [CREDS],
  email(text) {
    const c = JSON.parse(text);
    if (!c.token) throw new Error('no token in omi credentials');
    return c.email || `omi …${String(c.token).slice(-4)}`;
  },
  async usage(cred, { signal }) {
    const c = JSON.parse(Buffer.from(cred.files[CREDS], 'base64').toString('utf8'));
    const r = await fetch('https://cli.builditomi.com/api/cli/me', { signal, headers: { authorization: `Bearer ${c.token}`, 'user-agent': 'aswap', accept: 'application/json' } });
    if (!r.ok) throw new Error(r.status === 401 ? 'login rejected' : `HTTP ${r.status} from /me`);
    return meItems(await r.json());
  },
};
