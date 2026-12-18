// ~/.aswap layout: <cli>/accounts.json (0600), <cli>/slots/<n>/ per-account files (0600).
// Slot credentials live in the Keychain: service "aswap", account "<cli>:<n>".
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { empty } from './accounts.js';

export const ROOT = process.env.ASWAP_HOME || path.join(os.homedir(), '.aswap');
export const cliDir = (cli) => path.join(ROOT, cli);
export const slotDir = (cli, n) => path.join(cliDir(cli), 'slots', String(n));

export function writeAtomic(file, data, mode = 0o600) {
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
  fs.chmodSync(ROOT, 0o700);
  writeAtomic(path.join(cliDir(cli), 'accounts.json'), JSON.stringify(data, null, 2) + '\n');
}
