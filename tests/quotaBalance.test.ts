import { describe, expect, test } from 'bun:test';
import {
  balanceVerdict,
  compareProviders,
  providerBalance,
} from '@/features/quota/forecast/balance';
import { buildProviderOutlooks } from '@/features/quota/forecast/providerOutlook';
import type { QuotaFileEntry } from '@/features/quota/logic';
import { HOUR_MS } from '@/utils/time/durations';

const now = Date.UTC(2026, 11, 17, 8);
const end = (hours: number) => now + hours * HOUR_MS;
const entry = (name: string, type: QuotaFileEntry['type']): QuotaFileEntry => ({
  type,
  file: { name, type },
});
/** A weekly window `hours` before its reset, `used` percent spent so far. */
const weekly = (used: number, hours: number) => ({
  id: 'weekly',
  periodHours: 168,
  usedPercent: used,
  resetAtMs: end(hours),
});
const windows = (...list: object[]) => ({ status: 'success', windows: list });

function balances(data: Record<string, { type: QuotaFileEntry['type']; quota: unknown }>) {
  const entries = Object.entries(data).map(([name, d]) => entry(name, d.type));
  return buildProviderOutlooks(
    entries,
    (e) => data[e.file.name].quota,
    () => [],
    now,
    24 * HOUR_MS
  )
    .map((p) => providerBalance(p, now))
    .sort(compareProviders);
}

describe('quota balance', () => {
  test('splits accounts into waste, short and empty at the window average', () => {
    const [codex] = balances({
      // 84 h into the week, 42 % used: 0.5 %/h leaves 58 - 42 = 16 % at the reset.
      lazy: { type: 'codex', quota: windows(weekly(42, 84)) },
      // 84 h in, 84 % used: 1 %/h needs 84 % but only 16 % is left.
      busy: { type: 'codex', quota: windows(weekly(84, 84)) },
      gone: { type: 'codex', quota: windows(weekly(100, 20)) },
    });
    const kinds = codex.accounts.map((b) => [b.account.entry.file.name, b.kind]);
    expect(kinds).toEqual([
      ['lazy', 'waste'],
      ['busy', 'short'],
      ['gone', 'empty'],
    ]);
    const [lazy, busy, gone] = codex.accounts;
    expect(lazy.amount).toBeCloseTo(16);
    expect(busy.amount).toBeCloseTo(68);
    expect(busy.runsOutAtMs).toBe(end(16));
    expect(gone.usableAtMs).toBe(end(20));
    expect(codex.waste).toBeCloseTo(16);
    expect(codex.short).toBe(1);
  });

  test('moves work to the provider that would waste the most', () => {
    const providers = balances({
      a: { type: 'codex', quota: windows(weekly(42, 84)) },
      b: { type: 'claude', quota: windows({ ...weekly(10, 100), id: 'seven-day' }) },
      c: { type: 'claude', quota: windows({ ...weekly(20, 30), id: 'seven-day' }) },
    });
    expect(providers.map((p) => p.provider.type)).toEqual(['claude', 'codex']);
    const verdict = balanceVerdict(providers);
    expect(verdict.kind).toBe('shift');
    if (verdict.kind !== 'shift') return;
    expect(verdict.target.provider.type).toBe('claude');
    expect(verdict.target.firstWaste?.resetAtMs).toBe(end(30));
    expect(verdict.target.wasteUntilMs).toBe(end(100));
  });

  test('says where to save when nothing goes unused', () => {
    const verdict = balanceVerdict(
      balances({ busy: { type: 'codex', quota: windows(weekly(84, 84)) } })
    );
    expect(verdict.kind).toBe('save');
  });
});
