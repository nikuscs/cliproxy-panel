import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { IconChevronDown, IconRefreshCw } from '@/components/ui/icons';
import { getTypeLabel } from '@/features/authFiles/constants';
import type { ResolvedTheme } from '@/types';
import { getQuotaDisplayName } from '@/utils/quota/identity';
import {
  formatCompactDuration,
  formatDateTime,
  formatPercent,
  formatRate,
  resolveLocale,
  stripCredentialExtension,
} from '../display';
import {
  balanceVerdict,
  compareProviders,
  providerBalance,
  type AccountBalance,
  type BalanceVerdict,
  type ProviderBalance,
} from '../forecast/balance';
import { buildProviderOutlooks, type OutlookWindow } from '../forecast/providerOutlook';
import type { SnapshotsFor } from '../hooks/useQuotaHistory';
import type { QuotaFileEntry } from '../logic';
import { meterLabel } from '../forecast/quotaMeters';
import { accountSubscription } from '../planLabels';
import type { QuotaCardState } from '../providers';
import { usePrivacyRevealed } from '../privacy';
import { PrivateValue } from './PrivateValue';
import { ProviderIcon } from './ProviderIcon';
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

const capped = (value: number) => Math.max(0, Math.min(100, value));

/**
 * One bar per account around a centre line. Left: what expires unused at the
 * reset (use more). Right: what the current pace still needs (save).
 */
function BalanceBar({ balance: b, label }: { balance: AccountBalance; label: string }) {
  const width = capped(b.amount) + '%';
  return (
    <span className={styles.balance} role="img" aria-label={label} title={label}>
      <span className={styles.more}>{b.kind === 'waste' && <i style={{ width }} />}</span>
      <span className={styles.save}>
        {b.kind === 'short' && <i style={{ width }} data-over={b.amount > 100 || undefined} />}
      </span>
    </span>
  );
}

/** The two lines beside a bar: what happens, and when. */
function outcomeText(b: AccountBalance, t: ReturnType<typeof useTranslation>['t'], time: Time) {
  const reset = b.resetAtMs ? t('quota_management.balance_reset', { time: time(b.resetAtMs) }) : '';
  switch (b.kind) {
    case 'waste':
      return [t('quota_management.balance_waste', { amount: formatPercent(b.amount) }), reset];
    case 'short':
      return [
        t('quota_management.balance_dry', { time: time(b.runsOutAtMs!) }),
        b.resetAtMs ? t('quota_management.balance_reset_late', { time: time(b.resetAtMs) }) : '',
      ];
    case 'ok':
      return [t('quota_management.balance_ok'), reset];
    case 'empty':
      return [
        t('quota_management.balance_empty'),
        b.usableAtMs
          ? t('quota_management.balance_full_at', { time: time(b.usableAtMs) })
          : t('quota_management.balance_blocked'),
      ];
    default:
      return [
        b.remaining !== null
          ? t('quota_management.balance_left', { percent: formatPercent(b.remaining) })
          : '',
        t('quota_management.balance_pace_unknown'),
      ];
  }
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
  balance: AccountBalance;
  name: string;
  quota?: QuotaCardState;
  nowMs: number;
  time: Time;
}

function AccountRow({ balance, name, quota, nowMs, time, onRefresh, canRefresh }: AccountProps) {
  const { t, i18n } = useTranslation();
  const revealed = usePrivacyRevealed();
  const [open, setOpen] = useState(false);
  const a = balance.account;
  const { plan, endsAt } = accountSubscription(t, a.entry, quota);
  const identity = stripCredentialExtension(getQuotaDisplayName(a.entry.file));
  const alias = name + ' ' + a.number;
  const shown = revealed ? identity : alias;
  const [primary, secondary] = outcomeText(balance, t, time);
  const paused = balance.pausedUntilMs
    ? t('quota_management.balance_paused', { time: time(balance.pausedUntilMs) })
    : null;
  const meta = [
    balance.remaining !== null && balance.kind !== 'unknown'
      ? t('quota_management.balance_left', { percent: formatPercent(balance.remaining) })
      : null,
    plan ? plan + (a.weight !== null && a.weight !== 1 ? ' · ' + a.weight + '×' : '') : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const label = [alias, primary, secondary, paused].filter(Boolean).join(' · ');
  return (
    <div className={styles.item}>
      <button
        type="button"
        className={styles.row}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className={styles.account}>
          <b title={shown}>{shown}</b>
          {meta && <small title={meta}>{meta}</small>}
        </span>
        <BalanceBar balance={balance} label={label} />
        <span className={styles.outcome} data-kind={balance.kind}>
          <b>{primary}</b>
          <small>{paused ?? secondary}</small>
        </span>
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
              <WindowDetails
                value={a.session}
                label={t('quota_management.pool_short')}
                nowMs={nowMs}
                ready={a.ready}
              />
            )}
            {a.weekly && (
              <WindowDetails
                value={a.weekly}
                label={t('quota_management.pool_weekly')}
                nowMs={nowMs}
                ready={a.ready}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const hasData = (b: AccountBalance) =>
  Boolean(b.account.weekly || b.account.session || b.account.other.length);

function Axis() {
  const { t } = useTranslation();
  return (
    <div className={styles.axisRow} aria-hidden="true">
      <span />
      <span className={styles.axis}>
        <span data-side="more">
          <span data-long>{t('quota_management.balance_axis_more')}</span>
          <span data-short>{t('quota_management.balance_axis_more_short')}</span>
        </span>
        <span data-side="save">
          <span data-long>{t('quota_management.balance_axis_save')}</span>
          <span data-short>{t('quota_management.balance_axis_save_short')}</span>
        </span>
      </span>
    </div>
  );
}

function providerStatus(p: ProviderBalance, t: ReturnType<typeof useTranslation>['t']) {
  if (p.waste >= 1) {
    return {
      kind: 'waste',
      text: t('quota_management.balance_provider_waste', { amount: formatPercent(p.waste) }),
    };
  }
  if (p.short) {
    return {
      kind: 'short',
      text: t('quota_management.balance_provider_short', { count: p.short }),
    };
  }
  if (p.accounts.some((b) => b.kind === 'ok')) {
    return { kind: 'ok', text: t('quota_management.balance_provider_ok') };
  }
  return null;
}

function ProviderGroup({
  id,
  balance,
  context,
  time,
  axis,
}: {
  id: string;
  balance: ProviderBalance;
  context: OverviewProps;
  time: Time;
  axis: boolean;
}) {
  const { t } = useTranslation();
  const { provider } = balance;
  const name = getTypeLabel(t, provider.name);
  const { nowMs, resolvedTheme, quotaFor, canRefresh, onRefresh } = context;
  const status = providerStatus(balance, t);
  return (
    <section id={id} tabIndex={-1} className={styles.group} aria-label={name}>
      <div className={styles.head}>
        <span className={styles.brand}>
          <ProviderIcon provider={provider.name} resolvedTheme={resolvedTheme} />
          <b>{name}</b>
        </span>
        {status && (
          <span className={styles.status} data-kind={status.kind}>
            {status.text}
          </span>
        )}
      </div>
      {axis && <Axis />}
      {balance.accounts.filter(hasData).map((b) => (
        <AccountRow
          key={b.account.id}
          balance={b}
          name={name}
          quota={quotaFor(b.account.entry)}
          nowMs={nowMs}
          time={time}
          canRefresh={canRefresh}
          onRefresh={onRefresh}
        />
      ))}
    </section>
  );
}

/** The one line to act on: which provider to move work to, or where to hold back. */
function Verdict({ verdict, time }: { verdict: BalanceVerdict; time: Time }) {
  const { t } = useTranslation();
  if (verdict.kind === 'calm') {
    return <p className={styles.verdict}>{t('quota_management.balance_calm')}</p>;
  }
  const provider = getTypeLabel(t, verdict.target.provider.name);
  const alias = (b: AccountBalance) => provider + ' ' + b.account.number;
  if (verdict.kind === 'save') {
    const b = verdict.account;
    return (
      <p className={styles.verdict}>
        <b>{t('quota_management.balance_save', { provider })}</b>{' '}
        {t('quota_management.balance_save_detail', {
          account: alias(b),
          time: time(b.runsOutAtMs!),
          reset: b.resetAtMs ? time(b.resetAtMs) : '–',
        })}
      </p>
    );
  }
  const { waste, wasteUntilMs, firstWaste } = verdict.target;
  const first = firstWaste!;
  const single = first.resetAtMs === wasteUntilMs;
  return (
    <p className={styles.verdict}>
      <b>{t('quota_management.balance_shift', { provider })}</b>{' '}
      {single
        ? t('quota_management.balance_shift_one', {
            amount: formatPercent(waste),
            time: first.resetAtMs ? time(first.resetAtMs) : '–',
          })
        : t('quota_management.balance_shift_detail', {
            amount: formatPercent(waste),
            until: time(wasteUntilMs!),
            account: alias(first),
            first: time(first.resetAtMs!),
          })}
    </p>
  );
}

export function ProviderOverview(props: OverviewProps) {
  const { t, i18n } = useTranslation();
  const { entries, quotaFor, snapshotsFor, nowMs, lookbackMs, canRefresh, onRefresh } = props;
  const providers = useMemo(
    () =>
      buildProviderOutlooks(entries, quotaFor, snapshotsFor, nowMs, lookbackMs)
        .map((p) => providerBalance(p, nowMs))
        .sort(compareProviders),
    [entries, quotaFor, snapshotsFor, nowMs, lookbackMs]
  );
  const time = useMemo<Time>(() => {
    const locale = resolveLocale(i18n.language);
    const options: Intl.DateTimeFormatOptions = {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    };
    const clock = new Intl.DateTimeFormat(locale, options);
    const day = new Intl.DateTimeFormat(locale, { ...options, weekday: 'short' });
    const today = new Date(nowMs).toDateString();
    return (ms: number) => (new Date(ms).toDateString() === today ? clock : day).format(ms);
  }, [nowMs, i18n.language]);
  const prefix = useId();
  if (!providers.length) return null;
  const charted = providers.filter((p) => p.accounts.some(hasData));
  const silent = providers.flatMap((p) =>
    p.accounts.filter((b) => !hasData(b)).map((b) => ({ provider: p.provider, account: b.account }))
  );
  const groupId = (i: number) => prefix + '-provider-' + i;
  return (
    <section className={styles.overview} aria-label={t('quota_management.glance_label')}>
      {charted.length > 0 && <Verdict verdict={balanceVerdict(charted)} time={time} />}
      {entries.length > 8 && charted.length > 1 && (
        <nav className={styles.jumps} aria-label={t('quota_management.pool_provider')}>
          {charted.map((p, i) => (
            <button
              key={p.provider.key}
              type="button"
              aria-controls={groupId(i)}
              onClick={() => {
                const target = document.getElementById(groupId(i));
                target?.focus({ preventScroll: true });
                target?.scrollIntoView({ block: 'start' });
              }}
            >
              <ProviderIcon
                provider={p.provider.name}
                size="sm"
                resolvedTheme={props.resolvedTheme}
              />
              {getTypeLabel(t, p.provider.name)}
            </button>
          ))}
        </nav>
      )}
      <div className={styles.layout}>
        {charted.map((p, i) => (
          <ProviderGroup
            key={p.provider.key}
            balance={p}
            id={groupId(i)}
            context={props}
            time={time}
            axis={i === 0}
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
      <small className={styles.note}>{t('quota_management.balance_note')}</small>
    </section>
  );
}
