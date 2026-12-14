import { summarizeCooldowns } from '@/features/authFiles/cooldowns';
import { getQuotaCacheKey } from '@/utils/quota/identity';
import { HOUR_MS } from '@/utils/time/durations';
import type { SnapshotsFor } from '../hooks/useQuotaHistory';
import type { QuotaFileEntry } from '../logic';
import { planWeight } from '../planLabels';
import { buildTimelineLane } from '../quotaTimelineModel';
import { windowBurn } from './burnRate';
import { projectQuota, type LiveReading, type ChartPoint } from './forecastModel';
import { meterForWindow, resolveMeterRate, type ForecastWindow } from './forecastWindows';
import { meterAsOf, readQuotaMeters, WEEK_HOURS, type QuotaMeterReading } from './quotaMeters';

export const OUTLOOK_HOURS = 10;

function outlookWindow(
  raw: QuotaMeterReading | undefined,
  credentialId: string,
  snapshotsFor: SnapshotsFor,
  nowMs: number,
  lookbackMs: number,
  weight: number
) {
  if (!raw) return null;
  const meter = meterAsOf(raw, nowMs);
  const { ratePerHour, averagePerHour } = resolveMeterRate(
    meter,
    snapshotsFor(credentialId, meter.id),
    nowMs,
    lookbackMs
  );
  const reading: LiveReading = {
    credentialId,
    remaining: meter.remaining,
    resetAtMs: meter.resetAtMs,
    periodHours: meter.periodHours,
    ratePerHour,
    averagePerHour,
    weight,
  };
  return {
    reading,
    burn: windowBurn(meter, nowMs, raw === meter ? ratePerHour : null),
    target:
      meter.resetAtMs && meter.remaining > 0
        ? (meter.remaining * HOUR_MS) / (meter.resetAtMs - nowMs)
        : null,
  };
}

export type OutlookWindow = NonNullable<ReturnType<typeof outlookWindow>>;

// The generic lane reader normally attaches timing to its longest window.
// Ask for the matching short lane too when both durations are present.
function shortMeter(entry: QuotaFileEntry, meters: QuotaMeterReading[], quota: unknown) {
  const session = meterForWindow(meters, 'session');
  if (session)
    return session.periodHours === 5 || session.periodHours === null ? session : undefined;
  if (!meters.length || !meters.some((m) => m.id.startsWith('limit-'))) return undefined;
  const lane = buildTimelineLane({
    name: '',
    displayName: '',
    provider: entry.type,
    quota: quota as { status?: string },
    maxPeriodHours: 5,
  });
  if (lane.periodHours !== 5 || lane.remaining === null) return undefined;
  return {
    id: 'five-hour',
    label: '',
    primary: false,
    remaining: lane.remaining,
    periodHours: 5,
    resetAtMs: lane.anchorMs,
  };
}

function accountOutlook(
  entry: QuotaFileEntry,
  index: number,
  quota: unknown,
  snapshotsFor: SnapshotsFor,
  nowMs: number,
  lookbackMs: number
) {
  const id = getQuotaCacheKey(entry.file);
  const meters = readQuotaMeters(entry.type, quota);
  // Unknown plans count as the provider's base plan.
  const knownWeight = planWeight(entry, quota);
  const weight = knownWeight ?? 1;
  // Review and model-specific limits can also last seven days. They do not
  // describe the whole account, even when the account window is absent.
  const primary =
    entry.type === 'codex' || entry.type === 'claude'
      ? meters.find((m) => m.id === (entry.type === 'codex' ? 'weekly' : 'seven-day'))
      : meterForWindow(meters, 'weekly');
  const weekly = outlookWindow(
    primary?.periodHours === WEEK_HOURS ? primary : undefined,
    id,
    snapshotsFor,
    nowMs,
    lookbackMs,
    weight
  );
  const short = shortMeter(entry, meters, quota);
  const session = outlookWindow(short, id, snapshotsFor, nowMs, lookbackMs, weight);
  const windows = [session, weekly].filter((w): w is OutlookWindow => w !== null);
  const empty = windows.some((w) => w.reading.remaining <= 0);
  const blocked =
    entry.file.unavailable ||
    (entry.file.cooldownSnapshot &&
      summarizeCooldowns(entry.file.cooldownSnapshot, nowMs).credentialWide);
  const ready = windows.length > 0 && !empty && !blocked;
  // A passed reset implies a refill, but says nothing about the new pace.
  const priority = ready
    ? windows.filter((w) => (w.burn.unusedAtReset ?? 0) >= 0.5).sort(compareUrgency)[0]
    : undefined;
  return {
    id,
    number: String(index + 1).padStart(2, '0'),
    entry,
    weight: knownWeight,
    weekly,
    session,
    ready,
    empty,
    priority,
    // Preserve provider-specific limits (e.g. daily or model quotas) without
    // treating them as a comparable session or weekly allowance.
    other: windows.length ? [] : meters.map((m) => meterAsOf(m, nowMs)),
  };
}

export function compareUrgency(a: OutlookWindow, b: OutlookWindow) {
  return (
    (a.reading.resetAtMs ?? Infinity) - (b.reading.resetAtMs ?? Infinity) ||
    (b.burn.unusedAtReset ?? 0) - (a.burn.unusedAtReset ?? 0)
  );
}

export type OutlookAccount = ReturnType<typeof accountOutlook>;

// The two points at a reset share a timestamp. Always take the post-reset value.
function valueAt(points: ChartPoint[], time: number) {
  const next = points.findIndex((point) => point.t > time);
  if (next < 0) return points[points.length - 1].v;
  const a = points[next - 1];
  const b = points[next];
  return a.v + ((b.v - a.v) * (time - a.t)) / (b.t - a.t);
}

function poolForecast(accounts: OutlookAccount[], window: ForecastWindow, nowMs: number) {
  const live = accounts.flatMap((account) => account[window]?.reading ?? []);
  if (!live.length) return null;
  // Bigger plans hold more: a Pro 100 seat counts five times a Team seat.
  const capacity = live.reduce((sum, item) => sum + (item.weight ?? 1), 0);
  const remaining =
    live.reduce((sum, item) => sum + item.remaining * (item.weight ?? 1), 0) / capacity;
  const first = Math.min(
    ...live.filter((w) => w.remaining < 100).map((w) => w.resetAtMs ?? Infinity)
  );
  const reset = Number.isFinite(first)
    ? {
        time: first,
        accounts: accounts.filter((a) => {
          const reading = a[window]?.reading;
          return reading?.resetAtMs === first && reading.remaining < 100;
        }),
      }
    : null;
  const base = {
    remaining,
    count: live.length,
    weighted: live.some((w) => (w.weight ?? 1) !== 1),
    reset,
  };
  // A missing reading is not zero, and an unknown pace is not idle.
  if (live.some((item) => item.ratePerHour === null || item.resetAtMs === null)) {
    return { ...base, forecast: null };
  }
  const rate = live.reduce((sum, item) => sum + (item.ratePerHour ?? 0), 0);
  const endMs = nowMs + OUTLOOK_HOURS * HOUR_MS;
  const horizon = first <= nowMs + WEEK_HOURS * HOUR_MS ? Math.max(endMs, first) : endMs;
  const { points } = projectQuota(live, rate, nowMs, horizon);
  const percentAt = (time: number) => valueAt(points, time) / capacity;
  const next = reset && first <= horizon ? { ...reset, percent: percentAt(first) } : null;
  const chart = points.filter((p) => p.t <= endMs).map((p) => ({ t: p.t, v: p.v / capacity }));
  if (chart[chart.length - 1].t < endMs) chart.push({ t: endMs, v: percentAt(endMs) });
  return {
    ...base,
    forecast: {
      next,
      two: percentAt(nowMs + 2 * HOUR_MS),
      eight: percentAt(nowMs + 8 * HOUR_MS),
      points: chart,
    },
  };
}

export function buildProviderOutlooks(
  entries: QuotaFileEntry[],
  quotaFor: (entry: QuotaFileEntry) => unknown,
  snapshotsFor: SnapshotsFor,
  nowMs: number,
  lookbackMs: number
) {
  const groups = new Map<string, QuotaFileEntry[]>();
  for (const entry of entries) {
    if (entry.file.disabled) continue;
    const key =
      entry.type === 'plugin'
        ? JSON.stringify([entry.type, entry.file.quotaPluginId, entry.file.quotaProvider])
        : entry.type;
    const group = groups.get(key) ?? [];
    group.push(entry);
    groups.set(key, group);
  }
  return Array.from(groups, ([key, group]) => {
    group.sort((a, b) => getQuotaCacheKey(a.file).localeCompare(getQuotaCacheKey(b.file)));
    const accounts = group.map((entry, index) =>
      accountOutlook(entry, index, quotaFor(entry), snapshotsFor, nowMs, lookbackMs)
    );
    // Assign aliases before sorting so a change in usage never renumbers accounts.
    accounts.sort((a, b) => {
      if (a.priority && b.priority) return compareUrgency(a.priority, b.priority);
      if (a.priority || b.priority) return a.priority ? -1 : 1;
      return Number(b.ready) - Number(a.ready);
    });
    const recommended = accounts[0].priority ? accounts[0] : null;
    const window: ForecastWindow = accounts.some((a) => a.weekly) ? 'weekly' : 'session';
    const { type, file } = group[0];
    return {
      key,
      type,
      name: type === 'plugin' ? file.quotaProvider || file.quotaPluginId || type : type,
      accounts,
      recommended,
      window,
      pool: poolForecast(accounts, window, nowMs),
    };
  });
}

export type ProviderOutlook = ReturnType<typeof buildProviderOutlooks>[number];
