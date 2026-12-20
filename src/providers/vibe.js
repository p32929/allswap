// Mistral Vibe (3.2.5). Two login types; ~/.vibe/auth_mechanism.json says which one Vibe uses:
//   oidc    (browser sign-in, current default): Keychain "ai.mistral.vibe.oidc" / "cli-oidc:v1:tokens" =
//           JSON { access_token, refresh_token, id_token, expires_at, tenant{organization_id,workspace_id}, ... }
//           (~2.1KB, so it is written as a raw quoted value, see keychain.set). Label = id_token email.
//   api_key (legacy): Keychain "ai.mistral.vibe" / "MISTRAL_API_KEY". Label = "key …<last 4>".
// A login = the active type's Keychain item + the mechanism file. Vibe deletes the old key item when
// it moves to oidc. Not covered: the "sealed" token variant, a MISTRAL_API_KEY env var / ~/.vibe/.env.
// Usage: GET api.mistral.ai/v1/billing/budget (what Vibe's /usage reads). With a key: Bearer key. With
// oidc: Bearer <id_token> + x-external-organization-id / x-external-workspace-id from the tokens' tenant.
// The id_token lives ~15 min. aswap refreshes it itself (POST <issuer>/oauth2/token, public client, form body
// grant_type=refresh_token + refresh_token + client_id). Refresh tokens rotate, so the new blob is persisted before
// use. Vibe's cross-process lock is an flock() on a temp file, which Node cannot take, so instead the LIVE account is
// never refreshed while Vibe runs (it does that itself); saved accounts are aswap's alone.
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

const jwtExp = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url')).exp;

// OIDC blob string -> refreshed blob string, same shape Vibe writes (throws with a short reason)
export async function refreshTokens(blob, { fetchFn = fetch, now = Date.now(), signal } = {}) {
  const t = JSON.parse(blob);
  const sig = signal ?? AbortSignal.timeout(15000);
  const disc = await fetchFn(`${t.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`, { signal: sig });
  if (!disc.ok) throw new Error(`HTTP ${disc.status} from sign-in discovery`);
  const endpoint = (await disc.json()).token_endpoint;
  if (!endpoint) throw new Error('sign-in discovery has no token endpoint');
  const res = await fetchFn(endpoint, { method: 'POST', signal: sig, headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: t.client_id }).toString() });
  if (!res.ok) {
    const err = await res.json().then((j) => j?.error).catch(() => null);
    throw new Error(err === 'invalid_grant' || err === 'invalid_client' || res.status === 401 ? 'login expired, sign in again' : `token refresh failed (HTTP ${res.status})`);
  }
  const n = await res.json();
  if (!n.access_token || !(Number(n.expires_in) > 0)) throw new Error('token refresh returned no token');
  t.access_token = n.access_token;
  t.expires_at = now / 1000 + Number(n.expires_in);
  if (n.refresh_token) t.refresh_token = n.refresh_token;
  if (n.id_token) { t.id_token = n.id_token; t.id_token_expires_at = jwtExp(n.id_token); }
  return JSON.stringify(t);
}

export default {
  platforms: ['darwin'], // login lives in the macOS Keychain; Linux/Windows secret stores not mapped yet
  id: 'vibe',
  name: 'Mistral Vibe',
  // Vibe has no login command: started while signed out, it runs its browser sign-in (--setup only sets an API key).
  loginCmd: ['vibe'],
  loginNote: '(sign in in the browser Vibe opens, then quit Vibe with Ctrl+C or /exit)',
  loginIgnoresExit: true,
  processName: 'vibe',
  processMatch: '/vibe(-acp)?( |$)', // a python script: match its command line
  secretKeys: [OIDC.account, KEY.account],
  files: [],
  identity,
  usable: (cred) => {
    const v = cred?.secrets?.[OIDC.account];
    if (v === undefined) return !!cred?.secrets?.[KEY.account]?.trim();
    try { const t = JSON.parse(v); return !!(t.refresh_token || t.id_token); } catch { return false; }
  },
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
  async usage(cred, { signal, persist, critical, running }) {
    let headers;
    if (cred.secrets[OIDC.account]) {
      let blob = cred.secrets[OIDC.account], t = JSON.parse(blob);
      if (t.id_token_expires_at * 1000 < Date.now() + 60000) {
        if (!t.refresh_token) throw new Error('login expired, sign in again');
        if (running() && this.read()?.email === cred.email) throw new Error('token expired; Vibe refreshes it when you use it');
        await critical((async () => {
          blob = await refreshTokens(blob);
          persist({ ...cred, secrets: { [OIDC.account]: blob }, raw: { [OIDC.account]: blob } }); // rotated tokens: save first
        })());
        t = JSON.parse(blob);
      }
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
