// OpenAI Codex CLI. The whole login is one file, ~/.codex/auth.json (or $CODEX_HOME/auth.json),
// for ChatGPT logins: { auth_mode, OPENAI_API_KEY, tokens: { id_token, access_token, refresh_token,
// account_id, ... }, last_refresh }. The email is a claim in the id_token JWT. No Keychain item is used
// unless config.toml sets cli_auth_credentials_store = "keyring" (not supported here).
// API-key logins have no id_token/email, so they are refused.
import os from 'node:os';
import path from 'node:path';

// Usage: GET chatgpt.com/backend-api/wham/usage (what codex's /status shows). Windows come back as
// used_percent + limit_window_seconds + reset_at. The access token is a JWT; when it is about to expire
// it is refreshed at auth.openai.com. Refresh tokens ROTATE, so the new tokens are saved (slot, and the
// live file if active) before anything else happens; the refresh is skipped while codex is running.
const windowLabel = (sec) => (sec === 604800 ? 'week' : sec >= 2419200 && sec <= 2678400 ? 'month' : sec % 86400 === 0 ? `${sec / 86400}d` : `${Math.round(sec / 3600)}h`);

// Every limit wham/usage reports: the main windows, code review, extra (per-model) limits, the workspace
// spend cap (team/enterprise), and the credits balance (no total, so shown as text). Types: codex-rs
// RateLimitStatusPayload (plan_type, rate_limit, code_review_rate_limit, additional_rate_limits, credits, spend_control).
export function usageItems(u) {
  const items = [];
  const add = (rl, prefix) => {
    for (const w of [rl?.primary_window, rl?.secondary_window]) {
      if (!w || typeof w.used_percent !== 'number' || !(w.limit_window_seconds > 0)) continue;
      items.push({
        label: (prefix ? `${prefix} ` : '') + windowLabel(w.limit_window_seconds),
        percentLeft: Math.max(0, Math.min(100, Math.round(100 - w.used_percent))),
        resetsAt: w.reset_at ? new Date(w.reset_at * 1000).toISOString() : w.reset_after_seconds >= 0 ? new Date(Date.now() + w.reset_after_seconds * 1000).toISOString() : null,
      });
    }
  };
  add(u?.rate_limit);
  add(u?.code_review_rate_limit, 'review');
  for (const x of Array.isArray(u?.additional_rate_limits) ? u.additional_rate_limits : []) { // shape varies; take any windows inside
    const name = String(x?.limit_name ?? x?.metered_feature ?? x?.name ?? 'extra').toLowerCase().replace(/[_-]+/g, ' ').replace(/\b(gpt|codex)\b/g, '').replace(/\s+/g, ' ').trim();
    add(x?.rate_limit ?? x, name.slice(0, 9).trim() || 'extra');
  }
  const sl = u?.spend_control?.individual_limit; // team/enterprise: a per-member spend cap
  if (sl && sl.limit > 0 && typeof sl.used === 'number') {
    const pct = typeof sl.remaining_percent === 'number' ? sl.remaining_percent : ((sl.limit - sl.used) / sl.limit) * 100;
    items.push({ label: 'spend', percentLeft: Math.max(0, Math.min(100, Math.round(pct))), resetsAt: null, note: `${sl.used}/${sl.limit}${sl.unit ? ` ${String(sl.unit).toLowerCase()}` : ''} used` });
  }
  const c = u?.credits;
  if (c && !c.unlimited && c.has_credits && c.balance != null && Number(c.balance) > 0) items.push({ label: 'credits', text: `${Number(c.balance).toLocaleString('en-US')} credits` });
  return items;
}

export default {
  id: 'codex',
  name: 'Codex',
  loginCmd: ['codex', 'login'],
  processName: 'codex', // exact process name for pgrep -x
  files: [path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'auth.json')],
  email(text) {
    const idToken = JSON.parse(text).tokens?.id_token;
    if (!idToken) throw new Error('codex is not using a ChatGPT login (API key logins are not supported)');
    const email = JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url')).email;
    if (!email) throw new Error('no email in codex id_token');
    return email;
  },
  async usage(cred, { signal, persist, critical, running }) {
    const file = this.files[0];
    let auth = JSON.parse(Buffer.from(cred.files[file], 'base64').toString('utf8'));
    const exp = JSON.parse(Buffer.from(auth.tokens.access_token.split('.')[1], 'base64url')).exp * 1000;
    if (exp < Date.now() + 60000) {
      if (running()) throw new Error('token expired; close codex to refresh');
      const r = await critical((async () => {
        const res = await fetch('https://auth.openai.com/oauth/token', { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(15000),
          body: JSON.stringify({ client_id: auth.tokens.oauth_provenance?.client_id, grant_type: 'refresh_token', refresh_token: auth.tokens.refresh_token }) });
        if (!res.ok) throw new Error(res.status === 401 ? 'login expired, sign in again' : `token refresh failed (HTTP ${res.status})`);
        const t = await res.json();
        auth = { ...auth, last_refresh: new Date().toISOString(), tokens: { ...auth.tokens, ...Object.fromEntries(['id_token', 'access_token', 'refresh_token'].filter((k) => t[k]).map((k) => [k, t[k]])) } };
        persist({ ...cred, files: { [file]: Buffer.from(JSON.stringify(auth, null, 2) + '\n').toString('base64') } }); // rotated tokens: save first
      })());
    }
    const res = await fetch('https://chatgpt.com/backend-api/wham/usage', { signal,
      headers: { authorization: `Bearer ${auth.tokens.access_token}`, 'chatgpt-account-id': auth.tokens.account_id, 'user-agent': 'codex_cli_rs/0.171.0' } });
    if (!res.ok) throw new Error(`HTTP ${res.status} from usage`);
    return usageItems(await res.json());
  },
};
