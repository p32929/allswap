import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, summarize } from '../src/auto.js';
import { notifyCommand } from '../src/notify.js';

const MIN = 60e3, H = 60 * MIN, T0 = Date.parse('2026-12-18T12:00:00Z');
const acct = (slot, used, resetAt = null, unknown = false) => ({ slot, used, resetAt, unknown });

test('equal resets from 0: levels 50 -> 75, then each up to its limit (90%), alternating', () => {
  const used = { 1: 0, 2: 0 }, reset = T0 + 3 * H;
  let cur = 1, state = {}, last = null, now = T0;
  const seq = [];
  for (let i = 0; i < 80 && seq.length < 5; i++, now += 50 * MIN) {
    used[cur] += 5;
    const d = decide({ accounts: [acct(1, used[1], reset), acct(2, used[2], reset)], current: cur, lastSwitchAt: last, now, state });
    state = d.state;
    if (d.switchTo) { seq.push(`${cur}@${used[cur]}`); cur = d.switchTo; last = now; }
  }
  assert.deepEqual(seq, ['1@50', '2@50', '1@75', '2@75', '1@90']); // then B climbs to 90 too: all at the limit, nowhere to go
});

test('small fast-reset A vs big weekly B: use A, B is the reserve, 45 min gap', () => {
  const week = T0 + 6 * 24 * H;
  // on A (5h reset) at 95% -> B immediately
  let d = decide({ accounts: [acct(1, 96, T0 + 1 * H), acct(2, 10, week)], current: 1, lastSwitchAt: T0 - 5 * MIN, now: T0 });
  assert.equal(d.switchTo, 2);
  // on A mid-way: stay (A resets sooner than B)
  assert.equal(decide({ accounts: [acct(1, 40, T0 + 3 * H), acct(2, 10, week)], current: 1, lastSwitchAt: null, now: T0 }).switchTo, null);
  // on B, A has just reset; only 30 min since the switch -> wait
  const reset = [acct(1, 0, T0 + 35 * MIN + 5 * H), acct(2, 20, week)];
  assert.equal(decide({ accounts: reset, current: 2, lastSwitchAt: T0, now: T0 + 30 * MIN }).switchTo, null);
  // 45 min -> back to A
  d = decide({ accounts: reset, current: 2, lastSwitchAt: T0, now: T0 + 45 * MIN });
  assert.equal(d.switchTo, 1);
  assert.match(d.reason, /before you lose it/);
});

test('hard limit ignores the 45-min rule', () => {
  const d = decide({ accounts: [acct(1, 97, T0 + 9 * H), acct(2, 30, T0 + 9 * H)], current: 1, lastSwitchAt: T0 - 5 * MIN, now: T0 });
  assert.equal(d.switchTo, 2);
});

test('all accounts at 95%+: stay put', () => {
  const d = decide({ accounts: [acct(1, 99, T0 + H), acct(2, 96, T0 + 2 * H)], current: 1, lastSwitchAt: null, now: T0 });
  assert.equal(d.switchTo, null);
});

test('unknown account: kept ~7 min, then moved on (round-robin, no bounce)', () => {
  // A at the limit, B and C unknown -> B first
  let d = decide({ accounts: [acct(1, 98, T0 + H), acct(2, 0, null, true), acct(3, 0, null, true)], current: 1, now: T0 });
  assert.equal(d.switchTo, 2);
  // on B, 3 min later: keep it
  let s = d.state;
  d = decide({ accounts: [acct(1, 98, T0 + H), acct(2, 0, null, true), acct(3, 0, null, true)], current: 2, lastSwitchAt: T0, now: T0 + 3 * MIN, state: s });
  assert.equal(d.switchTo, null);
  // 7 min: still unknown -> next account (C), not back to A
  d = decide({ accounts: [acct(1, 98, T0 + H), acct(2, 0, null, true), acct(3, 0, null, true)], current: 2, lastSwitchAt: T0, now: T0 + 7 * MIN, state: d.state });
  assert.equal(d.switchTo, 3);
  // C is unknown too: after 7 more minutes goes on (round-robin to B)
  s = d.state;
  d = decide({ accounts: [acct(1, 98, T0 + H), acct(2, 0, null, true), acct(3, 0, null, true)], current: 3, lastSwitchAt: T0 + 7 * MIN, now: T0 + 14 * MIN, state: s });
  assert.equal(d.switchTo, 2);
  // numbers come back for B: known candidate wins over unknown
  d = decide({ accounts: [acct(1, 98, T0 + H), acct(2, 10, T0 + 2 * H), acct(3, 0, null, true)], current: 3, lastSwitchAt: T0, now: T0 + 30 * MIN, state: { unknownSince: { 3: T0 } } });
  assert.equal(d.switchTo, 2);
});

test('a single account (or unknown current slot): nothing to do', () => {
  assert.equal(decide({ accounts: [acct(1, 99)], current: 1, now: T0 }).switchTo, null);
  assert.equal(decide({ accounts: [acct(1, 10), acct(2, 10)], current: 9, now: T0 }).switchTo, null);
});

test('summarize: most used item and its reset; unknown without numbers', () => {
  const r = new Date(T0 + H).toISOString();
  const e = { at: T0, items: [{ label: '5h', percentLeft: 80, resetsAt: null }, { label: 'wk', percentLeft: 30, resetsAt: r }, { label: 'x', text: '$1' }] };
  // 5h is a short window (limit 85); "wk" resets within 6h, so it's short too: room = min(85-20, 85-70) = 15
  assert.deepEqual(summarize(4, e, T0), { slot: 4, used: 70, room: 15, resetAt: T0 + H, unknown: false });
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

test('a short (5h) window is left at 85%, a weekly one used to 90%', () => {
  const now = T0, soon = new Date(T0 + 2 * H).toISOString(), week = new Date(T0 + 5 * 24 * H).toISOString();
  const a5 = summarize(1, { at: now, items: [{ label: '5h', percentLeft: 14, resetsAt: soon }] }, now); // 86% used
  const b = summarize(2, { at: now, items: [{ label: 'week', percentLeft: 60, resetsAt: week }] }, now);
  assert.ok(a5.room <= 0);
  assert.equal(decide({ accounts: [a5, b], current: 1, lastSwitchAt: T0 - 5 * MIN, now }).switchTo, 2);
  const aw = summarize(1, { at: now, items: [{ label: 'week', percentLeft: 14, resetsAt: week }] }, now); // 86% used, weekly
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
