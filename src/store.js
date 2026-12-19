// ~/.aswap layout: <cli>/accounts.json (0600), <cli>/slots/<n>/ per-account files (0600).
// Slot credentials live in the Keychain: service "aswap", account "<cli>:<n>".
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { empty } from './accounts.js';

export const ROOT = process.env.ASWAP_HOME || path.join(os.homedir(), '.aswap');
export const cliDir = (cli) => path.join(ROOT, cli);
export const slotDir = (cli, n) => path.join(cliDir(cli), 'slots', String(n));

// Windows has no chmod: make ~/.aswap readable by the current user only (once per process).
let locked = false;
function lockDown() {
  if (locked || process.platform !== 'win32') return;
  locked = true;
  fs.mkdirSync(ROOT, { recursive: true });
  spawnSync('icacls', [ROOT, '/inheritance:r', '/grant:r', `${os.userInfo().username}:(OI)(CI)F`], { stdio: 'ignore' });
}

// Per-user data folder the way most native tools find it (macOS Application Support, XDG, %LOCALAPPDATA%).
export const dataHome = () => (process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support')
  : process.platform === 'win32' ? process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  : process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'));

export function writeAtomic(file, data, mode = 0o600) {
  lockDown();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode });
  fs.renameSync(tmp, file);
}

export function load(cli) {
  try { return JSON.parse(fs.readFileSync(path.join(cliDir(cli), 'accounts.json'), 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return empty(); throw e; }
}

export function save(cli, data) {
  fs.mkdirSync(ROOT, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') fs.chmodSync(ROOT, 0o700);
  writeAtomic(path.join(cliDir(cli), 'accounts.json'), JSON.stringify(data, null, 2) + '\n');
}

// The last switch per tool ({ from, to, at }), shown in the dashboard until the next switch.
export function readLastSwitch(cli) {
  try { return JSON.parse(fs.readFileSync(path.join(cliDir(cli), 'last-switch.json'), 'utf8')); } catch { return null; }
}
export const writeLastSwitch = (cli, v) => writeAtomic(path.join(cliDir(cli), 'last-switch.json'), JSON.stringify(v) + '\n');
