import { describe, expect, test } from 'bun:test';
import { buildProviderOutlooks } from '@/features/quota/forecast/providerOutlook';
import type { QuotaFileEntry } from '@/features/quota/logic';
import type { TFunction } from 'i18next';
import { accountSubscription } from '@/features/quota/planLabels';
import { HOUR_MS } from '@/utils/time/durations';

const now = Date.UTC(2026, 11, 14, 14);
const end = (hours: number) => now + hours * HOUR_MS;
const entry = (name: string, type: QuotaFileEntry['type'] = 'codex'): QuotaFileEntry => ({
  type,
  file: { name, type },
});
const weekly = (remaining: number, hours: number, id = 'weekly') => ({
  id,
  periodHours: 168,
  usedPercent: 100 - remaining,
  resetAtMs: end(hours),
});
const session = (remaining: number, hours: number) => ({
  ...weekly(remaining, hours, 'five-hour'),
  periodHours: 5,
});
const windows = (...list: ReturnType<typeof weekly>[]) => ({ status: 'success', windows: list });
function build(data: Record<string, unknown>, entries = Object.keys(data).map((n) => entry(n))) {
  return buildProviderOutlooks(
    entries,
    (e) => data[e.file.name],
    () => [],
    now,
    24 * HOUR_MS
  );
}

describe('combined provider outlook', () => {
  test('aggregates like windows and labels refills after the jump', () => {
    const [provider] = build({
      b: windows(weekly(0, 2), session(0, 2)),
      a: windows(weekly(41, 8), session(64, 1)),
      c: windows(weekly(70, 96), session(82, 3.5)),
    });
    expect(provider.pool?.remaining).toBe(37);
    const forecast = provider.pool!.forecast!;
    expect(forecast.next?.time).toBe(end(2));
    expect(forecast.next?.accounts[0].number).toBe('02');
    expect(Math.round(forecast.two)).toBe(70);
    expect(forecast.next?.percent).toBe(forecast.two);
    // At +8h the second account has spent another six hours of its new window.
    expect(forecast.eight).toBeCloseTo((100 + (100 - (6 * 100) / 166) + (70 - (8 * 30) / 72)) / 3);
    expect(forecast.points.filter((p) => p.t === end(2))).toHaveLength(2);
    expect(provider.recommended?.number).toBe('01');
    expect(provider.recommended?.priority?.burn.unusedAtReset).toBe(55);
    expect(provider.recommended?.weekly?.target).toBe(5.125);
    expect(provider.recommended?.session?.target).toBe(64);
  });
  test('includes empty accounts but skips missing, disabled and scoped limits', () => {
    const disabled = entry('disabled');
    disabled.file.disabled = true;
    const [provider] = build(
      {
        a: windows(weekly(0, 3)),
        b: windows(weekly(80, 3), weekly(0, 1, 'code-review-weekly')),
        broken: { status: 'error' },
        scoped: windows(weekly(70, 1, 'spark-weekly')),
        disabled: windows(weekly(100, 1)),
      },
      [entry('a'), entry('b'), entry('broken'), entry('scoped'), disabled]
    );
    expect(provider.accounts).toHaveLength(4);
    expect(provider.pool).toMatchObject({ count: 2, remaining: 40 });
    expect(provider.pool?.forecast?.next?.percent).toBe(100);
    expect(provider.pool?.forecast?.next?.accounts).toHaveLength(2);
    expect(provider.recommended?.id).toBe('b');
  });
  test('orders by earliest unused reset, breaking ties by unused amount', () => {
    const blocked = entry('blocked');
    blocked.file.unavailable = true;
    const [provider] = build(
      {
        a: windows(weekly(99, 7), session(70, 1)),
        b: windows(weekly(90, 40), session(80, 1)),
        blocked: windows(weekly(90, 0.1)),
        empty: windows(weekly(85, 0.2), session(0, 1)),
      },
      [blocked, entry('empty'), entry('b'), entry('a')]
    );
    expect(provider.recommended?.id).toBe('b');
  });
  test('no recommendation for unknown rates or accounts that run out', () => {
    const [provider] = build({ a: windows(weekly(95, 167.9)), b: windows(weekly(5, 80)) });
    expect(provider.pool?.remaining).toBe(50);
    expect(provider.pool?.forecast).toBeNull();
    expect(provider.recommended).toBeNull();
    expect(provider.accounts[1].weekly?.burn.outcome).toBe('runs_out');
  });
  test('session only, passed reset and different providers stay separate', () => {
    const [short, other] = build(
      { a: windows(session(54, 1)), b: windows(weekly(0, -1, 'seven-day')) },
      [entry('a'), entry('b', 'claude')]
    );
    expect(short.window).toBe('session');
    expect(short.pool?.remaining).toBe(54);
    expect(other.pool?.remaining).toBe(100);
    expect(other.recommended).toBeNull();
  });
  test('two plugin providers never share a pool', () => {
    const entries = ['one', 'two'].map((name) => {
      const plugin = entry(name, 'plugin');
      plugin.file.quotaPluginId = name;
      return plugin;
    });
    expect(build({}, entries)).toHaveLength(2);
  });
});

test('a short bucket can block the longer Antigravity window', () => {
  const [provider] = build(
    {
      a: {
        status: 'success',
        groups: [
          {
            buckets: [
              { remainingFraction: 0, resetAtMs: end(1), periodHours: 5 },
              { remainingFraction: 0.6, resetAtMs: end(9), periodHours: 168 },
            ],
          },
        ],
      },
    },
    [entry('a', 'antigravity')]
  );
  expect(provider.pool?.remaining).toBe(60);
  expect(provider.accounts[0].session?.reading.remaining).toBe(0);
  expect(provider.recommended).toBeNull();
});

test('a credential-wide cooldown excludes an otherwise ready account', () => {
  const account = entry('a');
  account.file.cooldownSnapshot = {
    receivedAtMs: now,
    records: [
      { scope: 'credential', modelKey: '', reason: 'quota', retryAt: '', remainingSeconds: 60 },
    ],
  };
  expect(build({ a: windows(weekly(70, 1)) }, [account])[0].recommended).toBeNull();
});

describe('provider overview coverage', () => {
  test('retains every row beyond a ledger page and does not inflate the total with missing values', () => {
    const entries = Array.from({ length: 48 }, (_, i) => entry('seat-' + i));
    const [provider] = build({ 'seat-47': windows(session(75, 2)) }, entries);
    expect(provider.accounts).toHaveLength(48);
    expect(provider.pool).toMatchObject({ count: 1, remaining: 75 });
    expect(provider.recommended?.id).toBe('seat-47');
  });
  test('preserves other limits without relabelling them as a week', () => {
    const [provider] = build({ a: windows({ ...weekly(61, 4, 'day'), periodHours: 24 }) });
    expect(provider.pool).toBeNull();
    expect(provider.accounts[0].other[0]).toMatchObject({
      id: 'day',
      remaining: 61,
      resetAtMs: end(4),
    });
  });
});
describe('subscription labels', () => {
  const t = ((key: string) => key) as TFunction;
  test('shows plan and renewal from file metadata before the first quota reading', () => {
    const seat = entry('a');
    seat.file.metadata = { plan_type: 'plus', subscription_active_until: end(72) / 1000 };
    expect(accountSubscription(t, seat)).toEqual({
      plan: 'codex_quota.plan_plus',
      endsAt: end(72),
    });
    expect(
      accountSubscription(t, seat, { status: 'success', planType: 'pro', windows: [] }).plan
    ).toBe('codex_quota.plan_pro');
  });
  test('extracts plan claims without rendering a raw ID token as a plan', () => {
    const seat = entry('a');
    seat.file.id_token = 'opaque';
    expect(accountSubscription(t, seat).plan).toBeNull();
    seat.file.id_token = { 'https://api.openai.com/auth': { chatgpt_plan_type: 'team' } };
    expect(accountSubscription(t, seat).plan).toBe('codex_quota.plan_team');
    expect(
      accountSubscription(t, seat, {
        status: 'success',
        planType: 'part.payload.signature',
        windows: [],
      }).plan
    ).toBeNull();
  });
  test('does not use private account fields as plan labels', () => {
    const seat = entry('b', 'claude');
    seat.file.account = 'sensitive-field';
    expect(accountSubscription(t, seat).plan).toBeFalsy();
  });
});

describe('plan-weighted provider outlook', () => {
  test('a Pro 100 seat counts five times a Team seat', () => {
    const team = entry('a');
    const pro = entry('b');
    const [provider] = build(
      {
        a: { ...windows(weekly(100, 48)), planType: 'team' },
        b: { ...windows(weekly(0, 48)), planType: 'prolite' },
      },
      [team, pro]
    );
    // Unweighted this would read 50%. Five sixths of the capacity is empty.
    expect(provider.pool?.remaining).toBeCloseTo(100 / 6);
    expect(provider.pool?.weighted).toBe(true);
    expect(provider.accounts.find((a) => a.entry === pro)?.weight).toBe(5);
  });
  test('unknown plans count once and stay marked unknown', () => {
    const [provider] = build({
      a: { ...windows(weekly(80, 48)), planType: 'mystery' },
      b: windows(weekly(40, 48)),
    });
    expect(provider.pool?.remaining).toBe(60);
    expect(provider.pool?.weighted).toBe(false);
    expect(provider.accounts.every((a) => a.weight === null)).toBe(true);
  });
});
