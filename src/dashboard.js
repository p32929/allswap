// Full-screen dashboard: every tool and account in one grouped list, usage as bars. No deps.
import readline from 'node:readline';
import { PassThrough } from 'node:stream';
import * as use from './usage.js';
import * as auto from './auto.js';
import { notify } from './notify.js';
import * as upd from './update.js';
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
    rows.push({ kind: 'add', g });
  }
  return rows;
}
// Next selectable row index from i in direction d (skips headers, wraps around at the ends).
export function step(rows, i, d) {
  const n = rows.length;
  for (let k = 1; k <= n; k++) { const j = (((i + d * k) % n) + n) % n; if (rows[j].kind !== 'group') return j; }
  return i;
}

// Every limit of every account, in fixed columns per tool: an account without a limit (e.g. no 5h
// window) leaves that column blank, so the same limits line up. Each cell has its own reset time.
export function groupColumns(entries) {
  const cols = [];
  for (const e of entries) for (const i of e?.items ?? []) if (!cols.includes(i.label)) cols.push(i.label);
  return cols;
}
// What the percentages show: 'used' (default) or 'left'. Toggled with p, saved in settings.json.
let showUsed = false;
export const setShowUsed = (v) => { showUsed = !!v; };
function cellText(i, labelW, barW, compact) {
  if (!i) return '';
  const label = dim(i.label.padEnd(labelW));
  if (!use.hasPercent(i)) return `${label} ${(i.ok === false ? red : green)(i.text)}`;
  const reset = i.resetsAt && use.resetIn(i.resetsAt);
  const n = `${showUsed ? 100 - i.percentLeft : i.percentLeft}%`.padStart(4);
  return `${label} ${bar(i.percentLeft, barW)} ${tint(i.percentLeft)(n)}${compact ? '' : dim(showUsed ? ' used' : ' left')}${!compact && i.note ? dim(` ${i.note}`) : ''}${reset ? dim(` ↻${reset}`) : ''}`;
}
// Lays out one tool's usage cells for the available width. Tries to keep every limit on one line
// (full cells, then shorter bars, then compact cells without the "used/left" word and notes); when even
// compact cells don't fit, they wrap onto more lines, so no limit is ever hidden.
export function layoutGroup(entries, avail) {
  const cols = groupColumns(entries);
  const labelW = Math.max(0, ...cols.map((c) => c.length));
  const widthsFor = (barW, compact) => cols.map((c) => Math.max(0, ...entries.map((e) => visLen(cellText(e?.items?.find((i) => i.label === c), labelW, barW, compact)))));
  for (const [barW, compact] of [[10, false], [6, false], [4, false], [6, true], [4, true]]) {
    const widths = widthsFor(barW, compact);
    if (widths.reduce((t, w) => t + w, 0) + 3 * Math.max(0, widths.length - 1) <= avail - 8) return { cols, labelW, barW, compact, widths, perLine: cols.length || 1, avail };
  }
  const widths = widthsFor(4, true), cw = Math.max(1, ...widths); // wrap: same width per cell so columns line up
  return { cols, labelW, barW: 4, compact: true, widths: cols.map(() => cw), perLine: Math.max(1, Math.floor((avail + 3) / (cw + 3))), avail, wrap: true };
}

// A login the tool's server rejects (refresh failed or revoked): only signing in again fixes it.
export const deadLogin = use.isDead;
const DEAD = red('login expired · press l to sign in again');
function usageCell(g, s, pending, L) { // -> lines (the first goes next to the email)
  if (!g.p.usage) return [dim('usage n/a')];
  const e = g.cache[s.number];
  if (!e) return [dim(pending ? 'checking…' : 'usage ?')];
  if (deadLogin(e.error)) return [DEAD]; // old numbers of a dead login would only mislead
  if (!e.items) return [dim(/^n\/a/.test(e.error) ? e.error : `usage ? (${e.error})`)];
  if (!e.items.length) return [dim('no limits reported')];
  // one line: every limit in its own aligned column. Wrapped: only the limits this account has, in order.
  const present = L.cols.map((c, k) => [e.items.find((i) => i.label === c), L.widths[k]]).filter(([i]) => !L.wrap || i);
  const cells = present.map(([i, w]) => fit(cellText(i, L.labelW, L.barW, L.compact), w));
  const out = [];
  for (let k = 0; k < cells.length; k += L.perLine) out.push(cells.slice(k, k + L.perLine).join('   ').trimEnd());
  if (!out.length) out.push('');
  const old = Date.now() - e.at > use.STALE_MS || e.error;
  const tail = deadLogin(e.error) ? DEAD : (old ? dim(`(old, ${use.ageText(e.at)})`) : '') + (pending ? dim(' ⟳') : '');
  if (tail) { // next to the last limits if it fits, else on its own line
    if (visLen(out.at(-1)) + 3 + visLen(tail) <= L.avail) out[out.length - 1] += (visLen(out.at(-1)) ? '   ' : '') + tail;
    else out.push(tail);
  }
  return out;
}

// ── the interactive part ──
// api: { providers, readLive, adopt, usageCtx, runningPids, closeProcs, commands }
export async function dashboard(api) {
  const out = process.stdout;
  let groups = [], rows = [], sel = 0, top = 0, wheeled = false, msg = null, ask = null, pending = 0, quitting = false;
  const fetches = new Set();
  let autoTimer = null, ticking = false, update = upd.available();
  const abort = new AbortController();

  function reload() { // accounts, live login and running processes for every tool
    const caches = Object.fromEntries(groups.map((g) => [g.p.id, g.cache]));
    groups = Object.values(api.providers).map((p) => {
      let live = null;
      try { live = api.readLive(p); api.adopt?.(p, live); } catch {} // unsaved live login -> saved, so it shows
      const email = live?.email?.toLowerCase();
      let slots = [], note = null;
      try { slots = api.slots(p); } catch (e) { note = e.message; } // e.g. a tool this OS does not support
      return { p, slots, note, isLive: (s) => email && s.email.toLowerCase() === email, pids: api.runningPids(p), cache: caches[p.id] ?? use.loadCache(p.id) };
    });
    const keep = rows[sel];
    rows = buildRows(groups);
    const back = keep && rows.findIndex((r) => r.kind === keep.kind && r.g.p.id === keep.g.p.id && r.s?.number === keep.s?.number);
    sel = back >= 0 ? back : step(rows, -1, 1);
  }

  function refreshUsage(only) { // only = a group; matched by tool id because reload() replaces the group objects
    for (const g of groups) {
      if (!g.p.usage || !g.slots.length || (only && g.p.id !== only.p.id)) continue;
      pending++;
      const f = use.fetchAll(g.p, g.slots, { ...api.usageCtx(g.p), cache: g.cache, signal: abort.signal, onResult: draw })
        .catch(() => {}).finally(() => { pending--; fetches.delete(f); draw(); });
      fetches.add(f);
    }
    draw();
  }

  function draw() {
    if (quitting) return;
    const W = out.columns || 100, H = out.rows || 30;
    const narrow = W < 64; // very narrow: the email gets its own line, the limits go below it
    const longest = Math.max(14, ...groups.flatMap((g) => g.slots.map((s) => s.email.length)));
    const emailW = Math.min(36, longest, W < 100 ? Math.max(14, Math.floor(W * 0.3)) : 36) + 2;
    const accounts = groups.reduce((n, g) => n + g.slots.length, 0);
    const lines = [];
    const terminal = auto.lockHolder() !== null; // `aswap auto` in a terminal owns the engine
    const on = auto.readSettings().auto;
    // header: the longest version that fits
    const tags = terminal ? [green('AUTO ON (running in terminal)'), green('AUTO ON')]
      : on ? [`${green(bold('AUTO ON'))} ${dim('· t to turn off')}`, green(bold('AUTO ON'))] : [`${yellow('AUTO OFF')} ${dim('· press')} ${cyan('t')} ${dim('to turn on')}`, yellow('AUTO OFF')];
    const upd1 = update ? [`${yellow(`update ${update} available · u`)}  `, `${yellow(`update ${update} · u`)}  `] : ['', ''];
    const lefts = [` ${bold('aswap')} ${dim(`v${upd.installed()}`)} ${dim(`· ${accounts} account${accounts === 1 ? '' : 's'} across ${groups.length} tools`)}`, ` ${bold('aswap')} ${dim(`v${upd.installed()}`)}`];
    const rights = [`${upd1[0]}${tags[0]}  ${pending ? dim('refreshing usage…') : dim('r refresh')}`, `${upd1[1]}${tags[0]}`, `${upd1[1]}${tags[1]}`, tags[1]];
    let head = null;
    for (const l of lefts) for (const r of rights) if (!head && visLen(l) + visLen(r) + 2 <= W) head = fit(l, W - visLen(r) - 1) + r + ' ';
    lines.push(head ?? fit(lefts[1], W));
    lines.push(dim('─'.repeat(W)));
    for (const g of groups) g.layout = null; // usage or width may have changed since the last draw
    // key hints, wrapped onto as many lines as needed
    const k = (key, what) => `${cyan(key)} ${dim(what)}`;
    const hints = [k('↑↓', 'move'), k('enter', 'switch'), k('a', 'add'), k('l', 'sign in again'), k('d', 'remove'), k('r', 'refresh'), k('p', showUsed ? '% left' : '% used'), k('t', on ? 'auto off' : 'auto on'), ...(update ? [k('u', 'update')] : []), k('k', 'close running'), k('q', 'quit')];
    const hintLines = [''];
    for (const h of hints) { const cur = hintLines.at(-1); if (cur && visLen(cur) + 2 + visLen(h) > W - 2) hintLines.push(h); else hintLines[hintLines.length - 1] = cur ? `${cur}  ${h}` : h; }
    // every row as its lines (an account can take several when its limits wrap)
    const rowLines = rows.map((r) => {
      if (r.kind === 'group') {
        const run = r.g.pids.length ? yellow(`  ● running (${r.g.pids.length}) · k to close`) : '';
        return [` ${cyan(bold(r.g.p.name))} ${dim(r.g.p.id)}${run}`];
      }
      if (r.kind === 'add') return [`   ${'+ add account'}${r.g.note ? `  ${dim(r.g.note)}` : ''}`];
      const live = r.g.isLive(r.s);
      const name = live ? bold(r.s.email) : r.s.email;
      const dot = live ? green('●') : dim('○');
      r.g.layout ??= layoutGroup(r.g.slots.map((x) => r.g.cache[x.number]), narrow ? W - 7 : W - 5 - emailW);
      if (narrow) r.g.layout.wrap = true; // limits sit under the email: no empty aligned columns
      const cells = usageCell(r.g, r.s, pending > 0, r.g.layout);
      if (narrow) return [`   ${dot} ${name}`, ...cells.map((c) => `       ${c}`)];
      return cells.map((c, j) => (j ? ' '.repeat(5 + emailW) : `   ${dot} ${fit(name, emailW)}`) + c);
    });
    const span = (a, b) => rowLines.slice(a, b + 1).reduce((n, l) => n + l.length, 0); // lines of rows a..b
    const bodyH = Math.max(3, H - 2 - 2 - hintLines.length);
    const over = span(0, rows.length - 1) > bodyH; // too many lines: reserve one above and one below for "more" hints
    const viewH = over ? Math.max(1, bodyH - 2) : bodyH;
    if (!wheeled) { // the mouse wheel scrolls the list on its own; keys bring the selection back into view
      if (sel < top) top = sel;
      while (top < sel && span(top, sel) > viewH) top++;
      if (top > 0 && rows[top - 1]?.kind === 'group' && span(top - 1, sel) <= viewH) top--; // keep the header of the selected group
    }
    top = Math.max(0, Math.min(top, rows.length - 1));
    while (top > 0 && span(top - 1, rows.length - 1) <= viewH) top--; // no empty space at the bottom
    let end = top, used = 0; // rows top..end-1 are shown
    while (end < rows.length && used + rowLines[end].length <= viewH) used += rowLines[end++].length;
    if (end === top && end < rows.length) end++; // a single row taller than the view: show its start
    const hidden = (rs, arrow, where) => {
      if (!rs.length) return '';
      const tools = [...new Set(rs.map((r) => r.g.p.name))], n = rs.filter((r) => r.kind === 'account').length;
      return fit(`   ${yellow(arrow)} ${dim(`more ${where}: ${tools.join(', ')}${n ? ` · ${n} account${n === 1 ? '' : 's'}` : ''}`)}`, W);
    };
    if (over) lines.push(hidden(rows.slice(0, top), '↑', 'above'));
    for (let i = top; i < end; i++) {
      const isSel = i === sel;
      rowLines[i].forEach((l, j) => {
        if (rows[i].kind === 'add' && isSel) l = `   ${cyan('+ add account')}${rows[i].g.note ? `  ${dim(rows[i].g.note)}` : ''}`;
        else if (rows[i].kind === 'add') l = `   ${dim('+ add account')}${rows[i].g.note ? `  ${dim(rows[i].g.note)}` : ''}`;
        l = fit(l, W - 1) + ' ';
        lines.push(isSel && j === 0 ? ` ${cyan('❯')}${l.slice(2)}` : l); // rows start with 3 spaces; the pointer takes the 2nd
      });
    }
    lines.length = Math.min(lines.length, 3 + viewH);
    if (over) {
      while (lines.length < 3 + viewH) lines.push('');
      lines.push(hidden(rows.slice(end), '↓', 'below'));
    }
    while (lines.length < bodyH + 2) lines.push('');
    lines.push(dim('─'.repeat(W)));
    const m = ask ? yellow(` ${ask.text} [y/N]`) : msg ? (msg.ok ? green(` ${msg.text}`) : red(` ${msg.text}`)) : '';
    lines.push(fit(m, W));
    for (const h of hintLines) lines.push(fit(` ${h}`, W));
    out.write(`${ESC}H` + lines.map((l) => l + `${ESC}K`).join('\n') + `${ESC}J`);
  }

  let left = false;
  // 1000h + 1006h: the terminal sends mouse-wheel events to aswap instead of scrolling its own window,
  // so the wheel scrolls only the list; 1007l: never turn the wheel into arrow keys.
  const enter = () => { left = false; out.write(`${ESC}?1049h${ESC}?25l${ESC}?1007l${ESC}?1000h${ESC}?1006h`); process.stdin.setRawMode(true); process.stdin.resume(); };
  const leave = () => { if (left) return; left = true; process.stdin.setRawMode(false); process.stdin.pause(); out.write(`${ESC}?1000l${ESC}?1006l${ESC}?1007h${ESC}?25h${ESC}?1049l`); };

  // Run a command whose console output becomes the status line.
  async function quiet(fn) {
    const said = [], saved = { log: console.log, warn: console.warn };
    console.log = console.warn = (...a) => said.push(a.join(' '));
    try { await fn(); msg = { ok: true, text: said.reverse().join(' · ') || 'done' }; }
    catch (e) { msg = { ok: false, text: e.message }; }
    finally { Object.assign(console, saved); }
  }

  // Auto mode in-process: same engine as `aswap auto`, one check every 7 min while the dashboard is open.
  async function autoTick() {
    if (ticking || quitting || !auto.readSettings().auto || !auto.acquireLock()) return;
    ticking = true;
    try {
      await Promise.allSettled([...fetches]); // never refresh the same tokens twice at once
      const events = await auto.check(api, { dryRun: !!process.env.ASWAP_AUTO_DRYRUN, log: auto.logLine });
      for (const e of events) { msg = { ok: true, text: e.text }; if (auto.readSettings().notify) notify(e.text); }
      if (events.length && !quitting) { reload(); draw(); }
    } catch {} finally { ticking = false; }
  }
  const autoStart = () => { autoTimer ??= setInterval(autoTick, auto.INTERVAL_MS); autoTick(); };
  const autoStop = () => { clearInterval(autoTimer); autoTimer = null; auto.releaseLock(); };
  function autoToggle() {
    if (auto.lockHolder()) { msg = { ok: false, text: 'auto mode is running in another terminal (Ctrl+C there to stop it)' }; return; }
    if (auto.readSettings().auto) { auto.writeSettings({ auto: false }); autoStop(); msg = { ok: true, text: 'Auto mode off' }; return; }
    const on = () => { auto.writeSettings({ auto: true }); autoStart(); msg = { ok: true, text: 'Auto mode on: checking every 7 min' }; };
    if (auto.readSettings().notify !== null) return on();
    ask = { text: 'Show a desktop notification for each automatic switch?', yes: () => { auto.writeSettings({ notify: true }); on(); }, no: () => { auto.writeSettings({ notify: false }); on(); } };
  }

  // Adding needs the real terminal (the CLI's own login runs in it).
  async function add(g, again) { // again = a saved account to sign in to again
    leave();
    console.log(`\n${bold(again ? `Sign in again: ${again.email} (${g.p.name})` : `Add a ${g.p.name} account`)}\n`);
    if (again) console.log(dim(`Sign in as ${again.email}. Signing in as anyone else changes nothing.\n`));
    let ok = true;
    try { await (again ? api.commands.relogin(g.p, String(again.number)) : api.commands.add(g.p)); } catch (e) { ok = false; console.log(red(e.message)); }
    console.log(dim('\nPress any key to go back to aswap'));
    process.stdin.setRawMode(true); process.stdin.resume(); // wait on the normal screen, where the result is visible
    await new Promise((r) => keys.once('keypress', r));
    enter();
    loading('Loading accounts…');
    msg = ok ? { ok: true, text: again ? `Signed in again as ${again.email}` : `Added a ${g.p.name} account` } : { ok: false, text: again ? 'Sign-in failed (nothing changed)' : 'Add failed (previous login restored)' };
    reload();
    refreshUsage(g);
  }

  // Update: leave the dashboard, run npm with the terminal attached, then ask for a restart.
  async function upgrade() {
    quitting = true; // no more redraws on the normal screen
    leave();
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
  enter();
  loading('Loading accounts…');
  reload();
  const onResize = () => draw();
  out.on('resize', onResize);
  refreshUsage();
  upd.refresh().then(() => { update = upd.available(); draw(); }).catch(() => {});
  if (auto.readSettings().auto && !auto.lockHolder()) autoStart();

  let busy = false;
  await new Promise((resolve) => {
    const quit = () => { quitting = true; keys.off('keypress', onKey); resolve(); };
    async function onKey(_s, key = {}) {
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
  leave();
  abort.abort();
  await Promise.allSettled([...fetches]); // let any token refresh finish writing to disk
}
