// A thread that watches the main one. If aswap freezes (no heartbeat) or its memory runs away, it saves the
// main thread's JavaScript stack (where it was stuck), gives the terminal back, and stops aswap before macOS
// has to kill it for eating all memory.
import { Worker } from 'node:worker_threads';

const WORKER = `
const { workerData: { sab, limitMb, stallMs, dir, restore, logFile } } = process.getBuiltinModule('node:worker_threads');
const fs = process.getBuiltinModule('node:fs'), path = process.getBuiltinModule('node:path'), inspector = process.getBuiltinModule('node:inspector');
const beat = new Float64Array(sab);
function stop(why) {
  let done = false;
  const finish = (stack) => {
    if (done) return; done = true;
    const file = path.join(dir, 'freeze-' + new Date().toISOString().replace(/[:.]/g, '-') + '.txt');
    let saved = false;
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, 'aswap ' + why + '\\n\\nmain thread stack:\\n' + (stack || '(not in JavaScript: a blocking call)') + '\\n'); saved = true; } catch {}
    const text = 'aswap ' + why + ' and was stopped' + (saved ? '; details: ' + file : '');
    note(text + (stack ? '\\n' + stack : ''));
    try { fs.writeSync(1, restore); } catch {}
    try { fs.writeSync(2, '\\n' + text + '\\n'); } catch {}
    process.kill(process.pid, 'SIGKILL'); // a stuck main thread can't run exit handlers
  };
  setTimeout(() => { // stuck in native code: it never pauses. On macOS, sample shows which native call it is.
    let native = '';
    if (process.platform === 'darwin') try { native = process.getBuiltinModule('node:child_process').spawnSync('/usr/bin/sample', [String(process.pid), '1'], { encoding: 'utf8', timeout: 15000 }).stdout || ''; } catch {}
    finish(native && '(not in JavaScript: a blocking call)\\n\\nnative stacks (sample):\\n' + native);
  }, 5000);
  try { // pausing works even inside an endless loop
    const s = new inspector.Session();
    s.connectToMainThread();
    s.on('Debugger.paused', ({ params }) => finish(params.callFrames.map((f) => '  at ' + (f.functionName || '(anonymous)') + ' ' + f.url + ':' + (f.location.lineNumber + 1) + ':' + (f.location.columnNumber + 1)).join('\\n')));
    s.post('Debugger.enable', () => s.post('Debugger.pause'));
  } catch { finish(); }
}
let tick = 0;
const note = (t) => { if (!beat[1]) return; try { fs.appendFileSync(logFile, new Date().toISOString() + ' [' + process.pid + '] watchdog ' + t + '\\n'); } catch {} };
const timer = setInterval(() => {
  const mb = Math.round(process.memoryUsage.rss() / 1048576), last = beat[0];
  tick++;
  const since = last > 0 ? Math.round((Date.now() - last) / 1000) + 's' : 'paused';
  if (mb > 500 || (last > 0 && Date.now() - last > 10e3) || tick % 30 === 0) note('rss=' + mb + 'MB last heartbeat ' + since + ' ago'); // every minute; every 2 s when something is off
  const stalled = last > 0 && Date.now() - last > stallMs; // 0 = paused (a tool's login has the terminal)
  if (mb < limitMb && !stalled) return;
  clearInterval(timer);
  stop(stalled ? 'froze for ' + Math.round((Date.now() - last) / 1000) + ' s' : 'used ' + mb + ' MB of memory');
}, 2000);
`;

// dir: where the stack file goes. restore: what to write to the terminal to give it back. logging: write to
// logFile (the freeze file is always saved). Returns { pause, resume, setLogging, stop }.
export function watchdog({ dir, logFile, restore = '', limitMb = 2048, stallMs = 120e3, logging = false }) {
  const sab = new SharedArrayBuffer(16), beat = new Float64Array(sab); // [0] heartbeat (0 = paused), [1] logging on
  beat[0] = Date.now();
  beat[1] = logging ? 1 : 0;
  const w = new Worker(WORKER, { eval: true, workerData: { sab, limitMb, stallMs, dir, restore, logFile } });
  w.unref();
  const t = setInterval(() => { if (beat[0]) beat[0] = Date.now(); }, 1000);
  t.unref();
  return { pause: () => { beat[0] = 0; }, resume: () => { beat[0] = Date.now(); }, setLogging: (v) => { beat[1] = v ? 1 : 0; }, stop: () => { clearInterval(t); w.terminate(); } };
}
