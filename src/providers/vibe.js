// Mistral Vibe. Logged-in state with an API key is ONE Keychain item: service "ai.mistral.vibe",
// account "MISTRAL_API_KEY", value = the raw key (created via the `security` tool, so reading it needs
// no prompt). Vibe has no email/workspace for a key, so the slot label is a non-secret fingerprint:
// "key …<last 4>". Not covered: the browser/OIDC login (~/.vibe/subscriptions), a MISTRAL_API_KEY env
// var, or ~/.vibe/.env, which all override the Keychain.
// Usage: GET api.mistral.ai/v1/billing/budget (what Vibe itself reads for its footer; no tokens spent).
// It reports two monthly USD budgets: "vibe_budget" (the Vibe Code allowance) and "api_budget" (plain
// API use), each with windows [{name, usage_percentage, resets_at}].
// Process: vibe is a python script, so a running session shows up as python, not "vibe"; the running
// check only fires if the process title is "vibe". Vibe reads the key at startup and never rewrites it
// (only `vibe --setup` does), so a running session keeps its old key until restarted.
// One item per window of each budget: "vibe" / "api" (+ the window name unless it is the monthly one).
export function budgetItems(u) {
  return [['vibe', u.vibe_budget], ['api', u.api_budget]].flatMap(([kind, b]) => (b?.windows || []).map((w) => ({
    label: w.name === 'month' ? kind : `${kind} ${w.name}`,
    percentLeft: Math.max(0, Math.round(100 - w.usage_percentage)),
    resetsAt: w.resets_at || null,
  })));
}

export default {
  id: 'vibe',
  name: 'Mistral Vibe',
  loginCmd: ['vibe', '--setup'],
  processName: 'vibe',
  keychain: { service: 'ai.mistral.vibe', accounts: ['MISTRAL_API_KEY'] },
  files: [],
  email(secret) {
    const key = secret.trim();
    if (key.length < 8) throw new Error('unexpected Mistral API key');
    return `key …${key.slice(-4)}`;
  },
  async usage(cred, { signal }) {
    const r = await fetch('https://api.mistral.ai/v1/billing/budget', { signal, headers: { authorization: `Bearer ${cred.secrets.MISTRAL_API_KEY.trim()}` } });
    if (!r.ok) throw new Error(r.status === 401 ? 'API key rejected' : `HTTP ${r.status} from budget`);
    const items = budgetItems(await r.json());
    if (!items.length) throw new Error('no budget reported');
    return items;
  },
};
