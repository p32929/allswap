// Full-screen dashboard: every tool and account in one grouped list, usage as bars. No deps.
import readline from 'node:readline';
import { PassThrough } from 'node:stream';
import * as use from './usage.js';
import * as auto from './auto.js';
import { notify } from './notify.js';
import * as upd from './update.js';
import { readLastSwitch, load, ROOT } from './store.js';
import { watchdog } from './watchdog.js';
import { debug, step as logStep, mem, LOG_FILE, setLogging, logging, strayNetworkError } from './log.js';
import { spawnSync } from 'node:child_process';

// ── pure helpers (tested) ──
const ESC = '\x1b[';
const c = (code, s) => `${ESC}${code}m${s}${ESC}0m`;
const dim = (s) => c(2, s), bold = (s) => c(1, s), green = (s) => c(32, s), yellow = (s) => c(33, s), red = (s) => c(31, s), cyan = (s) => c(36, s);

export const visLen = (s) => s.replace(/\x1b\[[0-9;]*m/g, '').length;
export const fit = (s, w) => { // pad or cut to exactly w visible chars, keeping colors
  const n = visLen(s);
  if (n <= w) return s + ' '.repeat(w - n);
  let out = '', seen = 0;
  for (const part of s.split(/(\x1b\[[0-9;]*m)/)) {
    if (part.startsWith('\x1b[')) { out += part; continue; }
    const take = part.slice(0, Math.max(0, w - 1 - seen));
    out += take; seen += take.length;
  }
  return out + '…' + `${ESC}0m`;
};
const tint = (pct) => (pct >= 50 ? green : pct >= 20 ? yellow : red);
export function bar(pct, width = 10) {
  const full = Math.floor((Math.max(0, Math.min(100, pct)) / 100) * width);
  return red('█'.repeat(width - full)) + green('█'.repeat(full)); // red = used (fills from the left), green = left
}

// One flat row list: group headers (not selectable), accounts, and one "+ add account" per tool.
export function buildRows(groups) {
  const rows = [];
  for (const g of groups) {
    rows.push({ kind: 'group', g });
    for (const s of g.slots) rows.push({ kind: 'account', g, s });
    if (!g.slots.length) rows.push({ kind: 'add', g }); // a tools with accounts adds with a
  }
  return rows;
}
// Where the selection goes after the list changes: the same row if it still exists; if it was removed,
// the row now at its place in the same tool (the next account, or the previous one / "no accounts").
export function keepSelection(rows, keep, was) {
  if (!keep) return step(rows, -1, 1);
  const same = rows.findIndex((r) => r.kind === keep.kind && r.g.p.id === keep.g.p.id && r.s?.number === keep.s?.number);
  if (same >= 0) return same;
  const tool = rows.map((r, i) => [r, i]).filter(([r]) => r.kind !== 'group' && r.g.p.id === keep.g.p.id).map(([, i]) => i);
  if (tool.length) return tool.find((i) => i >= was) ?? tool.at(-1);
  return step(rows, Math.min(was, rows.length) - 1, 1);
}

// Next selectable row index from i in direction d (skips headers, wraps around at the ends).
export function step(rows, i, d) {
  const n = rows.length;
  for (let k = 1; k <= n; k++) { const j = (((i + d * k) % n) + n) % n; if (rows[j].kind !== 'group') return j; }
  return i;
}

// What the percentages show: 'used' (default) or 'left'. Toggled with p, saved in settings.json.
let showUsed = true;
export const setShowUsed = (v) => { showUsed = !!v; };

// A table per tool: one column per limit (5h, week, fable, …) with its label in the tool's heading row,
// one row per account; a limit an account doesn't have shows "–" in its own column.
export function groupColumns(entries) {
  const cols = [];
  for (const e of entries) for (const i of e?.items ?? []) if (!cols.includes(i.label)) cols.push(i.label);
  return cols;
}
function cellText(i, barW, notes) { // the value only: the label is the column heading
  if (!i) return dim('–');
  if (!use.hasPercent(i)) return (i.ok === false ? red : green)(i.text);
  const reset = i.resetsAt && use.resetIn(i.resetsAt);
  const n = `${showUsed ? 100 - i.percentLeft : i.percentLeft}%`.padStart(4);
  return `${bar(i.percentLeft, barW)} ${tint(i.percentLeft)(n)}${notes && i.note ? dim(` ${i.note}`) : ''}${reset ? dim(` ↻${reset}`) : ''}`;
}
// Table if the columns fit (full bars + notes, then shorter bars, then without notes); otherwise
// "stacked": each limit on its own line under the account (label, bar, %, reset), still in aligned columns.
export function layoutGroup(entries, avail) {
  const cols = groupColumns(entries);
  const item = (e, c) => e?.items?.find((i) => i.label === c);
  for (const [barW, notes] of [[10, true], [8, true], [6, true], [6, false], [4, false]]) {
    const widths = cols.map((c) => Math.max(c.length, ...entries.map((e) => visLen(cellText(item(e, c), barW, notes)))));
    if (widths.reduce((t, w) => t + w, 0) + 2 * Math.max(0, widths.length - 1) <= avail) return { cols, barW, notes, widths, avail, table: true };
  }
  const labelW = Math.max(0, ...cols.map((c) => c.length));
  return { cols, barW: 6, notes: true, labelW, avail, table: false };
}

// A login the tool's server rejects (refresh failed or revoked): only signing in again fixes it.
export const deadLogin = use.isDead;
const DEAD = red('login expired · l to sign in again');
// What's wrong with an account, said on its row with what to do; null when its numbers can be shown.
export function rowProblem(err) {
  if (!err) return null;
  const e = String(err);
  if (/saved login of slot \d+ is broken/.test(e)) return red(`saved login is broken${/another account/.test(e) ? " (it's another account's)" : ''} · l to sign in again`);
  if (deadLogin(e)) return DEAD;
  if (/^n\/a/.test(e)) return dim(e);
  const close = /close (\S+) to refresh/.exec(e);
  if (close) return yellow(`token expired · close ${close[1]} (k), then r`);
  if (/timed out|aborted|fetch failed|network|ENOTFOUND|ECONN|EAI_AGAIN/i.test(e)) return yellow(`couldn't check usage (${e.replace(/^error: /, '')}) · r to retry`);
  return yellow(`usage check failed: ${e} · r to retry`);
}
const cap = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);
// Plain text -> lines of at most w characters, broken at spaces.
export function wrap(text, w) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const word of para.split(' ')) {
      if (line && line.length + 1 + word.length > w) { out.push(line); line = ''; }
      line = line ? `${line} ${word}` : word;
      while (line.length > w) { out.push(line.slice(0, w)); line = line.slice(w); }
    }
    out.push(line);
  }
  return out;
}

function usageCell(g, s, pending, L) { // -> lines (the first goes next to the email)
  if (!g.p.usage) return [dim('usage n/a')];
  const e = g.cache[s.number];
  if (!e) return [dim(pending ? 'checking…' : 'usage ?')];
  if (deadLogin(e.error) || /saved login of slot \d+ is broken/.test(e.error ?? '')) return [rowProblem(e.error)]; // old numbers of a dead login would only mislead
  if (!e.items) return [rowProblem(e.error) ?? dim('usage ?')];
  if (!e.items.length) return [dim('no limits reported')];
  const item = (c) => e.items.find((i) => i.label === c);
  const out = L.table
    ? [L.cols.map((c, k) => fit(item(c) ? cellText(item(c), L.barW, L.notes) : dim('no limit'), L.widths[k])).join('  ').trimEnd()] // the plan has no such window
    : L.cols.filter(item).map((c) => `${dim(c.padEnd(L.labelW))}  ${cellText(item(c), L.barW, L.notes)}`);
  const age = use.ageText(e.at), old = Date.now() - e.at > use.STALE_MS || e.error;
  const tail = e.error ? yellow(`· ${age === 'just now' ? 'last check failed' : `${age.replace(' ago', '')} old, last check failed`} (r)`) : old && age !== 'just now' ? dim(`· ${age.replace(' ago', '')} old`) : '';
  if (tail && visLen(out.at(-1)) + 2 + visLen(tail) <= L.avail) out[out.length - 1] += `  ${tail}`; // only when there's room
  return out;
}

// Give the terminal back (restore) when aswap is ended from outside or crashes. Returns a function that
// removes the handlers. SIGKILL can't be caught.
export function restoreOnDeath(restore, proc = process) {
  const safe = () => { try { restore(); } catch {} }; // the terminal may already be gone
  const handlers = ['SIGINT', 'SIGTERM', 'SIGHUP'].map((sig) => [sig, () => {
    if (proc.listenerCount(sig) > 1) return; // someone else owns it (Ctrl+C in a tool's login)
    safe();
    off();
    proc.kill(proc.pid, sig); // die the normal way
  }]);
  handlers.push(['uncaughtExceptionMonitor', (e) => { if (!strayNetworkError(e)) safe(); }], ['exit', safe]); // the monitor runs before node prints the error
  const off = () => handlers.forEach(([e, h]) => proc.off(e, h));
  handlers.forEach(([e, h]) => proc.on(e, h));
  return off;
}

// ── the interactive part ──
// api: { providers, readLive, adopt, usageCtx, runningPids, closeProcs, commands }
export async function dashboard(api) {
  const out = process.stdout;
  let groups = [], rows = [], sel = 0, top = 0, wheeled = false, msg = null, ask = null, pending = 0, quitting = false;
  const fetches = new Set();
  let autoOn = false, autoTimer = null, ticking = false, autoRun = null, update = upd.available(), checkedAt = null, nextCheckAt = null;
  const abort = new AbortController();

  if (!auto.acquireLock()) {
    console.error(`aswap is already open in another terminal (pid ${auto.lockHolder()})`);
    process.exitCode = 1;
    return;
  }

  // quick: only what aswap saved itself (no Keychain reads, no process checks), so the list shows at once;
  // the active account is the last one aswap knew of. A full reload follows.
  function reload({ quick = false } = {}) { // accounts, live login and running processes for every tool
    const end = logStep(`reload${quick ? ' (quick)' : ''}`);
    const caches = Object.fromEntries(groups.map((g) => [g.p.id, g.cache]));
    const autoErr = auto.autoErrors(), autoDec = auto.autoDecisions(); // background errors and decisions, shown on their tool
    groups = Object.values(api.providers).map((p) => {
      let live = null;
      if (quick) { try { const d = load(p.id); live = d.slots[d.active] ?? null; } catch {} }
      else try { live = api.readLive(p); api.adopt?.(p, live); } catch {} // unsaved live login -> saved, so it shows
      const email = live?.email?.toLowerCase();
      let slots = [], note = null;
      try { slots = api.slots(p); } catch (e) { note = e.message; } // e.g. a tool this OS does not support
      const signedOut = !quick && !live && slots.length > 0; // the tool itself has no usable login right now
      return { p, slots, note, signedOut, autoError: autoErr[p.id] ?? null, decision: autoDec[p.id] ?? null, last: readLastSwitch(p.id), isLive: (s) => email && s.email.toLowerCase() === email, pids: quick ? [] : api.runningPids(p), cache: caches[p.id] ?? use.loadCache(p.id) };
    });
    const keep = rows[sel], was = sel;
    rows = buildRows(groups);
    sel = keepSelection(rows, keep, was);
    end(`${rows.length} rows`);
  }

  function refreshUsage(only) { // only = a group; matched by tool id because reload() replaces the group objects
    for (const g of groups) {
      if (!g.p.usage || !g.slots.length || (only && g.p.id !== only.p.id)) continue;
      pending++;
      const f = use.fetchAll(g.p, g.slots, { ...api.usageCtx(g.p), cache: g.cache, signal: abort.signal, onResult: draw })
        .catch(() => {}).finally(() => { pending--; fetches.delete(f); if (!pending) checkedAt = Date.now(); draw(); });
      fetches.add(f);
    }
    draw();
  }

  let drainWait = false;
  function draw() {
    if (quitting) return;
    // The terminal hasn't taken the last frame yet (window asleep, busy, or not reading): skip frames and draw once it
    // catches up. Writing anyway only piles frames up in memory.
    if (out.writableLength > 0) { if (!drainWait) { drainWait = true; out.once('drain', () => { drainWait = false; draw(); }); } return; }
    const W = out.columns || 100, H = out.rows || 30;
    const narrow = W < 64; // very narrow: the email gets its own line, the limits go below it
    const longest = Math.max(14, ...groups.flatMap((g) => g.slots.map((s) => s.email.length)));
    const emailW = Math.min(32, longest, W < 100 ? Math.max(14, Math.floor(W * 0.3)) : 32) + 1;
    const accounts = groups.reduce((n, g) => n + g.slots.length, 0);
    const lines = [];
    const on = auto.readSettings().auto;
    // header: name + version left; what the numbers mean and auto on/off right
    const tag = on ? green(bold('auto on')) : dim('auto off');
    const secs = nextCheckAt && Math.max(0, Math.round((nextCheckAt - Date.now()) / 1000));
    const countdown = autoOn && nextCheckAt && !ticking ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}` : '';
    const checked = pending || ticking ? dim('checking…') : countdown ? `${dim('next check')} ${cyan(countdown)}` : checkedAt ? dim(`checked ${use.ageText(checkedAt)}`) : '';
    const right = `${update ? `${yellow(`update ${update} · u`)}  ` : ''}${checked ? `${checked}  ` : ''}${logging() ? `${yellow('logging')}  ` : ''}${dim(showUsed ? '% used' : '% left')}  ${tag}`;
    const lft = ` ${bold('aswap')} ${dim(`v${upd.installed()}`)}`;
    const head = visLen(lft) + visLen(right) + 2 <= W ? fit(lft, W - visLen(right) - 1) + right + ' ' : null;
    lines.push(head ?? fit(lft, W));
    for (const g of groups) g.layout = null; // usage or width may have changed since the last draw
    // key hints, wrapped onto as many lines as needed
    const k = (key, what) => `${cyan(key)} ${dim(what)}`;
    const hints = [k('↑↓', 'move'), k('⏎', 'switch'), k('a', 'add'), k('l', 'relogin'), k('d', 'remove'), k('r', 'refresh'), k('p', 'used/left'), k('t', 'auto'), k('g', logging() ? 'log off' : 'log'), ...(update ? [k('u', 'update')] : []), k('k', 'close'), k('q', 'quit')];
    const hintLines = [''];
    for (const h of hints) { const cur = hintLines.at(-1); if (cur && visLen(cur) + 2 + visLen(h) > W - 2) hintLines.push(h); else hintLines[hintLines.length - 1] = cur ? `${cur}  ${h}` : h; }
    // every row as its lines (an account can take several when its limits wrap)
    const rowLines = rows.map((r) => {
      if (r.kind === 'group') {
        const name = ` ${cyan(bold(r.g.p.name))}${r.g.signedOut ? red(' ● signed out') : ''}${r.g.autoError ? red(' ● auto: last check failed') : ''}${r.g.pids.length ? yellow(' ● running') : ''}`;
        r.g.layout ??= layoutGroup(r.g.slots.map((x) => r.g.cache[x.number]), narrow ? W - 7 : W - 5 - emailW);
        if (narrow && r.g.layout.table) r.g.layout = { ...r.g.layout, table: false, labelW: Math.max(0, ...r.g.layout.cols.map((c) => c.length)) }; // very narrow: one labelled line per limit
        const L = r.g.layout;
        if (!L.table || narrow || !L.cols.length || !r.g.slots.length) return [name];
        return [fit(name, 4 + emailW) + ' ' + L.cols.map((c, k) => dim(c.padEnd(L.widths[k]))).join('  ')];
      }
      if (r.kind === 'add') return [`   no accounts · a to add${r.g.note ? `  ${r.g.note}` : ''}`];
      const live = r.g.isLive(r.s);
      const name = live ? bold(r.s.email) : r.s.email;
      const dot = live ? green('●') : dim('○');
      r.g.layout ??= layoutGroup(r.g.slots.map((x) => r.g.cache[x.number]), narrow ? W - 7 : W - 5 - emailW);
      const cells = usageCell(r.g, r.s, pending > 0, r.g.layout);
      if (narrow || (!r.g.layout.table && cells.length > 1)) return [`   ${dot} ${name}`, ...cells.map((c) => `       ${c}`)];
      return cells.map((c, j) => (j ? ' '.repeat(5 + emailW) : `   ${dot} ${fit(name, emailW - 1)} `) + c);
    });
    const span = (a, b) => rowLines.slice(a, b + 1).reduce((n, l) => n + l.length, 0); // lines of rows a..b
    // A message replaces the key hints until the next key: its title, then why and what to do, wrapped to the width.
    const color = msg?.ok ? green : red;
    const msgLines = ask ? [yellow(` ${ask.text} [y/N]`)] : msg ? [
      ...wrap(msg.text, W - 2).map((l) => color(` ${l}`)),
      ...(msg.detail ?? []).flatMap((d) => wrap(d, W - 4).map((l, i) => `${i ? '  ' : ' ·'} ${l}`)),
      ...(msg.fix ? wrap(`What to do: ${msg.fix}`, W - 2).map((l) => cyan(` ${l}`)) : []),
    ].slice(0, Math.max(1, H - 6)) : null;
    // With the cursor on a tool whose last background check failed: what failed, why and what to do, above the hints.
    const ae = rows[sel]?.g?.autoError;
    const aeLines = !msgLines && ae ? [
      ...wrap(`Auto mode, ${use.ageText(ae.at)}: ${ae.text}`, W - 2).map((l) => red(` ${l}`)),
      ...(ae.detail ?? []).flatMap((d) => wrap(d, W - 4).map((l, i) => `${i ? '  ' : ' ·'} ${l}`)),
      ...(ae.fix ? wrap(`What to do: ${ae.fix}`, W - 2).map((l) => cyan(` ${l}`)) : []),
    ].slice(0, Math.max(1, H - 8)) : [];
    // With auto mode on: what it decided for the tool under the cursor, and why.
    const dec = autoOn && !msgLines && !ae ? rows[sel]?.g?.decision : null;
    const decLines = dec ? wrap(`Auto mode (${use.ageText(dec.at)}): ${dec.text}`, W - 2).map((l) => dim(` ${l}`)).slice(0, 2) : [];
    aeLines.push(...decLines);
    const footer = msgLines ? msgLines.length : aeLines.length + hintLines.length;
    const bodyH = Math.max(3, H - 1 - 1 - footer);
    const over = span(0, rows.length - 1) > bodyH; // too many lines: reserve one above and one below for "more" hints
    const viewH = over ? Math.max(1, bodyH - 2) : bodyH;
    if (!wheeled) { // the mouse wheel scrolls the list on its own; keys bring the selection back into view
      if (sel < top) top = sel;
      while (top < sel && span(top, sel) > viewH) top++;
      if (top > 0 && rows[top - 1]?.kind === 'group' && span(top - 1, sel) <= viewH) top--; // keep the header of the selected group
    }
    top = Math.max(0, Math.min(top, rows.length - 1));
    while (top > 0 && span(top - 1, rows.length - 1) <= viewH) top--; // no empty space at the bottom
    const up = over && top > 0; // a "more above" line only when something is above
    const fitH = bodyH - (over ? 1 : 0) - (up ? 1 : 0);
    let end = top, used = 0; // rows top..end-1 are shown
    while (end < rows.length && used + rowLines[end].length <= fitH) used += rowLines[end++].length;
    if (end === top && end < rows.length) end++; // a single row taller than the view: show its start
    const hidden = (rs, arrow, where) => {
      if (!rs.length) return '';
      const tools = [...new Set(rs.map((r) => r.g.p.name))], n = rs.filter((r) => r.kind === 'account').length;
      return fit(`   ${yellow(arrow)} ${dim(`${where}: ${tools.join(', ')}${n ? ` · ${n} account${n === 1 ? '' : 's'}` : ''}`)}`, W);
    };
    // The last switch of each tool, drawn in the margin until the next one: ╭─ on the account it left,
    // ╰▶ on the account it went to (╭▶ / ╰─ when it went upwards), │ on the rows in between.
    const slotRow = (g, n) => rows.findIndex((r) => r.kind === 'account' && r.g === g && r.s.number === n);
    const switchMark = (i, j) => {
      const ls = rows[i].g.last;
      if (!ls || rows[i].kind !== 'account') return '  ';
      const fi = slotRow(rows[i].g, ls.from), ti = slotRow(rows[i].g, ls.to);
      if (fi < 0 || ti < 0 || fi === ti) return '  ';
      const lo = Math.min(fi, ti), hi = Math.max(fi, ti);
      if (i < lo || i > hi) return '  ';
      if (j > 0) return i < hi ? '│ ' : '  ';
      if (i === fi) return fi < ti ? '╭─' : '╰─';
      if (i === ti) return fi < ti ? '╰▶' : '╭▶';
      return '│ ';
    };
    if (up) lines.push(hidden(rows.slice(0, top), '↑', 'above'));
    for (let i = top; i < end; i++) {
      const isSel = i === sel;
      rowLines[i].forEach((l, j) => {
        if (rows[i].kind === 'add') l = `   ${dim(`no accounts · ${isSel ? cyan('a') : 'a'} to add${rows[i].g.note ? `  ${rows[i].g.note}` : ''}`)}`;
        l = fit(l, W - 1) + ' ';
        if (rows[i].kind === 'group') { lines.push(l); return; }
        // rows start with 3 spaces: column 1 = the selection pointer, columns 2-3 = the last-switch arrow
        lines.push((isSel && j === 0 ? cyan('❯') : ' ') + yellow(switchMark(i, j)) + l.slice(3));
      });
    }
    lines.length = Math.min(lines.length, 1 + (up ? 1 : 0) + fitH);
    if (over) {
      while (lines.length < bodyH) lines.push('');
      lines.push(hidden(rows.slice(end), '↓', 'below'));
    }
    while (lines.length < 1 + bodyH) lines.push('');
    lines.push(dim('─'.repeat(W)));
    if (msgLines) for (const l of msgLines) lines.push(fit(l, W));
    else { for (const l of aeLines) lines.push(fit(l, W)); for (const h of hintLines) lines.push(fit(` ${h}`, W)); }
    out.write(`${ESC}H` + lines.map((l) => l + `${ESC}K`).join('\n') + `${ESC}J`);
  }

  let left = false;
  // Normal line settings (Enter ends a line, etc.). A program killed in raw mode leaves the terminal without them and the
  // shell keeps that, so a tool's login prompt then shows "1^M" instead of taking Enter. Run before raw mode is first
  // entered (node restores what it found there) and before each login.
  const sane = () => { if (process.platform !== 'win32' && process.stdin.isTTY) spawnSync('stty', ['sane'], { stdio: ['inherit', 'ignore', 'ignore'] }); };
  // 1000h + 1006h: the terminal sends mouse-wheel events to aswap instead of scrolling its own window,
  // so the wheel scrolls only the list; 1007l: never turn the wheel into arrow keys.
  // Non-blocking output while the dashboard is up: on macOS/Linux a write to a terminal that stops reading (an asleep
  // or busy window) blocks the whole program, so aswap froze until the watchdog stopped it. Blocking again whenever
  // the terminal is handed to a tool (it shares the setting) and on the way out.
  const setBlocking = (v) => out._handle?.setBlocking?.(v);
  const enter = () => { left = false; out.write(`${ESC}?1049h${ESC}?25l${ESC}?1007l${ESC}?1000h${ESC}?1006h`); setBlocking(false); process.stdin.setRawMode(true); process.stdin.resume(); };
  const LEAVE = `${ESC}?1000l${ESC}?1006l${ESC}?1007h${ESC}?25h${ESC}?1049l`; // mouse off, cursor on, normal screen
  const leave = () => { if (left) return; left = true; setBlocking(true); process.stdin.setRawMode(false); process.stdin.pause(); out.write(LEAVE); };

  // Run a command whose console output becomes the status line.
  async function quiet(fn) {
    const said = [], saved = { log: console.log, warn: console.warn };
    console.log = console.warn = (...a) => said.push(a.join(' '));
    try { await fn(); msg = { ok: true, text: said.reverse().join(' · ') || 'done' }; }
    catch (e) { msg = { ok: false, text: cap(e.message), detail: e.detail, fix: e.fix }; }
    finally { Object.assign(console, saved); }
  }

  // Auto mode in-process: same engine as `aswap auto`, checks while the dashboard is open.
  // The next check is scheduled INTERVAL_MS after this one has finished (not on a fixed clock).
  async function autoTick() {
    autoTimer = null;
    if (!autoOn || ticking || quitting) return;
    nextCheckAt = null;
    ticking = true;
    try {
      await Promise.allSettled([...fetches]); // never refresh the same tokens twice at once
      debug(`auto check start ${mem()}`);
      autoRun = auto.check(api, { dryRun: !!process.env.ASWAP_AUTO_DRYRUN, log: auto.logLine, signal: abort.signal });
      const events = await autoRun;
      debug(`auto check end, ${events.length} switch(es) ${mem()}`);
      for (const e of events) { msg = { ok: true, text: `Auto mode at ${new Date(e.at).toTimeString().slice(0, 5)}: ${e.text}`, detail: [`why: ${e.why}`] }; if (auto.readSettings().notify) notify(e.text); }
      for (const g of groups) g.cache = use.loadCache(g.p.id); // the check fetched fresh usage: show it
      checkedAt = Date.now();
      if (!quitting) reload();
    } catch (e) { debug(`auto check failed: ${e?.stack ?? e}`); } finally { ticking = false; schedule(); draw(); }
  }
  function schedule() {
    if (!autoOn || quitting) return;
    nextCheckAt = Date.now() + auto.INTERVAL_MS;
    autoTimer = setTimeout(autoTick, auto.INTERVAL_MS);
  }
  const autoStart = () => { autoOn = true; autoTick(); };
  const autoStop = () => { autoOn = false; clearTimeout(autoTimer); autoTimer = null; nextCheckAt = null; };
  function autoToggle() {
    if (auto.readSettings().auto) { auto.writeSettings({ auto: false }); autoStop(); msg = { ok: true, text: 'Auto mode off' }; return; }
    const on = () => { auto.writeSettings({ auto: true }); autoStart(); msg = { ok: true, text: `Auto mode on: checking ${auto.every()} after each check` }; };
    if (auto.readSettings().notify !== null) return on();
    ask = { text: 'Show a desktop notification for each automatic switch?', yes: () => { auto.writeSettings({ notify: true }); on(); }, no: () => { auto.writeSettings({ notify: false }); on(); } };
  }

  // Adding needs the real terminal (the CLI's own login runs in it).
  async function add(g, again) { // again = a saved account to sign in to again
    leave();
    sane();
    dog.pause(); // the tool's own login can take minutes
    console.log(`\n${bold(again ? `Sign in again: ${again.email} (${g.p.name})` : `Add a ${g.p.name} account`)}\n`);
    if (again) console.log(dim(`Sign in as ${again.email}. Signing in as anyone else changes nothing.\n`));
    let ok = true;
    let err = null;
    try { await (again ? api.commands.relogin(g.p, String(again.number)) : api.commands.add(g.p)); } catch (e) { ok = false; err = e; console.log(red(e.message)); }
    console.log(dim('\nPress any key to go back to aswap'));
    process.stdin.setRawMode(true); process.stdin.resume(); // wait on the normal screen, where the result is visible
    await new Promise((r) => keys.once('keypress', r));
    if (quitting) return; // never reopen the screen of a dashboard that is closing
    enter();
    dog.resume();
    msg = ok ? { ok: true, text: again ? `Signed in again as ${again.email}` : `Added a ${g.p.name} account` }
      : { ok: false, text: again ? `Signing in again to ${again.email} (${g.p.name}) didn't work; nothing was changed` : `Adding a ${g.p.name} account didn't work; your previous login is back`,
        detail: [cap(err?.message ?? 'unknown error'), ...(err?.detail ?? [])], fix: err?.fix ?? (again ? `press l to try again, and sign in as ${again.email}` : 'press a to try again') };
    // The new list at once from what aswap saved (no Keychain reads), "checking…" in the header; then the live logins
    // and fresh usage for every tool (checks running when the login started timed out while it had the terminal).
    reload({ quick: true });
    pending++; draw();
    await new Promise((r) => setTimeout(r, 10)); // let that frame reach the screen before the slower reads
    pending--;
    if (quitting) return;
    reload();
    refreshUsage();
  }

  // Update: leave the dashboard, run npm with the terminal attached, then ask for a restart.
  async function upgrade() {
    quitting = true; // no more redraws on the normal screen
    leave();
    dog.pause(); // npm can take minutes
    console.log(`\n${bold('Updating aswap')} ${dim(`npm i -g ${upd.NAME}@latest`)}\n`);
    const r = spawnSync('npm', ['i', '-g', `${upd.NAME}@latest`], { stdio: 'inherit', shell: process.platform === 'win32' }); // npm.cmd on Windows
    console.log(r.status === 0 ? green(`\nUpdated. Restart aswap to use ${update}.`) : red(`\nUpdate failed (${r.error?.message ?? `exit ${r.status}`}). Try: npm i -g ${upd.NAME}@latest`));
    console.log(dim('\nPress any key to exit'));
    process.stdin.setRawMode(true); process.stdin.resume();
    await new Promise((res) => keys.once('keypress', res));
  }

  // Shown while reload() reads every tool's login (Keychain lookups take a moment).
  const loading = (text) => out.write(`${ESC}H${ESC}2J ${bold('aswap')} ${dim(`v${upd.installed()} · ${text}`)}`);

  setShowUsed(auto.readSettings().show !== 'left'); // default: % used; p switches and the choice is remembered
  // Mouse reports (ESC [ < button ; x ; y M) are taken out of the input here; everything else goes on to
  // the key parser. Wheel up = 64, down = 65.
  const keys = new PassThrough();
  const onData = (d) => {
    const rest = d.toString('utf8').replace(/\x1b\[<(\d+);\d+;\d+[Mm]/g, (_m, b) => {
      if (b === '64' || b === '65') { wheeled = true; top += b === '64' ? -3 : 3; draw(); }
      return '';
    });
    if (rest) keys.write(rest);
  };
  process.stdin.on('data', onData);
  readline.emitKeypressEvents(keys);
  const offDeath = restoreOnDeath(() => { leave(); auto.releaseLock(); });
  sane();
  enter();
  // stuck or eating memory (it once grew to 80 GB until macOS killed it): save where, give the terminal back, stop
  setLogging(auto.readSettings().log === true); // off unless g turned it on
  const dog = watchdog({ dir: ROOT, logFile: LOG_FILE, restore: LEAVE, stallMs: 180e3, logging: logging() });
  debug(`dashboard open v${upd.installed()} node ${process.version} ${out.columns}x${out.rows} ${mem()}`);
  const onCrash = (e, kind) => debug(`${kind}: ${e?.stack ?? e}`);
  process.on('uncaughtExceptionMonitor', onCrash);
  process.on('unhandledRejection', onCrash);
  loading('Loading accounts…');
  reload({ quick: true }); // the saved list and last usage first: drawn before any slow Keychain read
  const onResize = () => draw();
  out.on('resize', onResize);
  pending++; draw(); // header says "checking…" until the full reload and usage refresh have started
  setTimeout(() => { pending--; if (quitting) return; reload(); draw(); refreshUsage(); }, 10);
  upd.refresh().then(() => { update = upd.available(); draw(); }).catch(() => {});
  auto.writeSettings({ auto: false }); // auto mode is never remembered: it starts off and t turns it on for this session
  let beat = 0; // redraw each second while auto counts down (the header timer), else once a minute (ages)
  const ageTimer = setInterval(() => {
    beat++;
    if (beat % 60 === 0) debug(`alive ${mem()} auto=${autoOn ? 'on' : 'off'} checking=${ticking} fetches=${fetches.size} busy=${busy}`); // the memory timeline
    if (!busy && (autoOn || beat % 60 === 0)) draw();
  }, 1000);

  let busy = false;
  await new Promise((resolve) => {
    const quit = () => { quitting = true; keys.off('keypress', onKey); resolve(); };
    async function onKey(_s, key = {}) {
      debug(`key ${key.ctrl ? 'ctrl+' : ''}${key.name ?? '?'}${left ? ' (outside the dashboard, ignored)' : busy ? ' (busy, ignored)' : ''}`);
      if (left) return; // a tool's login or "press any key" has the terminal: the key is theirs, not a dashboard command
      if (key.ctrl && key.name === 'c') return quit();
      if (busy) return;
      wheeled = false;
      const r = rows[sel];
      if (ask) { const a = ask; ask = null; msg = null; if (key.name === 'y') { busy = true; await a.yes(); busy = false; } else a.no?.(); draw(); return; }
      busy = true;
      msg = null;
      try {
        if (key.name === 'up') sel = step(rows, sel, -1);
        else if (key.name === 'down') sel = step(rows, sel, 1);
        else if (key.name === 'q' || key.name === 'escape') return quit();
        else if (key.name === 'r') { reload(); refreshUsage(); }
        else if (key.name === 't') autoToggle();
        else if (key.name === 'g') { // file logging, for finding out what went wrong
          const v = !logging();
          if (!v) debug('logging off');
          setLogging(v); dog.setLogging(v); auto.writeSettings({ log: v });
          if (v) debug(`logging on v${upd.installed()} node ${process.version} ${mem()}`);
          msg = { ok: true, text: v ? `Logging on: ${LOG_FILE}` : 'Logging off' };
        }
        else if (key.name === 'p') { setShowUsed(!showUsed); auto.writeSettings({ show: showUsed ? 'used' : 'left' }); msg = { ok: true, text: `Showing % ${showUsed ? 'used' : 'left'}` }; }
        else if (key.name === 'u' && update) { await upgrade(); return quit(); }
        else if (key.name === 'a' || (key.name === 'return' && r?.kind === 'add')) await add(r.g);
        else if (key.name === 'l' && r?.kind === 'account') await add(r.g, r.s);
        else if (key.name === 'return' && r?.kind === 'account') {
          await quiet(() => api.commands.switch(r.g.p, String(r.s.number)));
          reload();
        } else if (key.name === 'd' && r?.kind === 'account') {
          ask = { text: `Remove ${r.s.email} from ${r.g.p.name}? (your live login is not touched)`, yes: async () => { await quiet(() => api.commands.remove(r.g.p, String(r.s.number))); reload(); } };
        } else if (key.name === 'k') {
          if (!r.g.pids.length) msg = { ok: true, text: `${r.g.p.processName} is not running` };
          else ask = { text: `Close ${r.g.pids.length} running ${r.g.p.processName} process${r.g.pids.length > 1 ? 'es' : ''}?${process.platform === 'win32' ? ' (Windows ends them immediately)' : ''}`, yes: async () => {
            const { term, kill } = await api.closeProcs(r.g.pids);
            msg = { ok: true, text: `Closed ${r.g.p.processName}: ${term.length} stopped${kill.length ? `, ${kill.length} force-killed` : ''}` };
            reload();
          } };
        }
      } finally { busy = false; }
      draw();
    }
    keys.on('keypress', onKey);
  });

  out.off('resize', onResize);
  process.stdin.off('data', onData);
  autoStop();
  auto.writeSettings({ auto: false }); // off again when the dashboard closes
  clearInterval(ageTimer); // usage itself is only fetched by auto mode's checks (or r)
  abort.abort(); // stop usage checks that haven't started; ones mid token-refresh finish saving first
  const pendingWork = [...fetches, ...(ticking && autoRun ? [autoRun] : [])];
  leave();
  if (pendingWork.length) {
    out.write(dim('aswap: finishing a usage check before quitting (so no refreshed login is lost)…'));
    await Promise.allSettled(pendingWork);
    out.write('\r\x1b[K');
  }
  offDeath();
  dog.stop();
  process.off('uncaughtExceptionMonitor', onCrash);
  process.off('unhandledRejection', onCrash);
  debug(`dashboard closed ${mem()}`);
  auto.releaseLock(); // last: no second aswap while a refreshed login is still being saved
}
