/**
 * Token-maxing balance: per account, does the main window (weekly when known)
 * end with quota left over, or does it run dry before the reset?
 *
 *   waste = percent still unspent at the reset, at the current pace
 *   short = percent the current pace would need beyond what is left
 *
 * Providers are compared by the sum of what their accounts would waste, so
 * the page can say where to move work. Pure: `nowMs` is always passed in.
 */

import { HOUR_MS } from '@/utils/time/durations';
import type { OutlookAccount, OutlookWindow, ProviderOutlook } from './providerOutlook';

export type BalanceKind = 'waste' | 'ok' | 'short' | 'empty' | 'unknown';

export interface AccountBalance {
  account: OutlookAccount;
  kind: BalanceKind;
  /** Percent of the account: unspent at reset (waste) or missing (short). */
  amount: number;
  remaining: number | null;
  resetAtMs: number | null;
  /** When the account runs dry at this pace (`short`). */
  runsOutAtMs: number | null;
  /** When an empty or blocked account can be used again (`empty`). */
  usableAtMs: number | null;
  /** The short window is spent; the main one resumes then. */
  pausedUntilMs: number | null;
}

export interface ProviderBalance {
  provider: ProviderOutlook;
  accounts: AccountBalance[];
  /** Sum of `waste` over the provider's accounts, in account percent. */
  waste: number;
  short: number;
  /** Latest reset among wasting accounts: everything is gone by then. */
  wasteUntilMs: number | null;
  /** The wasting account that resets first. */
  firstWaste: AccountBalance | null;
}

/** Less than this left over at the reset counts as using the account fully. */
export const WASTE_MIN = 1;

const ORDER: Record<BalanceKind, number> = { waste: 0, ok: 1, short: 2, empty: 3, unknown: 4 };

function mainWindow(a: OutlookAccount): OutlookWindow | null {
  return a.weekly ?? a.session;
}

function usableAt(a: OutlookAccount): number | null {
  const empty = [a.session, a.weekly].filter(
    (w): w is OutlookWindow => w !== null && w.reading.remaining <= 0
  );
  if (!empty.length) return null;
  const at = Math.max(...empty.map((w) => w.reading.resetAtMs ?? Infinity));
  return Number.isFinite(at) ? at : null;
}

export function accountBalance(a: OutlookAccount, nowMs: number): AccountBalance {
  const w = mainWindow(a);
  const fallback = a.other.find((m) => m.primary) ?? a.other[0];
  const base: AccountBalance = {
    account: a,
    kind: 'unknown',
    amount: 0,
    remaining: w?.reading.remaining ?? fallback?.remaining ?? null,
    resetAtMs: w?.reading.resetAtMs ?? fallback?.resetAtMs ?? null,
    runsOutAtMs: null,
    usableAtMs: null,
    pausedUntilMs: null,
  };
  if (!w) return base;
  const { burn, reading } = w;
  // Blocked by the upstream (unavailable, cooldown) rather than by a limit.
  const blocked = !a.ready && !a.empty;
  if (reading.remaining <= 0 || blocked) {
    return { ...base, kind: 'empty', usableAtMs: blocked ? null : reading.resetAtMs };
  }
  // Only the 5-hour window is spent: the weekly verdict still stands.
  if (a.empty) base.pausedUntilMs = usableAt(a);
  if (burn.outcome === 'runs_out' && burn.runsOutAtMs && reading.resetAtMs && burn.ratePerHour) {
    const hours = (reading.resetAtMs - nowMs) / HOUR_MS;
    return {
      ...base,
      kind: 'short',
      amount: Math.max(0, burn.ratePerHour * hours - reading.remaining),
      runsOutAtMs: burn.runsOutAtMs,
    };
  }
  if (burn.outcome === 'lasts' && burn.unusedAtReset !== null) {
    const waste = burn.unusedAtReset;
    return waste >= WASTE_MIN ? { ...base, kind: 'waste', amount: waste } : { ...base, kind: 'ok' };
  }
  return base;
}

const byTime = (a: number | null, b: number | null) => (a ?? Infinity) - (b ?? Infinity);

/** Waste first by reset, then accounts that last, then those that run dry soonest. */
export function compareBalance(a: AccountBalance, b: AccountBalance) {
  return (
    ORDER[a.kind] - ORDER[b.kind] ||
    (a.kind === 'short'
      ? byTime(a.runsOutAtMs, b.runsOutAtMs)
      : a.kind === 'empty'
        ? byTime(a.usableAtMs, b.usableAtMs)
        : byTime(a.resetAtMs, b.resetAtMs))
  );
}

export function providerBalance(provider: ProviderOutlook, nowMs: number): ProviderBalance {
  const accounts = provider.accounts.map((a) => accountBalance(a, nowMs)).sort(compareBalance);
  const wasting = accounts.filter((b) => b.kind === 'waste');
  const resets = wasting.map((b) => b.resetAtMs).filter((t): t is number => t !== null);
  return {
    provider,
    accounts,
    waste: wasting.reduce((sum, b) => sum + b.amount, 0),
    short: accounts.filter((b) => b.kind === 'short').length,
    wasteUntilMs: resets.length ? Math.max(...resets) : null,
    firstWaste: wasting[0] ?? null,
  };
}

/** Most waste first; ties go to the provider whose waste expires first. */
export function compareProviders(a: ProviderBalance, b: ProviderBalance) {
  return (
    b.waste - a.waste ||
    byTime(a.firstWaste?.resetAtMs ?? null, b.firstWaste?.resetAtMs ?? null) ||
    b.short - a.short ||
    b.accounts.length - a.accounts.length
  );
}

export type BalanceVerdict =
  | { kind: 'shift'; target: ProviderBalance }
  | { kind: 'save'; target: ProviderBalance; account: AccountBalance }
  | { kind: 'calm' };

/** One line for the page: where to move work, or where to hold back. */
export function balanceVerdict(providers: ProviderBalance[]): BalanceVerdict {
  const target = [...providers].sort(compareProviders)[0];
  if (target && target.waste >= WASTE_MIN) return { kind: 'shift', target };
  const short = providers
    .flatMap((p) => p.accounts.filter((b) => b.kind === 'short').map((b) => ({ p, b })))
    .sort((x, y) => byTime(x.b.runsOutAtMs, y.b.runsOutAtMs))[0];
  if (short) return { kind: 'save', target: short.p, account: short.b };
  return { kind: 'calm' };
}
