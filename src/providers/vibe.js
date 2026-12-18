// Mistral Vibe. Logged-in state with an API key is ONE Keychain item: service "ai.mistral.vibe",
// account "MISTRAL_API_KEY", value = the raw key (created via the `security` tool, so reading it needs
// no prompt). Vibe has no email/workspace for a key, so the slot label is a non-secret fingerprint:
// "key …<last 4>". Not covered: the browser/OIDC login (~/.vibe/subscriptions), a MISTRAL_API_KEY env
// var, or ~/.vibe/.env, which all override the Keychain.
// Usage: n/a. The only key-authenticated billing endpoint (/v1/billing/subscription) returns just the
// plan name; usage numbers exist only in the web console.
// Process: vibe is a python script, so a running session shows up as python, not "vibe"; the running
// check only fires if the process title is "vibe". Vibe reads the key at startup and never rewrites it
// (only `vibe --setup` does), so a running session keeps its old key until restarted.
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
  async usage() { throw new Error('n/a (Mistral has no usage API for API keys)'); },
};
