// OpenAI Codex CLI. The whole login is one file, ~/.codex/auth.json (or $CODEX_HOME/auth.json),
// for ChatGPT logins: { auth_mode, OPENAI_API_KEY, tokens: { id_token, access_token, refresh_token,
// account_id, ... }, last_refresh }. The email is a claim in the id_token JWT. No Keychain item is used
// unless config.toml sets cli_auth_credentials_store = "keyring" (not supported here).
// API-key logins have no id_token/email, so they are refused.
import os from 'node:os';
import path from 'node:path';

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
};
