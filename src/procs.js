// Running processes of a tool. Provider fields: processName (exact executable name) and optionally
// processMatch (regex on the whole command line, for tools that run under node/python).
//   macOS/Linux: pgrep.   Windows: PowerShell Get-CimInstance Win32_Process (one listing, cached a few seconds).
import { spawnSync } from 'node:child_process';
import { slowCall } from './log.js';

const PS_LIST = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress';
const realExec = (cmd, args) => { const t = Date.now(); return slowCall(`proc ${cmd}`, spawnSync(cmd, args, { encoding: 'utf8', timeout: 20000, maxBuffer: 64 * 1024 * 1024 }), Date.now() - t); };

// PowerShell JSON (one object or an array; CommandLine may be null) -> [{ pid, name, cmd }]
// name loses ".exe"; cmd uses "/" and loses ".exe" so the same regexes as on macOS/Linux match.
export function parseWinProcs(json) {
  let list;
  try { list = JSON.parse(json); } catch { return []; }
  return (Array.isArray(list) ? list : [list]).filter((x) => x && x.ProcessId != null).map((x) => ({
    pid: Number(x.ProcessId),
    ppid: Number(x.ParentProcessId),
    name: String(x.Name ?? '').replace(/\.exe$/i, '').toLowerCase(),
    cmd: String(x.CommandLine ?? '').replace(/\\/g, '/').replace(/\.exe\b/gi, ''),
  }));
}

export const matchWin = (procs, p) => procs.filter((x) => (p.processMatch ? new RegExp(p.processMatch).test(x.cmd) : x.name === p.processName.toLowerCase())).map((x) => x.pid);

let cache = { at: 0, procs: [] };

function winProcs(exec, now) {
  if (now - cache.at > 3000) {
    const r = exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS_LIST]);
    cache = { at: now, procs: r.status === 0 ? parseWinProcs(r.stdout) : [] };
  }
  return cache.procs;
}

// pids aswap must never signal: itself, its parent and every ancestor (shell, terminal, or the AI tool it
// was started from). Ending any of those ends aswap too.
function ownPids({ platform, exec, now }) {
  let pairs = [];
  if (platform === 'win32') pairs = winProcs(exec, now).map((x) => [x.pid, x.ppid]);
  else {
    const r = exec('ps', ['-A', '-o', 'pid=,ppid=']);
    if (r.status === 0) pairs = String(r.stdout).trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
  }
  const parent = new Map(pairs), mine = new Set([process.pid, process.ppid]);
  for (let n = parent.get(process.ppid); n > 1 && !mine.has(n); n = parent.get(n)) mine.add(n);
  return mine;
}

// Only real single processes that aren't us: 0 and negative numbers would signal a whole process group.
function others(pids, opts) {
  if (!pids.length) return [];
  const mine = ownPids(opts);
  return pids.filter((n) => Number.isInteger(n) && n > 1 && !mine.has(n));
}

// pids of provider p's processes, never this process or an ancestor. opts for tests: { platform, exec, now }.
export function runningPids(p, { platform = process.platform, exec = realExec, now = Date.now() } = {}) {
  const opts = { platform, exec, now };
  if (platform === 'win32') return others(matchWin(winProcs(exec, now), p), opts);
  const r = p.processMatch ? exec('pgrep', ['-f', p.processMatch]) : exec('pgrep', ['-x', p.processName]); // pgrep -x compares the 15-char process name; all our names fit
  return r.status === 0 ? others(String(r.stdout).split('\n').filter(Boolean).map(Number), opts) : [];
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// SIGTERM, poll up to ~3s, SIGKILL leftovers. Returns { term, kill } pid lists. The only place aswap ends
// other processes, so the never-ourselves rule is applied here again. opts for tests: { kill, isAlive, ... }.
export async function closeProcs(list, { platform = process.platform, exec = realExec, now = Date.now(), kill = (n, sig) => process.kill(n, sig), isAlive = alive } = {}) {
  const pids = others(list, { platform, exec, now });
  const send = (sig, to) => to.forEach((n) => { try { kill(n, sig); } catch {} });
  send('SIGTERM', pids);
  for (let i = 0; i < 30 && pids.some(isAlive); i++) await sleep(100);
  const left = pids.filter(isAlive);
  send('SIGKILL', left);
  if (left.length) await sleep(200);
  return { term: pids.filter((n) => !left.includes(n)), kill: left };
}
