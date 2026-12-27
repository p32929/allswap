// macOS Keychain via /usr/bin/security. Writes go through `security -i` (stdin) with a
// hex value so secrets never appear in argv (visible in `ps`).
import { spawnSync as rawSpawnSync } from 'node:child_process';
import { slowCall } from './log.js';

const spawnSync = (cmd, args, o) => { const t = Date.now(); return slowCall(`keychain ${args[0]}`, rawSpawnSync(cmd, args, o), Date.now() - t); };

const SECURITY = '/usr/bin/security';
const STDIN_LIMIT = 4096 - 64; // security -i reads lines with a 4096-byte buffer
const q = (s) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

export function get(service, account) {
  const r = spawnSync(SECURITY, ['find-generic-password', '-s', service, '-a', account, '-w'], { encoding: 'utf8', timeout: 5000 });
  if (r.status === 0) return r.stdout.replace(/\n$/, '');
  if (r.status === 44) return null; // item not found
  throw new Error(`keychain read failed (${service}/${account}, rc=${r.status}): ${(r.stderr || '').trim()}`);
}

export function set(service, account, value) {
  // Hex (-X) avoids all escaping; if that is too long for the stdin line, fall back to the raw value
  // (-w, quoted) which is half the size. Still stdin only, never argv. Raw needs printable ASCII.
  let cmd = `add-generic-password -U -s ${q(service)} -a ${q(account)} -X ${Buffer.from(value).toString('hex')}\n`;
  if (Buffer.byteLength(cmd) > STDIN_LIMIT) {
    if (!/^[\x20-\x7e]*$/.test(value)) throw new Error('credential too large for security -i stdin and not plain ASCII');
    cmd = `add-generic-password -U -s ${q(service)} -a ${q(account)} -w ${q(value)}\n`;
    // ponytail: no argv fallback (would expose the secret in ps); values over ~4KB are refused.
    if (Buffer.byteLength(cmd) > STDIN_LIMIT) throw new Error('credential too large for security -i stdin');
  }
  const r = spawnSync(SECURITY, ['-i'], { input: cmd, encoding: 'utf8', timeout: 5000 });
  if (r.status !== 0) throw new Error(`keychain write failed (${service}/${account}): ${(r.stderr || '').trim()}`);
}

export function del(service, account) {
  const r = spawnSync(SECURITY, ['delete-generic-password', '-s', service, '-a', account], { encoding: 'utf8', timeout: 5000 });
  if (r.status !== 0 && r.status !== 44) throw new Error(`keychain delete failed (${service}/${account}): ${(r.stderr || '').trim()}`);
}

// When the item last changed, as an opaque string; null if there is no such item. Attributes only: never
// decrypts, so it can't trigger an access prompt.
export function modified(service, account) {
  const r = spawnSync(SECURITY, ['find-generic-password', '-s', service, '-a', account], { encoding: 'utf8', timeout: 5000 });
  return r.status === 0 ? (r.stdout.match(/"mdat"<timedate>=0x([0-9A-F]+)/)?.[1] ?? '') : null;
}

// Attribute-only lookup: never decrypts, so it can't trigger an access prompt.
export function exists(service, account) {
  return spawnSync(SECURITY, ['find-generic-password', '-s', service, '-a', account], { timeout: 5000 }).status === 0;
}
