import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, summarize } from '../src/auto.js';
import { notifyCommand } from '../src/notify.js';

const MIN = 60e3, H = 60 * MIN, T0 = Date.parse('2026-12-18T12:00:00Z');
const acct = (slot, used, resetAt = null, unknown = false) => ({ slot, used, resetAt, unknown });

test('equal resets from 0: an account is kept until it is almost full (85%), then the other one', () => {
  const used = { 1: 0, 2: 0 }, reset = T0 + 3 * H;
  let cur = 1, state = {}, last = null, now = T0;
  const seq = [];
  for (let i = 0; i < 80 && seq.length < 2; i++, now += 50 * MIN) {
    used[cur] += 5;
    const d = decide({ accounts: [acct(1, used[1], reset), acct(2, used[2], reset)], current: cur, lastSwitchAt: last, now, state });
    state = d.state;
    if (d.switchTo) { seq.push(`${cur}@${used[cur]}`); cur = d.switchTo; last = now; }
  }
  assert.deepEqual(seq, ['1@85', '2@90']); // no switch before 85; B is then used to its limit and the last of A follows
});

// Seen for real (Code Buddy, Omi): both accounts fine (0% used after a reset), and auto mode switched anyway because
// the other one "resets sooner". Every switch means restarting the tool: an account that's fine is kept.
test('an account that is fine is never left, whatever the others look like', () => {
  const week = T0 + 6 * 24 * H;
  assert.equal(decide({ accounts: [acct(1, 0, week), acct(2, 0, T0 + 2 * 24 * H)], current: 1, lastSwitchAt: null, now: T0 }).switchTo, null);
  assert.equal(decide({ accounts: [acct(1, 0, T0 + 5 * H), acct(2, 2, T0 + 1 * H)], current: 1, lastSwitchAt: null, now: T0 }).switchTo, null);
  const d = decide({ accounts: [acct(1, 60, T0 + 3 * H), acct(2, 0, T0 + 1 * H)], current: 1, lastSwitchAt: null, now: T0 });
  assert.equal(d.switchTo, null); assert.match(d.reason, /fine here/);
  // when it does have to go, the target is the one whose quota would be lost first (soonest reset)
  assert.equal(decide({ accounts: [acct(1, 96, week), acct(2, 10, week), acct(3, 40, T0 + 2 * H)], current: 1, lastSwitchAt: null, now: T0 }).switchTo, 3);
});

test('hard limit ignores the 45-min rule', () => {
  const d = decide({ accounts: [acct(1, 97, T0 + 9 * H), acct(2, 30, T0 + 9 * H)], current: 1, lastSwitchAt: T0 - 5 * MIN, now: T0 });
  assert.equal(d.switchTo, 2);
});

test('all accounts at 95%+: stay put', () => {
  const d = decide({ accounts: [acct(1, 99, T0 + H), acct(2, 96, T0 + 2 * H)], current: 1, lastSwitchAt: null, now: T0 });
  assert.equal(d.switchTo, null);
});

test('unknown account: kept ~7 min, then only moved to an account known to have room', () => {
  // A at the limit, B and C unknown -> B first (leaving a full account for an unread one is still better)
  let d = decide({ accounts: [acct(1, 98, T0 + H), acct(2, 0, null, true), acct(3, 0, null, true)], current: 1, now: T0 });
  assert.equal(d.switchTo, 2);
  // on B, 3 min later: keep it
  d = decide({ accounts: [acct(1, 98, T0 + H), acct(2, 0, null, true), acct(3, 0, null, true)], current: 2, lastSwitchAt: T0, now: T0 + 3 * MIN, state: d.state });
  assert.equal(d.switchTo, null);
  // 7 min, still unknown, nothing known with room: stay (no hopping between unread accounts)
  d = decide({ accounts: [acct(1, 98, T0 + H), acct(2, 0, null, true), acct(3, 0, null, true)], current: 2, lastSwitchAt: T0, now: T0 + 7 * MIN, state: d.state });
  assert.equal(d.switchTo, null);
  // numbers come back for C with room: go there
  d = decide({ accounts: [acct(1, 98, T0 + H), acct(2, 0, null, true), acct(3, 10, T0 + 2 * H)], current: 2, lastSwitchAt: T0, now: T0 + 30 * MIN, state: { unknownSince: { 2: T0 } } });
  assert.equal(d.switchTo, 3);
});

test('a single account (or unknown current slot): nothing to do', () => {
  assert.equal(decide({ accounts: [acct(1, 99)], current: 1, now: T0 }).switchTo, null);
  assert.equal(decide({ accounts: [acct(1, 10), acct(2, 10)], current: 9, now: T0 }).switchTo, null);
});

test('summarize: most used item and its reset; unknown without numbers', () => {
  const r = new Date(T0 + H).toISOString();
  const e = { at: T0, items: [{ label: '5h', percentLeft: 80, resetsAt: null }, { label: 'wk', percentLeft: 30, resetsAt: r }, { label: 'x', text: '$1' }] };
  // 5h is a short window (limit 90); "wk" resets within 6h, so it's short too: room = min(90-20, 90-70) = 20
  // expiresAt: "wk" resets in 1 h with 20 points of room (enough to count), so it is lost before the 5h window (not started, ~5 h)
  assert.deepEqual(summarize(4, e, T0), { slot: 4, used: 70, room: 20, resetAt: T0 + H, expiresAt: T0 + H, expires: 'wk', expiresStarted: true, unknown: false });
  assert.equal(summarize(4, undefined).unknown, true);
  assert.equal(summarize(4, { ...e, error: 'timed out' }).unknown, true);
  assert.equal(summarize(4, { at: T0, items: [{ label: 'b', text: '$1' }] }).unknown, true);
});

test('notifyCommand: per platform, message never reaches a shell', () => {
  const mac = notifyCommand('Codex "x" \\ done', 'darwin');
  assert.equal(mac.cmd, 'osascript');
  assert.equal(mac.args[1], 'display notification "Codex \\"x\\" \\\\ done" with title "aswap"');
  assert.deepEqual(notifyCommand('hi', 'linux'), { cmd: 'notify-send', args: ['--', 'aswap', 'hi'], env: {} });
  const win = notifyCommand("it's $(bad)", 'win32');
  assert.equal(win.cmd, 'powershell.exe');
  assert.equal(win.env.ASWAP_MSG, "it's $(bad)");
  assert.ok(!Buffer.from(win.args.at(-1), 'base64').toString('utf16le').includes('$(bad)'));
  assert.equal(notifyCommand('x', 'freebsd'), null);
});

test('a dead login is never a target and is left like a full account', async () => {
  const { summarize } = await import('../src/auto.js');
  const d = summarize(2, { at: Date.now(), error: 'signed out (Claude Code cleared this login), sign in again', items: [{ label: 'week', percentLeft: 90 }] });
  assert.equal(d.used, 100);
  assert.equal(d.unknown, false);
});

test('usage unreadable only because the tool must refresh its token: stay, never rotate to or from it', () => {
  const held = summarize(1, { at: Date.now(), error: 'sign-in token expired (open vibe once)' });
  assert.equal(held.hold, true);
  const now = Date.now();
  const other = { slot: 2, used: 0, resetAt: null, unknown: true };
  const d = decide({ accounts: [held, other], current: 1, now, state: { unknownSince: { 1: now - 60 * 60e3 } } });
  assert.equal(d.switchTo, null);
  // and a held account is never the next "unknown" pick
  const d2 = decide({ accounts: [{ slot: 1, used: 99, resetAt: null, unknown: false }, { ...held, slot: 2 }], current: 1, now });
  assert.equal(d2.switchTo, null);
});

test('one failed check keeps the last known numbers: two full accounts never ping-pong', () => {
  const now = Date.parse('2026-12-20T16:29:00Z');
  const full = (resets) => [{ label: 'month', percentLeft: 0, resetsAt: resets }];
  const b = summarize(2, { at: now - 60e3, items: full('2026-12-22T09:43:28Z') }, now);           // live, read fine
  const a = summarize(1, { at: now - 35 * 60e3, items: full('2027-01-08T08:10:40Z'), error: 'timed out' }, now); // this check failed
  assert.equal(a.unknown, false);
  assert.equal(a.used, 100);
  assert.equal(decide({ accounts: [a, b], current: 2, now }).switchTo, null); // the 20:29 case: stay, don't jump to fayaz
  // older than an hour (and not used up: a used-up window stays used up until it resets), or its limit has reset since: unknown again
  assert.equal(summarize(1, { at: now - 61 * 60e3, items: [{ label: 'month', percentLeft: 40, resetsAt: '2027-01-08T08:10:40Z' }], error: 'timed out' }, now).unknown, true);
  assert.equal(summarize(1, { at: now - 61 * 60e3, items: full('2027-01-08T08:10:40Z'), error: 'timed out' }, now).unknown, false);
  assert.equal(summarize(1, { at: now - 5 * 60e3, items: full('2026-12-20T16:00:00Z'), error: 'timed out' }, now).unknown, true);
});


test('never runs out: leaves when the pace says it would hit the limit within ~10 min, even inside the 45-min gap', () => {
  const reset = T0 + 3 * H, other = acct(2, 20, reset);
  let state = {}, d;
  // fast burn: +4%/min from 60%
  for (let m = 0, used = 60; m <= 4; m++, used += 4) {
    d = decide({ accounts: [{ ...acct(1, used, reset), room: 90 - used }, other], current: 1, lastSwitchAt: T0, now: T0 + m * MIN, state });
    state = d.state;
    if (d.switchTo) break;
  }
  assert.equal(d.switchTo, 2); // at ~76%: (90-76)/4 = 3.5 min left
  assert.match(d.reason, /would reach its limit in ~\d+ min/);
  // slow burn at the same level: stays
  state = {};
  for (let m = 0, used = 70; m <= 4; m++, used += 0.2) d = decide({ accounts: [{ ...acct(1, used, reset), room: 90 - used }, other], current: 1, lastSwitchAt: T0, now: T0 + m * MIN, state: (state = d?.state ?? {}) });
  assert.equal(d.switchTo, null);
});

test('a short (5h) window is left at 90%, a weekly one is still used at 89%', () => {
  const now = T0, soon = new Date(T0 + 2 * H).toISOString(), week = new Date(T0 + 5 * 24 * H).toISOString();
  const a5 = summarize(1, { at: now, items: [{ label: '5h', percentLeft: 10, resetsAt: soon }] }, now); // 90% used
  const b = summarize(2, { at: now, items: [{ label: 'week', percentLeft: 60, resetsAt: week }] }, now);
  assert.ok(a5.room <= 0);
  assert.equal(decide({ accounts: [a5, b], current: 1, lastSwitchAt: T0 - 5 * MIN, now }).switchTo, 2);
  const aw = summarize(1, { at: now, items: [{ label: 'week', percentLeft: 11, resetsAt: week }] }, now); // 89% used, weekly
  assert.ok(aw.room > 0);
});

test('almost full and another account has far more room: leaves even though it resets sooner', () => {
  const d = decide({ accounts: [{ ...acct(1, 84, T0 + 2 * H), room: 6 }, { ...acct(2, 10, T0 + 5 * 24 * H), room: 80 }], current: 1, lastSwitchAt: null, now: T0 });
  assert.equal(d.switchTo, 2);
  assert.match(d.reason, /almost at its limit/);
});


// Seen for real: Claude account A's 5h window used up (100%), B at 94% of its week (past aswap's 90% limit, but
// still usable). Staying on A ("all accounts at the limit") left Claude with nothing; B's last 6% must be used.
test('decide: everything past the limit, current used up -> the account that still has some left', () => {
  const now = Date.parse('2026-12-30T19:30:00Z'), iso = (h) => new Date(now + h * 3600e3).toISOString();
  const a = summarize(1, { at: now, items: [{ label: 'week', percentLeft: 27, resetsAt: iso(6) }, { label: '5h', percentLeft: 0, resetsAt: iso(4) }] }, now);
  const b = summarize(2, { at: now, items: [{ label: 'week', percentLeft: 6, resetsAt: iso(18) }, { label: 'fable', percentLeft: 100, resetsAt: iso(18) }] }, now);
  const d = decide({ accounts: [a, b], current: 1, lastSwitchAt: now - 10 * 60e3, now });
  assert.equal(d.switchTo, 2);
  assert.match(d.reason, /6% still left/);
  // and from B it never goes back to the used-up A
  assert.equal(decide({ accounts: [a, b], current: 2, lastSwitchAt: now, now }).switchTo, null);
});

// Seen for real: Copilot's cache was deleted, so every check failed ("no Copilot cache yet (use copilot once)") and
// auto mode hopped between the two accounts every 7 min. Both were known used up (chat 0% left) until Jan 1.
test('decide: old used-up numbers still count until their reset; unreadable-until-used usage never rotates', () => {
  const now = Date.parse('2026-12-31T15:00:00Z'), old = now - 4 * 24 * 3600e3;
  const entry = { at: old, error: 'no Copilot cache yet (use copilot once)', items: [{ label: 'chat', percentLeft: 0, resetsAt: '2027-01-01T00:00:00.000Z' }, { label: 'completions', percentLeft: 100, resetsAt: '2027-01-01T00:00:00.000Z' }] };
  const a = summarize(1, entry, now), b = summarize(2, entry, now);
  assert.equal(a.unknown, false); assert.equal(a.used, 100);
  const d = decide({ accounts: [a, b], current: 1, lastSwitchAt: null, now });
  assert.equal(d.switchTo, null); assert.match(d.reason, /all accounts at the limit/);
  // after the reset those numbers mean nothing
  assert.equal(summarize(1, entry, Date.parse('2027-01-01T01:00:00Z')).unknown, true);
  // no numbers at all, and they only come back when the tool is used: stay put instead of rotating
  const none = { at: old, error: 'no Copilot cache yet (use copilot once)' };
  const u1 = summarize(1, none, now), u2 = summarize(2, none, now);
  assert.equal(u1.hold, true);
  assert.equal(decide({ accounts: [u1, u2], current: 1, now, state: { unknownSince: { 1: now - 60 * 60e3 } } }).switchTo, null);
});

// The Claude pair: isra (Max 5x: a 5-hour window that starts on first use, plus a week) and burhan (no 5-hour
// window, only a week). Two days of steady heavy use, a check every 15 min: isra's 5-hour quota is used whenever it
// has room, burhan's week only while isra's 5 h is full, and no account ever runs out.
test('use first what would be lost first: a 5-hour window before another account\'s week', () => {
  const T = Date.parse('2027-01-01T08:00:00Z'), STEP = 15 * MIN, weekEnd = T + 6 * 24 * H;
  const isra = { five: 0, fiveReset: null, week: 10 }, burhan = { week: 14 };
  const items = (a) => (a === isra
    ? [{ label: '5h', percentLeft: 100 - a.five, resetsAt: a.fiveReset ? new Date(a.fiveReset).toISOString() : null }, { label: 'week', percentLeft: 100 - a.week, resetsAt: new Date(weekEnd).toISOString() }]
    : [{ label: 'week', percentLeft: 100 - a.week, resetsAt: new Date(weekEnd + 12 * H).toISOString() }]);
  let cur = 2, state = {}, last = null; // starts on burhan, like now
  const log = [];
  for (let now = T; now < T + 48 * H; now += STEP) {
    if (isra.fiveReset && now >= isra.fiveReset) { isra.five = 0; isra.fiveReset = null; }
    const accts = [summarize(1, { at: now, items: items(isra) }, now), summarize(2, { at: now, items: items(burhan) }, now)];
    const d = decide({ accounts: accts, current: cur, lastSwitchAt: last, now, state });
    state = d.state;
    if (d.switchTo) { log.push({ at: (now - T) / H, to: d.switchTo, isra5h: isra.five, reason: d.reason }); cur = d.switchTo; last = now; }
    // 15 min of heavy use on the current account
    if (cur === 1) { isra.fiveReset ??= now + 5 * H; isra.five += 20; isra.week += 1; } else burhan.week += 0.25;
    if (!(isra.five <= 100 && isra.week < 100 && burhan.week < 100)) { console.log(JSON.stringify({ isra, burhan, cur, log: log.slice(-4) })); assert.fail(`ran out at +${(now - T) / H}h`); }
  }
  assert.equal(log[0].at, 0); assert.equal(log[0].to, 1); assert.match(log[0].reason, /use its 5h first/); // at once to isra
  for (const s of log.filter((x) => x.to === 2)) assert.ok(s.isra5h >= 60, `left isra with its 5h only at ${s.isra5h}%`); // only when it's (nearly) full
  for (const s of log.filter((x) => x.to === 1).slice(1)) assert.equal(s.isra5h, 0); // back right after its reset
  assert.ok(log.length <= 2 * Math.ceil(48 / 5) + 1, `${log.length} switches`); // about 2 per 5-hour cycle
});

// The real numbers when this was asked for: burhan (current) week 14% used, no 5h; isra 5h not started, week 10%.
test('real Claude numbers: moves to isra to use its 5-hour quota; real Code Buddy numbers: stays', () => {
  const now = Date.parse('2026-12-31T17:53:00Z');
  const isra = summarize(1, { at: now, items: [{ label: '5h', percentLeft: 100, resetsAt: null }, { label: 'week', percentLeft: 90, resetsAt: '2027-01-07T02:00:00+00:00' }, { label: 'fable', percentLeft: 100, resetsAt: '2027-01-07T02:00:00+00:00' }] }, now);
  const burhan = summarize(2, { at: now, items: [{ label: 'week', percentLeft: 86, resetsAt: '2027-01-07T14:00:00+00:00' }, { label: 'fable', percentLeft: 100, resetsAt: '2027-01-07T14:00:00+00:00' }] }, now);
  const d = decide({ accounts: [isra, burhan], current: 2, lastSwitchAt: null, now });
  assert.equal(d.switchTo, 1); assert.match(d.reason, /5h first/);
  // and once on isra it stays there
  assert.equal(decide({ accounts: [isra, burhan], current: 1, lastSwitchAt: now - H, now }).switchTo, null);
  // Code Buddy, both plans fresh (reset Jan 31); p32929's small bonus pool ends Jan 15: two weeks away, nothing at risk
  const p = summarize(1, { at: now, items: [{ label: 'plan', percentLeft: 100, resetsAt: '2027-01-31T15:59:59.000Z' }, { label: 'bonus', percentLeft: 95, resetsAt: '2027-01-15T00:53:51.000Z' }] }, now);
  const f = summarize(2, { at: now, items: [{ label: 'plan', percentLeft: 100, resetsAt: '2027-01-31T15:59:59.000Z' }] }, now);
  assert.equal(decide({ accounts: [p, f], current: 2, now }).switchTo, null);
  // …but in that bonus pool's last day its rest is used first
  const late = Date.parse('2027-01-14T08:00:00Z');
  assert.equal(decide({ accounts: [summarize(1, { at: late, items: p.items ?? [{ label: 'plan', percentLeft: 100, resetsAt: '2027-01-31T15:59:59.000Z' }, { label: 'bonus', percentLeft: 95, resetsAt: '2027-01-15T00:53:51.000Z' }] }, late), summarize(2, { at: late, items: [{ label: 'plan', percentLeft: 100, resetsAt: '2027-01-31T15:59:59.000Z' }] }, late)], current: 2, now: late }).switchTo, 1);
});
