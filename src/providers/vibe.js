// Mistral Vibe (3.2.5). Two login types; ~/.vibe/auth_mechanism.json says which one Vibe uses:
//   oidc    (browser sign-in, current default): Keychain "ai.mistral.vibe.oidc" / "cli-oidc:v1:tokens" =
//           JSON { access_token, refresh_token, id_token, expires_at, tenant{organization_id,workspace_id}, ... }
//           (~2.1KB, so it is written as a raw quoted value, see keychain.set). Label = id_token email.
//   api_key (legacy): Keychain "ai.mistral.vibe" / "MISTRAL_API_KEY". Label = "key …<last 4>".
// A login = the active type's Keychain item + the mechanism file. Vibe deletes the old key item when
// it moves to oidc. Not covered: the "sealed" token variant, a MISTRAL_API_KEY env var / ~/.vibe/.env.
// Usage: GET api.mistral.ai/v1/billing/budget (what Vibe's /usage reads). With a key: Bearer key. With
// oidc: Bearer <id_token> + x-external-organization-id / x-external-workspace-id from the tokens' tenant.
// The id_token lives ~15 min and only a running Vibe refreshes it (aswap does not refresh: refresh
// tokens are single-use and Vibe has its own cross-process lock), so non-live accounts and an idle Vibe
// show "sign-in token expired" and fall back to the cached numbers.
// Process: a python script, so a running session is "python", not "vibe"; found via processMatch.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as kc from '../keychain.js';
import { writeAtomic } from '../store.js';

const OIDC = { service: 'ai.mistral.vibe.oidc', account: 'cli-oidc:v1:tokens' };
const KEY = { service: 'ai.mistral.vibe', account: 'MISTRAL_API_KEY' };
const MECH = path.join(process.env.VIBE_HOME || path.join(os.homedir(), '.vibe'), 'auth_mechanism.json');
const readMech = () => { try { return fs.readFileSync(MECH, 'utf8'); } catch { return null; } };
const mechOf = (text) => { try { return JSON.parse(text).mechanism; } catch { return null; } };

const jwtEmail = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url')).email;
export const keyLabel = (key) => {
  if (key.trim().length < 8) throw new Error('unexpected Mistral API key');
  return `key …${key.trim().slice(-4)}`;
};
// raw = { [secret name]: value }
export function identity(_files, raw) {
  if (raw[OIDC.account]) {
    const t = JSON.parse(raw[OIDC.account]);
    return jwtEmail(t.id_token) || `oidc …${String(t.subject).slice(-6)}`;
  }
  return raw[KEY.account] ? keyLabel(raw[KEY.account]) : null;
}

// One item per active type; Vibe's own mechanism file decides which one when both exist.
function readRaw() {
  const text = readMech();
  const oidc = kc.get(OIDC.service, OIDC.account);
  const key = kc.get(KEY.service, KEY.account);
  const useOidc = mechOf(text) === 'oidc' ? oidc !== null : mechOf(text) === 'api_key' ? key === null && oidc !== null : oidc !== null;
  const raw = useOidc ? { [OIDC.account]: oidc } : key !== null ? { [KEY.account]: key } : {};
  return { raw, files: text === null ? {} : { mechanism: text } };
}

// /v1/billing/budget: { vibe_budget, api_budget, ... } where each *_budget is either { windows: [{ name, usage_percentage,
// resets_at }] } (plan windows, e.g. "month", or finer ones on other plans) or the flat form Vibe's own client models
// ({ usage_percentage, initial_budget, reset_at, payg_enabled }). Any other *_budget key is picked up the same way.
export const budgetItems = (u) => Object.entries(u && typeof u === 'object' ? u : {}).filter(([k, b]) => k.endsWith('_budget') && b && typeof b === 'object').flatMap(([k, b]) => {
  const kind = k.slice(0, -'_budget'.length).replace(/_/g, ' ');
  const wins = Array.isArray(b.windows) && b.windows.length ? b.windows : typeof b.usage_percentage === 'number' ? [{ name: 'month', usage_percentage: b.usage_percentage, resets_at: b.reset_at }] : [];
  return wins.filter((w) => typeof w?.usage_percentage === 'number').map((w) => ({
    label: (w.name === 'month' || !w.name ? kind : `${kind} ${w.name}`).slice(0, 12),
    percentLeft: Math.max(0, Math.min(100, Math.round(100 - w.usage_percentage))),
    resetsAt: w.resets_at || w.reset_at || null,
    ...(b.payg_enabled || w.payg_enabled ? { note: 'pay-as-you-go' } : {}),
  }));
});

export default {
  platforms: ['darwin'], // login lives in the macOS Keychain; Linux/Windows secret stores not mapped yet
  id: 'vibe',
  name: 'Mistral Vibe',
  loginCmd: ['vibe', '--setup'],
  processName: 'vibe',
  processMatch: '/vibe(-acp)?( |$)', // a python script: match its command line
  secretKeys: [OIDC.account, KEY.account],
  files: [],
  identity,
  read() {
    const { raw, files } = readRaw();
    const email = identity(files, raw);
    return email ? { email, secrets: raw, files, raw } : null;
  },
  // Empty cred = forget: remove only the currently active login (item + mechanism file).
  write(cred) {
    if (!Object.keys(cred.secrets).length) {
      for (const a of Object.keys(readRaw().raw)) { const it = a === OIDC.account ? OIDC : KEY; kc.del(it.service, it.account); }
      fs.rmSync(MECH, { force: true });
      return;
    }
    for (const [a, v] of Object.entries(cred.secrets)) { const it = a === OIDC.account ? OIDC : KEY; kc.set(it.service, it.account, v); }
    // A slot saved before Vibe had a mechanism file is a key login: say so, or Vibe may default to oidc.
    const type = cred.secrets[OIDC.account] ? 'oidc' : 'api_key';
    const text = cred.files.mechanism ?? JSON.stringify({ version: 1, mechanism: type, source: 'explicit' }) + '\n';
    writeAtomic(MECH, text);
  },
  async usage(cred, { signal }) {
    let headers;
    if (cred.secrets[OIDC.account]) {
      const t = JSON.parse(cred.secrets[OIDC.account]);
      if (t.id_token_expires_at * 1000 < Date.now() + 20000) throw new Error('sign-in token expired (open vibe once)');
      headers = { authorization: `Bearer ${t.id_token}`, 'x-external-organization-id': t.tenant.organization_id };
      if (t.tenant.workspace_id) headers['x-external-workspace-id'] = t.tenant.workspace_id;
    } else headers = { authorization: `Bearer ${cred.secrets[KEY.account].trim()}` };
    const r = await fetch('https://api.mistral.ai/v1/billing/budget', { signal, headers });
    if (!r.ok) throw new Error(r.status === 401 ? 'login rejected' : `HTTP ${r.status} from budget`);
    const items = budgetItems(await r.json());
    if (!items.length) throw new Error('no budget reported');
    return items;
  },
};
