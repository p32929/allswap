// Running processes of a tool. Provider fields: processName (exact executable name) and optionally
// processMatch (regex on the whole command line, for tools that run under node/python).
//   macOS/Linux: pgrep.   Windows: PowerShell Get-CimInstance Win32_Process (one listing, cached a few seconds).
import { spawnSync } from 'node:child_process';

const PS_LIST = 'Get-CimInstance Win32_Process | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress';
const realExec = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', timeout: 20000, maxBuffer: 64 * 1024 * 1024 });

// PowerShell JSON (one object or an array; CommandLine may be null) -> [{ pid, name, cmd }]
// name loses ".exe"; cmd uses "/" and loses ".exe" so the same regexes as on macOS/Linux match.
export function parseWinProcs(json) {
  let list;
  try { list = JSON.parse(json); } catch { return []; }
  return (Array.isArray(list) ? list : [list]).filter((x) => x && x.ProcessId != null).map((x) => ({
    pid: Number(x.ProcessId),
    name: String(x.Name ?? '').replace(/\.exe$/i, '').toLowerCase(),
    cmd: String(x.CommandLine ?? '').replace(/\\/g, '/').replace(/\.exe\b/gi, ''),
  }));
}

export const matchWin = (procs, p) => procs.filter((x) => (p.processMatch ? new RegExp(p.processMatch).test(x.cmd) : x.name === p.processName.toLowerCase())).map((x) => x.pid);

let cache = { at: 0, procs: [] };

// pids of provider p's processes, never this process or its parent. opts for tests: { platform, exec, now }.
export function runningPids(p, { platform = process.platform, exec = realExec, now = Date.now() } = {}) {
  const skip = (n) => n !== process.pid && n !== process.ppid;
  if (platform === 'win32') {
    if (now - cache.at > 3000) {
      const r = exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS_LIST]);
      cache = { at: now, procs: r.status === 0 ? parseWinProcs(r.stdout) : [] };
    }
    return matchWin(cache.procs, p).filter(skip);
  }
  const r = p.processMatch ? exec('pgrep', ['-f', p.processMatch]) : exec('pgrep', ['-x', p.processName]); // pgrep -x compares the 15-char process name; all our names fit
  return r.status === 0 ? String(r.stdout).split('\n').filter(Boolean).map(Number).filter(skip) : [];
}
