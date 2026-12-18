// Antigravity CLI (agy). The login is Keychain items under service "gemini" (go-keyring values:
// "go-keyring-base64:<b64 JSON>" with {token:{...}, auth_method, id_token_email, ...}):
//   - "antigravity-unified": written by the current `agy login` (plan/tier; wins when present)
//   - "antigravity": the older consumer login
// `antigravity-unified-session` (empty marker file in ~/.gemini, created by login) switches agy to
// the unified item: with it present agy ignores the legacy item ("not logged in"); without it, the reverse.
// `accounts` is in precedence order; the first present one decides the account. installation_id etc. are per-install, not per-account.
import os from 'node:os';
import path from 'node:path';

export default {
  id: 'agy',
  name: 'Antigravity',
  loginCmd: ['agy', 'login'],
  processName: 'agy', // exact process name for pgrep -x
  keychain: { service: 'gemini', accounts: ['antigravity-unified', 'antigravity'] },
  files: [path.join(os.homedir(), '.gemini', 'antigravity-unified-session')], // swapped with the keychain items
  email(secret) {
    const m = /^go-keyring-base64:(.*)$/s.exec(secret);
    const json = m ? Buffer.from(m[1], 'base64').toString('utf8') : secret;
    const email = JSON.parse(json).id_token_email;
    if (!email) throw new Error('no id_token_email in agy credential');
    return email;
  },
};
