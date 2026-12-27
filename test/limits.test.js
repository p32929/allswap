// Richer (paid / team / trial) response shapes for every provider's usage parser. All payloads are fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { usageItems as claudeItems } from '../src/providers/claude.js';
import { usageItems as codexItems } from '../src/providers/codex.js';
import { usageItems as copilotItems } from '../src/providers/copilot.js';
import { periodItems as cursorItems } from '../src/providers/cursor.js';
import { creditItems as kiroItems } from '../src/providers/kiro.js';
import { budgetItems as vibeItems } from '../src/providers/vibe.js';
import { quotaItems as agyItems } from '../src/providers/agy.js';
import { planItems as sparrowItems } from '../src/providers/sparrowcodes.js';
import { meItems as omiItems } from '../src/providers/omi.js';
import { accountItems as neuronItems } from '../src/providers/neuron.js';
import { walletItems as clixadItems } from '../src/providers/clixad.js';
import { sessionItems as freebuffItems } from '../src/providers/freebuff.js';
import { passItem as kiloPass } from '../src/providers/kilo.js';

const pl = (items) => items.map((i) => [i.label, i.percentLeft]);
const R = '2027-01-01T00:00:00Z';

test('claude: all windows, per-model limits, extra usage; no duplicates; nulls skipped', () => {
  const data = {
    five_hour: { utilization: 10, resets_at: R }, seven_day: { utilization: 20, resets_at: R },
    seven_day_opus: { utilization: 30, resets_at: R }, seven_day_sonnet: null, seven_day_oauth_apps: { utilization: 5, resets_at: R },
    seven_day_cowork: { utilization: 40, resets_at: R }, seven_day_omelette: { utilization: 99, resets_at: R }, // unknown window: ignored
    limits: [
      { kind: 'session', percent: 10, resets_at: R, scope: null }, { kind: 'weekly_all', percent: 20, resets_at: R, scope: null },
      { kind: 'weekly_scoped', percent: 50, resets_at: R, scope: { model: { display_name: 'Fable' } } },
      { kind: 'weekly_scoped', percent: 60, resets_at: R, scope: { model: { display_name: 'Sonnet' }, surface: null } },
      { kind: 'weekly_scoped', percent: 70, resets_at: R, scope: { surface: { display_name: 'Design' } } },
      { kind: 'weird', percent: 1 }, null,
    ],
    extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 1250, utilization: 25, currency: 'USD', decimal_places: 2 },
  };
  const items = claudeItems(data, { subscriptionType: 'max', rateLimitTier: 'default_claude_max_5x' });
  assert.deepEqual(pl(items), [['5h', 90], ['week', 80], ['opus week', 70], ['apps week', 95], ['cowork week', 60], ['fable', 50], ['sonnet week', 40], ['design', 30], ['extra', 75]]);
  assert.equal(items[0].note, 'Max 5x');
  assert.equal(items.at(-1).note, '12.50/50.00');
  assert.deepEqual(pl(claudeItems({ five_hour: null, seven_day: null, extra_usage: { is_enabled: false } }, null)), []);
  assert.deepEqual(pl(claudeItems({ limits: [{ kind: 'weekly_all', percent: 21, resets_at: R }] }, null)), [['week', 79]]); // limits[] alone is enough
});

test('codex: team spend cap, credits balance, additional limits; unlimited credits skipped', () => {
  const u = { plan_type: 'pro', rate_limit: { primary_window: { used_percent: 25, limit_window_seconds: 18000, reset_after_seconds: 600 }, secondary_window: { used_percent: 50, limit_window_seconds: 604800, reset_at: 1798000000 } },
    additional_rate_limits: [{ limit_name: 'GPT-5.3-Codex-Spark', metered_feature: 'codex_bengalfox', rate_limit: { primary_window: { used_percent: 10, limit_window_seconds: 18000, reset_at: 1798000000 } } }],
    credits: { has_credits: true, unlimited: false, balance: '1250', approx_local_messages: [1, 2] },
    spend_control: { reached: false, individual_limit: { unit: 'USD', limit: 100, used: 40, remaining: 60, remaining_percent: 60 } } };
  const items = codexItems(u);
  assert.deepEqual(pl(items), [['5h', 75], ['week', 50], ['5.3 spark 5h', 90], ['spend', 60], ['credits', undefined]]);
  assert.ok(items[0].resetsAt); // reset_after_seconds fallback
  assert.equal(items.at(-1).text, '1,250 credits');
  assert.equal(items.find((i) => i.label === 'spend').note, '40/100 usd used');
  assert.deepEqual(codexItems({ credits: { has_credits: true, unlimited: true, balance: null }, spend_control: { individual_limit: null } }), []);
  assert.deepEqual(codexItems(null), []);
});

test('copilot: paid plan skips unlimited, shows premium + overage; legacy free quotas', () => {
  const pro = { quota_reset_date_utc: R, quota_snapshots: {
    chat: { unlimited: true, entitlement: 0 }, completions: { unlimited: true },
    premium_interactions: { entitlement: 300, percent_remaining: 40.2, overage_count: 7, overage_permitted: true } } };
  assert.deepEqual(copilotItems(pro), [{ label: 'premium', percentLeft: 40, resetsAt: R, note: '7 overage' }]);
  const noPct = { quota_snapshots: { premium_interactions: { entitlement: 1500, quota_remaining: 750 } } };
  assert.deepEqual(pl(copilotItems(noPct)), [['premium', 50]]);
  const legacy = { limited_user_reset_date: '2027-01-01', limited_user_quotas: { chat: 10, completions: 1500 }, monthly_quotas: { chat: 50, completions: 2000 } };
  assert.deepEqual(copilotItems(legacy), [{ label: 'chat', percentLeft: 20, resetsAt: '2027-01-01' }, { label: 'completions', percentLeft: 75, resetsAt: '2027-01-01' }]);
  assert.deepEqual(copilotItems({}), []);
});

test('cursor: enterprise/team spend and pooled limits, total derived from includedSpend', () => {
  const pro = { billingCycleEnd: '1799920518093', planUsage: { includedSpend: 1000, limit: 2000, autoPercentUsed: 10 }, spendLimitUsage: { individualLimit: 5000, individualUsed: 1250, limitType: 'user' } };
  const items = cursorItems(pro);
  assert.deepEqual(pl(items), [['total', 50], ['auto', 90], ['on-demand', 75]]);
  assert.equal(items[2].note, '$12.50/$50.00 used');
  const team = { billingCycleEnd: '1799920518093', spendLimitUsage: { limitType: 'team', pooledLimit: '100000', pooledRemaining: '25000', individualLimit: 0 } }; // no planUsage (enterprise)
  assert.deepEqual(pl(cursorItems(team)), [['team pool', 25]]);
  assert.throws(() => cursorItems({ planUsage: undefined, spendLimitUsage: { individualLimit: 0, pooledLimit: '0' } }), /unexpected/);
});

test('kiro: pro plan with overage, welcome bonuses summed, other resource types', () => {
  const u = { nextDateReset: 1798761600, overageConfiguration: { overageStatus: 'ENABLED' }, usageBreakdownList: [
    { resourceType: 'CREDIT', currentUsageWithPrecision: 500.5, usageLimitWithPrecision: 1000, overageCapWithPrecision: 10000, currentOveragesWithPrecision: 250,
      freeTrialInfo: { freeTrialStatus: 'EXPIRED', usageLimit: 500, currentUsage: 500 },
      bonuses: [{ bonusCode: 'WELCOME', status: 'ACTIVE', usageLimit: 100, currentUsage: 40, expiresAt: 1798000000 }, { status: 'ACTIVE', usageLimit: 50, currentUsage: 10, expiresAt: 1799000000 }, { status: 'EXPIRED', usageLimit: 999, currentUsage: 0 }] },
    { resourceType: 'AGENTIC_REQUEST', currentUsage: 30, usageLimit: 40 }] };
  const items = kiroItems(u);
  assert.deepEqual(pl(items), [['credits', 50], ['requests', 25], ['bonus', 67], ['overage', 98]]);
  assert.equal(items.find((i) => i.label === 'bonus').note, '50/150 used');
  assert.equal(items.find((i) => i.label === 'bonus').resetsAt, new Date(1798000000e3).toISOString());
  assert.equal(items.find((i) => i.label === 'overage').note, '250/10000 used');
  assert.deepEqual(pl(kiroItems({ overageConfiguration: { overageStatus: 'DISABLED' }, usageBreakdownList: [{ resourceType: 'CREDIT', currentUsage: 1, usageLimit: 2, overageCap: 5 }] })), [['credits', 50]]);
});

test('vibe: windows per budget kind, flat budget shape, pay-as-you-go note, unknown budget kinds', () => {
  const u = { vibe_budget: { windows: [{ name: 'month', usage_percentage: 30.4, resets_at: R }, { name: '5h', usage_percentage: 10, resets_at: R }], payg_enabled: true },
    api_budget: { windows: [{ name: 'month', usage_percentage: 99.6, resets_at: R }] }, team_budget: { usage_percentage: 20, reset_at: R }, other: { x: 1 } };
  const items = vibeItems(u);
  assert.deepEqual(pl(items), [['vibe', 70], ['vibe 5h', 90], ['api', 0], ['team', 80]]);
  assert.equal(items[0].note, 'pay-as-you-go');
  assert.equal(items[3].resetsAt, R);
  assert.deepEqual(vibeItems(null), []);
  assert.deepEqual(vibeItems({ vibe_budget: { windows: [{ name: 'month' }] } }), []);
});

test('agy: same label across models collapses to the most limiting, flat buckets, disabled skipped', () => {
  const s = { groups: [{ displayName: 'Gemini Models', buckets: [
    { bucketId: 'a', window: 'weekly', remainingFraction: 0.8, resetTime: 'T1' }, { bucketId: 'b', window: 'weekly', remainingFraction: 0.3, resetTime: 'T2' },
    { bucketId: 'c', window: 'five_hour', remainingFraction: 0.9 }, { bucketId: 'd', window: 'monthly', remainingFraction: 1, disabled: true }] },
  { displayName: 'Claude Models', buckets: [{ bucketId: 'e', refreshWindowLabel: 'Weekly', remainingFraction: 0.5 }, { bucketId: 'f', remainingFraction: 0.7 }, { bucketId: 'g', remainingFraction: 0.2 }] }] };
  assert.deepEqual(agyItems(s), [{ label: 'gemini week', percentLeft: 30, resetsAt: 'T2' }, { label: 'gemini 5h', percentLeft: 90, resetsAt: null }, { label: 'claude week', percentLeft: 50, resetsAt: null }, { label: 'quota', percentLeft: 20, resetsAt: null }]);
  assert.deepEqual(pl(agyItems({ buckets: [{ window: 'daily', remainingFraction: 0.25 }] })), [['day', 25]]);
  assert.deepEqual(agyItems({}), []);
});

test('sparrowcodes: paid plan meters (percent is used), credits as their own item, no free block for API keys', () => {
  const plan = { free: null, auto: { model: 'm', name: 'n', level: 'l' }, plan: { name: 'Pro', period_end: R, allowance: { percent: 30 }, window_5h: { percent: 10, resets_at: '2026-12-19T05:00:00Z' }, week: { percent: 55.5, resets_at: '2026-12-24T00:00:00Z' } } };
  const items = sparrowItems(plan, 2.5);
  assert.deepEqual(pl(items), [['5h', 90], ['week', 45], ['month', 70], ['credits', undefined]]);
  assert.equal(items[0].note, 'Pro');
  assert.equal(items[3].note, '$2.50');
  assert.equal(items[2].resetsAt, R);
  assert.deepEqual(sparrowItems({ free: { limit: 50, used: 23, resets_at: R }, plan: null, auto: null }, 0), [{ label: 'credits', percentLeft: 0, resetsAt: null, note: '$0.00' }]);
  assert.deepEqual(sparrowItems({ plan: null }), []);
});

test('omi: weekly+5h, extra windows, legacy credit pack as text', () => {
  const me = { wallet: { oldCredits: 1200, usage: { week: { percentUsed: 40, resetsAt: 1798000000000 }, fiveHour: { percentUsed: 10, resetsAt: null }, month: { percentUsed: 5 }, weirdOne: { percentUsed: 1 }, bad: null } } };
  const items = omiItems(me);
  assert.deepEqual(pl(items), [['5h', 90], ['week', 60], ['month', 95], ['weird one', 99], ['credits', undefined]]);
  assert.equal(items[1].resetsAt, new Date(1798000000000).toISOString());
  assert.equal(items.at(-1).text, '1,200 credits');
  assert.throws(() => omiItems({ wallet: { usage: {} } }), /no limits/);
});

test('neuron: monthly per-model caps and credits (with and without a monthly grant)', () => {
  const a = { limits: { daily_requests: 100 }, usage_today: { requests: 10, resets_at: R },
    usage_month: [{ family: 'anthropic/claude-haiku-5-5', tokens: 100, limit_tokens: 1000, remaining_tokens: 900, resets_at: R }, { family: 'openai/gpt-x', limit_tokens: 0 }, null],
    credits: { balance_usd: 5, monthly_grant_usd: 20 } };
  const items = neuronItems(a);
  assert.deepEqual(pl(items), [['req', 90], ['haiku-5-5', 90], ['credits', 25]]);
  assert.equal(items[2].note, '$5.00');
  const topup = neuronItems({ limits: { daily_requests: 100 }, usage_today: { requests: 0 }, credits: { balance_usd: 3.5, monthly_grant_usd: 0 } });
  assert.deepEqual(topup.at(-1), { label: 'credits', text: '$3.50' });
  assert.deepEqual(pl(neuronItems({ limits: { daily_requests: 100 }, usage_today: { requests: 0 }, credits: { balance_usd: 0, monthly_grant_usd: 0 } })), [['req', 100]]);
});

test('clixad: free tier unchanged, a paid-only wallet shows its balance', () => {
  const w = { balance: 5000, free_tier: { daily_credits: 1000, extra_credits: 0, credits_left: 250 } };
  assert.deepEqual(clixadItems(w, Date.parse('2026-12-18T12:00:00Z')).map((i) => [i.label, i.percentLeft, i.note]), [['free', 25, '+5,000 credits']]);
  assert.deepEqual(clixadItems({ balance: 5000 }), [{ label: 'credits', text: '5,000 credits' }]);
  assert.throws(() => clixadItems({ balance: 0 }), /unexpected/);
});

test('freebuff: daily plus any other freebucks pool, wallet note', () => {
  const s = { freebucks: { balance: 20, daily: { limit: 100, remaining: 40, resetAt: R }, weekly: { limit: 500, remaining: 125, resetAt: R }, wallet: { balance: 7, monthlyBonus: 0 }, planId: 'pro', prices: { a: 1 } } };
  const items = freebuffItems(s);
  assert.deepEqual(items.map((i) => [i.label, i.percentLeft, i.note]), [['daily', 40, '+7 wallet'], ['weekly', 25, '125/500']]);
  assert.throws(() => freebuffItems({ freebucks: {} }), /unexpected/);
});

test('kilo pass: active subscription with bonus credits; none/canceled/odd shapes give null', () => {
  const sub = (o) => [{ result: { data: { subscription: o } } }];
  const item = kiloPass(sub({ status: 'active', currentPeriodBaseCreditsUsd: 19, currentPeriodBonusCreditsUsd: 1, currentPeriodUsageUsd: 5, nextBillingAt: R }));
  assert.deepEqual(item, { label: 'pass', percentLeft: 75, resetsAt: R, note: '$5.00/$20.00' });
  assert.equal(kiloPass(sub(null)), null);
  assert.equal(kiloPass(sub({ status: 'canceled', currentPeriodBaseCreditsUsd: 19 })), null);
  assert.equal(kiloPass({ result: { data: { json: { subscription: { currentPeriodBaseCreditsUsd: 10, currentPeriodUsageUsd: 10 } } } } })?.percentLeft, 0);
  assert.equal(kiloPass(null), null);
});
