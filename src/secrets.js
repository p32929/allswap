// aswap's own login backups ("slot secrets"): one value per (cli, slot, name).
//   macOS    Keychain, service "aswap", account "<cli>:<n>:<name>"  (same as before: old slots keep working)
//   Linux    libsecret via `secret-tool` (attributes service=aswap account=<cli>:<n>:<name>), if a secret service answers
//   Windows  Credential Manager via PowerShell (CredRead/CredWrite P/Invoke), target "aswap:<cli>:<n>:<name>"
//   fallback ~/.aswap/<cli>/slots/<n>/secrets.json (0600; the folder is user-only on Windows, see store.js)
// Values go through stdin, never argv. ASWAP_SECRET_STORE=file forces the file store (tests, CI).
// get() looks in the OS store, then the file, so slots saved while no secret service was running stay readable.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import * as kc from './keychain.js';
import os from 'node:os';
import { slotDir, writeAtomic, ROOT } from './store.js';
import { slowCall } from './log.js';

// A different data folder (ASWAP_HOME, e.g. a test) gets its own names: Keychain items are global, so a test
// saving its slot 1 would otherwise overwrite the real slot 1 login.
export const SERVICE = ROOT === path.join(os.homedir(), '.aswap') ? 'aswap' : `aswap:${ROOT}`;

// PowerShell for Windows Credential Manager. Op, target in env; the value on stdin (write) / stdout (read).
const PS = `$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public class AswapCred {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct CRED { public int Flags; public int Type; public string TargetName; public string Comment; public long LastWritten; public int BlobSize; public IntPtr Blob; public int Persist; public int AttrCount; public IntPtr Attrs; public string Alias; public string UserName; }
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CredWrite(ref CRED c, int f);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CredRead(string t, int type, int f, out IntPtr p);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CredDelete(string t, int type, int f);
  [DllImport("advapi32.dll")] static extern void CredFree(IntPtr p);
  public static void Write(string t, string v) { byte[] b = System.Text.Encoding.UTF8.GetBytes(v); IntPtr m = Marshal.AllocHGlobal(b.Length); Marshal.Copy(b, 0, m, b.Length);
    CRED c = new CRED(); c.Type = 1; c.TargetName = t; c.UserName = "aswap"; c.BlobSize = b.Length; c.Blob = m; c.Persist = 2;
    bool ok = CredWrite(ref c, 0); Marshal.FreeHGlobal(m); if (!ok) throw new Exception("CredWrite failed " + Marshal.GetLastWin32Error()); }
  public static string Read(string t) { IntPtr p; if (!CredRead(t, 1, 0, out p)) return null; CRED c = (CRED)Marshal.PtrToStructure(p, typeof(CRED));
    byte[] b = new byte[c.BlobSize]; Marshal.Copy(c.Blob, b, 0, c.BlobSize); CredFree(p); return System.Text.Encoding.UTF8.GetString(b); }
  public static bool Delete(string t) { return CredDelete(t, 1, 0); }
}
'@
$t = $env:ASWAP_TARGET
switch ($env:ASWAP_OP) {
  'set' { [AswapCred]::Write($t, [Console]::In.ReadToEnd()) }
  'get' { $v = [AswapCred]::Read($t); if ($v -eq $null) { exit 3 } else { [Console]::Out.Write($v) } }
  'del' { [void][AswapCred]::Delete($t) }
}`;

// exec(cmd, args, { input, env }) -> { status, stdout, stderr, error }  (spawnSync-shaped; injectable for tests)
const realExec = (cmd, args, o = {}) => { const t = Date.now(); return slowCall(`secret-store ${cmd}`, spawnSync(cmd, args, { encoding: 'utf8', timeout: 6000, ...o }), Date.now() - t); }; // a stuck store (e.g. a hidden access prompt) must not freeze aswap

// OS backends: { get(name)->string|null, set(name, v), del(name), probe()->bool } over a full account string.
export function osBackend(platform, exec = realExec, env = process.env) {
  if (platform === 'darwin') {
    return { probe: () => true, get: (a) => kc.get(SERVICE, a), set: (a, v) => kc.set(SERVICE, a, v), del: (a) => kc.del(SERVICE, a) };
  }
  if (platform === 'linux') {
    const attrs = (a) => ['service', SERVICE, 'account', a];
    return {
      // secret-tool exits 1 silently for "not found"; a missing binary or an unreachable secret service prints/errs
      probe() { const r = exec('secret-tool', ['lookup', ...attrs('__probe__')]); return !r.error && r.status !== null && (r.status === 0 || (r.status === 1 && !String(r.stderr || '').trim())); },
      get(a) { const r = exec('secret-tool', ['lookup', ...attrs(a)]); if (r.status === 0) return r.stdout; if (r.status === 1 && !String(r.stderr || '').trim()) return null; throw new Error('secret-tool lookup failed'); },
      set(a, v) { const r = exec('secret-tool', ['store', '--label=aswap', ...attrs(a)], { input: v }); if (r.status !== 0) throw new Error('secret-tool store failed'); },
      del(a) { exec('secret-tool', ['clear', ...attrs(a)]); },
    };
  }
  if (platform === 'win32') {
    const ps = (op, a, input) => exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(PS, 'utf16le').toString('base64')], { input, env: { ...env, ASWAP_OP: op, ASWAP_TARGET: `${SERVICE}:${a}` } });
    return {
      probe() { const r = ps('get', '__probe__'); return !r.error && (r.status === 3 || r.status === 0); },
      get(a) { const r = ps('get', a); if (r.status === 0) return r.stdout; if (r.status === 3) return null; throw new Error('credential read failed'); },
      set(a, v) { const r = ps('set', a, v); if (r.status !== 0) throw new Error('credential write failed (value too large?)'); },
      del(a) { ps('del', a); },
    };
  }
  return null;
}

const fileOf = (cli, n) => path.join(slotDir(cli, n), 'secrets.json');
const readFile = (cli, n) => { try { return JSON.parse(fs.readFileSync(fileOf(cli, n), 'utf8')); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; } };
function writeFile(cli, n, obj) {
  if (Object.keys(obj).length) writeAtomic(fileOf(cli, n), JSON.stringify(obj));
  else fs.rmSync(fileOf(cli, n), { force: true });
}

// A store bound to a platform. opts: { exec, env }.
export function createStore(platform = process.platform, opts = {}) {
  const env = opts.env ?? process.env;
  let os; // resolved lazily, once
  const backend = () => {
    if (os === undefined) os = env.ASWAP_SECRET_STORE === 'file' ? null : (() => { const b = osBackend(platform, opts.exec, env); return b?.probe() ? b : null; })();
    return os;
  };
  const acct = (cli, n, name) => `${cli}:${n}:${name}`;
  const api = {
    kind: () => (backend() ? (platform === 'darwin' ? 'keychain' : platform === 'linux' ? 'libsecret' : 'credential-manager') : 'file'),
    get(cli, n, name) {
      const b = backend();
      if (b) { const v = b.get(acct(cli, n, name)); if (v !== null) return v; }
      return readFile(cli, n)[name] ?? null;
    },
    set(cli, n, name, value) {
      const b = backend();
      if (b) {
        try { b.set(acct(cli, n, name), value); const f = readFile(cli, n); if (name in f) { delete f[name]; writeFile(cli, n, f); } return; }
        catch { /* too large or the store refused: fall back to the file */ }
      }
      writeFile(cli, n, { ...readFile(cli, n), [name]: value });
    },
    del(cli, n, name) {
      const b = backend();
      if (b) { try { b.del(acct(cli, n, name)); } catch {} }
      const f = readFile(cli, n);
      if (name in f) { delete f[name]; writeFile(cli, n, f); }
    },
  };
  api.exists = (cli, n, name) => { try { return api.get(cli, n, name) !== null; } catch { return false; } };
  return api;
}

const store = createStore();
export const { get, set, del, exists, kind } = store;
