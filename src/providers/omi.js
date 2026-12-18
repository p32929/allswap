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

// me = the /api/cli/me response. Returns usage items (percent LEFT per window).
export function meItems(me) {
  const u = me?.wallet?.usage;
  if (!u || typeof u !== 'object') throw new Error('unexpected response');
  const win = (label, w) => (w && typeof w.percentUsed === 'number'
    ? [{ label, percentLeft: Math.max(0, Math.min(100, Math.round(100 - w.percentUsed))), resetsAt: w.resetsAt ? new Date(w.resetsAt).toISOString() : null }]
    : []);
  const items = [...win('5h', u.fiveHour), ...win('week', u.week)];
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
