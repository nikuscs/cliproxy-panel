import { useId, useMemo, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { IconChevronDown, IconRefreshCw } from '@/components/ui/icons';
import { getTypeLabel } from '@/features/authFiles/constants';
import type { ResolvedTheme } from '@/types';
import { getQuotaDisplayName } from '@/utils/quota/identity';
import { HOUR_MS } from '@/utils/time/durations';
import {
  formatCompactDuration,
  formatDateTime,
  formatPercent,
  formatRate,
  resolveLocale,
  stripCredentialExtension,
} from '../display';
import {
  buildProviderOutlooks,
  compareUrgency,
  OUTLOOK_HOURS,
  type OutlookAccount,
  type OutlookWindow,
  type ProviderOutlook,
} from '../forecast/providerOutlook';
import { NEAR_SHARE, timelineTicks, timelineX } from '../forecast/timelineScale';
import type { SnapshotsFor } from '../hooks/useQuotaHistory';
import type { QuotaFileEntry } from '../logic';
import { meterLabel } from '../forecast/quotaMeters';
import { accountSubscription } from '../planLabels';
import type { QuotaCardState } from '../providers';
import { usePrivacyRevealed } from '../privacy';
import { PrivateValue } from './PrivateValue';
import { ProviderIcon } from './ProviderIcon';
import { QuotaForecastChart } from './QuotaForecastChart';
import styles from './ProviderOverview.module.scss';

interface OverviewProps {
  entries: QuotaFileEntry[];
  quotaFor: (entry: QuotaFileEntry) => QuotaCardState | undefined;
  snapshotsFor: SnapshotsFor;
  nowMs: number;
  lookbackMs: number;
  resolvedTheme: ResolvedTheme;
  canRefresh: boolean;
  onRefresh: (entry: QuotaFileEntry) => void;
}

type Time = (ms: number) => string;

interface Scale {
  nowMs: number;
  x: (ms: number) => number;
  ticks: ReturnType<typeof timelineTicks>;
  time: Time;
}

const clamp = (value: number) => Math.max(0, Math.min(100, value));
const pos = (left: number, width?: number): CSSProperties =>
  width === undefined ? { left: left + '%' } : { left: left + '%', width: width + '%' };

function Bar({ remaining, label }: { remaining: number; label: string }) {
  const text = label + ' · ' + formatPercent(remaining);
  return (
    <span className={styles.track} role="img" aria-label={text} title={text}>
      <span className={styles.fill} style={{ width: remaining + '%' }} />
    </span>
  );
}

/** Faint grid lines shared by the axis and every lane. */
function Grid({ scale }: { scale: Scale }) {
  return (
    <>
      {scale.ticks.near.map((t) => (
        <i key={t} className={styles.tick} style={pos(scale.x(t))} />
      ))}
      <i className={styles.split} style={pos(NEAR_SHARE * 100)} />
      {scale.ticks.days.map((t) => (
        <i key={t} className={styles.day} style={pos(scale.x(t))} />
      ))}
    </>
  );
}

function Axis({ scale }: { scale: Scale }) {
  const { t, i18n } = useTranslation();
  const weekday = new Intl.DateTimeFormat(resolveLocale(i18n.language), { weekday: 'short' });
  return (
    <span className={styles.axis} aria-hidden="true">
      <Grid scale={scale} />
      <span className={styles.label} style={pos(0)}>
        {t('quota_management.pool_now_axis')}
      </span>
      {scale.ticks.near.map((ms, i) => (
        <span
          key={ms}
          className={styles.label}
          data-center
          data-close={scale.x(ms) < 14 || undefined}
          data-odd={i % 2 === 1 || undefined}
          style={pos(scale.x(ms))}
        >
          {scale.time(ms)}
        </span>
      ))}
      <span className={styles.label} data-later style={pos(NEAR_SHARE * 100)}>
        {t('quota_management.pool_later')}
      </span>
      {scale.ticks.days.map((ms) => (
        <span key={ms} className={styles.label} data-weekday style={pos(scale.x(ms))}>
          {weekday.format(ms)}
        </span>
      ))}
    </span>
  );
}

/**
 * One account across time. The solid shape is the short window: its height
 * is what is left now, and it slopes at the current pace until the reset.
 * The faint band behind it is the weekly allowance, which caps the short one.
 */
function Lane({
  account: a,
  scale,
  top,
  label,
}: {
  account: OutlookAccount;
  scale: Scale;
  top: boolean;
  label: string;
}) {
  const { t } = useTranslation();
  const { x, time } = scale;
  const fallback = a.other.find((m) => m.primary) ?? a.other[0];
  const main = a.session ?? a.weekly;
  const band = a.session ? a.weekly : null;
  const windows = [a.session, a.weekly].filter((w): w is OutlookWindow => w !== null);
  // An exhausted account is usable again once its last empty window refills.
  const usableAt = a.empty
    ? Math.max(
        ...windows
          .filter((w) => w.reading.remaining <= 0)
          .map((w) => w.reading.resetAtMs ?? Infinity)
      )
    : null;
  const blocked = !a.ready && windows.length > 0;

  let shape = null;
  let gap = null;
  let refill: number | null = null;
  if (blocked) {
    const end = usableAt !== null && Number.isFinite(usableAt) ? x(usableAt) : 100;
    shape = <span className={styles.blocked} style={pos(0, end)} />;
    if (end < 100) refill = end;
  } else if (main) {
    const { reading, burn } = main;
    const end = reading.resetAtMs ? x(reading.resetAtMs) : 100;
    const start = 100 - clamp(Math.max(reading.remaining, 4));
    let clip = `polygon(0 ${start}%, 100% ${start}%, 100% 100%, 0 100%)`;
    if (burn.outcome === 'lasts' && burn.unusedAtReset !== null) {
      const finish = 100 - clamp(burn.unusedAtReset);
      clip = `polygon(0 ${start}%, 100% ${finish}%, 100% 100%, 0 100%)`;
    } else if (burn.outcome === 'runs_out' && burn.runsOutAtMs && end > 0) {
      const out = x(burn.runsOutAtMs);
      clip = `polygon(0 ${start}%, ${(out / end) * 100}% 100%, 0 100%)`;
      gap = <span className={styles.dry} style={pos(out, end - out)} />;
    }
    shape = (
      <span
        className={styles.shape}
        data-top={top || undefined}
        style={{ ...pos(0, end), clipPath: clip }}
      />
    );
    if (reading.resetAtMs) refill = end;
  } else if (fallback) {
    const end = fallback.resetAtMs ? x(fallback.resetAtMs) : 100;
    shape = (
      <span
        className={styles.shape}
        style={{ ...pos(0, end), height: clamp(Math.max(fallback.remaining, 4)) + '%' }}
      />
    );
    if (fallback.resetAtMs) refill = end;
  }
  const weeklyReset = band?.reading.resetAtMs ?? null;
  return (
    <span className={styles.lane} role="img" aria-label={label} title={label}>
      <Grid scale={scale} />
      {band && (
        <span
          className={styles.band}
          style={{
            ...pos(0, weeklyReset ? x(weeklyReset) : 100),
            height: clamp(band.reading.remaining) + '%',
          }}
        />
      )}
      {shape}
      {gap}
      {refill !== null && <i className={styles.refill} style={pos(refill)} />}
      {weeklyReset && <i className={styles.weeklyReset} style={pos(x(weeklyReset))} />}
      {blocked && usableAt !== null && Number.isFinite(usableAt) && (
        <small
          className={styles.usable}
          data-flip={x(usableAt) > 78 || undefined}
          style={pos(x(usableAt))}
        >
          {t('quota_management.pool_usable', { time: time(usableAt) })}
        </small>
      )}
      {top && main?.burn.unusedAtReset != null && main.reading.resetAtMs && (
        <small
          className={styles.waste}
          data-flip={x(main.reading.resetAtMs) > 78 || undefined}
          style={pos(x(main.reading.resetAtMs))}
        >
          {formatPercent(main.burn.unusedAtReset)}
        </small>
      )}
    </span>
  );
}

function WindowDetails({
  value,
  label,
  nowMs,
  ready,
}: {
  value: OutlookWindow;
  label: string;
  nowMs: number;
  ready: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { reading, burn, target } = value;
  const time = reading.resetAtMs ? formatDateTime(reading.resetAtMs, i18n.language) : null;
  return (
    <div>
      <b>
        {label} · {formatPercent(reading.remaining)}
      </b>
      {time && (
        <small>
          {t('quota_management.pace_label_next_reset')} · {time}
        </small>
      )}
      {burn.runsOutAtMs ? (
        <small>
          {t('quota_management.prediction_runs_out', {
            duration: formatCompactDuration(burn.runsOutAtMs - nowMs),
            time: formatDateTime(burn.runsOutAtMs, i18n.language),
          })}
        </small>
      ) : (
        burn.unusedAtReset !== null &&
        burn.unusedAtReset > 0 && (
          <small>
            {t('quota_management.pool_leftover', { unused: formatPercent(burn.unusedAtReset) })}
          </small>
        )
      )}
      {ready && target !== null && time && (
        <small>
          {t('quota_management.pool_goal')} ·{' '}
          {t('quota_management.pool_hour', { rate: formatRate(target) })}
        </small>
      )}
    </div>
  );
}

interface AccountProps extends Pick<OverviewProps, 'onRefresh' | 'canRefresh'> {
  account: OutlookAccount;
  rowId: string;
  name: string;
  top: boolean;
  quota?: QuotaCardState;
  scale: Scale;
}

function AccountRow({
  account: a,
  rowId,
  name,
  top,
  quota,
  scale,
  onRefresh,
  canRefresh,
}: AccountProps) {
  const { t, i18n } = useTranslation();
  const revealed = usePrivacyRevealed();
  const [open, setOpen] = useState(false);
  const { plan, endsAt } = accountSubscription(t, a.entry, quota);
  const identity = stripCredentialExtension(getQuotaDisplayName(a.entry.file));
  const alias = name + ' ' + a.number;
  const shown = revealed ? identity : alias;
  const short = t('quota_management.pool_short');
  const weekly = t('quota_management.pool_weekly');
  const describe = (w: OutlookWindow | null, label: string) =>
    w &&
    label +
      ' ' +
      formatPercent(w.reading.remaining) +
      (w.reading.resetAtMs ? ', ' + scale.time(w.reading.resetAtMs) : '');
  const laneLabel = [
    alias,
    !a.ready && a.empty ? t('quota_management.pace_label_out_now') : null,
    describe(a.session, short),
    describe(a.weekly, weekly),
    a.priority?.burn.unusedAtReset
      ? t('quota_management.pool_leftover', {
          unused: formatPercent(a.priority.burn.unusedAtReset),
        })
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className={styles.item}>
      <button
        id={rowId}
        type="button"
        className={styles.row}
        data-top={top || undefined}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className={styles.account}>
          <b title={shown}>{shown}</b>
          {plan && (
            <small title={plan}>
              {plan}
              {a.weight !== null && a.weight !== 1 && ' · ' + a.weight + '×'}
            </small>
          )}
        </span>
        <Lane account={a} scale={scale} top={top} label={laneLabel} />
        <IconChevronDown className={styles.chevron} size={14} aria-hidden="true" />
      </button>
      {open && (
        <div className={styles.details}>
          <div className={styles.detailsHead}>
            <b>{alias}</b>
            <PrivateValue value={identity} />
            <Button
              size="sm"
              variant="secondary"
              disabled={!canRefresh || quota?.status === 'loading'}
              onClick={() => onRefresh(a.entry)}
            >
              {t('auth_files.quota_refresh_single')}
            </Button>
          </div>
          {endsAt !== null && (
            <small>
              {t(a.entry.type === 'devin' ? 'devin_quota.plan_end' : 'codex_quota.expires_label')} ·{' '}
              {formatDateTime(endsAt, i18n.language)}
            </small>
          )}
          <div className={styles.limits}>
            {a.other.map((m) => (
              <div key={m.id}>
                <b>
                  {meterLabel(t, m)} · {formatPercent(m.remaining)}
                </b>
                {m.resetAtMs && (
                  <small>
                    {t('quota_management.pace_label_next_reset')} ·{' '}
                    {formatDateTime(m.resetAtMs, i18n.language)}
                  </small>
                )}
              </div>
            ))}
            {a.session && (
              <WindowDetails value={a.session} label={short} nowMs={scale.nowMs} ready={a.ready} />
            )}
            {a.weekly && (
              <WindowDetails value={a.weekly} label={weekly} nowMs={scale.nowMs} ready={a.ready} />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const hasData = (a: OutlookAccount) => Boolean(a.weekly || a.session || a.other.length);

function ProviderGroup({
  id,
  provider,
  context,
  scale,
  rowId,
}: {
  id: string;
  provider: ProviderOutlook;
  context: OverviewProps;
  scale: Scale;
  rowId: (account: OutlookAccount) => string;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const { pool, window } = provider;
  const accounts = provider.accounts.filter(hasData);
  const name = getTypeLabel(t, provider.name);
  const { nowMs, resolvedTheme, quotaFor, canRefresh, onRefresh } = context;
  const { time } = scale;
  const label = t(
    window === 'weekly' ? 'quota_management.pool_weekly' : 'quota_management.pool_short'
  );
  const forecast = pool?.forecast;
  const next = forecast?.next;
  const reset = pool?.reset;
  const title = (
    <span className={styles.brand}>
      <ProviderIcon provider={provider.name} resolvedTheme={resolvedTheme} />
      <b>{name}</b>
    </span>
  );
  return (
    <section id={id} tabIndex={-1} className={styles.group} aria-label={name}>
      {pool ? (
        <button
          type="button"
          className={styles.providers}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {title}
          <span className={styles.summary}>
            <span className={styles.caption}>
              {label}
              {pool.count !== provider.accounts.length &&
                ' · ' + pool.count + '/' + provider.accounts.length}
            </span>
            <b>{formatPercent(pool.remaining)}</b>
            <Bar remaining={pool.remaining} label={name + ' · ' + label} />
          </span>
          {reset && (
            <span className={styles.next}>
              <small>{t('quota_management.pace_label_next_reset')}</small>
              <span>
                {time(reset.time)}{' '}
                {next && (
                  <b className={next.percent < pool.remaining ? styles.decrease : undefined}>
                    {next.percent >= pool.remaining ? '↗' : '↘'} {formatPercent(next.percent)}
                  </b>
                )}
              </span>
            </span>
          )}
          <IconChevronDown size={16} aria-hidden="true" className={styles.chevron} />
        </button>
      ) : (
        <div className={styles.unreported}>{title}</div>
      )}
      {expanded && pool && (
        <div className={styles.chart}>
          <div className={styles.detailsHead}>
            <b>{t('quota_management.forecast_title')}</b>
            {forecast && (
              <span>
                {time(nowMs + 2 * HOUR_MS)} · {formatPercent(forecast.two)} &nbsp;{' '}
                {time(nowMs + 8 * HOUR_MS)} · {formatPercent(forecast.eight)}
              </span>
            )}
          </div>
          {forecast ? (
            <QuotaForecastChart
              height={145}
              outlook
              startMs={nowMs}
              endMs={nowMs + OUTLOOK_HOURS * HOUR_MS}
              nowMs={nowMs}
              yMax={100}
              history={[]}
              projection={forecast.points}
              accent="var(--success-color)"
              label={name + ' · ' + label + ' · ' + t('quota_management.forecast_title')}
              formatValue={formatPercent}
            />
          ) : (
            <small>{t('quota_management.forecast_empty')}</small>
          )}
          {reset && (
            <small>
              {t('quota_management.pace_label_next_reset')} · {time(reset.time)} ·{' '}
              {reset.accounts.map((a) => name + ' ' + a.number).join(', ')}
            </small>
          )}
          <small>
            {t('quota_management.pool_available', {
              ready: provider.accounts.filter((a) => a.ready).length,
              total: provider.accounts.length,
            })}
          </small>
        </div>
      )}
      <div className={styles.axisRow}>
        <span>{t('quota_management.pool_account')}</span>
        <Axis scale={scale} />
      </div>
      {accounts.map((account) => (
        <AccountRow
          key={account.id}
          rowId={rowId(account)}
          account={account}
          name={name}
          top={provider.recommended === account}
          quota={quotaFor(account.entry)}
          scale={scale}
          canRefresh={canRefresh}
          onRefresh={onRefresh}
        />
      ))}
    </section>
  );
}

/** The one thing to act on: per provider, the account that would waste the most soonest. */
function UseNow({
  items,
  scale,
  resolvedTheme,
  rowId,
}: {
  items: { provider: ProviderOutlook; account: OutlookAccount }[];
  scale: Scale;
  resolvedTheme: ResolvedTheme;
  rowId: (account: OutlookAccount) => string;
}) {
  const { t } = useTranslation();
  if (!items.length) {
    return <p className={styles.calm}>{t('quota_management.pool_now_none')}</p>;
  }
  return (
    <section className={styles.now} aria-label={t('quota_management.pool_now_title')}>
      <h3>{t('quota_management.pool_now_title')}</h3>
      <ul>
        {items.map(({ provider, account }) => {
          const w = account.priority!;
          const alias = getTypeLabel(t, provider.name) + ' ' + account.number;
          return (
            <li key={account.id}>
              <button
                type="button"
                onClick={() => {
                  const row = document.getElementById(rowId(account));
                  row?.scrollIntoView({ block: 'center' });
                  row?.focus({ preventScroll: true });
                }}
              >
                <ProviderIcon provider={provider.name} size="sm" resolvedTheme={resolvedTheme} />
                <b>{alias}</b>
                <span>
                  {t('quota_management.pool_now_item', {
                    unused: formatPercent(w.burn.unusedAtReset ?? 0),
                    time: scale.time(w.reading.resetAtMs!),
                  })}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Legend() {
  const { t } = useTranslation();
  return (
    <div className={styles.legend}>
      <span>
        <i className={styles.keyShape} />
        {t('quota_management.pool_short')}
      </span>
      <span>
        <i className={styles.keyBand} />
        {t('quota_management.pool_weekly')}
      </span>
      <span>
        <i className={styles.keyBlocked} />
        {t('quota_management.pace_label_out_now')}
      </span>
      <span>
        <i className={styles.keyRefill} />
        {t('quota_management.pool_refill')}
      </span>
    </div>
  );
}

export function ProviderOverview(props: OverviewProps) {
  const { t, i18n } = useTranslation();
  const { entries, quotaFor, snapshotsFor, nowMs, lookbackMs, canRefresh, onRefresh } = props;
  const providers = useMemo(
    () =>
      buildProviderOutlooks(entries, quotaFor, snapshotsFor, nowMs, lookbackMs).sort(
        (a, b) =>
          Number(b.type === 'codex') - Number(a.type === 'codex') ||
          b.accounts.length - a.accounts.length
      ),
    [entries, quotaFor, snapshotsFor, nowMs, lookbackMs]
  );
  const scale = useMemo<Scale>(() => {
    const locale = resolveLocale(i18n.language);
    const options: Intl.DateTimeFormatOptions = {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    };
    const clock = new Intl.DateTimeFormat(locale, options);
    const day = new Intl.DateTimeFormat(locale, { ...options, weekday: 'short' });
    const today = new Date(nowMs).toDateString();
    return {
      nowMs,
      x: (ms: number) => timelineX(ms, nowMs),
      ticks: timelineTicks(nowMs),
      time: (ms: number) => (new Date(ms).toDateString() === today ? clock : day).format(ms),
    };
  }, [nowMs, i18n.language]);
  const prefix = useId();
  if (!providers.length) return null;
  const rowIds = new Map<OutlookAccount, string>();
  providers.forEach((p, i) =>
    p.accounts.forEach((a, j) => rowIds.set(a, `${prefix}-row-${i}-${j}`))
  );
  const rowId = (a: OutlookAccount) => rowIds.get(a)!;
  const urgent = providers
    .flatMap((provider) =>
      provider.recommended ? [{ provider, account: provider.recommended }] : []
    )
    .sort((a, b) => compareUrgency(a.account.priority!, b.account.priority!));
  const charted = providers.filter((p) => p.accounts.some(hasData));
  const silent = providers.flatMap((p) =>
    p.accounts.filter((a) => !hasData(a)).map((a) => ({ provider: p, account: a }))
  );
  const groupId = (i: number) => prefix + '-provider-' + i;
  return (
    <section className={styles.overview} aria-label={t('quota_management.glance_label')}>
      <UseNow items={urgent} scale={scale} resolvedTheme={props.resolvedTheme} rowId={rowId} />
      {entries.length > 8 && charted.length > 1 && (
        <nav className={styles.jumps} aria-label={t('quota_management.pool_provider')}>
          {charted.map((p, i) => (
            <button
              key={p.key}
              type="button"
              aria-controls={groupId(i)}
              onClick={() => {
                const target = document.getElementById(groupId(i));
                target?.focus({ preventScroll: true });
                target?.scrollIntoView({ block: 'start' });
              }}
            >
              <ProviderIcon provider={p.name} size="sm" resolvedTheme={props.resolvedTheme} />
              {getTypeLabel(t, p.name)}
            </button>
          ))}
        </nav>
      )}
      <Legend />
      <div className={styles.layout}>
        {charted.map((provider, i) => (
          <ProviderGroup
            key={provider.key}
            provider={provider}
            id={groupId(i)}
            context={props}
            scale={scale}
            rowId={rowId}
          />
        ))}
      </div>
      {silent.length > 0 && (
        <div className={styles.silent}>
          <small>{t('quota_management.pool_no_data')}</small>
          {silent.map(({ provider, account }) => {
            const state = quotaFor(account.entry)?.status;
            return (
              <button
                key={account.id}
                type="button"
                disabled={!canRefresh || state === 'loading'}
                title={t('auth_files.quota_refresh_single')}
                onClick={() => onRefresh(account.entry)}
              >
                <ProviderIcon
                  provider={provider.name}
                  size="sm"
                  resolvedTheme={props.resolvedTheme}
                />
                {getTypeLabel(t, provider.name) + ' ' + account.number}
                <IconRefreshCw size={12} aria-hidden="true" />
              </button>
            );
          })}
        </div>
      )}
      <small className={styles.note}>{t('quota_management.pool_note')}</small>
    </section>
  );
}
